package clearinghouse

import (
	"chain"
	"chain/banker"
	"chain/runtime"
	"chain/runtime/unsafe"
	"math/overflow"
	"strconv"
	"strings"

	"gno.land/p/hearthsplit/splits"
	"gno.land/p/nt/avl/v0"
	"gno.land/p/nt/seqid/v0"
)

var (
	vaultSeq      seqid.ID
	vaultsByID    *avl.Tree // string numeric ID -> *Vault
	vaultsBySeq   *avl.Tree // seqid string -> *Vault (insertion order)
	claimableTree *avl.Tree // address string -> int64
	repTree       *avl.Tree // address string -> *ReputationProfile

	// Global accounting ledgers kept strictly synchronized with state transitions.
	totalDepositedUgnot    int64
	totalVaultAvailable    int64
	totalMilestoneReserved int64
	totalClaimableUgnot    int64
	totalDistributedUgnot  int64
	totalRefundedUgnot     int64
	totalClaimedUgnot      int64
	totalMilestonesCount   int
	totalCompletedCount    int
	totalDisputesResolved  int
)

func init() {
	initState()
	initRouter()
}

func initState() {
	vaultSeq = 0
	vaultsByID = avl.NewTree()
	vaultsBySeq = avl.NewTree()
	claimableTree = avl.NewTree()
	repTree = avl.NewTree()

	totalDepositedUgnot = 0
	totalVaultAvailable = 0
	totalMilestoneReserved = 0
	totalClaimableUgnot = 0
	totalDistributedUgnot = 0
	totalRefundedUgnot = 0
	totalClaimedUgnot = 0
	totalMilestonesCount = 0
	totalCompletedCount = 0
	totalDisputesResolved = 0
}

// CreateVault opens a new milestone escrow vault. An optional initial ugnot
// deposit may be attached via -send on a direct EOA transaction (maketx call).
// Passing an empty arbiter string disables third-party dispute arbitration.
func CreateVault(cur realm, title, summary string, arbiter address) string {
	title = strings.TrimSpace(title)
	summary = strings.TrimSpace(summary)
	if title == "" || len(title) > maxTitleLen {
		panic("title must be between 1 and 120 characters")
	}
	if len(summary) > maxSummaryLen {
		panic("summary exceeds 600 characters")
	}

	caller := cur.Previous().Address()
	if arbiter != "" {
		if !arbiter.IsValid() {
			panic("invalid arbiter address")
		}
		if arbiter == caller {
			panic("arbiter cannot be the same address as funder")
		}
	}

	deposit := readOptionalUgnotDeposit(cur.Address(), cur.Previous().IsUserCall())

	nextSeq := vaultSeq.Next()
	id := strconv.FormatUint(uint64(nextSeq), 10)
	height := runtime.ChainHeight()

	v := &Vault{
		ID:               id,
		SeqKey:           nextSeq.String(),
		Title:            title,
		Summary:          summary,
		Funder:           caller,
		Arbiter:          arbiter,
		CreatedHeight:    height,
		TotalFundedUgnot: deposit,
		AvailableUgnot:   deposit,
		Milestones:       avl.NewTree(),
	}

	vaultsByID.Set(id, v)
	vaultsBySeq.Set(v.SeqKey, v)

	if deposit > 0 {
		totalDepositedUgnot = mustAdd64(totalDepositedUgnot, deposit)
		totalVaultAvailable = mustAdd64(totalVaultAvailable, deposit)
	}

	prof := getOrCreateRep(caller, height)
	prof.VaultsCreated++
	prof.TotalFundedUgnot = mustAdd64(prof.TotalFundedUgnot, deposit)
	prof.addRole("funder")

	chain.Emit(
		"VaultCreated",
		"vault_id", id,
		"funder", caller.String(),
		"arbiter", arbiter.String(),
		"deposit_ugnot", strconv.FormatInt(deposit, 10),
	)
	return id
}

// FundVault adds native ugnot to an existing vault's available escrow balance.
// Only direct EOA user calls (maketx call) are accepted so unsafe.OriginSend()
// reflects real coins delivered to this realm.
func FundVault(cur realm, vaultID string) int64 {
	v := mustGetVault(vaultID)
	deposit := readRequiredUgnotDeposit(cur.Address(), cur.Previous().IsUserCall())

	caller := cur.Previous().Address()
	height := runtime.ChainHeight()

	v.TotalFundedUgnot = mustAdd64(v.TotalFundedUgnot, deposit)
	v.AvailableUgnot = mustAdd64(v.AvailableUgnot, deposit)
	totalDepositedUgnot = mustAdd64(totalDepositedUgnot, deposit)
	totalVaultAvailable = mustAdd64(totalVaultAvailable, deposit)

	prof := getOrCreateRep(caller, height)
	prof.TotalFundedUgnot = mustAdd64(prof.TotalFundedUgnot, deposit)
	prof.addRole("funder")

	chain.Emit(
		"VaultFunded",
		"vault_id", v.ID,
		"sender", caller.String(),
		"amount_ugnot", strconv.FormatInt(deposit, 10),
		"available_ugnot", strconv.FormatInt(v.AvailableUgnot, 10),
	)
	return v.AvailableUgnot
}

// AddMilestone reserves amountUgnot from vault available funds and binds a
// validated basis-point recipient roster (summing to exactly 10,000 bps).
func AddMilestone(cur realm, vaultID, title string, amountUgnot int64, addrsCSV, bpsCSV, rolesCSV string) string {
	v := mustGetVault(vaultID)
	caller := cur.Previous().Address()
	if caller != v.Funder {
		panic("only vault funder can add milestones")
	}

	title = strings.TrimSpace(title)
	if title == "" || len(title) > maxTitleLen {
		panic("milestone title must be between 1 and 120 characters")
	}
	if amountUgnot <= 0 {
		panic("milestone amount must be positive")
	}
	if v.AvailableUgnot < amountUgnot {
		panic("insufficient available vault balance for milestone")
	}

	recipients, err := splits.ParseRecipientsCSV(addrsCSV, bpsCSV, rolesCSV)
	if err != nil {
		panic(err.Error())
	}

	// Verify arbiter is not a beneficiary to prevent conflict of interest.
	if v.Arbiter != "" {
		for _, r := range recipients {
			if r.Address == v.Arbiter {
				panic("vault arbiter cannot be a milestone recipient")
			}
		}
	}

	v.MilestoneCount++
	mid := strconv.Itoa(v.MilestoneCount)
	height := runtime.ChainHeight()

	m := &Milestone{
		ID:            mid,
		VaultID:       v.ID,
		Title:         title,
		AmountUgnot:   amountUgnot,
		Recipients:    recipients,
		Status:        StatusOpen,
		CreatedHeight: height,
		UpdatedHeight: height,
	}

	v.AvailableUgnot -= amountUgnot
	v.ReservedUgnot = mustAdd64(v.ReservedUgnot, amountUgnot)
	totalVaultAvailable -= amountUgnot
	totalMilestoneReserved = mustAdd64(totalMilestoneReserved, amountUgnot)
	totalMilestonesCount++

	v.Milestones.Set(mid, m)
	v.MilestoneOrder = append(v.MilestoneOrder, mid)

	chain.Emit(
		"MilestoneAdded",
		"vault_id", v.ID,
		"milestone_id", mid,
		"amount_ugnot", strconv.FormatInt(amountUgnot, 10),
		"recipient_count", strconv.Itoa(len(recipients)),
	)
	return mid
}

// SubmitMilestone records verifiable deliverable proof (URL / IPFS URI and
// optional commit hash) by any contributor listed in the milestone roster.
func SubmitMilestone(cur realm, vaultID, milestoneID, proofURI, commitRef string) {
	v := mustGetVault(vaultID)
	m := mustGetMilestone(v, milestoneID)
	caller := cur.Previous().Address()

	if !m.isContributor(caller) {
		panic("only a listed milestone contributor can submit work")
	}
	if m.Status != StatusOpen {
		panic("milestone must be open to submit work")
	}

	proofURI = strings.TrimSpace(proofURI)
	commitRef = strings.TrimSpace(commitRef)
	if proofURI == "" || len(proofURI) > maxProofLen {
		panic("proof URI must be between 1 and 256 characters")
	}
	if len(commitRef) > 128 {
		panic("commit reference exceeds 128 characters")
	}

	m.Status = StatusSubmitted
	m.SubmittedBy = caller
	m.ProofURI = proofURI
	m.CommitRef = commitRef
	m.UpdatedHeight = runtime.ChainHeight()

	chain.Emit(
		"WorkSubmitted",
		"vault_id", v.ID,
		"milestone_id", m.ID,
		"submitted_by", caller.String(),
		"commit_ref", commitRef,
	)
}

// ApproveMilestone finalizes a submitted milestone (funder only), computes exact
// zero-dust Hamilton basis-point splits via p/splits, credits each contributor's
// pull-claimable balance, and updates on-chain contributor reputation.
func ApproveMilestone(cur realm, vaultID, milestoneID string) {
	v := mustGetVault(vaultID)
	m := mustGetMilestone(v, milestoneID)
	caller := cur.Previous().Address()

	if caller != v.Funder {
		panic("only vault funder can approve milestones")
	}
	if m.Status != StatusSubmitted {
		panic("milestone must be submitted before approval")
	}

	allocs, err := splits.ComputeSplits(m.AmountUgnot, m.Recipients)
	if err != nil {
		panic(err.Error())
	}

	height := runtime.ChainHeight()
	var sum int64
	for _, a := range allocs {
		sum = mustAdd64(sum, a.Amount)
	}
	if sum != m.AmountUgnot {
		panic("internal error: split allocation conservation violated")
	}

	// Effects before any external withdrawal (pull-over-push pattern).
	m.Status = StatusApproved
	m.Payouts = allocs
	m.UpdatedHeight = height

	v.ReservedUgnot -= m.AmountUgnot
	v.DistributedUgnot = mustAdd64(v.DistributedUgnot, m.AmountUgnot)
	v.CompletedCount++

	totalMilestoneReserved -= m.AmountUgnot
	totalDistributedUgnot = mustAdd64(totalDistributedUgnot, m.AmountUgnot)
	totalCompletedCount++

	for _, a := range allocs {
		if a.Amount > 0 {
			creditClaimable(a.Address, a.Amount)
		}
		prof := getOrCreateRep(a.Address, height)
		prof.MilestonesCompleted++
		prof.TotalEarnedUgnot = mustAdd64(prof.TotalEarnedUgnot, a.Amount)
		prof.addRole(a.Role)
	}

	chain.Emit(
		"MilestoneApproved",
		"vault_id", v.ID,
		"milestone_id", m.ID,
		"distributed_ugnot", strconv.FormatInt(m.AmountUgnot, 10),
	)
}

// CancelMilestone lets the funder cancel an unsubmitted (open) milestone and
// return its reserved ugnot back to the vault's available balance.
func CancelMilestone(cur realm, vaultID, milestoneID string) {
	v := mustGetVault(vaultID)
	m := mustGetMilestone(v, milestoneID)
	caller := cur.Previous().Address()

	if caller != v.Funder {
		panic("only vault funder can cancel milestones")
	}
	if m.Status != StatusOpen {
		panic("only open milestones can be cancelled")
	}

	m.Status = StatusCancelled
	m.UpdatedHeight = runtime.ChainHeight()

	v.ReservedUgnot -= m.AmountUgnot
	v.AvailableUgnot = mustAdd64(v.AvailableUgnot, m.AmountUgnot)
	totalMilestoneReserved -= m.AmountUgnot
	totalVaultAvailable = mustAdd64(totalVaultAvailable, m.AmountUgnot)

	chain.Emit(
		"MilestoneCancelled",
		"vault_id", v.ID,
		"milestone_id", m.ID,
		"released_ugnot", strconv.FormatInt(m.AmountUgnot, 10),
	)
}

// OpenDispute freezes an open or submitted milestone for adjudication by the
// vault's designated arbiter. Callable by the funder or any listed contributor.
func OpenDispute(cur realm, vaultID, milestoneID, reason string) {
	v := mustGetVault(vaultID)
	m := mustGetMilestone(v, milestoneID)
	caller := cur.Previous().Address()

	if v.Arbiter == "" {
		panic("vault has no arbiter configured for disputes")
	}
	if caller != v.Funder && !m.isContributor(caller) {
		panic("only funder or listed contributor can open a dispute")
	}
	if m.Status != StatusOpen && m.Status != StatusSubmitted {
		panic("milestone cannot be disputed in its current status")
	}

	reason = strings.TrimSpace(reason)
	if reason == "" || len(reason) > maxNoteLen {
		panic("dispute reason must be between 1 and 400 characters")
	}

	m.Status = StatusDisputed
	m.DisputeBy = caller
	m.DisputeReason = reason
	m.UpdatedHeight = runtime.ChainHeight()

	chain.Emit(
		"DisputeOpened",
		"vault_id", v.ID,
		"milestone_id", m.ID,
		"opened_by", caller.String(),
	)
}

// ResolveDispute settles a disputed milestone (arbiter only), splitting the
// reserved ugnot between a funder refund (returned to vault AvailableUgnot) and
// the contributor split roster (credited to pull-claimable balances).
// Conservation: funderRefund + sum(contributorAllocs) == m.AmountUgnot.
func ResolveDispute(cur realm, vaultID, milestoneID string, refundFunderBps int64, rulingNote string) {
	v := mustGetVault(vaultID)
	m := mustGetMilestone(v, milestoneID)
	caller := cur.Previous().Address()

	if v.Arbiter == "" || caller != v.Arbiter {
		panic("only vault arbiter can resolve disputes")
	}
	if m.Status != StatusDisputed {
		panic("milestone is not disputed")
	}

	rulingNote = strings.TrimSpace(rulingNote)
	if rulingNote == "" || len(rulingNote) > maxNoteLen {
		panic("ruling note must be between 1 and 400 characters")
	}

	funderRefund, allocs, err := splits.ComputeDisputeSplit(m.AmountUgnot, refundFunderBps, m.Recipients)
	if err != nil {
		panic(err.Error())
	}

	var contributorSum int64
	for _, a := range allocs {
		contributorSum = mustAdd64(contributorSum, a.Amount)
	}
	if mustAdd64(funderRefund, contributorSum) != m.AmountUgnot {
		panic("internal error: dispute split conservation violated")
	}

	height := runtime.ChainHeight()
	m.Status = StatusResolved
	m.RefundFunderBps = refundFunderBps
	m.FunderRefunded = funderRefund
	m.Payouts = allocs
	m.RulingNote = rulingNote
	m.UpdatedHeight = height

	v.ReservedUgnot -= m.AmountUgnot
	v.AvailableUgnot = mustAdd64(v.AvailableUgnot, funderRefund)
	v.DistributedUgnot = mustAdd64(v.DistributedUgnot, contributorSum)
	v.CompletedCount++

	totalMilestoneReserved -= m.AmountUgnot
	totalVaultAvailable = mustAdd64(totalVaultAvailable, funderRefund)
	totalDistributedUgnot = mustAdd64(totalDistributedUgnot, contributorSum)
	totalCompletedCount++
	totalDisputesResolved++

	for _, a := range allocs {
		if a.Amount > 0 {
			creditClaimable(a.Address, a.Amount)
			prof := getOrCreateRep(a.Address, height)
			prof.MilestonesCompleted++
			prof.TotalEarnedUgnot = mustAdd64(prof.TotalEarnedUgnot, a.Amount)
			prof.addRole(a.Role)
		}
	}

	arbProf := getOrCreateRep(caller, height)
	arbProf.DisputesRuled++
	arbProf.addRole("arbiter")

	chain.Emit(
		"DisputeResolved",
		"vault_id", v.ID,
		"milestone_id", m.ID,
		"refund_funder_bps", strconv.FormatInt(refundFunderBps, 10),
		"funder_refund_ugnot", strconv.FormatInt(funderRefund, 10),
		"contributors_ugnot", strconv.FormatInt(contributorSum, 10),
	)
}

// RefundAvailable withdraws unallocated (non-reserved) ugnot from a vault back
// to the funder using an ephemeral BankerTypeRealmSend instance.
func RefundAvailable(cur realm, vaultID string, amountUgnot int64) int64 {
	v := mustGetVault(vaultID)
	caller := cur.Previous().Address()

	if caller != v.Funder {
		panic("only vault funder can refund available balance")
	}
	if amountUgnot <= 0 {
		panic("refund amount must be positive")
	}
	if v.AvailableUgnot < amountUgnot {
		panic("refund exceeds available vault balance")
	}

	// Checks-Effects-Interactions: deduct liabilities before moving coins.
	v.AvailableUgnot -= amountUgnot
	v.RefundedUgnot = mustAdd64(v.RefundedUgnot, amountUgnot)
	totalVaultAvailable -= amountUgnot
	totalRefundedUgnot = mustAdd64(totalRefundedUgnot, amountUgnot)
	totalClaimedUgnot = mustAdd64(totalClaimedUgnot, amountUgnot)

	b := banker.NewBanker(banker.BankerTypeRealmSend, cur)
	b.SendCoins(cur.Address(), caller, chain.Coins{chain.NewCoin(NativeDenom, amountUgnot)})

	chain.Emit(
		"VaultRefunded",
		"vault_id", v.ID,
		"funder", caller.String(),
		"amount_ugnot", strconv.FormatInt(amountUgnot, 10),
		"remaining_available_ugnot", strconv.FormatInt(v.AvailableUgnot, 10),
	)
	return v.AvailableUgnot
}

// Claim transfers the caller's entire accrued ugnot payout balance using an
// ephemeral BankerTypeRealmSend instance (pull-over-push pattern).
func Claim(cur realm) int64 {
	caller := cur.Previous().Address()
	key := caller.String()
	amt := GetClaimable(caller)
	if amt <= 0 {
		panic("no claimable balance for caller")
	}

	// Zero balance before transferring coins (Checks-Effects-Interactions).
	claimableTree.Remove(key)
	totalClaimableUgnot -= amt
	totalClaimedUgnot = mustAdd64(totalClaimedUgnot, amt)

	height := runtime.ChainHeight()
	prof := getOrCreateRep(caller, height)
	prof.TotalClaimedUgnot = mustAdd64(prof.TotalClaimedUgnot, amt)

	b := banker.NewBanker(banker.BankerTypeRealmSend, cur)
	b.SendCoins(cur.Address(), caller, chain.Coins{chain.NewCoin(NativeDenom, amt)})

	chain.Emit(
		"BalanceClaimed",
		"recipient", key,
		"amount_ugnot", strconv.FormatInt(amt, 10),
	)
	return amt
}

// --- Read-only getters & invariant verification ---

// GetClaimable returns the pending ugnot payout balance for addr.
func GetClaimable(addr address) int64 {
	raw := claimableTree.Get(addr.String())
	if raw == nil {
		return 0
	}
	return raw.(int64)
}

// GetVaultCount returns the total number of vaults created.
func GetVaultCount() int {
	return vaultsByID.Size()
}

// GetReputation returns a snapshot copy of an address's on-chain reputation
// metrics: vaultsCreated, milestonesCompleted, disputesRuled, funded, earned, claimed.
func GetReputation(addr address) (int, int, int, int64, int64, int64) {
	raw := repTree.Get(addr.String())
	if raw == nil {
		return 0, 0, 0, 0, 0, 0
	}
	p := raw.(*ReputationProfile)
	return p.VaultsCreated, p.MilestonesCompleted, p.DisputesRuled, p.TotalFundedUgnot, p.TotalEarnedUgnot, p.TotalClaimedUgnot
}

// TotalTrackedLiabilities returns the sum of all unallocated vault balances,
// active reserved milestones, and unclaimed recipient payouts.
func TotalTrackedLiabilities() int64 {
	return mustAdd64(mustAdd64(totalVaultAvailable, totalMilestoneReserved), totalClaimableUgnot)
}

// VerifyAccountingInvariant checks both internal double-entry conservation
// (sum of all vault/milestone/claimable records == global counters == deposited - claimed)
// and returns (balanced, trackedLiabilities, recomputedLiabilities).
func VerifyAccountingInvariant() (bool, int64, int64) {
	var sumAvail, sumReserved, sumClaimable int64

	vaultsByID.Iterate("", "", func(_ string, val any) bool {
		v := val.(*Vault)
		sumAvail += v.AvailableUgnot
		var vReserved int64
		v.Milestones.Iterate("", "", func(_ string, mv any) bool {
			m := mv.(*Milestone)
			if m.Status == StatusOpen || m.Status == StatusSubmitted || m.Status == StatusDisputed {
				vReserved += m.AmountUgnot
			}
			return false
		})
		if vReserved != v.ReservedUgnot {
			sumReserved = -1
			return true
		}
		sumReserved += vReserved
		return false
	})

	if sumReserved < 0 {
		return false, TotalTrackedLiabilities(), -1
	}

	claimableTree.Iterate("", "", func(_ string, val any) bool {
		sumClaimable += val.(int64)
		return false
	})

	recomputed := sumAvail + sumReserved + sumClaimable
	tracked := TotalTrackedLiabilities()
	ok := sumAvail == totalVaultAvailable &&
		sumReserved == totalMilestoneReserved &&
		sumClaimable == totalClaimableUgnot &&
		recomputed == tracked &&
		tracked+totalClaimedUgnot == totalDepositedUgnot

	return ok, tracked, recomputed
}

// --- Internal helpers ---

func readOptionalUgnotDeposit(realmAddr address, isUserCall bool) int64 {
	if !isUserCall {
		// Code realms / maketx run cannot send native coins via unsafe.OriginSend;
		// allow unfunded vault creation only when no coins are sent.
		return 0
	}
	sent := unsafe.OriginSend()
	if len(sent) == 0 {
		return 0
	}
	return extractAndVerifyUgnot(realmAddr, sent)
}

func readRequiredUgnotDeposit(realmAddr address, isUserCall bool) int64 {
	if !isUserCall {
		panic("only direct user-call (maketx call) accepted for native coin deposits")
	}
	sent := unsafe.OriginSend()
	if len(sent) == 0 {
		panic("must send positive ugnot amount")
	}
	amt := extractAndVerifyUgnot(realmAddr, sent)
	if amt <= 0 {
		panic("must send positive ugnot amount")
	}
	return amt
}

func extractAndVerifyUgnot(realmAddr address, sent chain.Coins) int64 {
	var ugnot int64
	for _, c := range sent {
		if c.Denom != NativeDenom {
			panic("only ugnot denomination is supported, got: " + c.Denom)
		}
		if c.Amount <= 0 {
			panic("sent coin amount must be positive")
		}
		ugnot = mustAdd64(ugnot, c.Amount)
	}
	// Verify the realm's live on-chain balance actually covers all existing
	// tracked liabilities plus this deposit.
	rb := banker.NewReadonlyBanker()
	liveBalance := rb.GetCoin(realmAddr, NativeDenom)
	required := mustAdd64(TotalTrackedLiabilities(), ugnot)
	if liveBalance < required {
		panic("realm ugnot balance below required solvency threshold")
	}
	return ugnot
}

func creditClaimable(addr address, amount int64) {
	key := addr.String()
	prev := GetClaimable(addr)
	claimableTree.Set(key, mustAdd64(prev, amount))
	totalClaimableUgnot = mustAdd64(totalClaimableUgnot, amount)
}

func getOrCreateRep(addr address, height int64) *ReputationProfile {
	key := addr.String()
	if raw := repTree.Get(key); raw != nil {
		p := raw.(*ReputationProfile)
		p.LastActiveHeight = height
		return p
	}
	p := &ReputationProfile{
		Address:          addr,
		LastActiveHeight: height,
	}
	repTree.Set(key, p)
	return p
}

func mustGetVault(vaultID string) *Vault {
	raw := vaultsByID.Get(strings.TrimSpace(vaultID))
	if raw == nil {
		panic("vault not found: " + vaultID)
	}
	return raw.(*Vault)
}

func mustGetMilestone(v *Vault, milestoneID string) *Milestone {
	raw := v.Milestones.Get(strings.TrimSpace(milestoneID))
	if raw == nil {
		panic("milestone not found: " + milestoneID)
	}
	return raw.(*Milestone)
}

func mustAdd64(a, b int64) int64 {
	sum, ok := overflow.Add64(a, b)
	if !ok {
		panic("int64 addition overflow")
	}
	return sum
}

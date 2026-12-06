package clearinghouse

import (
	"chain"
	"chain/banker"
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/p/nt/urequire/v0"
)

const testRealmPath = "gno.land/r/hearthsplit/clearinghouse"

func assertInvariant(t *testing.T) {
	t.Helper()
	ok, tracked, recomputed := VerifyAccountingInvariant()
	uassert.True(t, ok, "accounting invariant violated")
	uassert.Equal(t, tracked, recomputed)
}

func setupRealmFunds(t *testing.T, amount int64) address {
	t.Helper()
	initState()
	pkgAddr := chain.PackageAddress(testRealmPath)
	rb := banker.NewReadonlyBanker()
	existing := rb.GetCoin(pkgAddr, NativeDenom)
	if existing < amount {
		testing.IssueCoins(pkgAddr, chain.Coins{chain.NewCoin(NativeDenom, amount-existing)})
	}
	return pkgAddr
}

func TestFullMilestoneLifecycleZeroDust(cur realm, t *testing.T) {
	// Prime total: 1,000,001 ugnot split 3334 / 3333 / 3333 bps -> 0 dust lost.
	pkgAddr := setupRealmFunds(t, 2000001)
	funder := testutils.TestAddress("funder")
	arbiter := testutils.TestAddress("arbiter")
	alice := testutils.TestAddress("alice")
	bob := testutils.TestAddress("bob")
	carol := testutils.TestAddress("carol")

	rb := banker.NewReadonlyBanker()
	aliceBefore := rb.GetCoin(alice, NativeDenom)
	bobBefore := rb.GetCoin(bob, NativeDenom)
	carolBefore := rb.GetCoin(carol, NativeDenom)
	funderBefore := rb.GetCoin(funder, NativeDenom)

	// 1. Create vault with initial 500,000 ugnot deposit
	testing.SetRealm(testing.NewUserRealm(funder))
	testing.SetOriginSend(chain.Coins{chain.NewCoin(NativeDenom, 500000)})
	vid := CreateVault(cross(cur), "Onyx Launch Sprint", "Milestone treasury for core team", arbiter)
	urequire.Equal(t, "1", vid)
	assertInvariant(t)

	// 2. Top up vault with 1,000,001 ugnot (total funded = 1,500,001)
	testing.SetOriginSend(chain.Coins{chain.NewCoin(NativeDenom, 1000001)})
	avail := FundVault(cross(cur), vid)
	uassert.Equal(t, int64(1500001), avail)
	assertInvariant(t)

	// 3. Add milestone with prime payout 1,000,001 ugnot across 3 contributors
	testing.SetOriginSend(nil)
	addrsCSV := alice.String() + "," + bob.String() + "," + carol.String()
	mid := AddMilestone(cross(cur), vid, "Ship v1 realm + tests", 1000001, addrsCSV, "3334,3333,3333", "lead,backend,frontend")
	urequire.Equal(t, "1", mid)
	assertInvariant(t)

	// 4. Contributor submits proof
	testing.SetRealm(testing.NewUserRealm(bob))
	SubmitMilestone(cross(cur), vid, mid, "https://github.com/example/hearthsplit/pull/1", "abc1234")
	assertInvariant(t)

	// 5. Funder approves milestone -> credits exact zero-dust splits
	testing.SetRealm(testing.NewUserRealm(funder))
	ApproveMilestone(cross(cur), vid, mid)
	assertInvariant(t)

	ca := GetClaimable(alice)
	cb := GetClaimable(bob)
	cc := GetClaimable(carol)
	uassert.Equal(t, int64(1000001), ca+cb+cc)
	uassert.Equal(t, int64(333401), ca)
	uassert.Equal(t, int64(333300), cb)
	uassert.Equal(t, int64(333300), cc)

	// 6. Each contributor pulls their own balance independently
	testing.SetRealm(testing.NewUserRealm(alice))
	paidA := Claim(cross(cur))
	uassert.Equal(t, ca, paidA)
	uassert.Equal(t, int64(0), GetClaimable(alice))
	uassert.Equal(t, aliceBefore+ca, rb.GetCoin(alice, NativeDenom))

	testing.SetRealm(testing.NewUserRealm(bob))
	paidB := Claim(cross(cur))
	uassert.Equal(t, cb, paidB)
	uassert.Equal(t, bobBefore+cb, rb.GetCoin(bob, NativeDenom))

	testing.SetRealm(testing.NewUserRealm(carol))
	paidC := Claim(cross(cur))
	uassert.Equal(t, cc, paidC)
	uassert.Equal(t, carolBefore+cc, rb.GetCoin(carol, NativeDenom))
	assertInvariant(t)

	// 7. Funder refunds remaining 500,000 ugnot unallocated balance
	testing.SetRealm(testing.NewUserRealm(funder))
	rem := RefundAvailable(cross(cur), vid, 500000)
	uassert.Equal(t, int64(0), rem)
	uassert.Equal(t, funderBefore+500000, rb.GetCoin(funder, NativeDenom))
	uassert.Equal(t, int64(0), TotalTrackedLiabilities())
	uassert.True(t, rb.GetCoin(pkgAddr, NativeDenom) >= 0)
	assertInvariant(t)

	// 8. Check reputation profiles
	vc, _, _, funded, _, _ := GetReputation(funder)
	uassert.Equal(t, 1, vc)
	uassert.Equal(t, int64(1500001), funded)

	_, mc, _, _, earnedA, claimedA := GetReputation(alice)
	uassert.Equal(t, 1, mc)
	uassert.Equal(t, ca, earnedA)
	uassert.Equal(t, ca, claimedA)
}

func TestDisputeResolutionAndConservation(cur realm, t *testing.T) {
	setupRealmFunds(t, 5000007)
	funder := testutils.TestAddress("dfunder")
	arbiter := testutils.TestAddress("darbiter")
	dev := testutils.TestAddress("ddev")
	rev := testutils.TestAddress("drev")

	testing.SetRealm(testing.NewUserRealm(funder))
	testing.SetOriginSend(chain.Coins{chain.NewCoin(NativeDenom, 5000007)})
	vid := CreateVault(cross(cur), "Audit Vault", "Security review", arbiter)

	testing.SetOriginSend(nil)
	mid := AddMilestone(cross(cur), vid, "Phase 1 Audit", 5000007, dev.String()+","+rev.String(), "7000,3000", "auditor,reviewer")

	testing.SetRealm(testing.NewUserRealm(dev))
	SubmitMilestone(cross(cur), vid, mid, "ipfs://bafybeigdyrzt", "deadbeef")

	// Funder opens dispute
	testing.SetRealm(testing.NewUserRealm(funder))
	OpenDispute(cross(cur), vid, mid, "Missing fuzz test section")
	assertInvariant(t)

	// Non-arbiter cannot resolve
	uassert.AbortsWithMessage(t, cur, "only vault arbiter can resolve disputes", func() {
		ResolveDispute(cross(cur), vid, mid, 5000, "self-ruling")
	})

	// Arbiter rules 40% (4000 bps) refund to funder, 60% split 70/30 to dev/rev
	testing.SetRealm(testing.NewUserRealm(arbiter))
	ResolveDispute(cross(cur), vid, mid, 4000, "Partial deliverable verified")
	assertInvariant(t)

	v := mustGetVault(vid)
	devClaim := GetClaimable(dev)
	revClaim := GetClaimable(rev)
	uassert.Equal(t, int64(5000007), v.AvailableUgnot+devClaim+revClaim)

	// Arbiter reputation incremented
	_, _, dr, _, _, _ := GetReputation(arbiter)
	uassert.Equal(t, 1, dr)
}

func TestCancelMilestoneAndSecurityGuards(cur realm, t *testing.T) {
	setupRealmFunds(t, 1000000)
	funder := testutils.TestAddress("sfunder")
	arbiter := testutils.TestAddress("sarbiter")
	alice := testutils.TestAddress("salice")
	attacker := testutils.TestAddress("sattacker")

	// Reject arbiter == funder
	testing.SetRealm(testing.NewUserRealm(funder))
	testing.SetOriginSend(nil)
	uassert.AbortsWithMessage(t, cur, "arbiter cannot be the same address as funder", func() {
		CreateVault(cross(cur), "Bad Vault", "", funder)
	})

	// Reject non-ugnot coin deposit
	testing.SetOriginSend(chain.Coins{chain.NewCoin("ufake", 100)})
	uassert.AbortsWithMessage(t, cur, "only ugnot denomination is supported, got: ufake", func() {
		CreateVault(cross(cur), "Bad Coin Vault", "", arbiter)
	})

	// Create valid vault funded with 1,000,000 ugnot
	testing.SetOriginSend(chain.Coins{chain.NewCoin(NativeDenom, 1000000)})
	vid := CreateVault(cross(cur), "Guarded Vault", "Strict checks", arbiter)

	// Reject phantom deposit from non-EOA code realm
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/attacker/proxy"))
	testing.SetOriginSend(chain.Coins{chain.NewCoin(NativeDenom, 500000)})
	uassert.AbortsWithMessage(t, cur, "only direct user-call (maketx call) accepted for native coin deposits", func() {
		FundVault(cross(cur), vid)
	})

	// Reject arbiter listed as milestone beneficiary
	testing.SetRealm(testing.NewUserRealm(funder))
	testing.SetOriginSend(nil)
	uassert.AbortsWithMessage(t, cur, "vault arbiter cannot be a milestone recipient", func() {
		AddMilestone(cross(cur), vid, "Conflict", 100000, arbiter.String(), "10000", "arb")
	})

	// Add open milestone & test attacker rejections
	mid := AddMilestone(cross(cur), vid, "Docs", 400000, alice.String(), "10000", "writer")

	testing.SetRealm(testing.NewUserRealm(attacker))
	uassert.AbortsWithMessage(t, cur, "only a listed milestone contributor can submit work", func() {
		SubmitMilestone(cross(cur), vid, mid, "https://evil.example", "0000")
	})
	uassert.AbortsWithMessage(t, cur, "only vault funder can cancel milestones", func() {
		CancelMilestone(cross(cur), vid, mid)
	})
	uassert.AbortsWithMessage(t, cur, "no claimable balance for caller", func() {
		Claim(cross(cur))
	})

	// Funder cancels open milestone -> restores full 1,000,000 available
	testing.SetRealm(testing.NewUserRealm(funder))
	CancelMilestone(cross(cur), vid, mid)
	uassert.Equal(t, int64(1000000), mustGetVault(vid).AvailableUgnot)
	assertInvariant(t)
}

func TestRenderRoutesAndEscaping(cur realm, t *testing.T) {
	setupRealmFunds(t, 2500000)
	funder := testutils.TestAddress("rfunder")
	alice := testutils.TestAddress("ralice")

	testing.SetRealm(testing.NewUserRealm(funder))
	testing.SetOriginSend(chain.Coins{chain.NewCoin(NativeDenom, 2500000)})
	vid := CreateVault(cross(cur), "Pipe | Safe `Title`", "Line1\nLine2", "")
	testing.SetOriginSend(nil)
	AddMilestone(cross(cur), vid, "Design UI", 1000000, alice.String(), "10000", "designer")

	home := Render("")
	uassert.True(t, strings.Contains(home, "# HearthSplit Clearinghouse"))
	uassert.True(t, strings.Contains(home, `Pipe \| Safe 'Title'`))
	uassert.True(t, strings.Contains(home, "VERIFIED (0 dust drift)"))

	vaultPage := Render("vault/" + vid)
	uassert.True(t, strings.Contains(vaultPage, "# Vault #1"))
	uassert.True(t, strings.Contains(vaultPage, "Design UI"))
	uassert.True(t, strings.Contains(vaultPage, "100.00%"))

	ledgerPage := Render("ledger/" + funder.String())
	uassert.True(t, strings.Contains(ledgerPage, "# Ledger Profile"))
	uassert.True(t, strings.Contains(ledgerPage, "2.500000 GNOT"))

	statsJSON := Render("stats")
	uassert.True(t, strings.Contains(statsJSON, `"vault_count":1`))
	uassert.True(t, strings.Contains(statsJSON, `"invariant_ok":true`))

	notFound := Render("unknown/route")
	uassert.True(t, strings.Contains(notFound, "Route Not Found"))
}

func TestMultiMilestoneCumulativeClaimAndEdgeGuards(cur realm, t *testing.T) {
	setupRealmFunds(t, 3000000)
	funder := testutils.TestAddress("mfunder")
	alice := testutils.TestAddress("malice")
	bob := testutils.TestAddress("mbob")

	// Vault without arbiter disables disputes cleanly
	testing.SetRealm(testing.NewUserRealm(funder))
	testing.SetOriginSend(chain.Coins{chain.NewCoin(NativeDenom, 1200000)})
	vid := CreateVault(cross(cur), "No-Arbiter Vault", "Direct trust milestone flow", "")

	testing.SetOriginSend(nil)
	m1 := AddMilestone(cross(cur), vid, "Part 1", 500000, alice.String()+","+bob.String(), "6000,4000", "lead,helper")
	m2 := AddMilestone(cross(cur), vid, "Part 2", 500000, alice.String()+","+bob.String(), "4000,6000", "lead,helper")

	// Cannot dispute when no arbiter configured
	uassert.AbortsWithMessage(t, cur, "vault has no arbiter configured for disputes", func() {
		OpenDispute(cross(cur), vid, m1, "need judge")
	})

	// Cannot approve before submission
	uassert.AbortsWithMessage(t, cur, "milestone must be submitted before approval", func() {
		ApproveMilestone(cross(cur), vid, m1)
	})

	// Cannot refund reserved funds (only 200,000 available out of 1,200,000)
	uassert.AbortsWithMessage(t, cur, "refund exceeds available vault balance", func() {
		RefundAvailable(cross(cur), vid, 200001)
	})

	// Submit and approve both milestones -> alice accrues 300k + 200k = 500k
	testing.SetRealm(testing.NewUserRealm(alice))
	SubmitMilestone(cross(cur), vid, m1, "https://example.org/pr/1", "c1")
	SubmitMilestone(cross(cur), vid, m2, "https://example.org/pr/2", "c2")

	testing.SetRealm(testing.NewUserRealm(funder))
	ApproveMilestone(cross(cur), vid, m1)
	ApproveMilestone(cross(cur), vid, m2)
	assertInvariant(t)

	uassert.Equal(t, int64(500000), GetClaimable(alice))
	uassert.Equal(t, int64(500000), GetClaimable(bob))

	// Single aggregated Claim drains both milestones and blocks double-claim
	testing.SetRealm(testing.NewUserRealm(alice))
	uassert.Equal(t, int64(500000), Claim(cross(cur)))
	uassert.AbortsWithMessage(t, cur, "no claimable balance for caller", func() {
		Claim(cross(cur))
	})
	assertInvariant(t)

	// Cannot approve twice
	testing.SetRealm(testing.NewUserRealm(funder))
	uassert.AbortsWithMessage(t, cur, "milestone must be submitted before approval", func() {
		ApproveMilestone(cross(cur), vid, m1)
	})
}

func TestSolvencyGuardRejectsUnbackedDeposit(cur realm, t *testing.T) {
	pkgAddr := setupRealmFunds(t, 100)
	funder := testutils.TestAddress("solvfunder")
	rb := banker.NewReadonlyBanker()
	live := rb.GetCoin(pkgAddr, NativeDenom)

	testing.SetRealm(testing.NewUserRealm(funder))
	testing.SetOriginSend(chain.Coins{chain.NewCoin(NativeDenom, live+1)})
	uassert.AbortsWithMessage(t, cur, "realm ugnot balance below required solvency threshold", func() {
		CreateVault(cross(cur), "Unbacked", "", "")
	})
	assertInvariant(t)
}

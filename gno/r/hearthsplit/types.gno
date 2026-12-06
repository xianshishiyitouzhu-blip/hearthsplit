// Package clearinghouse implements HearthSplit — a composable milestone escrow,
// exact basis-point split-payout clearinghouse, arbiter dispute resolver, and
// on-chain contributor reputation ledger for Gno.land (Gno v1.8.1 / onyx-1).
//
// Security highlights:
//   - EOA-only native coin deposits: enforces cur.Previous().IsUserCall() before
//     reading unsafe.OriginSend() to prevent phantom-envelope spoofing via
//     intermediate code realms or ephemeral maketx run calls.
//   - Ephemeral banker discipline: banker.NewBanker(banker.BankerTypeRealmSend, cur)
//     is never persisted in realm state.
//   - Pull-over-push payouts: approved milestones and dispute settlements credit
//     per-recipient claimable balances; recipients withdraw independently via Claim.
//   - Strict zero-dust conservation: powered by pure package gno.land/p/hearthsplit/splits
//     using overflow-safe Hamilton largest-remainder rounding.
package clearinghouse

import (
	"gno.land/p/hearthsplit/splits"
	"gno.land/p/nt/avl/v0"
)

// NativeDenom is the sole native coin denomination accepted by HearthSplit vaults.
const NativeDenom = "ugnot"

const (
	maxTitleLen   = 120
	maxSummaryLen = 600
	maxProofLen   = 256
	maxNoteLen    = 400
)

// MilestoneStatus captures the lifecycle state of an escrowed milestone.
type MilestoneStatus string

const (
	StatusOpen      MilestoneStatus = "open"
	StatusSubmitted MilestoneStatus = "submitted"
	StatusApproved  MilestoneStatus = "approved"
	StatusDisputed  MilestoneStatus = "disputed"
	StatusResolved  MilestoneStatus = "resolved"
	StatusCancelled MilestoneStatus = "cancelled"
)

// Vault represents a funded milestone escrow treasury created by a funder with
// an optional independent arbiter for dispute resolution.
type Vault struct {
	ID                string
	SeqKey            string
	Title             string
	Summary           string
	Funder            address
	Arbiter           address
	CreatedHeight     int64
	TotalFundedUgnot  int64
	AvailableUgnot    int64
	ReservedUgnot     int64
	DistributedUgnot  int64
	RefundedUgnot     int64
	MilestoneCount    int
	CompletedCount    int
	MilestoneOrder    []string
	Milestones        *avl.Tree // milestoneID -> *Milestone
}

// Milestone represents one budgeted deliverable with a multi-recipient split roster.
type Milestone struct {
	ID              string
	VaultID         string
	Title           string
	AmountUgnot     int64
	Recipients      []splits.Recipient
	Payouts         []splits.Allocation
	Status          MilestoneStatus
	CreatedHeight   int64
	UpdatedHeight   int64
	SubmittedBy     address
	ProofURI        string
	CommitRef       string
	DisputeBy       address
	DisputeReason   string
	RulingNote      string
	RefundFunderBps int64
	FunderRefunded  int64
}

// ReputationProfile tracks verifiable on-chain activity for any address across
// all HearthSplit vaults.
type ReputationProfile struct {
	Address             address
	VaultsCreated       int
	MilestonesCompleted int
	DisputesRuled       int
	TotalFundedUgnot    int64
	TotalEarnedUgnot    int64
	TotalClaimedUgnot   int64
	LastActiveHeight    int64
	Roles               []string
}

func (m *Milestone) isContributor(addr address) bool {
	for _, r := range m.Recipients {
		if r.Address == addr {
			return true
		}
	}
	return false
}

func (p *ReputationProfile) addRole(role string) {
	if role == "" {
		return
	}
	for _, existing := range p.Roles {
		if existing == role {
			return
		}
	}
	if len(p.Roles) < 16 {
		p.Roles = append(p.Roles, role)
	}
}

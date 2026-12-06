package clearinghouse

import (
	"chain/runtime"
	"strconv"
	"strings"

	"gno.land/p/hearthsplit/splits"
	"gno.land/p/nt/mux/v0"
	"gno.land/p/nt/ufmt/v0"
)

var router *mux.Router

func initRouter() {
	router = mux.NewRouter()
	router.HandleFunc("", renderHome)
	router.HandleFunc("vault/{id}", renderVault)
	router.HandleFunc("ledger/{addr}", renderLedger)
	router.HandleFunc("stats", renderStats)
	router.NotFoundHandler = renderNotFound
}

// Render serves a multi-page gnoweb Markdown interface for HearthSplit:
//   - ""              -> clearinghouse overview & vault directory
//   - "vault/{id}"    -> milestone board, split breakdown & action links
//   - "ledger/{addr}" -> contributor reputation profile & claimable balance
//   - "stats"         -> machine-readable JSON telemetry
func Render(path string) string {
	cleaned := strings.TrimPrefix(strings.TrimSpace(path), "/")
	return router.Render(cleaned)
}

func renderHome(res *mux.ResponseWriter, _ *mux.Request) {
	ok, tracked, _ := VerifyAccountingInvariant()
	solvencyBadge := "VERIFIED (0 dust drift)"
	if !ok {
		solvencyBadge = "ALERT (mismatch)"
	}

	var sb strings.Builder
	sb.WriteString("# HearthSplit Clearinghouse\n\n")
	sb.WriteString("> Composable milestone escrow, zero-dust basis-point split payouts, arbiter dispute resolution, and verifiable reputation ledger on **Gno.land**.\n\n")

	sb.WriteString("## Protocol Telemetry\n\n")
	sb.WriteString("| Metric | Value |\n")
	sb.WriteString("|---|---|\n")
	sb.WriteString(ufmt.Sprintf("| Chain | `%s` (height `%d`) |\n", runtime.ChainID(), runtime.ChainHeight()))
	sb.WriteString(ufmt.Sprintf("| Vaults Created | **%d** |\n", vaultsByID.Size()))
	sb.WriteString(ufmt.Sprintf("| Milestones Completed | **%d / %d** %s |\n", totalCompletedCount, totalMilestonesCount, splits.ProgressBar(totalCompletedCount, totalMilestonesCount, 10)))
	sb.WriteString(ufmt.Sprintf("| Total Deposited | `%s` |\n", splits.FormatUGNOT(totalDepositedUgnot)))
	sb.WriteString(ufmt.Sprintf("| Active Escrow Liabilities | `%s` (avail `%s` + reserved `%s` + claimable `%s`) |\n",
		splits.FormatUGNOT(tracked),
		splits.FormatUGNOT(totalVaultAvailable),
		splits.FormatUGNOT(totalMilestoneReserved),
		splits.FormatUGNOT(totalClaimableUgnot),
	))
	sb.WriteString(ufmt.Sprintf("| Total Distributed to Contributors | `%s` |\n", splits.FormatUGNOT(totalDistributedUgnot)))
	sb.WriteString(ufmt.Sprintf("| Total Claimed / Refunded | `%s` |\n", splits.FormatUGNOT(totalClaimedUgnot)))
	sb.WriteString(ufmt.Sprintf("| Accounting Invariant | **%s** |\n\n", solvencyBadge))

	sb.WriteString("## Active & Completed Vaults\n\n")
	if vaultsBySeq.Size() == 0 {
		sb.WriteString("_No vaults created yet. Create the first escrow vault with `CreateVault` via gnoweb or `gnokey maketx call`._\n\n")
	} else {
		sb.WriteString("| # | Vault | Funder | Progress | Available | Reserved | Distributed |\n")
		sb.WriteString("|---|---|---|---|---|---|---|\n")
		vaultsBySeq.ReverseIterate("", "", func(_ string, val any) bool {
			v := val.(*Vault)
			sb.WriteString(ufmt.Sprintf(
				"| [%s](:vault/%s) | **%s** | [`%s`](:ledger/%s) | %s (%d/%d) | `%s` | `%s` | `%s` |\n",
				v.ID, v.ID,
				escapeMD(v.Title),
				shortAddr(v.Funder), v.Funder.String(),
				splits.ProgressBar(v.CompletedCount, v.MilestoneCount, 8),
				v.CompletedCount, v.MilestoneCount,
				splits.FormatUGNOT(v.AvailableUgnot),
				splits.FormatUGNOT(v.ReservedUgnot),
				splits.FormatUGNOT(v.DistributedUgnot),
			))
			return false
		})
		sb.WriteString("\n")
	}

	sb.WriteString("## Quick Links\n\n")
	sb.WriteString("- [Create a Vault](?help&__func=CreateVault)\n")
	sb.WriteString("- [Claim Accrued Payouts](?help&__func=Claim)\n")
	sb.WriteString("- [JSON Telemetry (`:stats`)](:stats)\n")

	res.Write(sb.String())
}

func renderVault(res *mux.ResponseWriter, req *mux.Request) {
	id := req.GetVar("id")
	raw := vaultsByID.Get(id)
	if raw == nil {
		res.Write(ufmt.Sprintf("# Vault #%s Not Found\n\n[← Back to Clearinghouse](:)\n", escapeMD(id)))
		return
	}
	v := raw.(*Vault)

	var sb strings.Builder
	sb.WriteString(ufmt.Sprintf("# Vault #%s — %s\n\n", v.ID, escapeMD(v.Title)))
	sb.WriteString("[← All Vaults](:) · [JSON Stats](:stats)\n\n")

	if v.Summary != "" {
		sb.WriteString(ufmt.Sprintf("> %s\n\n", escapeMD(v.Summary)))
	}

	arbiterDisplay := "_None (no arbitration)_"
	if v.Arbiter != "" {
		arbiterDisplay = ufmt.Sprintf("[`%s`](:ledger/%s)", v.Arbiter.String(), v.Arbiter.String())
	}

	sb.WriteString("| Field | Value |\n")
	sb.WriteString("|---|---|\n")
	sb.WriteString(ufmt.Sprintf("| Funder | [`%s`](:ledger/%s) |\n", v.Funder.String(), v.Funder.String()))
	sb.WriteString(ufmt.Sprintf("| Arbiter | %s |\n", arbiterDisplay))
	sb.WriteString(ufmt.Sprintf("| Created Block | `%d` |\n", v.CreatedHeight))
	sb.WriteString(ufmt.Sprintf("| Completion | %s (**%d / %d**) |\n", splits.ProgressBar(v.CompletedCount, v.MilestoneCount, 12), v.CompletedCount, v.MilestoneCount))
	sb.WriteString(ufmt.Sprintf("| Total Funded | `%s` |\n", splits.FormatUGNOT(v.TotalFundedUgnot)))
	sb.WriteString(ufmt.Sprintf("| Available (Unallocated) | `%s` |\n", splits.FormatUGNOT(v.AvailableUgnot)))
	sb.WriteString(ufmt.Sprintf("| Reserved (In Escrow) | `%s` |\n", splits.FormatUGNOT(v.ReservedUgnot)))
	sb.WriteString(ufmt.Sprintf("| Distributed | `%s` |\n", splits.FormatUGNOT(v.DistributedUgnot)))
	sb.WriteString(ufmt.Sprintf("| Refunded | `%s` |\n\n", splits.FormatUGNOT(v.RefundedUgnot)))

	sb.WriteString("## Vault Actions\n\n")
	sb.WriteString(ufmt.Sprintf("- [Fund Vault](?help&__func=FundVault&vaultID=%s)\n", v.ID))
	sb.WriteString(ufmt.Sprintf("- [Add Milestone](?help&__func=AddMilestone&vaultID=%s)\n", v.ID))
	sb.WriteString(ufmt.Sprintf("- [Refund Available Balance](?help&__func=RefundAvailable&vaultID=%s)\n\n", v.ID))

	sb.WriteString("## Milestones\n\n")
	if len(v.MilestoneOrder) == 0 {
		sb.WriteString("_No milestones configured yet._\n")
		res.Write(sb.String())
		return
	}

	for _, mid := range v.MilestoneOrder {
		mRaw := v.Milestones.Get(mid)
		if mRaw == nil {
			continue
		}
		m := mRaw.(*Milestone)
		sb.WriteString(ufmt.Sprintf("### #%s — %s (`%s` · `%s`)\n\n", m.ID, escapeMD(m.Title), string(m.Status), splits.FormatUGNOT(m.AmountUgnot)))

		if m.ProofURI != "" {
			sb.WriteString(ufmt.Sprintf("- **Proof:** `%s` (submitted by [`%s`](:ledger/%s)", escapeMD(m.ProofURI), shortAddr(m.SubmittedBy), m.SubmittedBy.String()))
			if m.CommitRef != "" {
				sb.WriteString(ufmt.Sprintf(", commit `%s`", escapeMD(m.CommitRef)))
			}
			sb.WriteString(")\n")
		}
		if m.DisputeReason != "" {
			sb.WriteString(ufmt.Sprintf("- **Dispute Reason:** %s (opened by `%s`)\n", escapeMD(m.DisputeReason), shortAddr(m.DisputeBy)))
		}
		if m.Status == StatusResolved {
			sb.WriteString(ufmt.Sprintf("- **Arbiter Ruling:** %s — Funder refunded `%s` (`%s`)\n",
				escapeMD(m.RulingNote),
				splits.FormatUGNOT(m.FunderRefunded),
				splits.FormatBps(m.RefundFunderBps),
			))
		}

		sb.WriteString("\n| Recipient | Role | Share | Exact Payout |\n")
		sb.WriteString("|---|---|---|---|\n")
		preview := m.Payouts
		if len(preview) == 0 {
			preview, _ = splits.ComputeSplits(m.AmountUgnot, m.Recipients)
		}
		for _, a := range preview {
			sb.WriteString(ufmt.Sprintf("| [`%s`](:ledger/%s) | %s | `%s` (`%d bps`) | `%s` |\n",
				shortAddr(a.Address), a.Address.String(),
				escapeMD(a.Role),
				splits.FormatBps(a.Bps), a.Bps,
				splits.FormatUGNOT(a.Amount),
			))
		}
		sb.WriteString("\n")
	}

	res.Write(sb.String())
}

func renderLedger(res *mux.ResponseWriter, req *mux.Request) {
	rawAddr := strings.TrimSpace(req.GetVar("addr"))
	addr := address(rawAddr)
	if !addr.IsValid() {
		res.Write(ufmt.Sprintf("# Invalid Address\n\n`%s` is not a valid Gno Bech32 address.\n\n[← Back to Clearinghouse](:)\n", escapeMD(rawAddr)))
		return
	}

	claimable := GetClaimable(addr)
	vc, mc, dr, funded, earned, claimed := GetReputation(addr)

	var rolesStr string
	if raw := repTree.Get(addr.String()); raw != nil {
		p := raw.(*ReputationProfile)
		if len(p.Roles) > 0 {
			escaped := make([]string, len(p.Roles))
			for i, r := range p.Roles {
				escaped[i] = escapeMD(r)
			}
			rolesStr = strings.Join(escaped, ", ")
		}
	}
	if rolesStr == "" {
		rolesStr = "_none yet_"
	}

	var sb strings.Builder
	sb.WriteString(ufmt.Sprintf("# Ledger Profile — `%s`\n\n", addr.String()))
	sb.WriteString("[← Back to Clearinghouse](:)\n\n")
	sb.WriteString("| Metric | Value |\n")
	sb.WriteString("|---|---|\n")
	sb.WriteString(ufmt.Sprintf("| Pending Claimable Balance | **`%s`** (`%d ugnot`) |\n", splits.FormatUGNOT(claimable), claimable))
	sb.WriteString(ufmt.Sprintf("| Vaults Created | **%d** |\n", vc))
	sb.WriteString(ufmt.Sprintf("| Milestones Completed | **%d** |\n", mc))
	sb.WriteString(ufmt.Sprintf("| Disputes Ruled (Arbiter) | **%d** |\n", dr))
	sb.WriteString(ufmt.Sprintf("| Total Funded | `%s` |\n", splits.FormatUGNOT(funded)))
	sb.WriteString(ufmt.Sprintf("| Total Earned | `%s` |\n", splits.FormatUGNOT(earned)))
	sb.WriteString(ufmt.Sprintf("| Total Claimed | `%s` |\n", splits.FormatUGNOT(claimed)))
	sb.WriteString(ufmt.Sprintf("| Recorded Roles | %s |\n\n", rolesStr))

	if claimable > 0 {
		sb.WriteString("- **[Claim Available Payouts (`Claim`)](?help&__func=Claim)**\n")
	}

	res.Write(sb.String())
}

func renderStats(res *mux.ResponseWriter, _ *mux.Request) {
	ok, tracked, recomputed := VerifyAccountingInvariant()
	okStr := "false"
	if ok {
		okStr = "true"
	}
	out := "{" +
		`"chain_id":"` + escapeJSON(runtime.ChainID()) + `",` +
		`"height":` + strconv.FormatInt(runtime.ChainHeight(), 10) + `,` +
		`"vault_count":` + strconv.Itoa(vaultsByID.Size()) + `,` +
		`"milestone_count":` + strconv.Itoa(totalMilestonesCount) + `,` +
		`"completed_milestones":` + strconv.Itoa(totalCompletedCount) + `,` +
		`"disputes_resolved":` + strconv.Itoa(totalDisputesResolved) + `,` +
		`"total_deposited_ugnot":` + strconv.FormatInt(totalDepositedUgnot, 10) + `,` +
		`"vault_available_ugnot":` + strconv.FormatInt(totalVaultAvailable, 10) + `,` +
		`"milestone_reserved_ugnot":` + strconv.FormatInt(totalMilestoneReserved, 10) + `,` +
		`"claimable_ugnot":` + strconv.FormatInt(totalClaimableUgnot, 10) + `,` +
		`"total_distributed_ugnot":` + strconv.FormatInt(totalDistributedUgnot, 10) + `,` +
		`"total_refunded_ugnot":` + strconv.FormatInt(totalRefundedUgnot, 10) + `,` +
		`"total_claimed_ugnot":` + strconv.FormatInt(totalClaimedUgnot, 10) + `,` +
		`"tracked_liabilities_ugnot":` + strconv.FormatInt(tracked, 10) + `,` +
		`"recomputed_liabilities_ugnot":` + strconv.FormatInt(recomputed, 10) + `,` +
		`"invariant_ok":` + okStr +
		"}"
	res.Write(out)
}

func renderNotFound(res *mux.ResponseWriter, req *mux.Request) {
	res.Write(ufmt.Sprintf("# Route Not Found\n\nUnknown path: `%s`\n\n[← Back to Clearinghouse](:)\n", escapeMD(req.Path)))
}

func shortAddr(a address) string {
	s := a.String()
	if len(s) <= 14 {
		return s
	}
	return s[:8] + "..." + s[len(s)-4:]
}

func escapeMD(s string) string {
	r := strings.NewReplacer(
		"\r\n", " ",
		"\n", " ",
		"\r", " ",
		"|", "\\|",
		"`", "'",
	)
	return r.Replace(s)
}

func escapeJSON(s string) string {
	r := strings.NewReplacer(
		"\\", "\\\\",
		`"`, `\"`,
		"\n", "\\n",
		"\r", "\\r",
		"\t", "\\t",
	)
	return r.Replace(s)
}

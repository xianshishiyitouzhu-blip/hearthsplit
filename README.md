# HearthSplit

**Composable Milestone Escrow, Zero-Dust Split-Payout Clearinghouse & Verifiable Reputation Ledger for Gno.land (`onyx-1` / Gno `v1.8.1`).**

Built independently for the **Gnome Tavern Hackathon** on DoraHacks. *(Not affiliated with Gno.land or NewTendermint.)*

---

## Why HearthSplit?

Open-source squads, guild teams, DAO working groups, and hackathon builders regularly split milestone grants across multiple contributors. Existing ad-hoc transfers suffer from four problems:

1. **Rounding dust & overflow bugs** when splitting odd/prime micro-token totals (`ugnot`) across arbitrary basis-point weights.
2. **Push-payout griefing / partial failures** when looping multi-recipient transfers inside a single approval transaction.
3. **Stuck escrow disputes** when deliverables are partially completed without a neutral settlement mechanism.
4. **Unsafe deposit handling** on modern Gno (`v1.8.1`), where reading `unsafe.OriginSend()` without an EOA guard or retaining a `banker.Banker` across transactions introduces serious custody risks.

**HearthSplit** solves all four using idiomatic **Gno `v1.8.1`** (`gno = "0.9"`) primitives, pairing a reusable pure package (`p/splits`) with a stateful multi-route `gnoweb` clearinghouse realm (`r/hearthsplit`) and a live **Onyx Testnet** React + TypeScript companion workbench.

---

## Architecture

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    HearthSplit Web Workbench (web/)                     │
│  React 18 + Vite + TypeScript · Exact BigInt Parity Simulator           │
│  Live Tendermint RPC / ABCI Inspector (vm/qrender, vm/qfuncs, vm/qfile) │
│  gnokey CLI Studio & Adena Wallet (/vm.m_call) Builder                  │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ JSON-RPC / ABCI + gnokey / Adena
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│             Stateful Gno Realm — gno/r/hearthsplit/                     │
│   module = "gno.land/r/hearthsplit/clearinghouse" (gno = "0.9")         │
│                                                                         │
│  • Vault lifecycle: CreateVault · FundVault · RefundAvailable           │
│  • Milestones: AddMilestone · SubmitMilestone · ApproveMilestone        │
│  • Cancellation: CancelMilestone (unsubmitted milestones)               │
│  • Arbitration: OpenDispute · ResolveDispute (0..10000 bps split)       │
│  • Pull-over-Push Payouts: Claim (ephemeral BankerTypeRealmSend)        │
│  • Reputation Ledger: per-address funded / earned / claimed / roles     │
│  • Multi-route gnoweb UI (p/nt/mux/v0): "", "vault/{id}",               │
│    "ledger/{addr}", "stats" (JSON telemetry)                            │
│  • Structured events via chain.Emit(...)                                │
│  • On-chain VerifyAccountingInvariant() double-entry check              │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ imports (zero replace directives)
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│              Pure Gno Package — gno/p/splits/                           │
│     module = "gno.land/p/hearthsplit/splits" (gno = "0.9")              │
│                                                                         │
│  • ValidateRecipients (max 64, dedup, valid addr, sum == 10000 bps)     │
│  • ComputeSplits (overflow-safe Hamilton largest-remainder, 0 dust)     │
│  • ComputeDisputeSplit (exact funderRefund + contributor conservation)  │
│  • ParseRecipientsCSV (CLI/txlink-friendly comma-separated rosters)     │
│  • FormatUGNOT · FormatBps · ProgressBar (gnoweb Markdown helpers)      │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Security & Accounting Invariants (Gno `v1.8.1`)

- **EOA-Guarded Native Deposits (`unsafe.OriginSend`)**: Every deposit checks `cur.Previous().IsUserCall()` before reading `unsafe.OriginSend()`, blocking phantom-envelope spoofing from intermediate code realms or ephemeral `maketx run` frames.
- **Single-Denom Enforcement**: Only `ugnot` is accepted; any foreign denomination causes an immediate abort so users cannot accidentally trap unsupported coins.
- **Live Solvency Threshold Check**: Before crediting any deposit, the realm verifies `banker.NewReadonlyBanker().GetCoin(realmAddr, "ugnot") >= TotalTrackedLiabilities() + deposit`.
- **Zero Retained Bankers**: `banker.NewBanker(banker.BankerTypeRealmSend, cur)` is instantiated ephemerally only inside `Claim` and `RefundAvailable`, strictly following Gno `v1.8.1` capability-security guidelines.
- **Checks-Effects-Interactions & Pull-over-Push**: Approved milestone payouts and dispute rulings credit each recipient's `claimableTree` entry; recipients independently withdraw via `Claim(cur)`.
- **Overflow-Safe Zero-Dust Math**: `ComputeSplits` decomposes `total = q*10000 + remTotal` so `remTotal * bps <= 1e8` (safe up to `math.MaxInt64`), then distributes exact remainders via deterministic Hamilton rounding (`remainder desc → bps desc → index asc`).
- **Arbiter Conflict-of-Interest Protection**: `arbiter != funder` on vault creation, and the vault's arbiter cannot be listed as a milestone beneficiary.
- **Global Double-Entry Invariant**:
  $$\sum \text{vault.Available} + \sum \text{activeMilestone.Amount} + \sum \text{claimable} = \text{totalDeposited} - \text{totalClaimed}$$
  Exposed publicly via `VerifyAccountingInvariant()` and `:stats`.
- **Markdown Table Injection Escaping**: User-controlled titles, summaries, notes, and roles escape `|`, backticks, and newlines in `Render()`.

---

## Verified Onyx Testnet Standard Packages (`onyx-1`)

Every external dependency in `gno/` was verified live against `https://rpc.onyx.testnets.gno.land:443` (`onyx-1`, `v1.8.1-rc.1`):

- `gno.land/p/nt/avl/v0` (note `v1.8.1` single-value `Tree.Get(key) any`)
- `gno.land/p/nt/mux/v0`
- `gno.land/p/nt/seqid/v0`
- `gno.land/p/nt/ufmt/v0`
- `gno.land/p/nt/testutils/v0`, `gno.land/p/nt/uassert/v0`, `gno.land/p/nt/urequire/v0` (tests only)

---

## Repository Layout

```text
hearthsplit/
├── .github/workflows/ci.yml       # Official gno v1.8.1 lint/test + TS/Vite CI
├── gno/
│   ├── gnowork.toml               # Workspace uniting p/splits & r/hearthsplit
│   ├── p/splits/
│   │   ├── gnomod.toml
│   │   ├── splits.gno             # Reusable pure split/dispute/format library
│   │   └── splits_test.gno        # 6 Gno VM unit & conservation tests
│   └── r/hearthsplit/
│       ├── gnomod.toml
│       ├── types.gno              # Vault, Milestone, ReputationProfile structs
│       ├── clearinghouse.gno      # Crossing entrypoints, guards & invariant verifier
│       ├── render.gno             # Multi-route mux/v0 gnoweb Markdown + JSON UI
│       └── clearinghouse_test.gno # 6 Gno VM lifecycle, dispute & security tests
├── scripts/
│   ├── deploy-onyx.sh             # Turnkey bash Onyx testnet deploy script
│   └── deploy-onyx.ps1            # Turnkey PowerShell Onyx testnet deploy script
├── web/                           # Interactive React 18 + Vite + TS workbench
│   └── src/
│       ├── lib/splitsEngine.ts    # Exact BigInt mirror of p/splits + simulator
│       ├── lib/onyxRpc.ts         # Live Tendermint RPC / ABCI query client
│       ├── lib/txBuilder.ts       # gnokey CLI & Adena wallet message builder
│       ├── __tests__/hearthsplit.test.ts
│       ├── App.tsx
│       └── styles.css
├── LICENSE                        # MIT
└── README.md
```

---

## Public Realm API (`clearinghouse`)

| Function | Caller Role | Sends `ugnot`? | Emitted Event |
|---|---|---|---|
| `CreateVault(cur, title, summary, arbiter) string` | Anyone (EOA if funded) | Optional | `VaultCreated` |
| `FundVault(cur, vaultID) int64` | Any EOA (`maketx call`) | Required (`> 0`) | `VaultFunded` |
| `AddMilestone(cur, vaultID, title, amountUgnot, addrsCSV, bpsCSV, rolesCSV) string` | Funder | No | `MilestoneAdded` |
| `SubmitMilestone(cur, vaultID, milestoneID, proofURI, commitRef)` | Listed Contributor | No | `WorkSubmitted` |
| `ApproveMilestone(cur, vaultID, milestoneID)` | Funder | No | `MilestoneApproved` |
| `CancelMilestone(cur, vaultID, milestoneID)` | Funder (`open` only) | No | `MilestoneCancelled` |
| `OpenDispute(cur, vaultID, milestoneID, reason)` | Funder or Contributor | No | `DisputeOpened` |
| `ResolveDispute(cur, vaultID, milestoneID, refundFunderBps, rulingNote)` | Arbiter | No | `DisputeResolved` |
| `RefundAvailable(cur, vaultID, amountUgnot) int64` | Funder | No (withdraws) | `VaultRefunded` |
| `Claim(cur) int64` | Anyone w/ balance | No (withdraws) | `BalanceClaimed` |

### `gnoweb` Render Routes

| Path | Output |
|---|---|
| `""` (home) | Protocol KPI table, accounting solvency status, reverse-chronological vault directory, quick `?help&__func=...` links |
| `"vault/{id}"` | Vault funding summary, completion progress bar, milestone cards, exact split table, proofs & arbiter rulings |
| `"ledger/{addr}"` | Contributor/funder reputation profile, recorded roles, claimable balance & claim action link |
| `"stats"` | Machine-readable JSON telemetry with `tracked_liabilities_ugnot`, `recomputed_liabilities_ugnot`, and `invariant_ok` |

---

## Running Locally

### 1. Run Gno VM `v1.8.1` Lint & Tests (12/12 passing)

```bash
# Linux / macOS (with gno v1.8.1 binary & GNOROOT pointing to gnolang/gno v1.8.1)
cd gno
gno lint ./p/splits ./r/hearthsplit
gno test -v ./p/splits ./r/hearthsplit
```

*(For Windows or offline workspace testing with vendored `p/nt` and `p/onbloc` packages, see `.github/workflows/ci.yml`.)*

Verified output (`gnolang/gno v1.8.1`):
- `p/splits`: **6/6 tests PASS** (prime/dust/`MaxInt64` conservation, dispute split boundaries, validation errors, CSV parser, formatting helpers, Hamilton tie-breaking & `MaxRecipients` cap)
- `r/hearthsplit`: **6/6 tests PASS** (full prime-total lifecycle + pull-claim, arbiter dispute split, cancellation & EOA/non-`ugnot`/conflict-of-interest guards, multi-route `Render` & Markdown escaping, multi-milestone cumulative claim & double-claim rejection, solvency guard rejecting unbacked deposits)
- `gno lint`: **EXIT 0**

### 2. Run Web Workbench & TypeScript Tests (10/10 passing)

```bash
cd web
npm install
npm run typecheck
npm test
npm run build
npm run dev
```

Open `http://localhost:5173` to:
- Interact with the **Escrow & Split Simulator** (switch between `Funder`, `Arbiter`, `Alice`, `Bob`, `Carol`, test prime-number zero-dust splits, dispute slider `0–10000 bps`, pull-claims, and real-time double-entry invariant monitor).
- Query live **Gno.land Onyx Testnet (`onyx-1`)** realms via the **Live Onyx Realm Inspector** (`vm/qrender`, `vm/qfuncs`, `vm/qfile`).
- Generate copy-ready `gnokey` commands or dispatch via **Adena Wallet** in the **Deploy & CLI Studio**.

---

## Deploying to Gno.land Onyx Testnet (`onyx-1`)

1. Create a local key (if you don't already have one):
   ```bash
   gnokey add onyx-deployer
   gnokey list
   ```
2. Claim free Onyx testnet `GNOT` for your `g1...` address at **https://faucet.gnoteam.com/** (`$0` cost).
3. Dry-run stage manifests to confirm rewritten module paths:
   ```bash
   ./scripts/deploy-onyx.sh onyx-deployer g1youraddress... --dry-run
   # PowerShell:
   .\scripts\deploy-onyx.ps1 -KeyName onyx-deployer -Namespace g1youraddress... -DryRun
   ```
4. Broadcast both packages to `onyx-1` (`https://rpc.onyx.testnets.gno.land:443`):
   ```bash
   ./scripts/deploy-onyx.sh onyx-deployer g1youraddress...
   # PowerShell:
   .\scripts\deploy-onyx.ps1 -KeyName onyx-deployer -Namespace g1youraddress...
   ```
   The script strips `*_test.gno` from staged directories to reduce gas/storage deposit, rewrites canonical paths to `gno.land/p/<addr>/hearthsplit/splits` and `gno.land/r/<addr>/hearthsplit/clearinghouse` (with zero `replace` directives), and prints your live `gnoweb` URL:
   - `https://onyx.testnets.gno.land/r/<addr>/hearthsplit/clearinghouse`
   - `https://onyx.testnets.gno.land/r/<addr>/hearthsplit/clearinghouse:stats`

---

## License

MIT — see [LICENSE](./LICENSE).

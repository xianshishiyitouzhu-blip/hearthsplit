import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Coins,
  Copy,
  ExternalLink,
  Flame,
  Gavel,
  Globe,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Terminal,
  Wallet,
} from 'lucide-react';
import {
  computeDisputeSplit,
  computeSplits,
  createSeededDemoState,
  DEMO_ROSTER,
  formatBps,
  formatUgnot,
  shortAddress,
  simAddMilestone,
  simApproveMilestone,
  simCancelMilestone,
  simClaim,
  simCreateVault,
  simFundVault,
  simOpenDispute,
  simRefundAvailable,
  simResolveDispute,
  simSubmitMilestone,
  TOTAL_BPS,
  verifyAccountingInvariant,
  type ClearinghouseState,
  type Recipient,
} from './lib/splitsEngine';
import {
  DEFAULT_ONYX_CHAIN_ID,
  DEFAULT_ONYX_GNOWEB,
  DEFAULT_ONYX_RPC,
  fetchChainStatus,
  PRESET_ONYX_PACKAGES,
  queryPackageFiles,
  queryRealmFuncs,
  queryRealmRender,
  type ChainStatus,
} from './lib/onyxRpc';
import {
  buildAddPkgCommand,
  buildAdenaMessage,
  buildCallCommand,
} from './lib/txBuilder';

type MainTab = 'simulator' | 'inspector' | 'deploy';
type ActorKey = keyof typeof DEMO_ROSTER;
type InspectMode = 'qrender' | 'qfuncs' | 'qfile';

const ACTOR_LABELS: Record<ActorKey, string> = {
  funder: 'Funder',
  arbiter: 'Arbiter',
  alice: 'Alice (lead)',
  bob: 'Bob (backend)',
  carol: 'Carol (frontend)',
};

export function App() {
  const [tab, setTab] = useState<MainTab>('simulator');

  // Live Onyx RPC telemetry state
  const [rpcUrl, setRpcUrl] = useState(DEFAULT_ONYX_RPC);
  const [chainStatus, setChainStatus] = useState<ChainStatus | null>(null);
  const [rpcError, setRpcError] = useState<string | null>(null);
  const [rpcLoading, setRpcLoading] = useState(false);

  // Adena wallet state (optional browser extension)
  const [adenaAddr, setAdenaAddr] = useState<string | null>(null);

  // Interactive clearinghouse simulator state (exact BigInt parity with r/hearthsplit)
  const [state, setState] = useState<ClearinghouseState>(() => createSeededDemoState());
  const [activeActor, setActiveActor] = useState<ActorKey>('funder');
  const [selectedVaultId, setSelectedVaultId] = useState<string>('1');
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; msg: string } | null>(null);

  // Create vault form
  const [showNewVault, setShowNewVault] = useState(false);
  const [newVaultTitle, setNewVaultTitle] = useState('');
  const [newVaultSummary, setNewVaultSummary] = useState('');
  const [newVaultDeposit, setNewVaultDeposit] = useState('3000000');
  const [newVaultUseArbiter, setNewVaultUseArbiter] = useState(true);

  // Fund / Refund inline controls
  const [topUpInput, setTopUpInput] = useState('500000');

  // Add milestone form
  const [showNewMilestone, setShowNewMilestone] = useState(false);
  const [msTitle, setMsTitle] = useState('M4: Integration Testnet Benchmark');
  const [msAmount, setMsAmount] = useState('500001');
  const [msAliceBps, setMsAliceBps] = useState('3334');
  const [msBobBps, setMsBobBps] = useState('3333');
  const [msCarolBps, setMsCarolBps] = useState('3333');

  // Dispute ruling slider per milestone
  const [rulingBpsMap, setRulingBpsMap] = useState<Record<string, number>>({});
  const [rulingNoteMap, setRulingNoteMap] = useState<Record<string, string>>({});

  // Live Onyx Realm Inspector state
  const [inspectPkg, setInspectPkg] = useState('gno.land/r/sys/users');
  const [inspectRoute, setInspectRoute] = useState('');
  const [inspectMode, setInspectMode] = useState<InspectMode>('qrender');
  const [inspectOut, setInspectOut] = useState<string>('');
  const [inspectErr, setInspectErr] = useState<string | null>(null);
  const [inspectBusy, setInspectBusy] = useState(false);

  // Deploy & CLI Studio config
  const [deployerAddr, setDeployerAddr] = useState('g1youraddressreplaceafterfaucet0000000000');
  const [keyName, setKeyName] = useState('onyx-deployer');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const actorAddress = DEMO_ROSTER[activeActor];
  const invariant = useMemo(() => verifyAccountingInvariant(state), [state]);
  const selectedVault = useMemo(
    () => state.vaults.find((v) => v.id === selectedVaultId) ?? state.vaults[0] ?? null,
    [state.vaults, selectedVaultId],
  );

  const refreshChain = async (targetRpc = rpcUrl) => {
    setRpcLoading(true);
    setRpcError(null);
    try {
      const status = await fetchChainStatus(targetRpc);
      setChainStatus(status);
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'Unable to reach Onyx RPC');
    } finally {
      setRpcLoading(false);
    }
  };

  useEffect(() => {
    void refreshChain(DEFAULT_ONYX_RPC);
  }, []);

  const runInspect = async (
    pkg = inspectPkg,
    route = inspectRoute,
    mode = inspectMode,
  ) => {
    setInspectBusy(true);
    setInspectErr(null);
    try {
      const res =
        mode === 'qrender'
          ? await queryRealmRender(pkg, route, rpcUrl)
          : mode === 'qfuncs'
            ? await queryRealmFuncs(pkg, rpcUrl)
            : await queryPackageFiles(pkg, rpcUrl);
      if (!res.ok) {
        setInspectErr(res.error || 'ABCI query failed');
        setInspectOut('');
      } else {
        setInspectOut(res.data || '(empty response)');
      }
    } catch (err) {
      setInspectErr(err instanceof Error ? err.message : 'Network error');
      setInspectOut('');
    } finally {
      setInspectBusy(false);
    }
  };

  useEffect(() => {
    if (tab === 'inspector' && !inspectOut && !inspectErr && !inspectBusy) {
      void runInspect();
    }
  }, [tab]);

  const notify = (kind: 'ok' | 'err', msg: string) => setToast({ kind, msg });

  const tryMutate = (fn: () => { next: ClearinghouseState; msg: string; selectVault?: string }) => {
    try {
      const res = fn();
      setState(res.next);
      if (res.selectVault) setSelectedVaultId(res.selectVault);
      notify('ok', res.msg);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Action rejected by realm guard');
    }
  };

  const handleConnectAdena = async () => {
    if (!window.adena) {
      notify('err', 'Adena browser wallet not detected. Copy gnokey CLI commands in the Deploy tab.');
      return;
    }
    try {
      await window.adena.AddEstablish('HearthSplit');
      const acct = await window.adena.GetAccount();
      const addr = acct.data?.address;
      if (addr) {
        setAdenaAddr(addr);
        setDeployerAddr(addr);
        notify('ok', `Connected Adena wallet: ${shortAddress(addr)}`);
      }
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Adena connection failed');
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
    } catch {
      notify('err', 'Clipboard write denied by browser');
    }
  };

  // Live zero-dust preview for Add Milestone form
  const milestonePreview = useMemo(() => {
    try {
      const amt = BigInt(msAmount.trim() || '0');
      const raw: Recipient[] = [
        { address: DEMO_ROSTER.alice, bps: BigInt(msAliceBps || '0'), role: 'lead' },
        { address: DEMO_ROSTER.bob, bps: BigInt(msBobBps || '0'), role: 'backend' },
        { address: DEMO_ROSTER.carol, bps: BigInt(msCarolBps || '0'), role: 'frontend' },
      ].filter((r) => r.bps > 0n);
      const bpsSum = raw.reduce((a, r) => a + r.bps, 0n);
      if (bpsSum !== TOTAL_BPS) {
        return { error: `BPS sum is ${bpsSum.toString()} (must equal 10000)`, allocs: [] };
      }
      return { error: null, allocs: computeSplits(amt, raw), recipients: raw, amt };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Invalid input', allocs: [] };
    }
  }, [msAmount, msAliceBps, msBobBps, msCarolBps]);

  const cleanDeployer = deployerAddr.trim() || 'g1youraddress';
  const splitsPkgPath = `gno.land/p/${cleanDeployer}/hearthsplit/splits`;
  const realmPkgPath = `gno.land/r/${cleanDeployer}/hearthsplit/clearinghouse`;

  const txCfg = {
    chainId: DEFAULT_ONYX_CHAIN_ID,
    rpcUrl,
    keyName: keyName.trim() || 'onyx-deployer',
    realmPath: realmPkgPath,
    gasFee: '1000000ugnot',
    gasWanted: '10000000',
  };

  const handleAdenaDispatch = async (funcName: string, args: string[], sendUgnot?: bigint) => {
    if (!window.adena || !adenaAddr) {
      notify('err', 'Connect Adena wallet first (top-right button) or copy the gnokey command.');
      return;
    }
    try {
      const msg = buildAdenaMessage({
        caller: adenaAddr,
        realmPath: realmPkgPath,
        funcName,
        args,
        sendUgnot,
      });
      const res = await window.adena.DoContract({
        messages: [msg],
        gasFee: 1_000_000,
        gasWanted: 10_000_000,
        memo: `HearthSplit ${funcName}`,
      });
      notify('ok', `Adena broadcast ${res.status}: ${res.data?.hash ?? 'check wallet'}`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Adena broadcast failed');
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <Flame size={22} />
          </div>
          <div>
            <h1>HearthSplit</h1>
            <p>Composable Milestone Escrow, Zero-Dust Split Clearinghouse &amp; Reputation Ledger</p>
          </div>
        </div>

        <div className="chain-strip">
          {chainStatus ? (
            <span className="pill pill-live" title={`Moniker: ${chainStatus.moniker}`}>
              <span className="dot" />
              {chainStatus.network} · #{chainStatus.latestBlockHeight.toLocaleString()} ·{' '}
              {chainStatus.buildVersion} ({chainStatus.latencyMs}ms)
            </span>
          ) : rpcError ? (
            <span className="pill pill-warn" title={rpcError}>
              <span className="dot" />
              RPC offline (local simulator active)
            </span>
          ) : (
            <span className="pill">Connecting to onyx-1…</span>
          )}

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void refreshChain()}
            disabled={rpcLoading}
          >
            <RefreshCw size={13} />
            Sync
          </button>

          <button type="button" className="btn btn-sm" onClick={() => void handleConnectAdena()}>
            <Wallet size={13} />
            {adenaAddr ? shortAddress(adenaAddr) : 'Adena Wallet'}
          </button>
        </div>
      </header>

      <nav className="tabs" aria-label="Workbench Views">
        <button
          type="button"
          className={`tab-btn ${tab === 'simulator' ? 'active' : ''}`}
          onClick={() => setTab('simulator')}
        >
          <Coins size={16} />
          Escrow &amp; Split Simulator
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'inspector' ? 'active' : ''}`}
          onClick={() => setTab('inspector')}
        >
          <Globe size={16} />
          Live Onyx Realm Inspector
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'deploy' ? 'active' : ''}`}
          onClick={() => setTab('deploy')}
        >
          <Terminal size={16} />
          Onyx Deploy &amp; CLI Studio
        </button>
      </nav>

      {toast && (
        <div className={`toast ${toast.kind === 'ok' ? 'toast-ok' : 'toast-err'}`} role="status">
          <span>{toast.msg}</span>
          <button type="button" className="btn btn-sm" onClick={() => setToast(null)}>
            Dismiss
          </button>
        </div>
      )}

      {tab === 'simulator' && (
        <>
          <section className="kpi-grid" aria-label="Protocol Telemetry">
            <div className="kpi-card">
              <div className="kpi-label">Total Deposited</div>
              <div className="kpi-value">{formatUgnot(state.totalDepositedUgnot)}</div>
              <div className="kpi-sub">{state.vaults.length} escrow vaults active</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Reserved in Milestones</div>
              <div className="kpi-value">{formatUgnot(state.totalMilestoneReserved)}</div>
              <div className="kpi-sub">Avail: {formatUgnot(state.totalVaultAvailable)}</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Pending Pull-Claims</div>
              <div className="kpi-value">{formatUgnot(state.totalClaimableUgnot)}</div>
              <div className="kpi-sub">Pull-over-push safe custody</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Distributed to Builders</div>
              <div className="kpi-value">{formatUgnot(state.totalDistributedUgnot)}</div>
              <div className="kpi-sub">Claimed/Refunded: {formatUgnot(state.totalClaimedUgnot)}</div>
            </div>
            <div className="kpi-card highlight">
              <div className="kpi-label">Accounting Invariant</div>
              <div className="kpi-value" style={{ color: invariant.ok ? '#6ee7b7' : '#fda4af' }}>
                {invariant.ok ? 'VERIFIED' : 'MISMATCH'}
              </div>
              <div className="kpi-sub">
                Dust drift: {invariant.dustDrift.toString()} ugnot
              </div>
            </div>
          </section>

          <div className="actor-bar">
            <span className="actor-label">Acting Caller (cur.Previous()):</span>
            {(Object.keys(DEMO_ROSTER) as ActorKey[]).map((key) => (
              <button
                key={key}
                type="button"
                className={`actor-chip ${activeActor === key ? 'active' : ''}`}
                onClick={() => setActiveActor(key)}
                title={DEMO_ROSTER[key]}
              >
                {ACTOR_LABELS[key]}
              </button>
            ))}
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className="mono" style={{ fontSize: '0.76rem', color: '#98a0b3' }}>
                Claimable: <strong>{formatUgnot(state.claimable[actorAddress] ?? 0n)}</strong>
              </span>
              {(state.claimable[actorAddress] ?? 0n) > 0n && (
                <button
                  type="button"
                  className="btn btn-emerald btn-sm"
                  onClick={() =>
                    tryMutate(() => {
                      const res = simClaim(state, actorAddress);
                      return {
                        next: res.state,
                        msg: `${ACTOR_LABELS[activeActor]} claimed ${formatUgnot(res.claimedUgnot)} via Claim(cur).`,
                      };
                    })
                  }
                >
                  Claim Payout
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setState(createSeededDemoState(chainStatus?.latestBlockHeight || 1_666_000));
                  setSelectedVaultId('1');
                  notify('ok', 'Demo state reset to seeded Tavern vaults.');
                }}
              >
                <RotateCcw size={12} />
                Reset
              </button>
            </span>
          </div>

          <div className="main-grid">
            <aside>
              <div className="card">
                <div className="card-header">
                  <h2 className="card-title">Escrow Vaults</h2>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setShowNewVault((v) => !v)}
                  >
                    <Plus size={13} />
                    New
                  </button>
                </div>

                {showNewVault && (
                  <div
                    style={{
                      padding: 12,
                      background: '#101218',
                      border: '1px solid #2a2f3d',
                      borderRadius: 10,
                      marginBottom: 12,
                    }}
                  >
                    <div style={{ marginBottom: 8 }}>
                      <label className="field-label">Vault Title</label>
                      <input
                        className="input"
                        placeholder="e.g. Gno Indexer Bounty"
                        value={newVaultTitle}
                        onChange={(e) => setNewVaultTitle(e.target.value)}
                      />
                    </div>
                    <div style={{ marginBottom: 8 }}>
                      <label className="field-label">Summary</label>
                      <input
                        className="input"
                        placeholder="Deliverable scope…"
                        value={newVaultSummary}
                        onChange={(e) => setNewVaultSummary(e.target.value)}
                      />
                    </div>
                    <div style={{ marginBottom: 8 }}>
                      <label className="field-label">Initial Deposit (ugnot)</label>
                      <input
                        className="input mono"
                        value={newVaultDeposit}
                        onChange={(e) => setNewVaultDeposit(e.target.value)}
                      />
                    </div>
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: '0.78rem',
                        color: '#98a0b3',
                        marginBottom: 10,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={newVaultUseArbiter}
                        onChange={(e) => setNewVaultUseArbiter(e.target.checked)}
                      />
                      Assign independent arbiter
                    </label>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() =>
                        tryMutate(() => {
                          const dep = BigInt(newVaultDeposit.trim() || '0');
                          const arb =
                            newVaultUseArbiter && actorAddress !== DEMO_ROSTER.arbiter
                              ? DEMO_ROSTER.arbiter
                              : '';
                          const res = simCreateVault(state, {
                            funder: actorAddress,
                            title: newVaultTitle,
                            summary: newVaultSummary,
                            arbiter: arb,
                            depositUgnot: dep,
                          });
                          setNewVaultTitle('');
                          setNewVaultSummary('');
                          setShowNewVault(false);
                          return {
                            next: res.state,
                            selectVault: res.vaultId,
                            msg: `Created Vault #${res.vaultId} with ${formatUgnot(dep)}.`,
                          };
                        })
                      }
                    >
                      Create Vault
                    </button>
                  </div>
                )}

                {state.vaults.map((v) => {
                  const done = v.milestones.filter(
                    (m) => m.status === 'approved' || m.status === 'resolved',
                  ).length;
                  const pct = v.milestones.length ? Math.round((done / v.milestones.length) * 100) : 0;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      className={`vault-item ${selectedVault?.id === v.id ? 'active' : ''}`}
                      onClick={() => setSelectedVaultId(v.id)}
                    >
                      <div className="vault-item-title">
                        #{v.id} · {v.title}
                      </div>
                      <div className="vault-item-meta">
                        <span>{formatUgnot(v.totalFundedUgnot)}</span>
                        <span>
                          {done}/{v.milestones.length} done ({pct}%)
                        </span>
                      </div>
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="card">
                <div className="card-header">
                  <h2 className="card-title">
                    <ShieldCheck size={16} />
                    Reputation Ledger
                  </h2>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Member</th>
                        <th>Done</th>
                        <th>Earned</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.values(state.reputation).map((p) => {
                        const label =
                          (Object.entries(DEMO_ROSTER).find(([, a]) => a === p.address)?.[0] ??
                            shortAddress(p.address));
                        return (
                          <tr key={p.address}>
                            <td className="mono">{label}</td>
                            <td className="mono">
                              {p.milestonesCompleted}
                              {p.disputesRuled > 0 ? ` (${p.disputesRuled} arb)` : ''}
                            </td>
                            <td className="mono">{formatUgnot(p.totalEarnedUgnot)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <h2 className="card-title">On-Chain Event Stream</h2>
                </div>
                <div style={{ maxHeight: 240, overflowY: 'auto' }}>
                  {state.events.slice(0, 14).map((ev) => (
                    <div key={ev.id} className="event-row">
                      <span className="event-type">{ev.type}</span>
                      <span className="event-detail">{ev.detail}</span>
                    </div>
                  ))}
                </div>
              </div>
            </aside>

            <main>
              {selectedVault && (
                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title" style={{ fontSize: '1.15rem' }}>
                        Vault #{selectedVault.id} — {selectedVault.title}
                      </h2>
                      <p style={{ margin: '4px 0 0', fontSize: '0.84rem', color: '#98a0b3' }}>
                        {selectedVault.summary || 'No summary provided.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setShowNewMilestone((x) => !x)}
                    >
                      <Plus size={14} />
                      Add Milestone
                    </button>
                  </div>

                  <div className="kpi-grid" style={{ marginBottom: 14 }}>
                    <div className="kpi-card">
                      <div className="kpi-label">Available</div>
                      <div className="kpi-value">{formatUgnot(selectedVault.availableUgnot)}</div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">Reserved</div>
                      <div className="kpi-value">{formatUgnot(selectedVault.reservedUgnot)}</div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">Distributed</div>
                      <div className="kpi-value">{formatUgnot(selectedVault.distributedUgnot)}</div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">Arbiter</div>
                      <div className="kpi-value" style={{ fontSize: '0.84rem' }}>
                        {selectedVault.arbiter ? shortAddress(selectedVault.arbiter) : 'None'}
                      </div>
                    </div>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 8,
                      alignItems: 'center',
                      marginBottom: 16,
                      paddingBottom: 14,
                      borderBottom: '1px solid #252a38',
                    }}
                  >
                    <input
                      className="input mono"
                      style={{ width: 170 }}
                      value={topUpInput}
                      onChange={(e) => setTopUpInput(e.target.value)}
                      aria-label="Amount in ugnot"
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        tryMutate(() => {
                          const amt = BigInt(topUpInput.trim() || '0');
                          return {
                            next: simFundVault(state, selectedVault.id, actorAddress, amt),
                            msg: `Funded Vault #${selectedVault.id} with +${formatUgnot(amt)} (EOA check passed).`,
                          };
                        })
                      }
                    >
                      FundVault (ugnot)
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        tryMutate(() => {
                          const amt = BigInt(topUpInput.trim() || '0');
                          return {
                            next: simRefundAvailable(state, selectedVault.id, actorAddress, amt),
                            msg: `Refunded ${formatUgnot(amt)} unallocated balance to funder.`,
                          };
                        })
                      }
                    >
                      RefundAvailable
                    </button>
                  </div>

                  {showNewMilestone && (
                    <div
                      className="milestone-card"
                      style={{ borderColor: '#59431d', background: '#121318' }}
                    >
                      <h3 style={{ margin: '0 0 10px', fontSize: '0.94rem' }}>
                        New Zero-Dust Split Milestone (funder-only)
                      </h3>
                      <div className="form-grid" style={{ marginBottom: 10 }}>
                        <div>
                          <label className="field-label">Milestone Title</label>
                          <input
                            className="input"
                            value={msTitle}
                            onChange={(e) => setMsTitle(e.target.value)}
                          />
                        </div>
                        <div>
                          <label className="field-label">Escrow Amount (ugnot — try prime!)</label>
                          <input
                            className="input mono"
                            value={msAmount}
                            onChange={(e) => setMsAmount(e.target.value)}
                          />
                        </div>
                      </div>
                      <div className="form-grid" style={{ marginBottom: 10 }}>
                        <div>
                          <label className="field-label">Alice BPS (lead)</label>
                          <input
                            className="input mono"
                            value={msAliceBps}
                            onChange={(e) => setMsAliceBps(e.target.value)}
                          />
                        </div>
                        <div>
                          <label className="field-label">Bob BPS (backend)</label>
                          <input
                            className="input mono"
                            value={msBobBps}
                            onChange={(e) => setMsBobBps(e.target.value)}
                          />
                        </div>
                        <div>
                          <label className="field-label">Carol BPS (frontend)</label>
                          <input
                            className="input mono"
                            value={msCarolBps}
                            onChange={(e) => setMsCarolBps(e.target.value)}
                          />
                        </div>
                      </div>

                      {milestonePreview.error ? (
                        <p style={{ color: '#fda4af', fontSize: '0.8rem', margin: '6px 0' }}>
                          {milestonePreview.error}
                        </p>
                      ) : (
                        <div
                          style={{
                            fontSize: '0.79rem',
                            color: '#6ee7b7',
                            marginBottom: 10,
                            fontFamily: 'var(--mono)',
                          }}
                        >
                          Exact Hamilton Split:{' '}
                          {milestonePreview.allocs
                            .map((a) => `${a.role}: ${a.amount.toString()} ugnot (${formatBps(a.bps)})`)
                            .join(' · ')}{' '}
                          | Sum verified (0 dust)
                        </div>
                      )}

                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={Boolean(milestonePreview.error)}
                          onClick={() =>
                            tryMutate(() => {
                              if (milestonePreview.error || !milestonePreview.recipients) {
                                throw new Error(milestonePreview.error || 'Invalid split');
                              }
                              const res = simAddMilestone(state, {
                                vaultId: selectedVault.id,
                                caller: actorAddress,
                                title: msTitle,
                                amountUgnot: milestonePreview.amt!,
                                recipients: milestonePreview.recipients,
                              });
                              setShowNewMilestone(false);
                              return {
                                next: res.state,
                                msg: `Added Milestone #${res.milestoneId} reserving ${formatUgnot(milestonePreview.amt!)}.`,
                              };
                            })
                          }
                        >
                          Reserve &amp; Create Milestone
                        </button>
                      </div>
                    </div>
                  )}

                  {selectedVault.milestones.length === 0 ? (
                    <p style={{ color: '#98a0b3', fontSize: '0.86rem' }}>
                      No milestones yet. Click <strong>Add Milestone</strong> as the Funder to
                      allocate vault funds with exact basis-point splits.
                    </p>
                  ) : (
                    selectedVault.milestones.map((m) => {
                      const rows =
                        m.payouts.length > 0 ? m.payouts : computeSplits(m.amountUgnot, m.recipients);
                      const key = `${selectedVault.id}:${m.id}`;
                      const sliderBps = rulingBpsMap[key] ?? 4000;
                      const rulingNote =
                        rulingNoteMap[key] ?? 'Partial deliverable accepted; split remaining escrow.';
                      const disputePreview =
                        m.status === 'disputed'
                          ? computeDisputeSplit(m.amountUgnot, BigInt(sliderBps), m.recipients)
                          : null;

                      return (
                        <article key={m.id} className="milestone-card">
                          <div className="card-header" style={{ marginBottom: 8 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span className={`badge badge-${m.status}`}>{m.status}</span>
                              <strong>
                                #{m.id} · {m.title}
                              </strong>
                            </div>
                            <span className="mono" style={{ color: '#fbbf24', fontWeight: 700 }}>
                              {formatUgnot(m.amountUgnot)} ({m.amountUgnot.toString()} ugnot)
                            </span>
                          </div>

                          {m.proofUri && (
                            <p style={{ margin: '4px 0 8px', fontSize: '0.78rem', color: '#98a0b3' }}>
                              Proof: <span className="mono">{m.proofUri}</span>
                              {m.commitRef ? ` · commit ${m.commitRef}` : ''}
                            </p>
                          )}

                          {m.status === 'resolved' && (
                            <p style={{ margin: '4px 0 8px', fontSize: '0.78rem', color: '#ddd6fe' }}>
                              <strong>Arbiter Ruling:</strong> {m.rulingNote} — Refunded{' '}
                              <span className="mono">
                                {formatUgnot(m.funderRefunded ?? 0n)} (
                                {formatBps(m.refundFunderBps ?? 0n)})
                              </span>{' '}
                              back to vault available balance.
                            </p>
                          )}

                          <div className="table-wrap">
                            <table>
                              <thead>
                                <tr>
                                  <th>Recipient</th>
                                  <th>Role</th>
                                  <th>Share</th>
                                  <th>Exact Payout (ugnot)</th>
                                  <th>GNOT</th>
                                </tr>
                              </thead>
                              <tbody>
                                {rows.map((a) => (
                                  <tr key={a.address}>
                                    <td className="mono">{shortAddress(a.address)}</td>
                                    <td>{a.role}</td>
                                    <td className="mono">
                                      {formatBps(a.bps)} ({a.bps.toString()})
                                    </td>
                                    <td className="mono">{a.amount.toString()}</td>
                                    <td className="mono">{formatUgnot(a.amount)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>

                          {m.status === 'disputed' && disputePreview && (
                            <div className="dispute-box">
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  color: '#fda4af',
                                  fontSize: '0.82rem',
                                  fontWeight: 700,
                                  marginBottom: 6,
                                }}
                              >
                                <Gavel size={14} />
                                Dispute Open: {m.disputeReason}
                              </div>
                              <label className="field-label">
                                Refund to Funder: {formatBps(BigInt(sliderBps))} ({sliderBps} bps →{' '}
                                {disputePreview.funderRefund.toString()} ugnot) | Contributors:{' '}
                                {disputePreview.contributorAllocs
                                  .reduce((x, a) => x + a.amount, 0n)
                                  .toString()}{' '}
                                ugnot (0 dust)
                              </label>
                              <input
                                type="range"
                                min={0}
                                max={10000}
                                step={100}
                                value={sliderBps}
                                className="slider"
                                onChange={(e) =>
                                  setRulingBpsMap((prev) => ({
                                    ...prev,
                                    [key]: Number(e.target.value),
                                  }))
                                }
                              />
                              <div
                                style={{
                                  display: 'flex',
                                  flexWrap: 'wrap',
                                  gap: 8,
                                  marginTop: 8,
                                }}
                              >
                                <input
                                  className="input"
                                  style={{ flex: 1, minWidth: 220 }}
                                  value={rulingNote}
                                  onChange={(e) =>
                                    setRulingNoteMap((prev) => ({ ...prev, [key]: e.target.value }))
                                  }
                                />
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  onClick={() =>
                                    tryMutate(() => ({
                                      next: simResolveDispute(
                                        state,
                                        selectedVault.id,
                                        m.id,
                                        actorAddress,
                                        BigInt(sliderBps),
                                        rulingNote,
                                      ),
                                      msg: `Dispute on M#${m.id} resolved (${formatBps(BigInt(sliderBps))} refund). Switch to Alice/Bob/Carol to claim!`,
                                    }))
                                  }
                                >
                                  ResolveDispute (Arbiter)
                                </button>
                              </div>
                            </div>
                          )}

                          <div className="row-actions">
                            {m.status === 'open' && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() =>
                                    tryMutate(() => ({
                                      next: simSubmitMilestone(
                                        state,
                                        selectedVault.id,
                                        m.id,
                                        actorAddress,
                                        `https://github.com/xianshishiyitouzhu-blip/hearthsplit/pull/${m.id}`,
                                        `rev-${state.height}`,
                                      ),
                                      msg: `Milestone #${m.id} submitted for review.`,
                                    }))
                                  }
                                >
                                  Submit Proof (Contributor)
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() =>
                                    tryMutate(() => ({
                                      next: simCancelMilestone(
                                        state,
                                        selectedVault.id,
                                        m.id,
                                        actorAddress,
                                      ),
                                      msg: `Milestone #${m.id} cancelled; funds returned to vault.`,
                                    }))
                                  }
                                >
                                  Cancel (Funder)
                                </button>
                              </>
                            )}
                            {m.status === 'submitted' && (
                              <button
                                type="button"
                                className="btn btn-emerald btn-sm"
                                onClick={() =>
                                  tryMutate(() => ({
                                    next: simApproveMilestone(
                                      state,
                                      selectedVault.id,
                                      m.id,
                                      actorAddress,
                                    ),
                                    msg: `Milestone #${m.id} approved! Exact zero-dust payouts credited to claimable ledger.`,
                                  }))
                                }
                              >
                                <CheckCircle2 size={13} />
                                Approve &amp; Split (Funder)
                              </button>
                            )}
                            {(m.status === 'open' || m.status === 'submitted') &&
                              selectedVault.arbiter && (
                                <button
                                  type="button"
                                  className="btn btn-rose btn-sm"
                                  onClick={() =>
                                    tryMutate(() => ({
                                      next: simOpenDispute(
                                        state,
                                        selectedVault.id,
                                        m.id,
                                        actorAddress,
                                        'Scope discrepancy flagged for arbiter review.',
                                      ),
                                      msg: `Dispute opened on M#${m.id}. Switch caller to Arbiter to settle.`,
                                    }))
                                  }
                                >
                                  <Gavel size={13} />
                                  Open Dispute
                                </button>
                              )}
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
              )}
            </main>
          </div>
        </>
      )}

      {tab === 'inspector' && (
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <Globe size={17} />
              Live Gno.land Onyx Testnet ABCI Inspector
            </h2>
            <a
              href={`${DEFAULT_ONYX_GNOWEB}/${inspectPkg.replace(/^gno\.land\//, '')}${inspectRoute ? `:${inspectRoute}` : ''}`}
              target="_blank"
              rel="noreferrer"
              className="btn btn-sm"
            >
              Open in gnoweb
              <ExternalLink size={12} />
            </a>
          </div>

          <div className="form-grid" style={{ marginBottom: 12 }}>
            <div>
              <label className="field-label">RPC Endpoint (Tendermint JSON-RPC)</label>
              <input
                className="input mono"
                value={rpcUrl}
                onChange={(e) => setRpcUrl(e.target.value)}
              />
            </div>
            <div>
              <label className="field-label">Package / Realm Path</label>
              <input
                className="input mono"
                value={inspectPkg}
                onChange={(e) => setInspectPkg(e.target.value)}
                placeholder="gno.land/r/sys/users"
              />
            </div>
            <div>
              <label className="field-label">Render Route (for vm/qrender)</label>
              <input
                className="input mono"
                value={inspectRoute}
                onChange={(e) => setInspectRoute(e.target.value)}
                placeholder="e.g. vault/1 or stats"
              />
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            {PRESET_ONYX_PACKAGES.map((p) => (
              <button
                key={p.path}
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const nextMode: InspectMode = p.path.includes('/p/') ? 'qfile' : 'qrender';
                  setInspectPkg(p.path);
                  setInspectRoute(p.route);
                  setInspectMode(nextMode);
                  void runInspect(p.path, p.route, nextMode);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
            {(['qrender', 'qfuncs', 'qfile'] as InspectMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                className={`btn btn-sm ${inspectMode === mode ? 'btn-primary' : ''}`}
                onClick={() => {
                  setInspectMode(mode);
                  void runInspect(inspectPkg, inspectRoute, mode);
                }}
              >
                vm/{mode}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-emerald btn-sm"
              disabled={inspectBusy}
              onClick={() => void runInspect()}
            >
              {inspectBusy ? 'Querying Onyx…' : 'Run Live ABCI Query'}
            </button>
          </div>

          {inspectErr && (
            <div className="toast toast-err" style={{ marginBottom: 12 }}>
              <span>ABCI Error: {inspectErr}</span>
            </div>
          )}

          <pre className="code-block">{inspectOut || 'Click "Run Live ABCI Query" to fetch directly from onyx-1.'}</pre>
        </section>
      )}

      {tab === 'deploy' && (
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <Terminal size={17} />
              Onyx Testnet Deployment &amp; Transaction Builder
            </h2>
            <a
              href="https://faucet.gnoteam.com/"
              target="_blank"
              rel="noreferrer"
              className="btn btn-sm"
            >
              Onyx Faucet (Free GNOT)
              <ExternalLink size={12} />
            </a>
          </div>

          <p style={{ marginTop: 0, fontSize: '0.85rem', color: '#98a0b3' }}>
            Deploy both the pure package (<code>gno/p/splits</code>) and stateful clearinghouse
            realm (<code>gno/r/hearthsplit</code>) to <strong>Onyx (onyx-1)</strong> using{' '}
            <code>scripts/deploy-onyx.sh</code> / <code>scripts/deploy-onyx.ps1</code> or the exact{' '}
            <code>gnokey</code> commands below.
          </p>

          <div className="form-grid" style={{ marginBottom: 16 }}>
            <div>
              <label className="field-label">Your Gno Bech32 Address (g1…)</label>
              <input
                className="input mono"
                value={deployerAddr}
                onChange={(e) => setDeployerAddr(e.target.value)}
              />
            </div>
            <div>
              <label className="field-label">gnokey Key Name</label>
              <input
                className="input mono"
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
              />
            </div>
            <div>
              <label className="field-label">Target RPC URL</label>
              <input
                className="input mono"
                value={rpcUrl}
                onChange={(e) => setRpcUrl(e.target.value)}
              />
            </div>
          </div>

          {[
            {
              id: 'addpkg-splits',
              title: '1. Publish Pure Package — p/splits',
              cmd: buildAddPkgCommand({
                pkgPath: splitsPkgPath,
                pkgDir: './gno/p/splits',
                keyName: txCfg.keyName,
                rpcUrl,
              }),
            },
            {
              id: 'addpkg-realm',
              title: '2. Publish Stateful Realm — r/hearthsplit',
              cmd: buildAddPkgCommand({
                pkgPath: realmPkgPath,
                pkgDir: './gno/r/hearthsplit',
                keyName: txCfg.keyName,
                rpcUrl,
              }),
            },
            {
              id: 'call-create',
              title: '3. Create Funded Escrow Vault (1.5 GNOT)',
              funcName: 'CreateVault',
              args: ['Guild Launch Sprint', 'Zero-dust milestone escrow', DEMO_ROSTER.arbiter],
              sendUgnot: 1_500_000n,
              cmd: buildCallCommand({
                cfg: txCfg,
                funcName: 'CreateVault',
                args: ['Guild Launch Sprint', 'Zero-dust milestone escrow', DEMO_ROSTER.arbiter],
                sendUgnot: 1_500_000n,
              }),
            },
            {
              id: 'call-milestone',
              title: '4. Add Prime-Total 3-Way Split Milestone (1,000,001 ugnot)',
              funcName: 'AddMilestone',
              args: [
                '1',
                'Ship v1 Realm',
                '1000001',
                `${DEMO_ROSTER.alice},${DEMO_ROSTER.bob},${DEMO_ROSTER.carol}`,
                '3334,3333,3333',
                'lead,backend,frontend',
              ],
              cmd: buildCallCommand({
                cfg: txCfg,
                funcName: 'AddMilestone',
                args: [
                  '1',
                  'Ship v1 Realm',
                  '1000001',
                  `${DEMO_ROSTER.alice},${DEMO_ROSTER.bob},${DEMO_ROSTER.carol}`,
                  '3334,3333,3333',
                  'lead,backend,frontend',
                ],
              }),
            },
            {
              id: 'call-claim',
              title: '5. Pull-Claim Accrued Payouts',
              funcName: 'Claim',
              args: [],
              cmd: buildCallCommand({
                cfg: txCfg,
                funcName: 'Claim',
                args: [],
              }),
            },
          ].map((item) => (
            <div key={item.id} style={{ marginBottom: 14 }}>
              <div className="card-header" style={{ marginBottom: 6 }}>
                <strong style={{ fontSize: '0.86rem' }}>{item.title}</strong>
                <div style={{ display: 'flex', gap: 6 }}>
                  {item.funcName && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        void handleAdenaDispatch(item.funcName!, item.args!, item.sendUgnot)
                      }
                    >
                      <Wallet size={12} />
                      Sign w/ Adena
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleCopy(item.id, item.cmd)}
                  >
                    <Copy size={12} />
                    {copiedId === item.id ? 'Copied!' : 'Copy'}
                  </button>
                </div>
              </div>
              <pre className="code-block">{item.cmd}</pre>
            </div>
          ))}
        </section>
      )}

      <footer className="footer-note">
        <span>
          HearthSplit · Independent open-source entry for Gnome Tavern Hackathon (Gno.land /
          onyx-1) · MIT License
        </span>
        <span className="mono">
          Gno v1.8.1 · EOA-guarded deposits · Ephemeral banker · Pull-over-push · Zero dust drift
        </span>
      </footer>
    </div>
  );
}

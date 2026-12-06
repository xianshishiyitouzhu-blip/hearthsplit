import { describe, expect, it } from 'vitest';
import {
  computeDisputeSplit,
  computeSplits,
  createEmptyState,
  createSeededDemoState,
  DEMO_ROSTER,
  formatBps,
  formatUgnot,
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
  validateRecipients,
  verifyAccountingInvariant,
} from '../lib/splitsEngine';
import {
  abciQuery,
  base64ToUtf8,
  fetchChainStatus,
  utf8ToBase64,
} from '../lib/onyxRpc';
import {
  buildAddPkgCommand,
  buildAdenaMessage,
  buildCallCommand,
  DEFAULT_TX_CONFIG,
} from '../lib/txBuilder';

describe('splitsEngine (parity with gno.land/p/hearthsplit/splits)', () => {
  const roster = [
    { address: DEMO_ROSTER.alice, bps: 3334n, role: 'lead' },
    { address: DEMO_ROSTER.bob, bps: 3333n, role: 'backend' },
    { address: DEMO_ROSTER.carol, bps: 3333n, role: 'frontend' },
  ];

  it('conserves exact integer totals including primes, dust, and MaxInt64', () => {
    const maxInt64 = 9_223_372_036_854_775_807n;
    const totals = [
      0n,
      1n,
      2n,
      3n,
      7n,
      13n,
      100n,
      9999n,
      10000n,
      1_000_001n,
      123_456_789n,
      maxInt64,
    ];
    for (const total of totals) {
      const allocs = computeSplits(total, roster);
      const sum = allocs.reduce((acc, a) => acc + a.amount, 0n);
      expect(sum).toBe(total);
      for (const a of allocs) {
        expect(a.amount >= 0n).toBe(true);
      }
    }

    // Matches Gno VM test vectors bit-for-bit:
    expect(computeSplits(1n, roster).map((a) => a.amount)).toEqual([1n, 0n, 0n]);
    expect(computeSplits(100n, roster).map((a) => a.amount)).toEqual([34n, 33n, 33n]);
    expect(computeSplits(1_000_001n, roster).map((a) => a.amount)).toEqual([
      333_401n,
      333_300n,
      333_300n,
    ]);
  });

  it('breaks equal remainder & equal bps ties by earliest index', () => {
    const tieRoster = [
      { address: DEMO_ROSTER.alice, bps: 5000n, role: 'lead' },
      { address: DEMO_ROSTER.bob, bps: 2500n, role: 'dev1' },
      { address: DEMO_ROSTER.carol, bps: 2500n, role: 'dev2' },
    ];
    expect(computeSplits(2n, tieRoster).map((a) => a.amount)).toEqual([1n, 1n, 0n]);
  });

  it('conserves dispute splits across boundary and interior bps values', () => {
    const pair = [
      { address: DEMO_ROSTER.alice, bps: 7000n, role: 'builder' },
      { address: DEMO_ROSTER.bob, bps: 3000n, role: 'auditor' },
    ];
    for (const refundBps of [0n, 1n, 3555n, 5000n, 9999n, TOTAL_BPS]) {
      const { funderRefund, contributorAllocs } = computeDisputeSplit(5_000_003n, refundBps, pair);
      const contribSum = contributorAllocs.reduce((acc, a) => acc + a.amount, 0n);
      expect(funderRefund + contribSum).toBe(5_000_003n);
    }
    expect(() => computeDisputeSplit(1000n, -1n, pair)).toThrow(/refundFunderBps/);
    expect(() => computeDisputeSplit(1000n, 10001n, pair)).toThrow(/refundFunderBps/);
  });

  it('rejects invalid recipient rosters', () => {
    expect(() => validateRecipients([])).toThrow(/at least one/);
    expect(() =>
      validateRecipients([{ address: 'badaddr', bps: 10000n, role: 'x' }]),
    ).toThrow(/invalid recipient/);
    expect(() =>
      validateRecipients([
        { address: DEMO_ROSTER.alice, bps: 5000n, role: 'a' },
        { address: DEMO_ROSTER.alice, bps: 5000n, role: 'b' },
      ]),
    ).toThrow(/duplicate/);
    expect(() =>
      validateRecipients([
        { address: DEMO_ROSTER.alice, bps: 6000n, role: 'a' },
        { address: DEMO_ROSTER.bob, bps: 3999n, role: 'b' },
      ]),
    ).toThrow(/10000/);
  });

  it('formats ugnot and basis points accurately', () => {
    expect(formatUgnot(0n)).toBe('0.000000 GNOT');
    expect(formatUgnot(50n)).toBe('0.000050 GNOT');
    expect(formatUgnot(1_500_000n)).toBe('1.500000 GNOT');
    expect(formatUgnot(-2_050_000n)).toBe('-2.050000 GNOT');
    expect(formatBps(3333n)).toBe('33.33%');
    expect(formatBps(5n)).toBe('0.05%');
  });
});

describe('clearinghouse state simulator & invariants', () => {
  it('maintains strict double-entry invariant across full lifecycle', () => {
    let s = createEmptyState(100);
    const v = simCreateVault(s, {
      funder: DEMO_ROSTER.funder,
      title: 'Test Vault',
      summary: 'Lifecycle',
      arbiter: DEMO_ROSTER.arbiter,
      depositUgnot: 500_000n,
    });
    s = v.state;
    expect(verifyAccountingInvariant(s).ok).toBe(true);

    s = simFundVault(s, v.vaultId, DEMO_ROSTER.funder, 1_000_001n);
    expect(verifyAccountingInvariant(s).ok).toBe(true);

    const m = simAddMilestone(s, {
      vaultId: v.vaultId,
      caller: DEMO_ROSTER.funder,
      title: 'M1',
      amountUgnot: 1_000_001n,
      recipients: [
        { address: DEMO_ROSTER.alice, bps: 3334n, role: 'lead' },
        { address: DEMO_ROSTER.bob, bps: 3333n, role: 'backend' },
        { address: DEMO_ROSTER.carol, bps: 3333n, role: 'frontend' },
      ],
    });
    s = m.state;
    expect(verifyAccountingInvariant(s).ok).toBe(true);

    // Non-contributor cannot submit
    expect(() =>
      simSubmitMilestone(s, v.vaultId, m.milestoneId, DEMO_ROSTER.arbiter, 'https://x', 'abc'),
    ).toThrow(/contributor/);

    s = simSubmitMilestone(s, v.vaultId, m.milestoneId, DEMO_ROSTER.bob, 'https://x', 'abc');
    s = simApproveMilestone(s, v.vaultId, m.milestoneId, DEMO_ROSTER.funder);
    expect(verifyAccountingInvariant(s).ok).toBe(true);

    const cA = simClaim(s, DEMO_ROSTER.alice);
    const cB = simClaim(cA.state, DEMO_ROSTER.bob);
    const cC = simClaim(cB.state, DEMO_ROSTER.carol);
    s = cC.state;
    expect(cA.claimedUgnot + cB.claimedUgnot + cC.claimedUgnot).toBe(1_000_001n);

    // Double claim rejected
    expect(() => simClaim(s, DEMO_ROSTER.alice)).toThrow(/no claimable/);

    s = simRefundAvailable(s, v.vaultId, DEMO_ROSTER.funder, 500_000n);
    const inv = verifyAccountingInvariant(s);
    expect(inv.ok).toBe(true);
    expect(inv.trackedLiabilities).toBe(0n);
    expect(inv.dustDrift).toBe(0n);
  });

  it('handles cancel and arbiter dispute resolution safely', () => {
    let s = createSeededDemoState();
    expect(verifyAccountingInvariant(s).ok).toBe(true);

    // Cancel M3 of Vault 1
    s = simCancelMilestone(s, '1', '3', DEMO_ROSTER.funder);
    expect(verifyAccountingInvariant(s).ok).toBe(true);

    // Only arbiter can resolve Vault 2 M1 dispute
    expect(() =>
      simResolveDispute(s, '2', '1', DEMO_ROSTER.funder, 5000n, 'nope'),
    ).toThrow(/arbiter/);

    s = simResolveDispute(s, '2', '1', DEMO_ROSTER.arbiter, 3500n, 'Fair split');
    const inv = verifyAccountingInvariant(s);
    expect(inv.ok).toBe(true);
    expect(inv.dustDrift).toBe(0n);

    // Open dispute on Vault 1 M2 by contributor
    s = simOpenDispute(s, '1', '2', DEMO_ROSTER.alice, 'Waiting on review');
    expect(verifyAccountingInvariant(s).ok).toBe(true);
  });
});

describe('onyxRpc & txBuilder', () => {
  it('round-trips UTF-8 strings through base64 accurately', () => {
    const sample = 'gno.land/r/sys/users:hello-🔥-αβγ';
    expect(base64ToUtf8(utf8ToBase64(sample))).toBe(sample);
  });

  it('parses Tendermint /status and ABCI /abci_query responses', async () => {
    const mockStatusFetch = (async () =>
      new Response(
        JSON.stringify({
          result: {
            node_info: { network: 'onyx-1', moniker: 'rpc-public' },
            sync_info: {
              latest_block_height: '1666042',
              latest_block_time: '2026-12-06T12:30:00Z',
              catching_up: false,
            },
            build_version: 'v1.8.1-rc.1',
          },
        }),
        { status: 200 },
      )) as typeof fetch;

    const status = await fetchChainStatus('https://rpc.onyx.testnets.gno.land:443', mockStatusFetch);
    expect(status.network).toBe('onyx-1');
    expect(status.latestBlockHeight).toBe(1666042);
    expect(status.buildVersion).toBe('v1.8.1-rc.1');

    const mockAbciFetch = (async () =>
      new Response(
        JSON.stringify({
          result: {
            response: {
              ResponseBase: {
                Data: utf8ToBase64('# r/sys/users\nOK'),
                Error: null,
              },
            },
          },
        }),
        { status: 200 },
      )) as typeof fetch;

    const q = await abciQuery('vm/qrender', 'gno.land/r/sys/users:', undefined, mockAbciFetch);
    expect(q.ok).toBe(true);
    expect(q.data).toContain('# r/sys/users');

    const mockErrFetch = (async () =>
      new Response(
        JSON.stringify({
          result: {
            response: {
              ResponseBase: {
                Data: null,
                Error: { '@type': '/vm.InvalidPackageError' },
                Log: '0 errors.go:103 - package "gno.land/r/missing" is not available',
              },
            },
          },
        }),
        { status: 200 },
      )) as typeof fetch;

    const errRes = await abciQuery('vm/qfile', 'gno.land/r/missing', undefined, mockErrFetch);
    expect(errRes.ok).toBe(false);
    expect(errRes.error).toContain('is not available');
  });

  it('builds escaped gnokey addpkg, call, and Adena wallet payloads', () => {
    const addCmd = buildAddPkgCommand({
      pkgPath: 'gno.land/p/g1abc/splits',
      pkgDir: './gno/p/splits',
      keyName: 'mykey',
    });
    expect(addCmd).toContain('gnokey maketx addpkg');
    expect(addCmd).toContain('-chainid "onyx-1"');
    expect(addCmd).toContain('-pkgpath "gno.land/p/g1abc/splits"');

    const callCmd = buildCallCommand({
      cfg: DEFAULT_TX_CONFIG,
      funcName: 'CreateVault',
      args: ['Alpha "Quote" $1', 'Summary', ''],
      sendUgnot: 1_500_000n,
    });
    expect(callCmd).toContain('-send "1500000ugnot"');
    expect(callCmd).toContain('\\"Quote\\"');
    expect(callCmd).toContain('\\$1');

    const adena = buildAdenaMessage({
      caller: DEMO_ROSTER.funder,
      realmPath: 'gno.land/r/g1abc/hearthsplit',
      funcName: 'Claim',
      args: [],
    });
    expect(adena.type).toBe('/vm.m_call');
    expect(adena.value.send).toBe('');
    expect(adena.value.func).toBe('Claim');
  });
});

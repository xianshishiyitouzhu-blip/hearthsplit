// Exact BigInt TypeScript mirror of gno.land/p/hearthsplit/splits and
// gno.land/r/hearthsplit/clearinghouse for deterministic client-side previews,
// invariant verification, and interactive simulation.

export const TOTAL_BPS = 10_000n;
export const MAX_RECIPIENTS = 64;
export const UGNOT_PER_GNOT = 1_000_000n;
export const NATIVE_DENOM = 'ugnot';

export interface Recipient {
  address: string;
  bps: bigint;
  role: string;
}

export interface Allocation {
  address: string;
  amount: bigint;
  bps: bigint;
  role: string;
}

export type MilestoneStatus =
  | 'open'
  | 'submitted'
  | 'approved'
  | 'disputed'
  | 'resolved'
  | 'cancelled';

export interface Milestone {
  id: string;
  vaultId: string;
  title: string;
  amountUgnot: bigint;
  recipients: Recipient[];
  payouts: Allocation[];
  status: MilestoneStatus;
  submittedBy?: string;
  proofUri?: string;
  commitRef?: string;
  disputeBy?: string;
  disputeReason?: string;
  rulingNote?: string;
  refundFunderBps?: bigint;
  funderRefunded?: bigint;
}

export interface Vault {
  id: string;
  title: string;
  summary: string;
  funder: string;
  arbiter: string;
  createdHeight: number;
  totalFundedUgnot: bigint;
  availableUgnot: bigint;
  reservedUgnot: bigint;
  distributedUgnot: bigint;
  refundedUgnot: bigint;
  milestones: Milestone[];
}

export interface ReputationProfile {
  address: string;
  vaultsCreated: number;
  milestonesCompleted: number;
  disputesRuled: number;
  totalFundedUgnot: bigint;
  totalEarnedUgnot: bigint;
  totalClaimedUgnot: bigint;
  roles: string[];
}

export interface ClearinghouseEvent {
  id: number;
  type:
    | 'VaultCreated'
    | 'VaultFunded'
    | 'MilestoneAdded'
    | 'WorkSubmitted'
    | 'MilestoneApproved'
    | 'MilestoneCancelled'
    | 'DisputeOpened'
    | 'DisputeResolved'
    | 'VaultRefunded'
    | 'BalanceClaimed';
  detail: string;
  height: number;
}

export interface ClearinghouseState {
  height: number;
  nextVaultId: number;
  vaults: Vault[];
  claimable: Record<string, bigint>;
  reputation: Record<string, ReputationProfile>;
  totalDepositedUgnot: bigint;
  totalVaultAvailable: bigint;
  totalMilestoneReserved: bigint;
  totalClaimableUgnot: bigint;
  totalDistributedUgnot: bigint;
  totalRefundedUgnot: bigint;
  totalClaimedUgnot: bigint;
  events: ClearinghouseEvent[];
}

export interface InvariantReport {
  ok: boolean;
  trackedLiabilities: bigint;
  recomputedLiabilities: bigint;
  depositedMinusClaimed: bigint;
  dustDrift: bigint;
}

const GNO_ADDR_RE = /^g1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{38}$/;

export function isValidGnoAddress(addr: string): boolean {
  return GNO_ADDR_RE.test(addr.trim());
}

export function validateRecipients(recipients: Recipient[]): void {
  if (recipients.length === 0) {
    throw new Error('splits: at least one recipient is required');
  }
  if (recipients.length > MAX_RECIPIENTS) {
    throw new Error('splits: recipient count exceeds maximum (64)');
  }
  const seen = new Set<string>();
  let sum = 0n;
  for (const r of recipients) {
    const clean = r.address.trim();
    if (!isValidGnoAddress(clean)) {
      throw new Error(`splits: invalid recipient address (${clean || 'empty'})`);
    }
    if (seen.has(clean)) {
      throw new Error(`splits: duplicate recipient address (${clean})`);
    }
    seen.add(clean);
    if (r.bps <= 0n) {
      throw new Error('splits: recipient bps must be positive');
    }
    sum += r.bps;
    if (sum > TOTAL_BPS) {
      throw new Error('splits: recipient bps must sum to 10000');
    }
  }
  if (sum !== TOTAL_BPS) {
    throw new Error(`splits: recipient bps must sum to 10000 (got ${sum.toString()})`);
  }
}

/**
 * Computes exact integer splits using Hamilton's largest-remainder algorithm,
 * matching gno.land/p/hearthsplit/splits.ComputeSplits bit-for-bit.
 */
export function computeSplits(total: bigint, recipients: Recipient[]): Allocation[] {
  if (total < 0n) {
    throw new Error('splits: amount must be non-negative');
  }
  validateRecipients(recipients);

  const n = recipients.length;
  if (total === 0n) {
    return recipients.map((r) => ({
      address: r.address.trim(),
      amount: 0n,
      bps: r.bps,
      role: r.role.trim() || 'contributor',
    }));
  }

  const q = total / TOTAL_BPS;
  const remTotal = total % TOTAL_BPS;

  const allocs: Allocation[] = [];
  const remainders: bigint[] = [];
  let allocated = 0n;

  for (let i = 0; i < n; i++) {
    const r = recipients[i];
    const remProd = remTotal * r.bps;
    const base = q * r.bps + remProd / TOTAL_BPS;
    const rem = remProd % TOTAL_BPS;

    allocs.push({
      address: r.address.trim(),
      amount: base,
      bps: r.bps,
      role: r.role.trim() || 'contributor',
    });
    remainders.push(rem);
    allocated += base;
  }

  const leftover = Number(total - allocated);
  if (leftover > 0) {
    const order = Array.from({ length: n }, (_, i) => i);
    order.sort((a, b) => {
      if (remainders[a] !== remainders[b]) {
        return remainders[a] > remainders[b] ? -1 : 1;
      }
      if (recipients[a].bps !== recipients[b].bps) {
        return recipients[a].bps > recipients[b].bps ? -1 : 1;
      }
      return a - b;
    });
    for (let k = 0; k < leftover; k++) {
      allocs[order[k]].amount += 1n;
    }
  }

  return allocs;
}

/**
 * Splits a disputed milestone between funder refund and contributor roster,
 * strictly conserving funderRefund + sum(allocs) === total.
 */
export function computeDisputeSplit(
  total: bigint,
  refundFunderBps: bigint,
  recipients: Recipient[],
): { funderRefund: bigint; contributorAllocs: Allocation[] } {
  if (total < 0n) {
    throw new Error('splits: amount must be non-negative');
  }
  if (refundFunderBps < 0n || refundFunderBps > TOTAL_BPS) {
    throw new Error('splits: refundFunderBps must be between 0 and 10000');
  }
  validateRecipients(recipients);

  let funderRefund = 0n;
  if (refundFunderBps === TOTAL_BPS) {
    funderRefund = total;
  } else if (refundFunderBps > 0n) {
    const q = total / TOTAL_BPS;
    const rem = total % TOTAL_BPS;
    funderRefund = q * refundFunderBps + (rem * refundFunderBps) / TOTAL_BPS;
  }

  const contributorPool = total - funderRefund;
  const contributorAllocs = computeSplits(contributorPool, recipients);
  return { funderRefund, contributorAllocs };
}

export function formatUgnot(ugnot: bigint): string {
  const neg = ugnot < 0n;
  const mag = neg ? -ugnot : ugnot;
  const whole = mag / UGNOT_PER_GNOT;
  const frac = (mag % UGNOT_PER_GNOT).toString().padStart(6, '0');
  return `${neg ? '-' : ''}${whole.toString()}.${frac} GNOT`;
}

export function formatBps(bps: bigint): string {
  const neg = bps < 0n;
  const mag = neg ? -bps : bps;
  const whole = mag / 100n;
  const frac = (mag % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole.toString()}.${frac}%`;
}

export function shortAddress(addr: string): string {
  if (addr.length <= 16) return addr;
  return `${addr.slice(0, 10)}...${addr.slice(-5)}`;
}

// --- Stateful local simulator mirroring r/hearthsplit ---

function cloneState(s: ClearinghouseState): ClearinghouseState {
  return {
    ...s,
    vaults: s.vaults.map((v) => ({
      ...v,
      milestones: v.milestones.map((m) => ({
        ...m,
        recipients: m.recipients.map((r) => ({ ...r })),
        payouts: m.payouts.map((p) => ({ ...p })),
      })),
    })),
    claimable: { ...s.claimable },
    reputation: Object.fromEntries(
      Object.entries(s.reputation).map(([k, p]) => [k, { ...p, roles: [...p.roles] }]),
    ),
    events: [...s.events],
  };
}

function ensureRep(s: ClearinghouseState, address: string, role?: string): ReputationProfile {
  if (!s.reputation[address]) {
    s.reputation[address] = {
      address,
      vaultsCreated: 0,
      milestonesCompleted: 0,
      disputesRuled: 0,
      totalFundedUgnot: 0n,
      totalEarnedUgnot: 0n,
      totalClaimedUgnot: 0n,
      roles: [],
    };
  }
  const prof = s.reputation[address];
  if (role && !prof.roles.includes(role)) {
    prof.roles.push(role);
  }
  return prof;
}

function pushEvent(
  s: ClearinghouseState,
  type: ClearinghouseEvent['type'],
  detail: string,
): void {
  s.height += 1;
  s.events.unshift({
    id: s.events.length + 1,
    type,
    detail,
    height: s.height,
  });
}

export function createEmptyState(startHeight = 1_666_000): ClearinghouseState {
  return {
    height: startHeight,
    nextVaultId: 1,
    vaults: [],
    claimable: {},
    reputation: {},
    totalDepositedUgnot: 0n,
    totalVaultAvailable: 0n,
    totalMilestoneReserved: 0n,
    totalClaimableUgnot: 0n,
    totalDistributedUgnot: 0n,
    totalRefundedUgnot: 0n,
    totalClaimedUgnot: 0n,
    events: [],
  };
}

// Valid Bech32 lowercase character-set addresses for deterministic demo vaults.
export const DEMO_ROSTER = {
  funder: 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5',
  arbiter: 'g1us8428u2a5satrlxzagqqa5m6vmuze025anjlj',
  alice: 'g1v96hg6r0wgc47h6lta047h6lta047h6l227x8z',
  bob: 'g1wdjkuer9wgc47h6lta047h6lta047h6l56jtjc',
  carol: 'g1wfjkx6tsd9jkuap3ta047h6lta047h6lkk20gv',
};

export function simCreateVault(
  state: ClearinghouseState,
  params: {
    funder: string;
    title: string;
    summary: string;
    arbiter: string;
    depositUgnot: bigint;
  },
): { state: ClearinghouseState; vaultId: string } {
  const title = params.title.trim();
  if (!title || title.length > 120) {
    throw new Error('title must be between 1 and 120 characters');
  }
  if (!isValidGnoAddress(params.funder)) {
    throw new Error('invalid funder address');
  }
  const arbiter = params.arbiter.trim();
  if (arbiter) {
    if (!isValidGnoAddress(arbiter)) throw new Error('invalid arbiter address');
    if (arbiter === params.funder.trim()) {
      throw new Error('arbiter cannot be the same address as funder');
    }
  }
  if (params.depositUgnot < 0n) {
    throw new Error('deposit must be non-negative');
  }

  const s = cloneState(state);
  const id = String(s.nextVaultId++);
  s.vaults.push({
    id,
    title,
    summary: params.summary.trim(),
    funder: params.funder.trim(),
    arbiter,
    createdHeight: s.height + 1,
    totalFundedUgnot: params.depositUgnot,
    availableUgnot: params.depositUgnot,
    reservedUgnot: 0n,
    distributedUgnot: 0n,
    refundedUgnot: 0n,
    milestones: [],
  });
  s.totalDepositedUgnot += params.depositUgnot;
  s.totalVaultAvailable += params.depositUgnot;

  const rep = ensureRep(s, params.funder.trim(), 'funder');
  rep.vaultsCreated += 1;
  rep.totalFundedUgnot += params.depositUgnot;

  pushEvent(
    s,
    'VaultCreated',
    `Vault #${id} "${title}" funded with ${formatUgnot(params.depositUgnot)}`,
  );
  return { state: s, vaultId: id };
}

export function simFundVault(
  state: ClearinghouseState,
  vaultId: string,
  sender: string,
  amountUgnot: bigint,
): ClearinghouseState {
  if (amountUgnot <= 0n) throw new Error('must send positive ugnot amount');
  if (!isValidGnoAddress(sender)) throw new Error('invalid sender address');

  const s = cloneState(state);
  const v = s.vaults.find((x) => x.id === vaultId);
  if (!v) throw new Error(`vault not found: ${vaultId}`);

  v.totalFundedUgnot += amountUgnot;
  v.availableUgnot += amountUgnot;
  s.totalDepositedUgnot += amountUgnot;
  s.totalVaultAvailable += amountUgnot;

  const rep = ensureRep(s, sender.trim(), 'funder');
  rep.totalFundedUgnot += amountUgnot;

  pushEvent(s, 'VaultFunded', `Vault #${vaultId} +${formatUgnot(amountUgnot)}`);
  return s;
}

export function simAddMilestone(
  state: ClearinghouseState,
  params: {
    vaultId: string;
    caller: string;
    title: string;
    amountUgnot: bigint;
    recipients: Recipient[];
  },
): { state: ClearinghouseState; milestoneId: string } {
  const s = cloneState(state);
  const v = s.vaults.find((x) => x.id === params.vaultId);
  if (!v) throw new Error(`vault not found: ${params.vaultId}`);
  if (params.caller.trim() !== v.funder) {
    throw new Error('only vault funder can add milestones');
  }
  const title = params.title.trim();
  if (!title) throw new Error('milestone title is required');
  if (params.amountUgnot <= 0n) throw new Error('milestone amount must be positive');
  if (v.availableUgnot < params.amountUgnot) {
    throw new Error('insufficient available vault balance for milestone');
  }
  validateRecipients(params.recipients);
  if (v.arbiter && params.recipients.some((r) => r.address.trim() === v.arbiter)) {
    throw new Error('vault arbiter cannot be a milestone recipient');
  }

  const mid = String(v.milestones.length + 1);
  v.milestones.push({
    id: mid,
    vaultId: v.id,
    title,
    amountUgnot: params.amountUgnot,
    recipients: params.recipients.map((r) => ({
      address: r.address.trim(),
      bps: r.bps,
      role: r.role.trim() || 'contributor',
    })),
    payouts: [],
    status: 'open',
  });

  v.availableUgnot -= params.amountUgnot;
  v.reservedUgnot += params.amountUgnot;
  s.totalVaultAvailable -= params.amountUgnot;
  s.totalMilestoneReserved += params.amountUgnot;

  pushEvent(
    s,
    'MilestoneAdded',
    `Vault #${v.id} M#${mid} "${title}" reserved ${formatUgnot(params.amountUgnot)} (${params.recipients.length} splits)`,
  );
  return { state: s, milestoneId: mid };
}

export function simSubmitMilestone(
  state: ClearinghouseState,
  vaultId: string,
  milestoneId: string,
  caller: string,
  proofUri: string,
  commitRef: string,
): ClearinghouseState {
  const s = cloneState(state);
  const v = s.vaults.find((x) => x.id === vaultId);
  if (!v) throw new Error(`vault not found: ${vaultId}`);
  const m = v.milestones.find((x) => x.id === milestoneId);
  if (!m) throw new Error(`milestone not found: ${milestoneId}`);
  if (!m.recipients.some((r) => r.address === caller.trim())) {
    throw new Error('only a listed milestone contributor can submit work');
  }
  if (m.status !== 'open') throw new Error('milestone must be open to submit work');
  if (!proofUri.trim()) throw new Error('proof URI is required');

  m.status = 'submitted';
  m.submittedBy = caller.trim();
  m.proofUri = proofUri.trim();
  m.commitRef = commitRef.trim();

  pushEvent(s, 'WorkSubmitted', `Vault #${v.id} M#${m.id} submitted (${commitRef || 'no ref'})`);
  return s;
}

export function simApproveMilestone(
  state: ClearinghouseState,
  vaultId: string,
  milestoneId: string,
  caller: string,
): ClearinghouseState {
  const s = cloneState(state);
  const v = s.vaults.find((x) => x.id === vaultId);
  if (!v) throw new Error(`vault not found: ${vaultId}`);
  const m = v.milestones.find((x) => x.id === milestoneId);
  if (!m) throw new Error(`milestone not found: ${milestoneId}`);
  if (caller.trim() !== v.funder) throw new Error('only vault funder can approve milestones');
  if (m.status !== 'submitted') throw new Error('milestone must be submitted before approval');

  const allocs = computeSplits(m.amountUgnot, m.recipients);
  m.status = 'approved';
  m.payouts = allocs;

  v.reservedUgnot -= m.amountUgnot;
  v.distributedUgnot += m.amountUgnot;
  s.totalMilestoneReserved -= m.amountUgnot;
  s.totalDistributedUgnot += m.amountUgnot;

  for (const a of allocs) {
    if (a.amount > 0n) {
      s.claimable[a.address] = (s.claimable[a.address] ?? 0n) + a.amount;
      s.totalClaimableUgnot += a.amount;
    }
    const rep = ensureRep(s, a.address, a.role);
    rep.milestonesCompleted += 1;
    rep.totalEarnedUgnot += a.amount;
  }

  pushEvent(
    s,
    'MilestoneApproved',
    `Vault #${v.id} M#${m.id} approved -> ${formatUgnot(m.amountUgnot)} split across ${allocs.length} recipients`,
  );
  return s;
}

export function simCancelMilestone(
  state: ClearinghouseState,
  vaultId: string,
  milestoneId: string,
  caller: string,
): ClearinghouseState {
  const s = cloneState(state);
  const v = s.vaults.find((x) => x.id === vaultId);
  if (!v) throw new Error(`vault not found: ${vaultId}`);
  const m = v.milestones.find((x) => x.id === milestoneId);
  if (!m) throw new Error(`milestone not found: ${milestoneId}`);
  if (caller.trim() !== v.funder) throw new Error('only vault funder can cancel milestones');
  if (m.status !== 'open') throw new Error('only open milestones can be cancelled');

  m.status = 'cancelled';
  v.reservedUgnot -= m.amountUgnot;
  v.availableUgnot += m.amountUgnot;
  s.totalMilestoneReserved -= m.amountUgnot;
  s.totalVaultAvailable += m.amountUgnot;

  pushEvent(s, 'MilestoneCancelled', `Vault #${v.id} M#${m.id} cancelled -> released ${formatUgnot(m.amountUgnot)}`);
  return s;
}

export function simOpenDispute(
  state: ClearinghouseState,
  vaultId: string,
  milestoneId: string,
  caller: string,
  reason: string,
): ClearinghouseState {
  const s = cloneState(state);
  const v = s.vaults.find((x) => x.id === vaultId);
  if (!v) throw new Error(`vault not found: ${vaultId}`);
  const m = v.milestones.find((x) => x.id === milestoneId);
  if (!m) throw new Error(`milestone not found: ${milestoneId}`);
  if (!v.arbiter) throw new Error('vault has no arbiter configured for disputes');
  const isContrib = m.recipients.some((r) => r.address === caller.trim());
  if (caller.trim() !== v.funder && !isContrib) {
    throw new Error('only funder or listed contributor can open a dispute');
  }
  if (m.status !== 'open' && m.status !== 'submitted') {
    throw new Error('milestone cannot be disputed in its current status');
  }
  if (!reason.trim()) throw new Error('dispute reason is required');

  m.status = 'disputed';
  m.disputeBy = caller.trim();
  m.disputeReason = reason.trim();

  pushEvent(s, 'DisputeOpened', `Vault #${v.id} M#${m.id} disputed: "${reason.trim()}"`);
  return s;
}

export function simResolveDispute(
  state: ClearinghouseState,
  vaultId: string,
  milestoneId: string,
  caller: string,
  refundFunderBps: bigint,
  rulingNote: string,
): ClearinghouseState {
  const s = cloneState(state);
  const v = s.vaults.find((x) => x.id === vaultId);
  if (!v) throw new Error(`vault not found: ${vaultId}`);
  const m = v.milestones.find((x) => x.id === milestoneId);
  if (!m) throw new Error(`milestone not found: ${milestoneId}`);
  if (!v.arbiter || caller.trim() !== v.arbiter) {
    throw new Error('only vault arbiter can resolve disputes');
  }
  if (m.status !== 'disputed') throw new Error('milestone is not disputed');
  if (!rulingNote.trim()) throw new Error('ruling note is required');

  const { funderRefund, contributorAllocs } = computeDisputeSplit(
    m.amountUgnot,
    refundFunderBps,
    m.recipients,
  );
  const contribSum = contributorAllocs.reduce((acc, a) => acc + a.amount, 0n);

  m.status = 'resolved';
  m.refundFunderBps = refundFunderBps;
  m.funderRefunded = funderRefund;
  m.payouts = contributorAllocs;
  m.rulingNote = rulingNote.trim();

  v.reservedUgnot -= m.amountUgnot;
  v.availableUgnot += funderRefund;
  v.distributedUgnot += contribSum;
  s.totalMilestoneReserved -= m.amountUgnot;
  s.totalVaultAvailable += funderRefund;
  s.totalDistributedUgnot += contribSum;

  for (const a of contributorAllocs) {
    if (a.amount > 0n) {
      s.claimable[a.address] = (s.claimable[a.address] ?? 0n) + a.amount;
      s.totalClaimableUgnot += a.amount;
      const rep = ensureRep(s, a.address, a.role);
      rep.milestonesCompleted += 1;
      rep.totalEarnedUgnot += a.amount;
    }
  }
  const arbRep = ensureRep(s, caller.trim(), 'arbiter');
  arbRep.disputesRuled += 1;

  pushEvent(
    s,
    'DisputeResolved',
    `Vault #${v.id} M#${m.id} ruled ${formatBps(refundFunderBps)} refund (${formatUgnot(funderRefund)}) / contributors ${formatUgnot(contribSum)}`,
  );
  return s;
}

export function simClaim(state: ClearinghouseState, caller: string): {
  state: ClearinghouseState;
  claimedUgnot: bigint;
} {
  const s = cloneState(state);
  const key = caller.trim();
  const amt = s.claimable[key] ?? 0n;
  if (amt <= 0n) throw new Error('no claimable balance for caller');

  delete s.claimable[key];
  s.totalClaimableUgnot -= amt;
  s.totalClaimedUgnot += amt;

  const rep = ensureRep(s, key);
  rep.totalClaimedUgnot += amt;

  pushEvent(s, 'BalanceClaimed', `${shortAddress(key)} claimed ${formatUgnot(amt)}`);
  return { state: s, claimedUgnot: amt };
}

export function simRefundAvailable(
  state: ClearinghouseState,
  vaultId: string,
  caller: string,
  amountUgnot: bigint,
): ClearinghouseState {
  const s = cloneState(state);
  const v = s.vaults.find((x) => x.id === vaultId);
  if (!v) throw new Error(`vault not found: ${vaultId}`);
  if (caller.trim() !== v.funder) throw new Error('only vault funder can refund available balance');
  if (amountUgnot <= 0n) throw new Error('refund amount must be positive');
  if (v.availableUgnot < amountUgnot) throw new Error('refund exceeds available vault balance');

  v.availableUgnot -= amountUgnot;
  v.refundedUgnot += amountUgnot;
  s.totalVaultAvailable -= amountUgnot;
  s.totalRefundedUgnot += amountUgnot;
  s.totalClaimedUgnot += amountUgnot;

  pushEvent(s, 'VaultRefunded', `Vault #${v.id} refunded ${formatUgnot(amountUgnot)} to funder`);
  return s;
}

export function verifyAccountingInvariant(s: ClearinghouseState): InvariantReport {
  let sumAvail = 0n;
  let sumReserved = 0n;
  for (const v of s.vaults) {
    sumAvail += v.availableUgnot;
    for (const m of v.milestones) {
      if (m.status === 'open' || m.status === 'submitted' || m.status === 'disputed') {
        sumReserved += m.amountUgnot;
      }
    }
  }
  const sumClaimable = Object.values(s.claimable).reduce((acc, v) => acc + v, 0n);
  const recomputed = sumAvail + sumReserved + sumClaimable;
  const tracked = s.totalVaultAvailable + s.totalMilestoneReserved + s.totalClaimableUgnot;
  const depositedMinusClaimed = s.totalDepositedUgnot - s.totalClaimedUgnot;
  const dustDrift = depositedMinusClaimed - recomputed;

  const ok =
    sumAvail === s.totalVaultAvailable &&
    sumReserved === s.totalMilestoneReserved &&
    sumClaimable === s.totalClaimableUgnot &&
    recomputed === tracked &&
    dustDrift === 0n;

  return {
    ok,
    trackedLiabilities: tracked,
    recomputedLiabilities: recomputed,
    depositedMinusClaimed,
    dustDrift,
  };
}

export function createSeededDemoState(startHeight = 1_666_000): ClearinghouseState {
  let s = createEmptyState(startHeight);

  const v1 = simCreateVault(s, {
    funder: DEMO_ROSTER.funder,
    title: 'Tavern Relayer & Indexer Sprint',
    summary: 'Open-source Onyx testnet relayer, ABCI decoder, and gnoweb Markdown dashboard.',
    arbiter: DEMO_ROSTER.arbiter,
    depositUgnot: 5_000_003n,
  });
  s = v1.state;

  const m1 = simAddMilestone(s, {
    vaultId: v1.vaultId,
    caller: DEMO_ROSTER.funder,
    title: 'M1: Core Pure Split Package (Zero-Dust Math)',
    amountUgnot: 1_000_001n,
    recipients: [
      { address: DEMO_ROSTER.alice, bps: 3334n, role: 'lead' },
      { address: DEMO_ROSTER.bob, bps: 3333n, role: 'backend' },
      { address: DEMO_ROSTER.carol, bps: 3333n, role: 'frontend' },
    ],
  });
  s = m1.state;
  s = simSubmitMilestone(
    s,
    v1.vaultId,
    m1.milestoneId,
    DEMO_ROSTER.alice,
    'https://github.com/xianshishiyitouzhu-blip/hearthsplit/tree/main/gno/p/splits',
    'f1a9c2e',
  );
  s = simApproveMilestone(s, v1.vaultId, m1.milestoneId, DEMO_ROSTER.funder);

  const m2 = simAddMilestone(s, {
    vaultId: v1.vaultId,
    caller: DEMO_ROSTER.funder,
    title: 'M2: Clearinghouse Realm & Security Guard Suite',
    amountUgnot: 2_500_001n,
    recipients: [
      { address: DEMO_ROSTER.alice, bps: 5000n, role: 'lead' },
      { address: DEMO_ROSTER.bob, bps: 3000n, role: 'security' },
      { address: DEMO_ROSTER.carol, bps: 2000n, role: 'ux' },
    ],
  });
  s = m2.state;
  s = simSubmitMilestone(
    s,
    v1.vaultId,
    m2.milestoneId,
    DEMO_ROSTER.bob,
    'https://github.com/xianshishiyitouzhu-blip/hearthsplit/tree/main/gno/r/hearthsplit',
    '8b3e41d',
  );

  const m3 = simAddMilestone(s, {
    vaultId: v1.vaultId,
    caller: DEMO_ROSTER.funder,
    title: 'M3: Fuzz Audit & Documentation Polish',
    amountUgnot: 1_000_000n,
    recipients: [
      { address: DEMO_ROSTER.bob, bps: 6000n, role: 'auditor' },
      { address: DEMO_ROSTER.carol, bps: 4000n, role: 'docs' },
    ],
  });
  s = m3.state;

  const v2 = simCreateVault(s, {
    funder: DEMO_ROSTER.funder,
    title: 'Guild Art & Lore Pack',
    summary: 'Commissioned SVG banners and tavern quest graphics with arbiter protection.',
    arbiter: DEMO_ROSTER.arbiter,
    depositUgnot: 2_000_000n,
  });
  s = v2.state;

  const v2m1 = simAddMilestone(s, {
    vaultId: v2.vaultId,
    caller: DEMO_ROSTER.funder,
    title: 'Vector Crest & Markdown Badges',
    amountUgnot: 1_200_007n,
    recipients: [
      { address: DEMO_ROSTER.carol, bps: 7500n, role: 'artist' },
      { address: DEMO_ROSTER.alice, bps: 2500n, role: 'integrator' },
    ],
  });
  s = v2m1.state;
  s = simSubmitMilestone(
    s,
    v2.vaultId,
    v2m1.milestoneId,
    DEMO_ROSTER.carol,
    'ipfs://bafybeihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku',
    'art-v1',
  );
  s = simOpenDispute(
    s,
    v2.vaultId,
    v2m1.milestoneId,
    DEMO_ROSTER.funder,
    'Dark-mode SVG variant still missing; requesting partial arbiter split.',
  );

  return s;
}

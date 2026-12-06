// Live Gno.land Onyx Testnet (onyx-1) Tendermint JSON-RPC / ABCI query client.

export const DEFAULT_ONYX_RPC = 'https://rpc.onyx.testnets.gno.land:443';
export const DEFAULT_ONYX_CHAIN_ID = 'onyx-1';
export const DEFAULT_ONYX_GNOWEB = 'https://onyx.testnets.gno.land';

export interface ChainStatus {
  network: string;
  moniker: string;
  buildVersion: string;
  latestBlockHeight: number;
  latestBlockTime: string;
  catchingUp: boolean;
  latencyMs: number;
}

export interface AbciQueryResult {
  ok: boolean;
  data: string;
  error?: string;
}

export function utf8ToBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToUtf8(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function normalizeRpcUrl(rpcUrl: string): string {
  return rpcUrl.trim().replace(/\/+$/, '');
}

export async function fetchChainStatus(
  rpcUrl = DEFAULT_ONYX_RPC,
  fetchImpl: typeof fetch = fetch,
): Promise<ChainStatus> {
  const base = normalizeRpcUrl(rpcUrl);
  const started = Date.now();
  const res = await fetchImpl(`${base}/status`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`RPC /status failed with HTTP ${res.status}`);
  }
  const payload = (await res.json()) as {
    result?: {
      node_info?: { network?: string; moniker?: string };
      sync_info?: {
        latest_block_height?: string;
        latest_block_time?: string;
        catching_up?: boolean;
      };
      build_version?: string;
    };
    error?: { message?: string; data?: string };
  };
  if (payload.error) {
    throw new Error(payload.error.data || payload.error.message || 'RPC error');
  }
  const r = payload.result;
  return {
    network: r?.node_info?.network ?? 'unknown',
    moniker: r?.node_info?.moniker ?? 'unknown',
    buildVersion: r?.build_version ?? 'unknown',
    latestBlockHeight: Number(r?.sync_info?.latest_block_height ?? 0),
    latestBlockTime: r?.sync_info?.latest_block_time ?? '',
    catchingUp: Boolean(r?.sync_info?.catching_up),
    latencyMs: Date.now() - started,
  };
}

export async function abciQuery(
  path: 'vm/qrender' | 'vm/qfuncs' | 'vm/qfile' | 'vm/qeval',
  dataStr: string,
  rpcUrl = DEFAULT_ONYX_RPC,
  fetchImpl: typeof fetch = fetch,
): Promise<AbciQueryResult> {
  const base = normalizeRpcUrl(rpcUrl);
  const encodedPath = encodeURIComponent(`"${path}"`);
  const encodedData = encodeURIComponent(`"${utf8ToBase64(dataStr)}"`);
  const url = `${base}/abci_query?path=${encodedPath}&data=${encodedData}`;

  const res = await fetchImpl(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    return { ok: false, data: '', error: `HTTP ${res.status}` };
  }
  const json = (await res.json()) as {
    result?: {
      response?: {
        ResponseBase?: {
          Data?: string | null;
          Error?: { '@type'?: string } | null;
          Log?: string;
        };
      };
    };
    error?: { message?: string; data?: string };
  };

  if (json.error) {
    return {
      ok: false,
      data: '',
      error: json.error.data || json.error.message || 'JSON-RPC error',
    };
  }

  const rb = json.result?.response?.ResponseBase;
  if (rb?.Error) {
    const firstLine = (rb.Log ?? '')
      .split('\n')
      .find((l) => l.includes(' - '))
      ?.trim();
    return {
      ok: false,
      data: '',
      error: firstLine || rb.Error['@type'] || 'ABCI query failed',
    };
  }
  if (!rb?.Data) {
    return { ok: true, data: '' };
  }
  return { ok: true, data: base64ToUtf8(rb.Data) };
}

export function queryRealmRender(
  pkgPath: string,
  renderPath = '',
  rpcUrl = DEFAULT_ONYX_RPC,
  fetchImpl: typeof fetch = fetch,
): Promise<AbciQueryResult> {
  const cleanPkg = pkgPath.trim().replace(/:.*$/, '');
  const cleanRoute = renderPath.trim().replace(/^\/+/, '');
  return abciQuery('vm/qrender', `${cleanPkg}:${cleanRoute}`, rpcUrl, fetchImpl);
}

export function queryRealmFuncs(
  pkgPath: string,
  rpcUrl = DEFAULT_ONYX_RPC,
  fetchImpl: typeof fetch = fetch,
): Promise<AbciQueryResult> {
  return abciQuery('vm/qfuncs', pkgPath.trim(), rpcUrl, fetchImpl);
}

export function queryPackageFiles(
  pkgPath: string,
  rpcUrl = DEFAULT_ONYX_RPC,
  fetchImpl: typeof fetch = fetch,
): Promise<AbciQueryResult> {
  return abciQuery('vm/qfile', pkgPath.trim(), rpcUrl, fetchImpl);
}

export function queryPackageEval(
  pkgPath: string,
  expr: string,
  rpcUrl = DEFAULT_ONYX_RPC,
  fetchImpl: typeof fetch = fetch,
): Promise<AbciQueryResult> {
  return abciQuery('vm/qeval', `${pkgPath.trim()}.${expr.trim()}`, rpcUrl, fetchImpl);
}

export const PRESET_ONYX_PACKAGES = [
  { label: 'System Users Realm (live)', path: 'gno.land/r/sys/users', route: '' },
  { label: 'Pure AVL Tree v0 (live)', path: 'gno.land/p/nt/avl/v0', route: '' },
  { label: 'Pure Mux Router v0 (live)', path: 'gno.land/p/nt/mux/v0', route: '' },
  { label: 'Pure GRC20 v0 (live)', path: 'gno.land/p/nt/grc20/v0', route: '' },
];

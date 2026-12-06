// Copy-ready gnokey CLI command builders & Adena wallet message builders
// targeting Gno.land Onyx Testnet (onyx-1).

import { DEFAULT_ONYX_CHAIN_ID, DEFAULT_ONYX_RPC } from './onyxRpc';

export interface TxTargetConfig {
  chainId: string;
  rpcUrl: string;
  keyName: string;
  realmPath: string;
  gasFee: string;
  gasWanted: string;
}

export const DEFAULT_TX_CONFIG: TxTargetConfig = {
  chainId: DEFAULT_ONYX_CHAIN_ID,
  rpcUrl: DEFAULT_ONYX_RPC,
  keyName: 'mykey',
  realmPath: 'gno.land/r/g1youraddress/hearthsplit/clearinghouse',
  gasFee: '1000000ugnot',
  gasWanted: '10000000',
};

export function shellQuote(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$');
  return `"${escaped}"`;
}

export function buildAddPkgCommand(params: {
  pkgPath: string;
  pkgDir: string;
  keyName: string;
  chainId?: string;
  rpcUrl?: string;
  gasFee?: string;
  gasWanted?: string;
  maxDeposit?: string;
}): string {
  const chainId = params.chainId || DEFAULT_ONYX_CHAIN_ID;
  const rpcUrl = params.rpcUrl || DEFAULT_ONYX_RPC;
  const gasFee = params.gasFee || '1000000ugnot';
  const gasWanted = params.gasWanted || '15000000';
  const maxDeposit = params.maxDeposit || '20000000ugnot';

  return [
    'gnokey maketx addpkg',
    `  -pkgpath ${shellQuote(params.pkgPath)}`,
    `  -pkgdir ${shellQuote(params.pkgDir)}`,
    `  -gas-fee ${shellQuote(gasFee)}`,
    `  -gas-wanted ${shellQuote(gasWanted)}`,
    `  -max-deposit ${shellQuote(maxDeposit)}`,
    `  -broadcast`,
    `  -chainid ${shellQuote(chainId)}`,
    `  -remote ${shellQuote(rpcUrl)}`,
    `  ${shellQuote(params.keyName)}`,
  ].join(' \\\n');
}

export function buildCallCommand(params: {
  cfg: TxTargetConfig;
  funcName: string;
  args: string[];
  sendUgnot?: bigint;
}): string {
  const lines = [
    'gnokey maketx call',
    `  -pkgpath ${shellQuote(params.cfg.realmPath)}`,
    `  -func ${shellQuote(params.funcName)}`,
  ];
  for (const arg of params.args) {
    lines.push(`  -args ${shellQuote(arg)}`);
  }
  if (params.sendUgnot && params.sendUgnot > 0n) {
    lines.push(`  -send ${shellQuote(`${params.sendUgnot.toString()}ugnot`)}`);
  }
  lines.push(
    `  -gas-fee ${shellQuote(params.cfg.gasFee)}`,
    `  -gas-wanted ${shellQuote(params.cfg.gasWanted)}`,
    `  -broadcast`,
    `  -chainid ${shellQuote(params.cfg.chainId)}`,
    `  -remote ${shellQuote(params.cfg.rpcUrl)}`,
    `  ${shellQuote(params.cfg.keyName)}`,
  );
  return lines.join(' \\\n');
}

export interface AdenaContractMessage {
  type: '/vm.m_call';
  value: {
    caller: string;
    send: string;
    pkg_path: string;
    func: string;
    args: string[];
  };
}

export function buildAdenaMessage(params: {
  caller: string;
  realmPath: string;
  funcName: string;
  args: string[];
  sendUgnot?: bigint;
}): AdenaContractMessage {
  return {
    type: '/vm.m_call',
    value: {
      caller: params.caller.trim(),
      send: params.sendUgnot && params.sendUgnot > 0n ? `${params.sendUgnot.toString()}ugnot` : '',
      pkg_path: params.realmPath.trim(),
      func: params.funcName,
      args: params.args,
    },
  };
}

export interface AdenaProvider {
  AddEstablish(siteName: string): Promise<{ status: string; message?: string }>;
  GetAccount(): Promise<{ status: string; data?: { address?: string; coins?: string } }>;
  DoContract(req: {
    messages: AdenaContractMessage[];
    gasFee?: number;
    gasWanted?: number;
    memo?: string;
  }): Promise<{ status: string; message?: string; data?: { hash?: string } }>;
}

declare global {
  interface Window {
    adena?: AdenaProvider;
  }
}

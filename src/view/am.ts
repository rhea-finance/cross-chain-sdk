import { config_near } from "../config";
import { query_on_near, view_on_near } from "../chains";
import { format_wallet } from "../utils/chainsUtil";
import { IChain, IWallet } from "../types/chains";
import {
  IMcaWalletEntry,
  findWalletNotListedByMca,
  isMcaWalletEntry,
} from "./mcaBinding";

export async function getMcaByWallet({
  chain,
  identityKey,
}: {
  chain: IChain;
  identityKey: string;
}) {
  const w = format_wallet({
    chain,
    identityKey,
  });
  const res = await view_on_near({
    contractId: config_near.AM_CONTRACT,
    methodName: "get_mca_by_wallet",
    args: {
      wallet: w,
    },
  });
  return res;
}

/**
 * The wallets an MCA lists itself (its `get_wallets`). `getListWalletsByMca`
 * returns what the Account Manager has on record for the MCA instead.
 * Throws when the list cannot be read.
 */
export async function getMcaWallets(mca: string): Promise<IMcaWalletEntry[]> {
  const res = await view_on_near({
    contractId: mca,
    methodName: "get_wallets",
  });
  if (!Array.isArray(res))
    throw new Error(
      `Unable to read the wallets of ${mca || "the cross-chain account"}`
    );
  return res;
}

/**
 * Whether `mca` lists `wallet` (as `format_wallet` returns it) among its own.
 * Checks an MCA id that did not come from `getMcaByWallet`, such as the
 * `mca_id` returned by `getZcashResponseDataByAddress`.
 */
export async function isWalletListedByMca({
  mca,
  wallet,
}: {
  mca: string;
  wallet: IWallet | IMcaWalletEntry;
}): Promise<boolean> {
  if (!isMcaWalletEntry(wallet))
    throw new Error("The wallet to check is not valid");
  const missing = await findWalletNotListedByMca({
    mca,
    wallets: [wallet],
    readWallets: getMcaWallets,
  });
  return !missing;
}

/** The wallets the Account Manager has on record for an MCA. */
export async function getListWalletsByMca(mca: string) {
  const res = await view_on_near({
    contractId: config_near.AM_CONTRACT,
    methodName: "list_wallets_by_mca",
    args: {
      mca_id: mca,
    },
  });
  return res;
}

/**
 * The code hash the Account Manager deploys MCAs with now, or null when it
 * cannot be read.
 */
export async function getLatestMcaWasmCodeHash(): Promise<string | null> {
  const hash = await view_on_near({
    contractId: config_near.AM_CONTRACT,
    methodName: "get_latest_mca_wasm_code_hash",
  });
  return typeof hash === "string" ? hash.trim() || null : null;
}

/** The hash of the code an MCA runs, or null when it has no contract. */
export async function getMcaContractHash(mca: string): Promise<string | null> {
  const state = await query_on_near<{
    block_hash: string;
    code_hash: string;
    global_contract_hash?: string | null;
    global_contract_account_id?: string | null;
  }>({
    request_type: "view_account",
    finality: "final",
    account_id: mca,
  });
  // A global contract referenced by hash leaves the local code hash empty.
  if (state.global_contract_hash) return state.global_contract_hash;
  if (state.global_contract_account_id) {
    const code = await query_on_near<{ hash: string }>({
      request_type: "view_code",
      block_id: state.block_hash,
      account_id: mca,
    });
    return code.hash;
  }
  return state.code_hash === "11111111111111111111111111111111"
    ? null
    : state.code_hash;
}

/**
 * Whether the MCA runs older code than the Account Manager deploys now.
 *
 * The Account Manager only adds a wallet to an MCA on the latest code, so an
 * MCA for which this is true has to be upgraded first (see
 * `prepareBusinessDataOnUpgradeMca`). False when either hash cannot be read:
 * the contract still refuses an old MCA.
 */
export async function isMcaUpgradeRequired(mca: string): Promise<boolean> {
  const [contractHash, latestHash] = await Promise.all([
    getMcaContractHash(mca),
    getLatestMcaWasmCodeHash(),
  ]);
  return !!contractHash && !!latestHash && contractHash !== latestHash;
}

export async function getCreateMcaFee(token_id: string) {
  const res = await view_on_near({
    contractId: config_near.AM_CONTRACT,
    methodName: "get_create_mca_fee",
    args: {
      token_id,
    },
  });
  return res;
}

export async function getCreateMcaFeePaged() {
  const res = await view_on_near({
    contractId: config_near.AM_CONTRACT,
    methodName: "get_create_mca_fee_paged",
  });
  return res;
}

export async function getNearValue(token_id: string) {
  const res = await view_on_near({
    contractId: config_near.AM_CONTRACT,
    methodName: "get_near_value",
    args: {
      token_id,
    },
  });
  return res;
}

export async function getNearValuesPaged() {
  const res = await view_on_near({
    contractId: config_near.AM_CONTRACT,
    methodName: "get_near_values_paged",
  });
  return res;
}

import { config_near } from "../config";
import { view_on_near } from "../chains";
import { format_wallet } from "../utils/chainsUtil";
import { IChain, IWallet } from "../types/chains";
import {
  IMcaWalletEntry,
  McaBindingMismatchError,
  McaBindingUnverifiedError,
  McaWalletAlreadyBoundError,
  findWalletNotListedByMca,
  isMcaWalletEntry,
} from "./mcaBinding";

/**
 * The MCA the Account Manager maps the wallet to, as it is recorded there.
 *
 * `view_on_near` answers a failed contract call with an empty value instead of
 * throwing, which is indistinguishable from "no MCA" for a caller that only
 * tests the result. The two are told apart here: null means the Account
 * Manager has no MCA for the wallet, anything unreadable throws.
 */
async function getRegisteredMcaByWallet(
  wallet: IMcaWalletEntry
): Promise<string | null> {
  const res = await view_on_near({
    contractId: config_near.AM_CONTRACT,
    methodName: "get_mca_by_wallet",
    args: {
      wallet,
    },
  });
  if (res === null) return null;
  if (typeof res === "string" && res) return res;
  throw new McaBindingUnverifiedError(
    "Unable to read the cross-chain account of the wallet"
  );
}

/**
 * The wallets an MCA lists itself (its `get_wallets`).
 *
 * This list is the authority on who controls the MCA: a wallet is only added
 * to it after its signature has been checked. `getListWalletsByMca` returns
 * what the Account Manager has on record for the MCA instead.
 */
export async function getMcaWallets(mca: string): Promise<IMcaWalletEntry[]> {
  const res = await view_on_near({
    contractId: mca,
    methodName: "get_wallets",
  });
  if (!Array.isArray(res))
    throw new McaBindingUnverifiedError(
      `Unable to read the wallets of ${mca || "the cross-chain account"}`
    );
  return res;
}

function requireWalletEntry(wallet: unknown): IMcaWalletEntry {
  if (!isMcaWalletEntry(wallet))
    throw new McaBindingUnverifiedError("The wallet to check is not valid");
  return wallet;
}

/**
 * Throws `McaBindingMismatchError` unless `mca` lists every one of `wallets`
 * among its own, and `McaBindingUnverifiedError` when that cannot be read.
 */
export async function assertMcaListsWallets({
  mca,
  wallets,
}: {
  mca: string;
  wallets: unknown[];
}): Promise<void> {
  const missing = await findWalletNotListedByMca({
    mca,
    wallets: wallets.map(requireWalletEntry),
    readWallets: getMcaWallets,
  });
  if (missing) throw new McaBindingMismatchError({ wallet: missing, mca });
}

/** Whether `mca` lists `wallet` (as `format_wallet` returns it) among its own. */
export async function isWalletListedByMca({
  mca,
  wallet,
}: {
  mca: string;
  wallet: IWallet | IMcaWalletEntry;
}): Promise<boolean> {
  const missing = await findWalletNotListedByMca({
    mca,
    wallets: [requireWalletEntry(wallet)],
    readWallets: getMcaWallets,
  });
  return !missing;
}

/**
 * The MCA of a wallet given as `format_wallet` returns it, or null when it has
 * none. See `getMcaByWallet`.
 */
export async function resolveMcaByWallet(
  wallet: IWallet | IMcaWalletEntry
): Promise<string | null> {
  const entry = requireWalletEntry(wallet);
  const mca = await getRegisteredMcaByWallet(entry);
  if (!mca) return null;
  await assertMcaListsWallets({ mca, wallets: [entry] });
  return mca;
}

/**
 * The MCA of a wallet, or null when it has none.
 *
 * The Account Manager's answer is only returned when that MCA lists the wallet
 * itself. When it does not, `McaBindingMismatchError` is thrown: the wallet
 * was recorded under an MCA it does not control, and funds sent there with it
 * would be lost. A lookup that could not be completed throws as well and must
 * not be read as "no MCA".
 */
export async function getMcaByWallet({
  chain,
  identityKey,
}: {
  chain: IChain;
  identityKey: string;
}): Promise<string | null> {
  const w = format_wallet({
    chain,
    identityKey,
  });
  if (!w) throw new Error(`Unsupported chain: ${chain}`);
  return resolveMcaByWallet(w);
}

/**
 * Throws unless the wallet belongs to no MCA yet, which it must before it
 * creates one or is added to one: `McaWalletAlreadyBoundError` when it has an
 * MCA, `McaBindingMismatchError` when it is recorded under one it does not
 * control, `McaBindingUnverifiedError` when this could not be read.
 */
export async function assertWalletUnbound(
  wallet: IWallet | IMcaWalletEntry
): Promise<void> {
  const entry = requireWalletEntry(wallet);
  const mca = await resolveMcaByWallet(entry);
  if (mca) throw new McaWalletAlreadyBoundError({ wallet: entry, mca });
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

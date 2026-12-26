import type { IMcaBindingErrorCode } from "../types/common";

/**
 * A wallet as the contracts report it: one chain tag mapped to its identity,
 * e.g. `{ EVM: "6da3…" }`. An MCA can hold wallets of chains this SDK does not
 * build messages for, so the tag is not narrowed to `IWallet`.
 */
export type IMcaWalletEntry = Record<string, string>;

export const MCA_BINDING_ERROR_CODE = {
  /** The Account Manager names an MCA that does not list the wallet. */
  MISMATCH: "MCA_BINDING_MISMATCH",
  /** The wallets could not be read, so nothing was confirmed either way. */
  UNVERIFIED: "MCA_BINDING_UNVERIFIED",
  /** The wallet already belongs to an MCA and cannot be given another one. */
  ALREADY_BOUND: "MCA_WALLET_ALREADY_BOUND",
} as const satisfies Record<string, IMcaBindingErrorCode>;

export const MCA_BINDING_RISK_MESSAGE =
  "This wallet is registered to a cross-chain account that it does not control. Do not send funds to that account with this wallet.";

export const MCA_BINDING_UNVERIFIED_MESSAGE =
  "Unable to verify the wallets of the cross-chain account. No funds should be sent until this can be checked.";

export const MCA_WALLET_ALREADY_BOUND_MESSAGE =
  "This wallet is already bound to a cross-chain account.";

/**
 * The Account Manager maps the wallet to `mca`, but `mca` does not list the
 * wallet among its own. Only the MCA's list is written after the wallet's
 * signature has been checked, so `mca` must not be used with this wallet.
 */
export class McaBindingMismatchError extends Error {
  readonly code = MCA_BINDING_ERROR_CODE.MISMATCH;
  readonly wallet: IMcaWalletEntry;
  readonly mca: string;

  constructor({ wallet, mca }: { wallet: IMcaWalletEntry; mca: string }) {
    super(MCA_BINDING_RISK_MESSAGE);
    this.name = "McaBindingMismatchError";
    this.wallet = wallet;
    this.mca = mca;
  }
}

/**
 * A contract read needed to confirm a binding did not return a usable answer.
 * Neither "bound" nor "not bound" may be concluded from it.
 */
export class McaBindingUnverifiedError extends Error {
  readonly code = MCA_BINDING_ERROR_CODE.UNVERIFIED;

  constructor(message: string = MCA_BINDING_UNVERIFIED_MESSAGE) {
    super(message);
    this.name = "McaBindingUnverifiedError";
  }
}

/** The wallet belongs to `mca` already, so it can neither create nor join one. */
export class McaWalletAlreadyBoundError extends Error {
  readonly code = MCA_BINDING_ERROR_CODE.ALREADY_BOUND;
  readonly wallet: IMcaWalletEntry;
  readonly mca: string;

  constructor({ wallet, mca }: { wallet: IMcaWalletEntry; mca: string }) {
    super(MCA_WALLET_ALREADY_BOUND_MESSAGE);
    this.name = "McaWalletAlreadyBoundError";
    this.wallet = wallet;
    this.mca = mca;
  }
}

// Matched by name so the checks also hold across the ESM and CJS builds.
const hasErrorName = (error: unknown, name: string) =>
  error instanceof Error && error.name === name;

export function isMcaBindingMismatchError(
  error: unknown
): error is McaBindingMismatchError {
  return hasErrorName(error, "McaBindingMismatchError");
}

export function isMcaBindingUnverifiedError(
  error: unknown
): error is McaBindingUnverifiedError {
  return hasErrorName(error, "McaBindingUnverifiedError");
}

export function isMcaWalletAlreadyBoundError(
  error: unknown
): error is McaWalletAlreadyBoundError {
  return hasErrorName(error, "McaWalletAlreadyBoundError");
}

/** The error code for a failed binding check, whatever was thrown. */
export function getMcaBindingErrorCode(error: unknown): IMcaBindingErrorCode {
  if (isMcaBindingMismatchError(error)) return MCA_BINDING_ERROR_CODE.MISMATCH;
  if (isMcaWalletAlreadyBoundError(error))
    return MCA_BINDING_ERROR_CODE.ALREADY_BOUND;
  return MCA_BINDING_ERROR_CODE.UNVERIFIED;
}

export function isMcaWalletEntry(value: unknown): value is IMcaWalletEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length === 1 && typeof entries[0][1] === "string" && !!entries[0][1]
  );
}

// EVM addresses are stored without a fixed case and sometimes with a prefix.
function walletKey(wallet: IMcaWalletEntry) {
  const [type, identity] = Object.entries(wallet)[0];
  return `${type}:${
    type === "EVM" ? identity.replace(/^0x/i, "").toLowerCase() : identity
  }`;
}

/** Whether `wallets` (an MCA's `get_wallets`) contains `wallet`. */
export function mcaListsWallet(wallets: unknown[], wallet: unknown): boolean {
  if (!isMcaWalletEntry(wallet)) return false;
  const key = walletKey(wallet);
  return wallets.some(
    (item) => isMcaWalletEntry(item) && walletKey(item) === key
  );
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Returns the first of `wallets` that `mca` does not list, or null when it
 * lists them all.
 *
 * A new binding reaches the Account Manager a moment before the MCA records it
 * itself, so a wallet that is missing is looked for once more after
 * `recheckDelayMs` before it is reported.
 */
export async function findWalletNotListedByMca({
  mca,
  wallets,
  readWallets,
  recheckDelayMs = 2000,
}: {
  mca: string;
  wallets: IMcaWalletEntry[];
  readWallets: (mca: string) => Promise<unknown[]>;
  recheckDelayMs?: number;
}): Promise<IMcaWalletEntry | null> {
  const firstMissing = (listed: unknown[]) =>
    wallets.find((wallet) => !mcaListsWallet(listed, wallet)) ?? null;

  if (!firstMissing(await readWallets(mca))) return null;
  await wait(recheckDelayMs);
  return firstMissing(await readWallets(mca));
}

/**
 * The wallets a lending recipient message names (its `w` field), or null when
 * the message is not one: no message, not JSON, or no wallets in it.
 */
export function getRecipientMsgWallets(
  customRecipientMsg?: string | null
): unknown[] | null {
  if (!customRecipientMsg) return null;
  let msg: unknown;
  try {
    msg = JSON.parse(customRecipientMsg);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== "object") return null;
  const wallets = (msg as { w?: unknown }).w;
  return Array.isArray(wallets) && wallets.length ? wallets : null;
}

import { config_near } from "../config/config";
import { poll_near_tx_status } from "../chains/near";
import { IBusiness, IStatus, IWallet } from "../types/index";
import { getListWalletsByMca } from "../view/am";
import { IMcaWalletEntry, mcaListsWallet } from "../view/mcaBinding";

export const ADD_WALLET_ROLLED_BACK_MESSAGE =
  "Wallet binding was not confirmed and has been rolled back. Please try again.";
export const ADD_WALLET_UNVERIFIED_MESSAGE =
  "The transaction was sent, but the binding result could not be confirmed. Check the wallets of the account before trying again.";

/**
 * - `bound`: the wallet is on the account.
 * - `rolled_back`: the transaction went through, but the Account Manager did
 *   not confirm the wallet and removed the binding again. Requests placed
 *   before AddWallet in the same business, such as GasPayment, stay applied.
 * - `unknown`: neither could be established. Read the wallets of the account
 *   before sending the request again.
 */
export type AddWalletOutcome = "bound" | "rolled_back" | "unknown";

export interface IAddWalletResult {
  status: IStatus;
  outcome: AddWalletOutcome;
  message: string;
}

const RETURN_VALUE_ATTEMPTS = 5;
const WALLET_LIST_ATTEMPTS = 3;
const WALLET_LIST_RETRY_MS = 1000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * An `exec` whose last request is AddWallet answers with a boolean. Only `true`
 * is a binding: `false` means the confirmation failed and the Account Manager
 * rolled the binding back, even though the transaction itself succeeded.
 */
export function readAddWalletReturn(value: unknown): AddWalletOutcome {
  if (value === true) return "bound";
  if (value === false) return "rolled_back";
  return "unknown";
}

function isAddWalletRequest(
  request: IBusiness["tx_requests"][number] | undefined
): request is { AddWallet: { wallet: IWallet; signature: string } } {
  return typeof request === "object" && !!request?.AddWallet;
}

export function endsWithAddWallet(
  business: Pick<IBusiness, "tx_requests">
): boolean {
  const requests = business?.tx_requests || [];
  return isAddWalletRequest(requests[requests.length - 1]);
}

/**
 * The wallet of the last AddWallet request of a business, if it has one.
 * A failed AddWallet stops the requests after it, so this wallet being bound
 * means every AddWallet of the business went through.
 */
export function getAddedWallet(
  business: Pick<IBusiness, "tx_requests">
): IWallet | undefined {
  const requests = business?.tx_requests || [];
  for (let i = requests.length - 1; i >= 0; i--) {
    const request = requests[i];
    if (isAddWalletRequest(request)) return request.AddWallet.wallet;
  }
  return undefined;
}

// Asks the Account Manager whether the wallet is on the account now. Used when
// the contract's boolean answer is not available.
async function readWalletListed(
  mca: string,
  wallet: IWallet | IMcaWalletEntry
): Promise<AddWalletOutcome> {
  let sawList = false;
  for (let attempt = 0; attempt < WALLET_LIST_ATTEMPTS; attempt++) {
    if (attempt) await wait(WALLET_LIST_RETRY_MS);
    try {
      const wallets = await getListWalletsByMca(mca);
      // An MCA always has at least one wallet: an empty list is a failed read.
      if (!Array.isArray(wallets) || !wallets.length) continue;
      if (mcaListsWallet(wallets, wallet)) return "bound";
      sawList = true;
    } catch {
      // Retried; a list that never loads leaves the outcome unknown.
    }
  }
  return sawList ? "rolled_back" : "unknown";
}

// The relayer reports the transaction hash but not what the call returned, so
// the boolean is read back from the chain.
async function readReturnValue(
  txHash: string,
  senderId: string
): Promise<unknown> {
  try {
    const result = await poll_near_tx_status({
      txHash,
      senderId,
      maxAttempts: RETURN_VALUE_ATTEMPTS,
    });
    return result.status === "success" ? result.returnValue : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether an AddWallet request really bound the wallet.
 *
 * A transaction that succeeded has not necessarily bound the wallet: the
 * Account Manager can refuse the confirmation and roll the binding back.
 * Call this after the relayer reports success, and treat the wallet as added
 * only when `outcome` is `bound`.
 *
 * The contract's own answer is used when `tx_hash` is given and the business
 * ends with AddWallet. Otherwise, or when that answer cannot be read, the
 * wallets the Account Manager has on record for the account decide.
 */
export async function confirmAddWalletResult({
  mca,
  w,
  tx_hash,
  business,
  senderId,
}: {
  mca: string;
  /** The wallet that was added, as `format_wallet` returns it. */
  w: IWallet | IMcaWalletEntry;
  /** Hash of the transaction that carried the request. */
  tx_hash?: string;
  /** The business that was sent. Assumed to end with AddWallet when omitted. */
  business?: Pick<IBusiness, "tx_requests">;
  /** The account that signed the transaction. Defaults to the relayer. */
  senderId?: string;
}): Promise<IAddWalletResult> {
  let outcome: AddWalletOutcome = "unknown";
  if (tx_hash && (!business || endsWithAddWallet(business)))
    outcome = readAddWalletReturn(
      await readReturnValue(tx_hash, senderId || config_near.RELAYER_ID)
    );
  if (outcome === "unknown") outcome = await readWalletListed(mca, w);
  if (outcome === "bound") return { status: "success", outcome, message: "" };
  return {
    status: "error",
    outcome,
    message:
      outcome === "rolled_back"
        ? ADD_WALLET_ROLLED_BACK_MESSAGE
        : ADD_WALLET_UNVERIFIED_MESSAGE,
  };
}

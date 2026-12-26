import { config_near } from "../config/config";
import { assertMcaListsWallets, assertWalletUnbound } from "./am";
import { IMcaWalletEntry, getRecipientMsgWallets } from "./mcaBinding";

/**
 * Checks where funds sent to `recipient` with a lending recipient message
 * would end up, before any deposit address is asked for.
 *
 * - Sent to an MCA (supply, repay): the MCA must list every wallet the message
 *   names. The Account Manager can map a wallet to an MCA that the wallet does
 *   not control, and the MCA keeps what it receives for such a wallet.
 * - Sent to the Account Manager (creating an MCA): none of the wallets may
 *   belong to an MCA yet.
 *
 * A message that names no wallets is not a lending message and passes.
 * Call this yourself before a transfer that does not go through a quote, such
 * as an `ft_transfer_call` made directly on NEAR.
 */
export async function assertLendingRecipientAllowed({
  recipient,
  customRecipientMsg,
}: {
  recipient: string;
  customRecipientMsg?: string | null;
}): Promise<void> {
  const wallets = getRecipientMsgWallets(customRecipientMsg);
  if (!wallets) return;
  if (recipient === config_near.AM_CONTRACT) {
    for (const wallet of wallets) {
      await assertWalletUnbound(wallet as IMcaWalletEntry);
    }
    return;
  }
  await assertMcaListsWallets({ mca: recipient, wallets });
}

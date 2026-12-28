import { get_nonce_deadline } from "../utils/chainsUtil";
import { IBusiness, IWallet } from "../types/index";
import { get_gas_payment_tx } from "./actionUtil/commonTx";

/**
 * The business that adds wallet `w` to an MCA. A NEAR wallet is added another
 * way, see `prepareNearAddingRequest`.
 *
 * The MCA has to run the latest code first (see `isMcaUpgradeRequired`).
 * Once the relayer reports success, the wallet is only added when
 * `confirmAddWalletResult` says so: the Account Manager can still refuse the
 * binding and roll it back. `submitSignedTransactionToRelayer` does that check
 * itself.
 */
export async function prepareBusinessDataOnAddWallet({
  mca,
  w,
  signature_w,
  gas_token_id,
  gas_token_amount,
}: {
  mca: string;
  /** Pays the relayer. Leave both out when a NEAR wallet sends the business. */
  gas_token_id?: string;
  gas_token_amount?: string;
  w: IWallet;
  signature_w: string;
}) {
  if ("Near" in w)
    throw new Error(
      "A NEAR wallet is added with prepareNearAddingRequest and getNearAddingTransaction, not with an AddWallet request"
    );
  const { nonce, deadline } = await get_nonce_deadline({ accountId: mca });
  const businessMap: IBusiness = {
    nonce,
    deadline,
    tx_requests: [
      ...get_gas_payment_tx({ gas_token_id, gas_token_amount }),
      {
        AddWallet: {
          wallet: w,
          signature: signature_w,
        },
      },
    ],
  };
  return businessMap;
}

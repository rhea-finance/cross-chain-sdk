import { IWallet, IBusiness, IStatus } from "../../types/index";
import { NDeposit } from "../../utils/chainsUtil";
import {
  fetchIntentsQuotation,
  postMultichainLendingRequests,
  pollingRelayerTransactionResult,
} from "../../view";
import { TOKEN_STORAGE_DEPOSIT_READ } from "../../config/constantConfig";
import { assertNoAccountManagerCall } from "./businessGuard";
import {
  AddWalletOutcome,
  confirmAddWalletResult,
  getAddedWallet,
} from "../addWalletResult";

export async function intentsQuotation({
  originAsset,
  destinationAsset,
  amount,
  refundTo,
  recipient,
  customRecipientMsg,
  isReverse,
  dry,
  slippageTolerance,
  authorization,
}: {
  originAsset: string;
  destinationAsset: string;
  amount: string;
  refundTo: string;
  recipient: string;
  customRecipientMsg?: string;
  isReverse?: boolean;
  dry?: boolean;
  slippageTolerance?: number;
  authorization?: string;
}) {
  const res_quote = await fetchIntentsQuotation({
    originAsset,
    destinationAsset,
    amount,
    refundTo,
    recipient,
    isReverse,
    dry,
    slippageTolerance,
    authorization,
    ...(customRecipientMsg ? { customRecipientMsg } : {}),
  });
  return res_quote;
}

/**
 * Hands a signed business to the relayer and waits for its result.
 *
 * A business holding a FunctionCall addressed to the Account Manager is
 * refused before it is sent (see `assertNoAccountManagerCall`).
 *
 * For a business that adds a wallet, `status` is only `success` once the
 * binding itself is established, and `addWalletOutcome` says what happened:
 * the transaction can succeed while the Account Manager rolls the binding
 * back (see `confirmAddWalletResult`).
 */
export async function submitSignedTransactionToRelayer({
  mca,
  w,
  signedBusiness,
  business,
  reportData,
  pollingInterval,
}: {
  mca: string;
  w: IWallet;
  signedBusiness: string;
  business: IBusiness;
  reportData?: string;
  pollingInterval?: number;
}): Promise<{
  status: IStatus;
  tx_hash?: string;
  message?: string;
  addWalletOutcome?: AddWalletOutcome;
}> {
  try {
    assertNoAccountManagerCall(business, mca);
    const relayer_result = await postMultichainLendingRequests({
      mca_id: mca,
      wallet: JSON.stringify(w),
      request: [
        JSON.stringify({
          signer_wallet: w,
          business: business,
          signature: signedBusiness,
          attach_deposit: NDeposit(TOKEN_STORAGE_DEPOSIT_READ),
        }),
      ],
      page_display_data: reportData || "",
    });
    if (relayer_result?.code == 0) {
      const { status, tx_hash } = await pollingRelayerTransactionResult(
        relayer_result.data,
        pollingInterval || 2000
      );
      const addedWallet = getAddedWallet(business);
      if (status == "success" && addedWallet) {
        const settled = await confirmAddWalletResult({
          mca,
          w: addedWallet,
          tx_hash,
          business,
        });
        return {
          status: settled.status,
          tx_hash,
          message: settled.message,
          addWalletOutcome: settled.outcome,
        };
      }
      return {
        status,
        tx_hash,
        message: status == "error" ? "Relayer execution failed" : "",
      };
    }
    return {
      status: "error",
      message: relayer_result?.msg,
    };
  } catch (error: any) {
    return {
      status: "error",
      message: error?.message || error?.error,
    };
  }
}

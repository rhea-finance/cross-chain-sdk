import { TGas } from "../utils/chainsUtil";
import { IBusiness, INearTransaction } from "../types/index";
import { assertNoAccountManagerCall } from "./actionUtil/businessGuard";

// Every request of the business is paid out of the gas of this one call.
const NEAR_EXEC_TGAS = 300;

/**
 * The `exec` call that runs a business on an MCA for a NEAR wallet of that MCA.
 *
 * A NEAR wallet does not go through the relayer: it sends the business itself
 * and nothing is signed apart from the transaction. Send the returned call
 * from `near_account_id`. The SDK does not send transactions.
 *
 * The wallet pays for the transaction, so build the business without the
 * relayer's fee: leave `simpleWithdrawData`, or `gas_token_id` and
 * `gas_token_amount`, out of the `prepareBusinessDataOn*` call.
 *
 * Read the result with `poll_near_tx_status`, `senderId` being the NEAR
 * account. A business that ends with AddWallet is only done when
 * `confirmAddWalletResult` says the wallet is bound.
 */
export function getNearExecTransaction({
  mca,
  near_account_id,
  business,
  attach_deposit = "0",
}: {
  mca: string;
  /** The NEAR wallet of the MCA that sends the business. */
  near_account_id: string;
  business: IBusiness;
  /**
   * NEAR, in yoctoNEAR, sent along for what the business spends, such as a
   * storage deposit. It does what `attach_deposit` does in a relayed request.
   * Without it the MCA's own NEAR is spent.
   */
  attach_deposit?: string;
}): INearTransaction {
  if (!/^\d+$/.test(attach_deposit))
    throw new Error("attach_deposit is a whole number of yoctoNEAR");
  assertNoAccountManagerCall(business, mca);
  return {
    receiverId: mca,
    methodName: "exec",
    args: {
      business,
      signer_wallet: { Near: near_account_id },
      signature: "",
    },
    gas: TGas(NEAR_EXEC_TGAS),
    deposit: attach_deposit,
  };
}

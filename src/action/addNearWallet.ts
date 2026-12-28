import { config_near } from "../config/config";
import { get_nonce_deadline, TGas } from "../utils/chainsUtil";
import { INearAddingRequest, INearTransaction, IWallet } from "../types/index";

// The Account Manager asks the MCA to approve the wallet and then to confirm
// it, all out of the gas of this one call.
const NEAR_ADDING_TGAS = 250;

/**
 * Step 1 of adding a NEAR wallet to an MCA: the request a wallet that is
 * already on the MCA has to sign.
 *
 * Sign `serializationObj(request)` exactly as returned, with the fields in
 * this order. Then build the transaction with `getNearAddingTransaction`.
 *
 * The MCA has to run the latest code first (see `isMcaUpgradeRequired`).
 */
export async function prepareNearAddingRequest({
  mca,
  near_account_id,
}: {
  mca: string;
  /** The NEAR account to add. */
  near_account_id: string;
}): Promise<INearAddingRequest> {
  const { nonce } = await get_nonce_deadline({ accountId: mca });
  return {
    mca_id: mca,
    near_account_id,
    nonce,
  };
}

/**
 * Step 2 of adding a NEAR wallet to an MCA: the `execute_near_adding` call.
 *
 * Send it from the NEAR account being added, with exactly the `deposit`
 * returned (1 yoctoNEAR). The SDK does not send transactions.
 *
 * The call answers with a boolean. Only `true` means the wallet was added:
 * `false` means the confirmation failed and the binding was rolled back, even
 * though the transaction succeeded. Read it from the outcome your wallet
 * returns with `decodeNearReturnValue` and `readAddWalletReturn`, or pass the
 * transaction hash to `confirmAddWalletResult` with `senderId` set to the NEAR
 * account.
 */
export function getNearAddingTransaction({
  request,
  signer_wallet,
  signer_signature,
}: {
  /** The request from `prepareNearAddingRequest`, unchanged. */
  request: INearAddingRequest;
  /** The wallet of the MCA that signed the request. */
  signer_wallet: IWallet;
  /** Its signature of `serializationObj(request)`. */
  signer_signature: string;
}): INearTransaction {
  return {
    // The Account Manager takes the request, not the MCA.
    receiverId: config_near.AM_CONTRACT,
    methodName: "execute_near_adding",
    args: {
      signed_request: {
        request,
        signer_wallet,
        signer_signature,
      },
    },
    gas: TGas(NEAR_ADDING_TGAS),
    deposit: "1",
  };
}

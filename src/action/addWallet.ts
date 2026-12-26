import { get_nonce_deadline } from "../utils/chainsUtil";
import { IBusiness, IWallet } from "../types/index";
import { assertWalletUnbound } from "../view/am";

/**
 * Throws when `w` already belongs to an MCA, or is recorded under one it does
 * not control: it cannot be added, and the gas payment would be spent on a
 * request that fails. See `assertWalletUnbound`.
 */
export async function prepareBusinessDataOnAddWallet({
  mca,
  w,
  signature_w,
  gas_token_id,
  gas_token_amount,
}: {
  mca: string;
  gas_token_id: string;
  gas_token_amount: string;
  w: IWallet;
  signature_w: string;
}) {
  await assertWalletUnbound(w);
  const { nonce, deadline } = await get_nonce_deadline({ accountId: mca });
  const businessMap: IBusiness = {
    nonce,
    deadline,
    tx_requests: [
      {
        GasPayment: {
          token_id: gas_token_id,
          amount: gas_token_amount,
        },
      },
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

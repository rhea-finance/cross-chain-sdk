import { get_nonce_deadline } from "../utils/chainsUtil";
import { IBusiness, IWallet } from "../types/index";
import { get_gas_payment_tx } from "./actionUtil/commonTx";

export async function prepareBusinessDataOnRemoveWallet({
  mca,
  w,
  gas_token_id,
  gas_token_amount,
}: {
  mca: string;
  /** Pays the relayer. Leave both out when a NEAR wallet sends the business. */
  gas_token_id?: string;
  gas_token_amount?: string;
  w: IWallet;
}) {
  const { nonce, deadline } = await get_nonce_deadline({ accountId: mca });
  const businessMap: IBusiness = {
    nonce,
    deadline,
    tx_requests: [
      ...get_gas_payment_tx({ gas_token_id, gas_token_amount }),
      {
        RemoveWallet: w,
      },
    ],
  };
  return businessMap;
}

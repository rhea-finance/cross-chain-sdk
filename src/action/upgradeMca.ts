import { get_nonce_deadline } from "../utils/chainsUtil";
import { IBusiness } from "../types/index";

/**
 * The business that brings an MCA up to the code the Account Manager deploys
 * now. Sign it with a wallet of the MCA and hand it to the relayer like any
 * other business.
 *
 * An MCA on older code has to be upgraded before a wallet can be added to it.
 * `isMcaUpgradeRequired` tells whether that is the case.
 */
export async function prepareBusinessDataOnUpgradeMca({
  mca,
  gas_token_id,
  gas_token_amount,
}: {
  mca: string;
  gas_token_id: string;
  gas_token_amount: string;
}) {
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
      "UpgradeToLatest",
    ],
  };
  return businessMap;
}

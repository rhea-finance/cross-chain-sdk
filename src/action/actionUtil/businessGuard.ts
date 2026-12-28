import { config_near } from "../../config/config";
import { IBusiness } from "../../types/index";

export const ACCOUNT_MANAGER_CALL_BLOCKED_MESSAGE =
  "This request calls the account manager contract directly, which the cross-chain account rejects. It was stopped before it was sent.";

// An MCA is a sub-account of the Account Manager that created it.
function owningAccountManager(mca?: string): string | undefined {
  const dot = mca ? mca.indexOf(".") : -1;
  return dot > 0 ? mca!.slice(dot + 1) : undefined;
}

/**
 * Throws when a business holds a FunctionCall addressed to the Account
 * Manager, either the configured one or the one `mca` belongs to.
 *
 * An MCA refuses such a call with InvalidFunctionCallReceiver. The requests
 * after it in the business never run, while the ones before it stay applied.
 * So it is refused while the business is still a message, rather than leaving
 * it half done on chain. The `prepareBusinessDataOn...` functions and
 * `submitSignedTransactionToRelayer` run this check; call it yourself before
 * signing a business you built or changed.
 */
export function assertNoAccountManagerCall(
  business: Pick<IBusiness, "tx_requests"> | null | undefined,
  mca?: string
): void {
  const managers = [config_near.AM_CONTRACT, owningAccountManager(mca)];
  const blocked = (business?.tx_requests || []).some(
    (request) =>
      typeof request === "object" &&
      !!request?.FunctionCall &&
      managers.includes(request.FunctionCall.receiver_id)
  );
  if (blocked) throw new Error(ACCOUNT_MANAGER_CALL_BLOCKED_MESSAGE);
}

import { IWallet } from "../types/chains";

export function getCreateMcaCustomRecipientMsg({
  useAsCollateral,
  wallets,
  signedMessages,
}: {
  useAsCollateral: boolean;
  wallets: IWallet[];
  signedMessages: string[];
}) {
  const customRecipientMsg = JSON.stringify({
    w: wallets,
    b: {
      r: useAsCollateral
        ? "BurrowRegisterAndCollateral"
        : "BurrowRegisterAndSupply",
    },
    s: signedMessages,
  });
  return customRecipientMsg;
}

/**
 * 创建的流程
 * 1. SDK使用者需要用每一个待绑定的钱包对钱包列表进行签名。
 * 2. 签名完成后, 组织customRecipientMsg内容，进行intents试算，获得转账地址 depositAddress
 * 3. SDK使用者进行转账
 * 4. 多余的资金会自动进入用户的lending账户里
 *
 * 待绑定的钱包必须还没有 MCA。第 2 步试算时会逐个检查（见 assertWalletUnbound）：
 * 已有 MCA、或被登记在不受它控制的 MCA 名下的钱包会被拒绝，不返回转账地址。
 * 也可以在让用户签名之前先自行调用 assertWalletUnbound。
 */

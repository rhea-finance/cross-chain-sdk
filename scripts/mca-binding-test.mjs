import assert from "node:assert/strict";

const nodeUrl = "https://near-rpc.invalid";
const AM = "multica.near";

// One owner with an account of their own.
// The Account Manager matches a wallet exactly as it was registered, so the
// address keeps the case it was registered in.
const ownerWallet = { EVM: "6dA3663D0eA39BBa8e89121402A4135Fd25f7aAb" };
const ownerAddress = `0x${ownerWallet.EVM}`;
const ownerMca = "rhea000010.multica.near";

// An account whose owner got the Account Manager to record someone else's
// wallet under it. The account itself only lists its owner.
const attackerWallet = { EVM: "0ccff9e685ba226502a7eafc233675782815332e" };
const attackerMca = "rhea000545.multica.near";
const victimWallet = { Solana: "9ZG5GzhWacYfZA1yx3Jcfq2MH1vZWw2NA6xvjkyXnBC6" };
const victimAddress = victimWallet.Solana;

const newWallet = { Bitcoin: "02aa11bb22cc33dd44ee55ff66aa77bb88cc99dd00" };
const newAddress = newWallet.Bitcoin;

const walletKey = (wallet) => JSON.stringify(wallet);
const CONTRACT_ERROR = Symbol("contract error");

let registry;
let mcaWallets;
let registryFails;
let rpcCalls;
let quoteRequests;

function resetChain() {
  registry = new Map([
    [walletKey(ownerWallet), ownerMca],
    [walletKey(attackerWallet), attackerMca],
    [walletKey(victimWallet), attackerMca],
  ]);
  // Each read takes the next list; the last one keeps being returned.
  mcaWallets = new Map([
    [ownerMca, [[ownerWallet, { Near: "owner.near" }]]],
    [attackerMca, [[attackerWallet]]],
  ]);
  registryFails = false;
  rpcCalls = [];
  quoteRequests = [];
}

function viewResult({ account_id, method_name, args_base64 }) {
  const args = JSON.parse(Buffer.from(args_base64, "base64").toString());
  rpcCalls.push(`${account_id}.${method_name}`);
  if (account_id === AM && method_name === "get_mca_by_wallet") {
    if (registryFails || !args.wallet) return CONTRACT_ERROR;
    return registry.get(walletKey(args.wallet)) ?? null;
  }
  if (method_name === "get_wallets") {
    const reads = mcaWallets.get(account_id);
    if (!reads) return CONTRACT_ERROR;
    return reads.length > 1 ? reads.shift() : reads[0];
  }
  if (method_name === "get_nonce") return "7";
  return CONTRACT_ERROR;
}

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;

globalThis.fetch = async (input, init) => {
  const url = String(input);
  const body = JSON.parse(init.body);

  if (url === nodeUrl) {
    const value = viewResult(body.params);
    // A failed contract call comes back without result bytes, not as an RPC
    // error.
    const result =
      value === CONTRACT_ERROR
        ? { error: "wasm execution failed with error: ...", logs: [] }
        : { result: Array.from(Buffer.from(JSON.stringify(value))) };
    return Response.json({ jsonrpc: "2.0", id: "dontcare", result });
  }

  if (url.endsWith("/quote") || url.endsWith("/create-order")) {
    quoteRequests.push({ url, body });
    return Response.json({
      quote: {
        depositAddress: "deposit-address",
        amountInFormatted: "1",
        amountOutFormatted: "1",
        amountInUsd: "1",
        amountOutUsd: "1",
      },
      quoteRequest: body,
    });
  }

  throw new Error(`Unexpected request to ${url}`);
};
// The second look at an account's wallets is not waited for here.
globalThis.setTimeout = (callback, _delay, ...args) =>
  originalSetTimeout(callback, 0, ...args);

const quoteParams = {
  originAsset: "nep141:usdt.tether-token.near",
  destinationAsset: "nep141:usdt.tether-token.near",
  amount: "1000000",
  refundTo: "refund-address",
};

function assertRefused(result, errorCode) {
  assert.equal(result.quoteStatus, "error");
  assert.equal(result.errorCode, errorCode);
  assert.equal(result.quoteSuccessResult, undefined);
  assert.deepEqual(quoteRequests, [], "no deposit address was asked for");
}

function assertQuoted(result) {
  assert.equal(result.quoteStatus, "success");
  assert.equal(result.errorCode, undefined);
  assert.equal(
    result.quoteSuccessResult.quote.depositAddress,
    "deposit-address"
  );
  assert.equal(quoteRequests.length, 1);
}

try {
  const sdk = await import("../dist/index.js");
  const {
    MCA_BINDING_ERROR_CODE,
    assertLendingRecipientAllowed,
    assertWalletUnbound,
    fetchIntentsCreateOrder,
    fetchIntentsQuotation,
    getCreateMcaCustomRecipientMsg,
    getMcaByWallet,
    getMcaWallets,
    getRepayCustomRecipientMsg,
    getSupplyCustomRecipientMsg,
    getSupplyDepositData,
    intentsQuotation,
    isMcaBindingMismatchError,
    isMcaBindingUnverifiedError,
    isMcaWalletAlreadyBoundError,
    isWalletListedByMca,
    prepareBusinessDataOnAddWallet,
    setCustomNodeUrls,
    setSdkEnv,
  } = sdk;

  setSdkEnv("prd");
  setCustomNodeUrls([nodeUrl]);

  // ---- getMcaByWallet ----

  resetChain();
  assert.equal(
    await getMcaByWallet({ chain: "btc", identityKey: newAddress }),
    null
  );
  assert.deepEqual(rpcCalls, [`${AM}.get_mca_by_wallet`]);
  console.log("getMcaByWallet returns null for a wallet without an MCA");

  resetChain();
  assert.equal(
    await getMcaByWallet({ chain: "evm", identityKey: ownerAddress }),
    ownerMca
  );
  assert.deepEqual(rpcCalls, [
    `${AM}.get_mca_by_wallet`,
    `${ownerMca}.get_wallets`,
  ]);
  console.log("getMcaByWallet returns the MCA that lists the wallet");

  resetChain();
  await assert.rejects(
    getMcaByWallet({ chain: "solana", identityKey: victimAddress }),
    (error) => {
      assert.ok(isMcaBindingMismatchError(error));
      assert.equal(error.code, MCA_BINDING_ERROR_CODE.MISMATCH);
      assert.equal(error.mca, attackerMca);
      assert.deepEqual(error.wallet, victimWallet);
      return true;
    }
  );
  assert.deepEqual(rpcCalls, [
    `${AM}.get_mca_by_wallet`,
    `${attackerMca}.get_wallets`,
    `${attackerMca}.get_wallets`,
  ]);
  console.log("getMcaByWallet refuses an MCA that does not list the wallet");

  resetChain();
  mcaWallets.set(attackerMca, [
    [attackerWallet],
    [attackerWallet, victimWallet],
  ]);
  assert.equal(
    await getMcaByWallet({ chain: "solana", identityKey: victimAddress }),
    attackerMca
  );
  console.log("getMcaByWallet accepts a binding the MCA has just recorded");

  resetChain();
  registryFails = true;
  await assert.rejects(
    getMcaByWallet({ chain: "evm", identityKey: ownerAddress }),
    (error) => isMcaBindingUnverifiedError(error)
  );
  console.log("getMcaByWallet reports a failed lookup instead of no MCA");

  resetChain();
  mcaWallets.delete(ownerMca);
  await assert.rejects(
    getMcaByWallet({ chain: "evm", identityKey: ownerAddress }),
    (error) =>
      isMcaBindingUnverifiedError(error) && !isMcaBindingMismatchError(error)
  );
  console.log("getMcaByWallet reports unreadable wallets as unverified");

  resetChain();
  await assert.rejects(
    getMcaByWallet({ chain: "near", identityKey: "someone.near" }),
    /Unsupported chain: near/
  );
  await assert.rejects(
    getMcaByWallet({ chain: "evm", identityKey: "" }),
    (error) => isMcaBindingUnverifiedError(error)
  );
  assert.deepEqual(rpcCalls, []);
  console.log("getMcaByWallet rejects a wallet it cannot look up");

  // ---- wallets of an MCA ----

  resetChain();
  assert.deepEqual(await getMcaWallets(attackerMca), [attackerWallet]);
  assert.equal(
    await isWalletListedByMca({
      mca: ownerMca,
      wallet: { EVM: ownerAddress.toLowerCase() },
    }),
    true
  );
  assert.equal(
    await isWalletListedByMca({ mca: attackerMca, wallet: victimWallet }),
    false
  );
  await assert.rejects(getMcaWallets("wrap.near"), (error) =>
    isMcaBindingUnverifiedError(error)
  );
  console.log("an MCA's own wallets decide whether it lists a wallet");

  // ---- quotes: sending funds to an MCA ----

  const supplyMsg = (w) =>
    getSupplyCustomRecipientMsg({ useAsCollateral: true, w });

  resetChain();
  assertQuoted(
    await intentsQuotation({
      ...quoteParams,
      recipient: ownerMca,
      customRecipientMsg: supplyMsg({ EVM: ownerWallet.EVM.toLowerCase() }),
    })
  );
  assert.equal(quoteRequests[0].body.recipient, ownerMca);
  console.log("a supply quote is given for an MCA that lists the wallet");

  for (const [label, customRecipientMsg] of [
    ["supply", supplyMsg(victimWallet)],
    ["repay", getRepayCustomRecipientMsg({ w: victimWallet })],
  ]) {
    resetChain();
    assertRefused(
      await intentsQuotation({
        ...quoteParams,
        recipient: attackerMca,
        customRecipientMsg,
      }),
      MCA_BINDING_ERROR_CODE.MISMATCH
    );
    console.log(
      `a ${label} quote is refused for an MCA that does not list the wallet`
    );
  }

  resetChain();
  assertRefused(
    await intentsQuotation({
      ...quoteParams,
      recipient: attackerMca,
      customRecipientMsg: supplyMsg(victimWallet),
      dry: true,
    }),
    MCA_BINDING_ERROR_CODE.MISMATCH
  );
  console.log("a dry quote is refused the same way");

  resetChain();
  assertRefused(
    await fetchIntentsQuotation({
      ...quoteParams,
      recipient: ownerMca,
      customRecipientMsg: supplyMsg(ownerWallet),
      extraParams: { recipient: attackerMca },
    }),
    MCA_BINDING_ERROR_CODE.MISMATCH
  );
  console.log("the recipient that is actually sent is the one checked");

  resetChain();
  assertRefused(
    await intentsQuotation({
      ...quoteParams,
      recipient: "wrap.near",
      customRecipientMsg: supplyMsg(ownerWallet),
    }),
    MCA_BINDING_ERROR_CODE.UNVERIFIED
  );
  resetChain();
  assertRefused(
    await intentsQuotation({
      ...quoteParams,
      recipient: ownerMca,
      customRecipientMsg: JSON.stringify({ w: [null], b: { r: "BurrowSupply" } }),
    }),
    MCA_BINDING_ERROR_CODE.UNVERIFIED
  );
  console.log("a quote is refused when the wallets cannot be checked");

  for (const [label, customRecipientMsg] of [
    ["without a recipient message", undefined],
    ["with a message that names no wallets", "deposit-address-of-next-leg"],
  ]) {
    resetChain();
    assertQuoted(
      await intentsQuotation({
        ...quoteParams,
        recipient: "0x1111111111111111111111111111111111111111",
        customRecipientMsg,
      })
    );
    assert.deepEqual(rpcCalls, []);
    console.log(`a quote ${label} is not checked`);
  }

  resetChain();
  assertRefused(
    await fetchIntentsCreateOrder({
      ...quoteParams,
      recipient: attackerMca,
      customRecipientMsg: supplyMsg(victimWallet),
    }),
    MCA_BINDING_ERROR_CODE.MISMATCH
  );
  resetChain();
  assertQuoted(
    await fetchIntentsCreateOrder({
      ...quoteParams,
      recipient: ownerMca,
      customRecipientMsg: supplyMsg(ownerWallet),
    })
  );
  assert.ok(quoteRequests[0].url.endsWith("/create-order"));
  assert.deepEqual(rpcCalls, [`${ownerMca}.get_wallets`]);
  console.log("an order is checked like a quote, and only once");

  // ---- getSupplyDepositData ----

  const supplyParams = {
    useAsCollateral: true,
    originAsset: quoteParams.originAsset,
    destinationAsset: quoteParams.destinationAsset,
    amount: quoteParams.amount,
    refundTo: quoteParams.refundTo,
  };

  resetChain();
  const supplied = await getSupplyDepositData({
    ...supplyParams,
    chain: "evm",
    identityKey: ownerAddress,
    recipient: ownerMca,
  });
  assertQuoted(supplied);
  assert.equal(supplied.depositAddress, "deposit-address");
  console.log("getSupplyDepositData returns a deposit address for the own MCA");

  resetChain();
  const refusedSupply = await getSupplyDepositData({
    ...supplyParams,
    chain: "solana",
    identityKey: victimAddress,
    recipient: attackerMca,
  });
  assertRefused(refusedSupply, MCA_BINDING_ERROR_CODE.MISMATCH);
  assert.equal(refusedSupply.depositAddress, "");
  console.log("getSupplyDepositData gives no deposit address for another MCA");

  resetChain();
  const unsupportedSupply = await getSupplyDepositData({
    ...supplyParams,
    chain: "near",
    identityKey: "someone.near",
    recipient: ownerMca,
  });
  assert.equal(unsupportedSupply.quoteStatus, "error");
  assert.equal(unsupportedSupply.depositAddress, "");
  assert.deepEqual([rpcCalls, quoteRequests], [[], []]);
  console.log("getSupplyDepositData rejects a chain it has no wallet for");

  // ---- creating an MCA ----

  const createMsg = (wallets) =>
    getCreateMcaCustomRecipientMsg({
      useAsCollateral: false,
      wallets,
      signedMessages: wallets.map(() => "signature"),
    });

  resetChain();
  assertQuoted(
    await intentsQuotation({
      ...quoteParams,
      recipient: AM,
      customRecipientMsg: createMsg([newWallet]),
    })
  );
  assert.deepEqual(rpcCalls, [`${AM}.get_mca_by_wallet`]);
  console.log("a creation quote is given for wallets without an MCA");

  resetChain();
  assertRefused(
    await intentsQuotation({
      ...quoteParams,
      recipient: AM,
      customRecipientMsg: createMsg([newWallet, ownerWallet]),
    }),
    MCA_BINDING_ERROR_CODE.ALREADY_BOUND
  );
  console.log("a creation quote is refused for a wallet that has an MCA");

  resetChain();
  assertRefused(
    await intentsQuotation({
      ...quoteParams,
      recipient: AM,
      customRecipientMsg: createMsg([victimWallet]),
    }),
    MCA_BINDING_ERROR_CODE.MISMATCH
  );
  console.log("a creation quote is refused for a wallet under another MCA");

  resetChain();
  registryFails = true;
  assertRefused(
    await intentsQuotation({
      ...quoteParams,
      recipient: AM,
      customRecipientMsg: createMsg([newWallet]),
    }),
    MCA_BINDING_ERROR_CODE.UNVERIFIED
  );
  console.log("a creation quote is refused when the lookup fails");

  // ---- adding a wallet ----

  const addWalletParams = {
    mca: ownerMca,
    signature_w: "signature",
    gas_token_id: "usdt.tether-token.near",
    gas_token_amount: "1000000",
  };

  resetChain();
  const business = await prepareBusinessDataOnAddWallet({
    ...addWalletParams,
    w: newWallet,
  });
  assert.equal(business.nonce, "7");
  assert.deepEqual(business.tx_requests[1], {
    AddWallet: { wallet: newWallet, signature: "signature" },
  });
  console.log("a wallet without an MCA can be added");

  resetChain();
  await assert.rejects(
    prepareBusinessDataOnAddWallet({ ...addWalletParams, w: attackerWallet }),
    (error) => isMcaWalletAlreadyBoundError(error) && error.mca === attackerMca
  );
  await assert.rejects(
    prepareBusinessDataOnAddWallet({ ...addWalletParams, w: victimWallet }),
    (error) => isMcaBindingMismatchError(error)
  );
  assert.ok(!rpcCalls.includes(`${ownerMca}.get_nonce`));
  console.log("a wallet that is bound elsewhere cannot be added");

  // ---- the checks on their own ----

  resetChain();
  await assertWalletUnbound(newWallet);
  await assertLendingRecipientAllowed({
    recipient: ownerMca,
    customRecipientMsg: supplyMsg(ownerWallet),
  });
  await assert.rejects(
    assertLendingRecipientAllowed({
      recipient: attackerMca,
      customRecipientMsg: supplyMsg(victimWallet),
    }),
    (error) => isMcaBindingMismatchError(error)
  );
  console.log("the recipient check can be called before a direct transfer");
} finally {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
}

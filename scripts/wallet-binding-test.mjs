import assert from "node:assert/strict";

const nodeUrls = ["https://near-rpc.invalid", "https://near-rpc-2.invalid"];
const AM = "multica.near";
const RELAYER = "mca-relayer.rhealab.near";
const LOGIC = "contract.main.burrow.near";
const API = "https://api.rhea.finance";

// The Account Manager matches a wallet exactly as it was registered, so the
// address keeps the case it was registered in.
const ownerWallet = { EVM: "6dA3663D0eA39BBa8e89121402A4135Fd25f7aAb" };
const ownerAddress = `0x${ownerWallet.EVM}`;
const ownerMca = "rhea000010.multica.near";

// An account the Account Manager names for a wallet it does not list itself.
const otherWallet = { EVM: "0ccff9e685ba226502a7eafc233675782815332e" };
const otherMca = "rhea000545.multica.near";
const strayWallet = { Solana: "9ZG5GzhWacYfZA1yx3Jcfq2MH1vZWw2NA6xvjkyXnBC6" };
const strayAddress = strayWallet.Solana;

const newWallet = { Bitcoin: "02aa11bb22cc33dd44ee55ff66aa77bb88cc99dd00" };
const newAddress = newWallet.Bitcoin;

const LATEST_HASH = "9RPokeK86ZST4zC7Cdm7G468s8ir5BzRDRx2n41PDzJ4";
const OLD_HASH = "FDX6nYTmwVVwkjSXwFZ8xRjkPsyU1BEt1QqB9TbXwD11";
const NO_CODE_HASH = "11111111111111111111111111111111";

const walletKey = (wallet) => JSON.stringify(wallet);
const CONTRACT_ERROR = Symbol("contract error");
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64");

let registry;
let mcaWallets;
let registeredWallets;
let latestHash;
let accounts;
let txs;
let txNodeDown;
let relayerResults;
let rpcCalls;
let quoteRequests;
let relayerPosts;
let txSenders;

function resetChain() {
  registry = new Map([
    [walletKey(ownerWallet), ownerMca],
    [walletKey(otherWallet), otherMca],
    [walletKey(strayWallet), otherMca],
  ]);
  // What each MCA lists itself.
  mcaWallets = new Map([
    [ownerMca, [ownerWallet, { Near: "owner.near" }]],
    [otherMca, [otherWallet]],
  ]);
  // What the Account Manager has on record for each MCA.
  registeredWallets = new Map([[ownerMca, [ownerWallet]]]);
  latestHash = LATEST_HASH;
  accounts = new Map([
    [ownerMca, { code_hash: NO_CODE_HASH, global_contract_hash: OLD_HASH }],
  ]);
  // Transactions by hash, as the `tx` RPC method answers for them.
  txs = new Map();
  txNodeDown = new Set();
  // What the relayer reports for a batch: one entry per request.
  relayerResults = [{ tx_hash: "relayed-tx", tx_err_msg: "" }];
  rpcCalls = [];
  quoteRequests = [];
  relayerPosts = [];
  txSenders = [];
}

const executed = (value) => ({
  final_execution_status: "FINAL",
  status: { SuccessValue: value === undefined ? "" : encode(value) },
});

function viewResult({ account_id, method_name, args_base64 }) {
  const args = JSON.parse(Buffer.from(args_base64, "base64").toString());
  rpcCalls.push(`${account_id}.${method_name}`);
  if (account_id === AM && method_name === "get_mca_by_wallet") {
    if (!args.wallet) return CONTRACT_ERROR;
    return registry.get(walletKey(args.wallet)) ?? null;
  }
  if (account_id === AM && method_name === "list_wallets_by_mca")
    return registeredWallets.get(args.mca_id) ?? CONTRACT_ERROR;
  if (account_id === AM && method_name === "get_latest_mca_wasm_code_hash")
    return latestHash ?? CONTRACT_ERROR;
  if (method_name === "get_wallets")
    return mcaWallets.get(account_id) ?? CONTRACT_ERROR;
  if (method_name === "get_nonce") return "7";
  if (method_name === "storage_balance_of") return null;
  return CONTRACT_ERROR;
}

const rpcError = (cause) => ({
  jsonrpc: "2.0",
  id: "dontcare",
  error: {
    name: "HANDLER_ERROR",
    cause: { name: cause },
    code: -32000,
    message: "Server error",
  },
});

function nearRpc(url, { method, params }) {
  const ok = (result) => Response.json({ jsonrpc: "2.0", id: "dontcare", result });

  if (method === "tx") {
    rpcCalls.push(`tx:${params.tx_hash}@${nodeUrls.indexOf(url)}`);
    txSenders.push(params.sender_account_id);
    if (txNodeDown.has(url) || !txs.has(params.tx_hash))
      return Response.json(rpcError("UNKNOWN_TRANSACTION"));
    return ok(txs.get(params.tx_hash));
  }

  if (params.request_type === "view_account") {
    rpcCalls.push(`view_account:${params.account_id}`);
    const account = accounts.get(params.account_id);
    if (!account) return Response.json(rpcError("UNKNOWN_ACCOUNT"));
    return ok({ block_hash: "block", amount: "0", locked: "0", ...account });
  }

  const value = viewResult(params);
  // A failed contract call comes back without result bytes, not as an RPC
  // error.
  return ok(
    value === CONTRACT_ERROR
      ? { error: "wasm execution failed with error: ...", logs: [] }
      : { result: Array.from(Buffer.from(JSON.stringify(value))) }
  );
}

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;

globalThis.fetch = async (input, init) => {
  const url = String(input);
  const body = init?.body ? JSON.parse(init.body) : undefined;

  if (nodeUrls.includes(url)) return nearRpc(url, body);

  if (url === `${API}/multichain_lending_requests`) {
    relayerPosts.push(body);
    return Response.json({ code: 0, data: "batch-1", msg: "" });
  }
  if (url === `${API}/get_multichain_lending_data?batch_id=batch-1`) {
    return Response.json(
      relayerResults.map((result) => ({
        batch_status: 2,
        request_result: JSON.stringify(result),
      }))
    );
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
// Retries and polling are not waited for here.
globalThis.setTimeout = (callback, _delay, ...args) =>
  originalSetTimeout(callback, 0, ...args);

const quoteParams = {
  originAsset: "nep141:usdt.tether-token.near",
  destinationAsset: "nep141:usdt.tether-token.near",
  amount: "1000000",
  refundTo: "refund-address",
};

function assertQuoted(result) {
  assert.equal(result.quoteStatus, "success");
  assert.equal("errorCode" in result, false);
  assert.equal(
    result.quoteSuccessResult.quote.depositAddress,
    "deposit-address"
  );
  assert.equal(quoteRequests.length, 1);
  assert.deepEqual(rpcCalls, [], "nothing is read before a quote");
}

try {
  const sdk = await import("../dist/index.js");
  const {
    ACCOUNT_MANAGER_CALL_BLOCKED_MESSAGE,
    ADD_WALLET_ROLLED_BACK_MESSAGE,
    ADD_WALLET_UNVERIFIED_MESSAGE,
    assertNoAccountManagerCall,
    confirmAddWalletResult,
    fetchIntentsCreateOrder,
    getCreateMcaCustomRecipientMsg,
    getLatestMcaWasmCodeHash,
    getMcaByWallet,
    getMcaContractHash,
    getMcaWallets,
    getNearAddingTransaction,
    getNearExecTransaction,
    prepareBusinessDataOnRemoveWallet,
    getSupplyCustomRecipientMsg,
    getSupplyDepositData,
    get_near_tx_status,
    intentsQuotation,
    isMcaUpgradeRequired,
    isWalletListedByMca,
    prepareBusinessDataOnAddWallet,
    prepareBusinessDataOnBorrow,
    prepareBusinessDataOnClaim,
    prepareBusinessDataOnUpgradeMca,
    prepareNearAddingRequest,
    format_wallet,
    readAddWalletReturn,
    decodeNearReturnValue,
    setCustomNodeUrls,
    setSdkEnv,
    submitSignedTransactionToRelayer,
  } = sdk;

  setSdkEnv("prd");
  setCustomNodeUrls(nodeUrls);

  for (const name of [
    "assertWalletUnbound",
    "assertMcaListsWallets",
    "assertLendingRecipientAllowed",
    "resolveMcaByWallet",
    "McaBindingMismatchError",
    "MCA_BINDING_ERROR_CODE",
  ])
    assert.equal(name in sdk, false, `${name} is no longer exported`);
  console.log("the binding checks are no longer exported");

  // ---- getMcaByWallet ----

  resetChain();
  assert.equal(
    await getMcaByWallet({ chain: "btc", identityKey: newAddress }),
    null
  );
  assert.equal(
    await getMcaByWallet({ chain: "evm", identityKey: ownerAddress }),
    ownerMca
  );
  assert.equal(
    await getMcaByWallet({ chain: "solana", identityKey: strayAddress }),
    otherMca
  );
  assert.deepEqual(rpcCalls, [
    `${AM}.get_mca_by_wallet`,
    `${AM}.get_mca_by_wallet`,
    `${AM}.get_mca_by_wallet`,
  ]);
  console.log("getMcaByWallet returns the Account Manager's answer as it is");

  // ---- wallets of an MCA ----

  resetChain();
  assert.deepEqual(await getMcaWallets(otherMca), [otherWallet]);
  assert.equal(
    await isWalletListedByMca({
      mca: ownerMca,
      wallet: { EVM: ownerAddress.toLowerCase() },
    }),
    true
  );
  assert.equal(
    await isWalletListedByMca({ mca: otherMca, wallet: strayWallet }),
    false
  );
  await assert.rejects(getMcaWallets("wrap.near"), /Unable to read/);
  console.log("an MCA's own wallets can still be read and checked");

  // ---- quotes are not held back ----

  const supplyMsg = (w) =>
    getSupplyCustomRecipientMsg({ useAsCollateral: true, w });

  resetChain();
  assertQuoted(
    await intentsQuotation({
      ...quoteParams,
      recipient: otherMca,
      customRecipientMsg: supplyMsg(strayWallet),
    })
  );
  console.log("a supply quote is given without checking the recipient");

  resetChain();
  assertQuoted(
    await intentsQuotation({
      ...quoteParams,
      recipient: AM,
      customRecipientMsg: getCreateMcaCustomRecipientMsg({
        useAsCollateral: false,
        wallets: [newWallet, ownerWallet],
        signedMessages: ["signature", "signature"],
      }),
    })
  );
  console.log("a creation quote is given without checking the wallets");

  resetChain();
  assertQuoted(
    await fetchIntentsCreateOrder({
      ...quoteParams,
      recipient: otherMca,
      customRecipientMsg: supplyMsg(strayWallet),
    })
  );
  assert.ok(quoteRequests[0].url.endsWith("/create-order"));
  console.log("an order is placed without checking the recipient");

  resetChain();
  const supplied = await getSupplyDepositData({
    useAsCollateral: true,
    originAsset: quoteParams.originAsset,
    destinationAsset: quoteParams.destinationAsset,
    amount: quoteParams.amount,
    refundTo: quoteParams.refundTo,
    chain: "solana",
    identityKey: strayAddress,
    recipient: otherMca,
  });
  assertQuoted(supplied);
  assert.equal(supplied.depositAddress, "deposit-address");
  console.log("getSupplyDepositData returns the deposit address it is given");

  // ---- preparing an added wallet ----

  const addWalletParams = {
    mca: ownerMca,
    signature_w: "signature",
    gas_token_id: "usdt.tether-token.near",
    gas_token_amount: "1000000",
  };

  resetChain();
  const addBusiness = await prepareBusinessDataOnAddWallet({
    ...addWalletParams,
    w: otherWallet,
  });
  assert.equal(addBusiness.nonce, "7");
  assert.deepEqual(addBusiness.tx_requests, [
    { GasPayment: { token_id: "usdt.tether-token.near", amount: "1000000" } },
    { AddWallet: { wallet: otherWallet, signature: "signature" } },
  ]);
  assert.deepEqual(rpcCalls, [`${ownerMca}.get_nonce`]);
  console.log("an add wallet business is built without checking the wallet");

  // ---- the result of adding a wallet ----

  const confirm = (extra = {}) =>
    confirmAddWalletResult({
      mca: ownerMca,
      w: newWallet,
      tx_hash: "relayed-tx",
      ...extra,
    });

  resetChain();
  txs.set("relayed-tx", executed(true));
  assert.deepEqual(await confirm(), {
    status: "success",
    outcome: "bound",
    message: "",
  });
  assert.deepEqual(rpcCalls, ["tx:relayed-tx@0"]);
  assert.deepEqual(txSenders, [RELAYER]);
  console.log("an add wallet that returns true is bound");

  resetChain();
  txs.set("relayed-tx", executed(false));
  // The wallet list is not asked: the contract's answer stands.
  registeredWallets.set(ownerMca, [ownerWallet, newWallet]);
  assert.deepEqual(await confirm({ business: addBusiness }), {
    status: "error",
    outcome: "rolled_back",
    message: ADD_WALLET_ROLLED_BACK_MESSAGE,
  });
  assert.deepEqual(rpcCalls, ["tx:relayed-tx@0"]);
  console.log("an add wallet that returns false was rolled back");

  resetChain();
  txs.set("relayed-tx", executed(undefined));
  registeredWallets.set(ownerMca, [ownerWallet, newWallet]);
  assert.equal((await confirm()).outcome, "bound");
  resetChain();
  txs.set("relayed-tx", executed("true"));
  assert.equal((await confirm()).outcome, "rolled_back");
  console.log("without a boolean the Account Manager's wallet list decides");

  resetChain();
  txs.set("relayed-tx", executed(true));
  const replaceBusiness = {
    tx_requests: [
      { AddWallet: { wallet: newWallet, signature: "signature" } },
      { RemoveWallet: ownerWallet },
    ],
  };
  assert.equal(
    (await confirm({ business: replaceBusiness })).outcome,
    "rolled_back"
  );
  assert.deepEqual(rpcCalls, Array(3).fill(`${AM}.list_wallets_by_mca`));
  console.log("a business that does not end with AddWallet uses the list");

  resetChain();
  registeredWallets.set(ownerMca, [ownerWallet, newWallet]);
  assert.equal((await confirm({ tx_hash: undefined })).outcome, "bound");
  assert.deepEqual(rpcCalls, [`${AM}.list_wallets_by_mca`]);
  console.log("without a transaction hash the list decides");

  resetChain();
  registeredWallets.delete(ownerMca);
  assert.deepEqual(await confirm(), {
    status: "error",
    outcome: "unknown",
    message: ADD_WALLET_UNVERIFIED_MESSAGE,
  });
  resetChain();
  registeredWallets.set(ownerMca, []);
  assert.equal((await confirm()).outcome, "unknown");
  console.log("an outcome that cannot be read is unknown, not a failure");

  // ---- reading a transaction ----

  resetChain();
  txs.set("relayed-tx", executed(true));
  txNodeDown.add(nodeUrls[0]);
  assert.deepEqual(
    await get_near_tx_status({ txHash: "relayed-tx", senderId: RELAYER }),
    { status: "success", returnValue: true }
  );
  assert.deepEqual(rpcCalls, ["tx:relayed-tx@0", "tx:relayed-tx@1"]);
  console.log("a transaction one node has not seen is read from the next");

  resetChain();
  txs.set("relayed-tx", {
    final_execution_status: "INCLUDED",
    status: { SuccessValue: encode(true) },
  });
  assert.equal(
    (await get_near_tx_status({ txHash: "relayed-tx", senderId: RELAYER }))
      .status,
    "pending"
  );
  txs.set("relayed-tx", {
    final_execution_status: "FINAL",
    status: { Failure: { ActionError: { index: 0 } } },
  });
  assert.equal(
    (await get_near_tx_status({ txHash: "relayed-tx", senderId: RELAYER }))
      .status,
    "error"
  );
  const missing = await get_near_tx_status({
    txHash: "unknown-tx",
    senderId: RELAYER,
  });
  assert.equal(missing.status, "pending");
  assert.match(missing.error, /near-rpc-2\.invalid/);
  console.log("an unfinished, failed or unknown transaction has no value");

  resetChain();
  const answered = {
    final_execution_status: "FINAL",
    status: { SuccessValue: encode(true) },
    transaction_outcome: { outcome: { status: { SuccessReceiptId: "first" } } },
  };
  txs.set("relayed-tx", {
    ...answered,
    receipts_outcome: [
      { outcome: { status: { SuccessValue: "" } } },
      { outcome: { status: { Failure: { ActionError: { index: 0 } } } } },
    ],
  });
  const failedInside = await get_near_tx_status({
    txHash: "relayed-tx",
    senderId: RELAYER,
  });
  assert.equal(failedInside.status, "error");
  assert.match(failedInside.error, /ActionError/);
  txs.set("relayed-tx", {
    ...answered,
    receipts_outcome: [{ outcome: { status: { SuccessValue: "" } } }],
  });
  assert.deepEqual(
    await get_near_tx_status({ txHash: "relayed-tx", senderId: RELAYER }),
    { status: "success", returnValue: true }
  );
  console.log("a transaction with a failed receipt is an error");

  // ---- submitting to the relayer ----

  const submit = (business) =>
    submitSignedTransactionToRelayer({
      mca: ownerMca,
      w: ownerWallet,
      signedBusiness: "signed",
      business,
    });

  resetChain();
  txs.set("relayed-tx", executed(true));
  assert.deepEqual(await submit(addBusiness), {
    status: "success",
    tx_hash: "relayed-tx",
    message: "",
    addWalletOutcome: "bound",
  });
  assert.equal(relayerPosts.length, 1);
  assert.equal(relayerPosts[0].mca_id, ownerMca);
  console.log("a relayed add wallet succeeds once the wallet is bound");

  resetChain();
  txs.set("relayed-tx", executed(false));
  assert.deepEqual(await submit(addBusiness), {
    status: "error",
    tx_hash: "relayed-tx",
    message: ADD_WALLET_ROLLED_BACK_MESSAGE,
    addWalletOutcome: "rolled_back",
  });
  console.log("a relayed add wallet that was rolled back is an error");

  resetChain();
  relayerResults = [{ tx_hash: "relayed-tx", tx_err_msg: "Smart contract panicked" }];
  assert.deepEqual(await submit(addBusiness), {
    status: "error",
    tx_hash: "relayed-tx",
    message: "Relayer execution failed",
  });
  assert.deepEqual(rpcCalls, []);
  console.log("a relayer failure is reported as before");

  resetChain();
  const claimBusiness = await prepareBusinessDataOnClaim({
    mca: ownerMca,
    gas_token_id: "usdt.tether-token.near",
    gas_token_amount: "1000000",
  });
  rpcCalls = [];
  assert.deepEqual(await submit(claimBusiness), {
    status: "success",
    tx_hash: "relayed-tx",
    message: "",
  });
  assert.deepEqual(rpcCalls, []);
  console.log("a business without AddWallet is reported as before");

  // ---- adding a NEAR wallet ----

  const nearWallet = { Near: "added.near" };

  resetChain();
  assert.deepEqual(
    format_wallet({ chain: "near", identityKey: "added.near" }),
    nearWallet
  );
  registry.set(walletKey(nearWallet), ownerMca);
  assert.equal(
    await getMcaByWallet({ chain: "near", identityKey: "added.near" }),
    ownerMca
  );
  console.log("a NEAR account is a wallet like the others");

  resetChain();
  const nearRequest = await prepareNearAddingRequest({
    mca: ownerMca,
    near_account_id: "added.near",
  });
  // The signer signs this text, so the order of the fields is part of it.
  assert.equal(
    JSON.stringify(nearRequest),
    `{"mca_id":"${ownerMca}","near_account_id":"added.near","nonce":"7"}`
  );
  assert.deepEqual(rpcCalls, [`${ownerMca}.get_nonce`]);
  console.log("the request to add a NEAR wallet is ready to sign");

  // The arguments of a call that went through on mainnet.
  const mainnetArgs =
    '{"signed_request":{"request":{"mca_id":"rhea000005.multica.near","near_account_id":"dalanglang.near","nonce":"23"},"signer_wallet":{"EVM":"22a844906e63df0dae553e994af9057a8120491f"},"signer_signature":"69205983b017a3390a754368e695f4162bd2843a0dc7049362107e78a750c45c55ad6a11486601f2443d6a1856de47f22b7598cef6138d77e8303fb061d2cd091c"}}';
  const mainnetCall = JSON.parse(mainnetArgs).signed_request;
  resetChain();
  const nearTx = getNearAddingTransaction({
    request: mainnetCall.request,
    signer_wallet: mainnetCall.signer_wallet,
    signer_signature: mainnetCall.signer_signature,
  });
  assert.equal(JSON.stringify(nearTx.args), mainnetArgs);
  assert.deepEqual(
    { ...nearTx, args: undefined },
    {
      receiverId: AM,
      methodName: "execute_near_adding",
      args: undefined,
      gas: "250000000000000",
      deposit: "1",
    }
  );
  assert.deepEqual(rpcCalls, []);
  setSdkEnv("stg");
  assert.equal(
    getNearAddingTransaction({
      request: nearRequest,
      signer_wallet: ownerWallet,
      signer_signature: "signature",
    }).receiverId,
    "ma.private-mainnet.ref-dev-team.near"
  );
  setSdkEnv("prd");
  setCustomNodeUrls(nodeUrls);
  console.log("execute_near_adding goes to the Account Manager with 1 yocto");

  resetChain();
  txs.set("near-tx", executed(true));
  assert.equal(
    (
      await confirmAddWalletResult({
        mca: ownerMca,
        w: nearWallet,
        tx_hash: "near-tx",
        senderId: "added.near",
      })
    ).outcome,
    "bound"
  );
  assert.deepEqual(txSenders, ["added.near"]);
  txs.set("near-tx", executed(false));
  assert.equal(
    (
      await confirmAddWalletResult({
        mca: ownerMca,
        w: nearWallet,
        tx_hash: "near-tx",
        senderId: "added.near",
      })
    ).outcome,
    "rolled_back"
  );
  assert.equal(readAddWalletReturn(decodeNearReturnValue(encode(true))), "bound");
  assert.equal(
    readAddWalletReturn(decodeNearReturnValue(encode(false))),
    "rolled_back"
  );
  assert.equal(readAddWalletReturn(decodeNearReturnValue("")), "unknown");
  console.log("a NEAR wallet is added only when the call returns true");

  resetChain();
  await assert.rejects(
    prepareBusinessDataOnAddWallet({ ...addWalletParams, w: nearWallet }),
    /prepareNearAddingRequest/
  );
  assert.deepEqual(rpcCalls, []);
  console.log("a NEAR wallet is not put into an AddWallet request");

  // ---- calls addressed to the Account Manager ----

  const callTo = (receiver_id) => ({
    tx_requests: [
      { GasPayment: { token_id: "near", amount: "1" } },
      {
        FunctionCall: {
          receiver_id,
          function_calls: [
            { method_name: "any", args: "{}", gas: "1", deposit: "0" },
          ],
        },
      },
      "UpgradeToLatest",
    ],
  });
  const blocked = { message: ACCOUNT_MANAGER_CALL_BLOCKED_MESSAGE };

  resetChain();
  assert.throws(() => assertNoAccountManagerCall(callTo(AM), ownerMca), blocked);
  assert.throws(() => assertNoAccountManagerCall(callTo(AM)), blocked);
  assert.throws(
    () => assertNoAccountManagerCall(callTo("am.test.near"), "id_1.am.test.near"),
    blocked
  );
  assertNoAccountManagerCall(callTo(LOGIC), ownerMca);
  assertNoAccountManagerCall(callTo("am.test.near"), ownerMca);
  assertNoAccountManagerCall(addBusiness, ownerMca);
  assertNoAccountManagerCall(undefined, ownerMca);
  console.log("a call to the Account Manager is told apart from other calls");

  resetChain();
  assert.deepEqual(await submit({ nonce: "7", deadline: "1", ...callTo(AM) }), {
    status: "error",
    message: ACCOUNT_MANAGER_CALL_BLOCKED_MESSAGE,
  });
  assert.deepEqual(relayerPosts, []);
  console.log("a call to the Account Manager is not handed to the relayer");

  resetChain();
  await assert.rejects(
    prepareBusinessDataOnBorrow({
      mca: ownerMca,
      recipient: "recipient",
      tokenId: AM,
      originAsset: quoteParams.originAsset,
      destinationAsset: quoteParams.destinationAsset,
      amountBurrow: "1",
      amountToken: "1",
      config: { enable_pyth_oracle: true, oracle_account_id: "oracle.near" },
      simpleWithdrawData: { tokenId: "wrap.near", amount: "1", amountBurrow: "1" },
    }),
    blocked
  );
  console.log("a business is not built around a call to the Account Manager");

  // ---- a business sent by a NEAR wallet ----

  const gasPayment = {
    GasPayment: { token_id: "usdt.tether-token.near", amount: "1000000" },
  };
  resetChain();
  assert.deepEqual(addBusiness.tx_requests[0], gasPayment);
  assert.deepEqual(claimBusiness.tx_requests[0], gasPayment);
  const nearClaim = await prepareBusinessDataOnClaim({ mca: ownerMca });
  assert.deepEqual(nearClaim.tx_requests, claimBusiness.tx_requests.slice(1));
  assert.deepEqual(
    (
      await prepareBusinessDataOnAddWallet({
        mca: ownerMca,
        w: otherWallet,
        signature_w: "signature",
      })
    ).tx_requests,
    [{ AddWallet: { wallet: otherWallet, signature: "signature" } }]
  );
  assert.deepEqual(
    (await prepareBusinessDataOnRemoveWallet({ mca: ownerMca, w: otherWallet }))
      .tx_requests,
    [{ RemoveWallet: otherWallet }]
  );
  assert.deepEqual(
    (
      await prepareBusinessDataOnRemoveWallet({
        mca: ownerMca,
        w: otherWallet,
        gas_token_id: "usdt.tether-token.near",
        gas_token_amount: "1000000",
      })
    ).tx_requests,
    [gasPayment, { RemoveWallet: otherWallet }]
  );
  await assert.rejects(
    prepareBusinessDataOnClaim({
      mca: ownerMca,
      gas_token_id: "usdt.tether-token.near",
    }),
    /given together/
  );
  console.log("a business can be built without the relayer's gas payment");

  const borrowParams = {
    mca: ownerMca,
    recipient: "recipient",
    tokenId: "usdt.tether-token.near",
    originAsset: quoteParams.originAsset,
    destinationAsset: quoteParams.destinationAsset,
    amountBurrow: "1",
    amountToken: "1",
    config: { enable_pyth_oracle: true, oracle_account_id: "oracle.near" },
  };
  const methodsOf = (business) =>
    business.tx_requests.flatMap((request) =>
      request.FunctionCall.function_calls.map((call) => call.method_name)
    );
  resetChain();
  const { businessMap: nearBorrow } =
    await prepareBusinessDataOnBorrow(borrowParams);
  assert.deepEqual(methodsOf(nearBorrow), [
    "storage_deposit",
    "execute_with_pyth",
    "storage_deposit",
    "ft_transfer",
  ]);
  const { businessMap: relayedBorrow } = await prepareBusinessDataOnBorrow({
    ...borrowParams,
    simpleWithdrawData: { tokenId: "wrap.near", amount: "1", amountBurrow: "1" },
  });
  assert.deepEqual(methodsOf(relayedBorrow), [
    "simple_withdraw",
    ...methodsOf(nearBorrow),
  ]);
  assert.equal(
    JSON.parse(relayedBorrow.tx_requests[0].FunctionCall.function_calls[0].args)
      .recipient_id,
    RELAYER
  );
  console.log("a business can be built without the withdrawal for the relayer");

  // The arguments of an exec call a NEAR wallet sent on mainnet.
  const mainnetExecArgs =
    '{"business":{"nonce":"3","deadline":"1798362791407","tx_requests":[{"AddWallet":{"wallet":{"EVM":"d8b98d77dc17ec9301d648428dd3f9f8bc574bf0"},"signature":"f60b643a35211159cfa9312a7006b13144e3fc717fda3790f9034505afbe982c51568a63422b34a6d77ef380fae1a868bfb94468c584b7450f3b3bda830a75941b"}}]},"signer_wallet":{"Near":"dalanglang.near"},"signature":""}';
  resetChain();
  const execTx = getNearExecTransaction({
    mca: "id_001700.multica.near",
    near_account_id: "dalanglang.near",
    business: JSON.parse(mainnetExecArgs).business,
  });
  assert.equal(JSON.stringify(execTx.args), mainnetExecArgs);
  assert.deepEqual(
    { ...execTx, args: undefined },
    {
      receiverId: "id_001700.multica.near",
      methodName: "exec",
      args: undefined,
      gas: "300000000000000",
      deposit: "0",
    }
  );
  assert.deepEqual(rpcCalls, []);
  console.log("exec goes to the MCA from its NEAR wallet, with nothing signed");

  const execOf = (business, extra = {}) =>
    getNearExecTransaction({
      mca: ownerMca,
      near_account_id: "added.near",
      business,
      ...extra,
    });
  assert.equal(
    execOf(nearBorrow, { attach_deposit: "1250000000000000000000" }).deposit,
    "1250000000000000000000"
  );
  assert.throws(
    () => execOf(nearBorrow, { attach_deposit: "0.00125" }),
    /yoctoNEAR/
  );
  assert.throws(
    () => execOf({ nonce: "7", deadline: "1", ...callTo(AM) }),
    blocked
  );
  console.log("exec carries the NEAR it is given and no call to the Account Manager");

  // ---- upgrading an MCA ----

  resetChain();
  assert.equal(await getLatestMcaWasmCodeHash(), LATEST_HASH);
  assert.equal(await getMcaContractHash(ownerMca), OLD_HASH);
  assert.equal(await isMcaUpgradeRequired(ownerMca), true);
  console.log("an MCA on older code has to be upgraded");

  resetChain();
  accounts.set(ownerMca, {
    code_hash: NO_CODE_HASH,
    global_contract_hash: LATEST_HASH,
  });
  assert.equal(await isMcaUpgradeRequired(ownerMca), false);
  accounts.set(ownerMca, { code_hash: OLD_HASH });
  assert.equal(await getMcaContractHash(ownerMca), OLD_HASH);
  assert.equal(await isMcaUpgradeRequired(ownerMca), true);
  accounts.set(ownerMca, { code_hash: NO_CODE_HASH });
  assert.equal(await getMcaContractHash(ownerMca), null);
  assert.equal(await isMcaUpgradeRequired(ownerMca), false);
  console.log("an MCA on the latest code, or without code, is left alone");

  resetChain();
  latestHash = null;
  assert.equal(await getLatestMcaWasmCodeHash(), null);
  assert.equal(await isMcaUpgradeRequired(ownerMca), false);
  console.log("an unreadable latest hash does not ask for an upgrade");

  resetChain();
  const upgradeBusiness = await prepareBusinessDataOnUpgradeMca({
    mca: ownerMca,
    gas_token_id: "near",
    gas_token_amount: "5000000000000000000000",
  });
  assert.equal(upgradeBusiness.nonce, "7");
  assert.deepEqual(upgradeBusiness.tx_requests, [
    { GasPayment: { token_id: "near", amount: "5000000000000000000000" } },
    "UpgradeToLatest",
  ]);
  rpcCalls = [];
  assert.equal((await submit(upgradeBusiness)).status, "success");
  assert.deepEqual(rpcCalls, []);
  console.log("an upgrade business is built and relayed like any other");
} finally {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
}

import Big from "big.js";
import { config_near, getIntentsQuoteConfig } from "../config/config";
import {
  IRelayerResult,
  IIntentItem,
  IStatus,
  IIntentSwapDetails,
  IntentsOrdersParams,
  IIntentsQuoteResult,
  QuotationParams,
} from "../types/index";
import { bignumber } from "mathjs";
import { assertLendingRecipientAllowed } from "./recipientGuard";
import {
  MCA_BINDING_UNVERIFIED_MESSAGE,
  getMcaBindingErrorCode,
} from "./mcaBinding";

function getNearRuntimeUrls() {
  return {
    oneClickUrl: config_near.oneClickUrl,
    oneClickProxyUrl: config_near.oneClickProxyUrl,
    indexUrl: config_near.indexUrl,
    findPathUrl: config_near.findPathUrl,
  };
}

function getIntentsOrderApiUrl() {
  return `${config_near.indexUrl}/api/1click`;
}

let _signatureCache: { key: CryptoKey; raw: Uint8Array } | null = null;

async function _getOrImportKey(): Promise<{
  key: CryptoKey;
  raw: Uint8Array;
} | null> {
  if (_signatureCache) return _signatureCache;
  const keyStr =
    (typeof process !== "undefined" && process.env?.NEXT_PUBLIC_CRYPTO_KEY) ||
    undefined;
  if (!keyStr) return null;
  try {
    const raw = new TextEncoder().encode(keyStr);
    const key = await globalThis.crypto.subtle.importKey(
      "raw",
      raw,
      { name: "AES-CBC" },
      false,
      ["encrypt"]
    );
    _signatureCache = { key, raw };
    return _signatureCache;
  } catch {
    return null;
  }
}

function _toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export async function getSignature(
  plaintext: string
): Promise<string | undefined> {
  const imported = await _getOrImportKey();
  if (!imported) return undefined;
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const encoded = new TextEncoder().encode(plaintext);
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: "AES-CBC", iv },
    imported.key,
    encoded
  );
  return _toBase64(iv.buffer) + _toBase64(encrypted);
}

export const getAuthenticationHeaders = async (
  path: string
): Promise<Record<string, string>> => {
  const time = Math.round(new Date().getTime() / 1000);
  const o = { path, time };
  const str = JSON.stringify(o);
  const signature = await getSignature(str);
  if (!signature) return {};
  return {
    Authentication: signature,
  };
};

export async function get_liquidations(
  accountId: string,
  page?: number,
  pageSize?: number,
  assets?: any
) {
  try {
    const response = await fetch(
      `${config_near.dataServiceUrl}/burrow/get_burrow_liquidate_records/${accountId}?page_number=${page}&page_size=${pageSize}`,
      {
        method: "GET",
        headers: {
          "Content-type": "application/json; charset=UTF-8",
          ...(await getAuthenticationHeaders(
            `/burrow/get_burrow_liquidate_records/${accountId}`
          )),
        },
      }
    );

    const liquidationData: any = await response.json().catch(() => ({}));
    const unreadIds: Array<string> = [];
    liquidationData?.record_list?.forEach((d: any) => {
      if (d.RepaidAssets) {
        d.RepaidAssets?.forEach((a: any) => {
          const tokenId = a.token_id;
          const asset = assets?.data?.[tokenId];
          a.data = asset;
        });
      }
      if (d.LiquidatedAssets) {
        d.LiquidatedAssets?.forEach((a: any) => {
          const tokenId = a.token_id;
          const asset = assets?.data?.[tokenId];
          a.data = asset;
        });
      }
      if (d.isRead === false) {
        unreadIds.push(d.receipt_id);
      }
    });

    return { liquidationData, unreadIds };
  } catch (err) {
    console.error(err);
    return { liquidationData: {}, unreadIds: [] };
  }
}

export async function get_token_detail(tokenId: string, period = 1) {
  try {
    const response = (
      await fetch(
        `${config_near.dataServiceUrl}/burrow/get_token_detail/${tokenId}?period=${period}`,
        {
          method: "GET",
          headers: {
            "Content-type": "application/json; charset=UTF-8",
            ...(await getAuthenticationHeaders(
              `${config_near.dataServiceUrl}/burrow/get_token_detail/${tokenId}`
            )),
          },
        }
      )
    )
      .json()
      .catch(() => {
        return [];
      });
    return response;
  } catch (err) {
    return [];
  }
}

export async function get_all_tokens_metadata() {
  const data: any = await fetch(
    `${config_near.indexUrl}/list-burrow-asset-token`
  )
    .then((res) => res.json())
    .catch(() => {
      return {};
    });
  Object.keys(data).reduce((acc, cur) => {
    const tokenMetadata = data[cur];
    tokenMetadata.token_id = cur;
    acc[cur] = tokenMetadata;
    return acc;
  }, {} as any);
  return data;
}

export async function get_interest_rate(tokenId: string) {
  try {
    const response = (
      await fetch(
        `${config_near.dataServiceUrl}/burrow/get_token_interest_rate/${tokenId}`,
        {
          method: "GET",
          headers: {
            "Content-type": "application/json; charset=UTF-8",
            ...(await getAuthenticationHeaders(
              `${config_near.dataServiceUrl}/burrow/get_token_interest_rate/${tokenId}`
            )),
          },
        }
      )
    )
      .json()
      .catch(() => {
        return {};
      });
    return response;
  } catch (err) {
    return {};
  }
}

export async function get_records(
  accountId: string,
  pageNumber = 1,
  pageSize = 10
) {
  try {
    const response = (
      await fetch(
        `${config_near.indexUrl}/get-burrow-records?account_id=${accountId}&page_number=${pageNumber}&page_size=${pageSize}`,
        {
          method: "GET",
          headers: {
            "Content-type": "application/json; charset=UTF-8",
            ...(await getAuthenticationHeaders(
              `${config_near.indexUrl}/get-burrow-records`
            )),
          },
        }
      )
    )
      .json()
      .catch(() => {
        return {};
      });
    return response;
  } catch (err) {
    return {};
  }
}

export async function get_tx_id(receipt_id: string) {
  try {
    const res = await fetch(
      `${config_near.txIdApiUrl}/v1/search?keyword=${receipt_id}`,
      {
        method: "GET",
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      }
    );
    return await res.json().catch(() => ({}));
  } catch (error) {
    return {};
  }
}

function buildIntentsQuoteRequest(params: QuotationParams) {
  const { referral, appFees } = getIntentsQuoteConfig();
  const resolvedAppFees = params.appFees ?? appFees;
  return {
    originAsset: params?.originAsset,
    destinationAsset: params?.destinationAsset,
    amount: params?.amount,
    refundTo: params?.refundTo,
    recipient: params?.recipient,
    customRecipientMsg: params?.customRecipientMsg,
    dry: params?.dry || false,
    swapType: params.isReverse ? "EXACT_OUTPUT" : "EXACT_INPUT",
    refundType: "ORIGIN_CHAIN",
    recipientType: "DESTINATION_CHAIN",
    depositType: "ORIGIN_CHAIN",
    deadline: new Date(Date.now() + 1 * 60 * 60 * 1000).toISOString(),
    referral,
    quoteWaitingTimeMs: 3000,
    slippageTolerance:
      typeof params.slippageTolerance == "number" ? params.slippageTolerance : 50,
    ...(resolvedAppFees ? { appFees: resolvedAppFees } : {}),
    ...(params.extraParams ?? {}),
  };
}

function normalizeIntentsQuoteResponse(response: any): IIntentsQuoteResult {
  const quote = response?.quote;
  if (quote) {
    const feeAmountBig = new Big(quote?.amountInFormatted || 0).minus(
      quote?.amountOutFormatted || 0
    );
    const feeUsdBig = new Big(quote?.amountInUsd || 0).minus(
      quote?.amountOutUsd || 0
    );
    return {
      quoteStatus: "success",
      quoteSuccessResult: response,
      quoteFeeData: {
        feeAmount: feeAmountBig.gt(0) ? feeAmountBig.toFixed() : "0",
        feeUsd: feeUsdBig.gt(0) ? feeUsdBig.toFixed() : "0",
      },
    };
  }

  return {
    quoteStatus: "error",
    message: response?.message || response?.error,
  };
}

// The refusal for a recipient that must not be used with the wallets named in
// the recipient message, or null when it passed. Checked on the request as it
// is sent, so that a recipient or message set through `extraParams` is covered.
async function refuseUnsafeRecipient(
  params: QuotationParams
): Promise<IIntentsQuoteResult | null> {
  const request: Record<string, unknown> = buildIntentsQuoteRequest(params);
  const { recipient, customRecipientMsg } = request;
  try {
    await assertLendingRecipientAllowed({
      recipient: typeof recipient === "string" ? recipient : "",
      customRecipientMsg:
        customRecipientMsg == null || typeof customRecipientMsg === "string"
          ? customRecipientMsg
          : JSON.stringify(customRecipientMsg),
    });
    return null;
  } catch (error: any) {
    return {
      quoteStatus: "error",
      message: error?.message || MCA_BINDING_UNVERIFIED_MESSAGE,
      errorCode: getMcaBindingErrorCode(error),
    };
  }
}

/**
 * A quote whose recipient message names wallets is only requested when the
 * recipient may be used with them (see `assertLendingRecipientAllowed`).
 * Otherwise the result is an error carrying an `errorCode`, and no deposit
 * address is produced.
 */
export async function fetchIntentsQuotation(
  params: QuotationParams
): Promise<IIntentsQuoteResult> {
  const refusal = await refuseUnsafeRecipient(params);
  if (refusal) return refusal;
  return requestIntentsQuotation(params);
}

async function requestIntentsQuotation(
  params: QuotationParams
): Promise<IIntentsQuoteResult> {
  try {
    const res_params = buildIntentsQuoteRequest(params);
    const { oneClickProxyUrl } = getNearRuntimeUrls();
    const response: any = await fetch(`${oneClickProxyUrl}/quote`, {
      method: "POST",
      headers: {
        "Content-type": "application/json; charset=UTF-8",
        ...(params.authorization
          ? {
              Authorization: params.authorization,
            }
          : {}),
      },
      body: JSON.stringify(res_params),
    }).then((res) => {
      return res.json();
    });
    return normalizeIntentsQuoteResponse(response);
  } catch (error: any) {
    return {
      quoteStatus: "error",
      message: error?.message || error?.error,
    };
  }
}

/** Refuses an unsafe recipient the same way `fetchIntentsQuotation` does. */
export async function fetchIntentsCreateOrder(
  params: QuotationParams
): Promise<IIntentsQuoteResult> {
  const refusal = await refuseUnsafeRecipient(params);
  if (refusal) return refusal;
  try {
    const res_params = buildIntentsQuoteRequest(params);
    const intentsOrderApiUrl = getIntentsOrderApiUrl();
    const response: any = await fetch(`${intentsOrderApiUrl}/create-order`, {
      method: "POST",
      headers: {
        "Content-type": "application/json; charset=UTF-8",
      },
      body: JSON.stringify(res_params),
    }).then((res) => {
      return res.json();
    });

    const normalizedResponse = normalizeIntentsQuoteResponse(response);

    if (normalizedResponse.quoteStatus === "success") {
      return normalizedResponse;
    }

    return requestIntentsQuotation(params);
  } catch (error: any) {
    return requestIntentsQuotation(params);
  }
}

export async function fetchIntentsOrders(params: IntentsOrdersParams) {
  try {
    const intentsOrderApiUrl = getIntentsOrderApiUrl();
    const searchParams = new URLSearchParams({
      refund_to: params.refundTo,
    });

    if (typeof params.pageNumber === "number") {
      searchParams.set("page_number", String(params.pageNumber));
    }

    if (typeof params.pageSize === "number") {
      searchParams.set("page_size", String(params.pageSize));
    }

    const response = await fetch(
      `${intentsOrderApiUrl}/orders?${searchParams.toString()}`,
      {
        method: "GET",
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      }
    ).then((res) => {
      return res.json();
    });

    return response;
  } catch (error) {
    console.error("Error fetchIntentsOrders:", error);
    return null;
  }
}

export async function fetchIntentsTransactionStatus(depositAddress: string) {
  try {
    const { oneClickProxyUrl } = getNearRuntimeUrls();
    const response = await fetch(
      `${oneClickProxyUrl}/status?depositAddress=${depositAddress}`,
      {
        method: "GET",
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      }
    ).then((res) => {
      return res.json();
    });
    return response;
  } catch (error) {
    console.error("Error fetchIntentsTransactionStatus:", error);
    return null;
  }
}

export async function fetchIntentsTokens(): Promise<IIntentItem[]> {
  try {
    const { oneClickUrl } = getNearRuntimeUrls();
    const response = await fetch(`${oneClickUrl}/tokens`, {
      method: "GET",
      headers: {
        "Content-type": "application/json; charset=UTF-8",
      },
    }).then((res) => {
      return res.json();
    });
    return response as IIntentItem[];
  } catch (error) {
    console.error("Error fetching fetchIntentsTokens:", error);
    return [];
  }
}

type IIntentsStatus = "success" | "refunded" | "failed";
export async function pollingTransactionStatus(
  depositAddress: string
): Promise<{
  status: IIntentsStatus;
  swapDetails: IIntentSwapDetails;
}> {
  let isOver = false;
  let status: any;
  let swapDetails: any;
  while (!isOver) {
    const resString = await fetchIntentsTransactionStatus(depositAddress);
    const parsed: any = resString || {};
    status = parsed?.status?.toLowerCase();
    if (status == "success" || status == "refunded" || status == "failed") {
      isOver = true;
      swapDetails = parsed?.swapDetails || {};
    } else {
      await new Promise((resolve) => {
        setTimeout(() => {
          resolve(true);
        }, 5000);
      });
    }
  }
  return {
    status,
    swapDetails,
  };
}

export async function findPath({
  amountIn,
  tokenIn,
  tokenOut,
  slippage,
}: {
  amountIn: string | number;
  tokenIn: string;
  tokenOut: string;
  slippage: number;
}) {
  if (!tokenIn || !tokenOut) {
    return {
      result_code: 1007,
      result_message: "internal error: missing tokenIn or tokenOut",
      result_data: null,
    };
  }

  const timeoutDuration = 5000;
  const controller = new AbortController();
  const timeOutId = setTimeout(() => controller.abort(), timeoutDuration);

  const params = new URLSearchParams({
    amountIn: String(amountIn),
    tokenIn: String(tokenIn),
    tokenOut: String(tokenOut),
    pathDeep: String(3),
    slippage: String(Number(slippage)),
  });

  const { findPathUrl } = getNearRuntimeUrls();
  const url = `${findPathUrl}/findPath?${params.toString()}`;

  const resultFromServer = await fetch(url, { signal: controller.signal })
    .then((res) => res.json())
    .catch((error) => ({
      result_code: 1007,
      result_message: error?.message || "internal error",
      result_data: null,
    }))
    .finally(() => clearTimeout(timeOutId));

  return resultFromServer;
}

export async function getMultichainLendingConfig(): Promise<
  Record<string, string>[]
> {
  try {
    const { indexUrl } = getNearRuntimeUrls();
    const response = await fetch(`${indexUrl}/get_multichain_lending_config`, {
      method: "GET",
      headers: {
        "Content-type": "application/json; charset=UTF-8",
      },
    }).then((res) => {
      return res.json();
    });
    return response as Record<string, string>[];
  } catch (error) {
    console.error("Error fetching get_multichain_lending_config:", error);
    return [];
  }
}

export async function postMultichainLendingRequests({
  mca_id,
  wallet,
  request,
  page_display_data = "",
}: {
  mca_id: string;
  wallet: string;
  request: string[];
  page_display_data?: string;
}): Promise<{
  code: number;
  data: string;
  msg: string;
}> {
  try {
    const { indexUrl } = getNearRuntimeUrls();
    const params = {
      mca_id,
      wallet,
      request,
      page_display_data,
    };
    const response = await fetch(`${indexUrl}/multichain_lending_requests`, {
      method: "POST",
      headers: {
        "Content-type": "application/json; charset=UTF-8",
      },
      body: JSON.stringify(params),
    }).then((res) => {
      return res.json();
    });
    return response as any;
  } catch (error) {
    console.error("Error fetching get_multichain_lending_config:", error);
    return null as any;
  }
}

export async function getMultichainLendingData(
  batch_id: string
): Promise<IRelayerResult[]> {
  try {
    const { indexUrl } = getNearRuntimeUrls();
    const response = await fetch(
      `${indexUrl}/get_multichain_lending_data?batch_id=${batch_id}`,
      {
        method: "GET",
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      }
    ).then((res) => {
      return res.json();
    });
    return response as IRelayerResult[];
  } catch (error) {
    console.error("Error fetching get_multichain_lending_data:", error);
    return [];
  }
}

/**
 * 0（pending）1（processing) 2（complete）
 * tx_hash: The transaction has been recorded on the blockchain.
 * tx_err_msg: err msg on blockchain
 * other_err_msg: err msg on offChain
 */
export async function pollingRelayerTransactionResult(
  batch_id: string,
  interval?: number
): Promise<{
  status: IStatus;
  tx_hash: string;
}> {
  let isOver = false;
  let status: any;
  let tx_hash;
  while (!isOver) {
    const res = await getMultichainLendingData(batch_id);
    const isComplete = res.every((item) => item.batch_status == 2);
    if (isComplete) {
      isOver = true;
      const requestResult = res.map((item) => JSON.parse(item.request_result));
      const isSuccess = requestResult.every(
        (result) => !(result.other_err_msg || result.tx_err_msg)
      );
      status = isSuccess ? "success" : "error";
      tx_hash = requestResult[requestResult.length - 1].tx_hash;
    } else {
      await new Promise((resolve) => {
        setTimeout(() => {
          resolve(true);
        }, interval || 5000);
      });
    }
  }
  return {
    status,
    tx_hash,
  };
}

export async function getMultichainLendingHistory({
  mca_id,
  page_number,
  page_size,
}: {
  mca_id: string;
  page_number: number;
  page_size: number;
}) {
  try {
    const { indexUrl } = getNearRuntimeUrls();
    const response = await fetch(
      `${indexUrl}/get_multichain_lending_history?mca_id=${mca_id}&page_number=${page_number}&page_size=${page_size}`,
      {
        method: "GET",
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      }
    ).then((res) => {
      return res.json();
    });
    return response;
  } catch (error) {
    console.error("Error fetching get_multichain_lending_history:", error);
    return null;
  }
}

export async function postMultichainLendingReport({
  mca_id,
  wallet,
  request_hash,
  page_display_data,
}: {
  mca_id: string;
  wallet: string;
  request_hash: string;
  page_display_data: string;
}): Promise<{
  code: number;
  data: string;
  msg: string;
}> {
  try {
    const { indexUrl } = getNearRuntimeUrls();
    const params = {
      mca_id,
      wallet,
      request_hash,
      page_display_data,
    };
    const response = await fetch(`${indexUrl}/multichain_lending_report`, {
      method: "POST",
      headers: {
        "Content-type": "application/json; charset=UTF-8",
      },
      body: JSON.stringify(params),
    }).then((res) => {
      return res.json();
    });
    return response as any;
  } catch (error) {
    console.error("Error fetching get_multichain_lending_config:", error);
    return null as any;
  }
}

// get_multichain_lending_tokens_data?chains=bsc,stellar
export async function getMultichainTokensByChains(
  chains: string
): Promise<IIntentItem[]> {
  try {
    const { indexUrl } = getNearRuntimeUrls();
    const response = await fetch(
      `${indexUrl}/get_multichain_lending_tokens_data?chains=${chains}`,
      {
        method: "GET",
        headers: {
          "Content-type": "application/json; charset=UTF-8",
        },
      }
    ).then((res) => {
      return res.json();
    });
    return response as IIntentItem[];
  } catch (error) {
    console.error("Error fetching get_multichain_lending_tokens_data:", error);
    return [];
  }
}

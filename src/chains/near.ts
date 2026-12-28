import Decimal from "decimal.js";
import { Buffer } from "buffer";
import { keyStores, connect, Near, providers } from "near-api-js";
import { config_near, getSdkEnv } from "../config";

const activeNearNodeUrls: Partial<Record<string, string>> = {};

function getNearNodeUrls(): string[] {
  const configuredUrls =
    config_near.nodeUrls && config_near.nodeUrls.length
      ? config_near.nodeUrls
      : [config_near.nodeUrl];
  return Array.from(new Set(configuredUrls.filter(Boolean)));
}

function getActiveNearNodeUrl(nodeUrls: string[]): string {
  const env = getSdkEnv();
  const activeNodeUrl = activeNearNodeUrls[env];
  if (activeNodeUrl && nodeUrls.includes(activeNodeUrl)) {
    return activeNodeUrl;
  }
  return nodeUrls[0];
}

function getNearNodeUrlAttempts(nodeUrls: string[]): string[] {
  const activeNodeUrl = getActiveNearNodeUrl(nodeUrls);
  return [
    activeNodeUrl,
    ...nodeUrls.filter((nodeUrl) => nodeUrl !== activeNodeUrl),
  ];
}

function setActiveNearNodeUrl(nodeUrl: string) {
  activeNearNodeUrls[getSdkEnv()] = nodeUrl;
}

function isTransientNearRpcError(error: unknown): boolean {
  const maybeError = error as {
    status?: number;
    statusCode?: number;
    code?: string;
    type?: string;
    name?: string;
    message?: string;
  };
  const status = maybeError.status ?? maybeError.statusCode;
  if (
    status === 408 ||
    status === 429 ||
    (typeof status === "number" && status >= 500)
  ) {
    return true;
  }

  const errorText = [
    maybeError.code,
    maybeError.type,
    maybeError.name,
    maybeError.message,
    String(error),
  ]
    .filter(Boolean)
    .join(" ");

  return [
    "RetriesExceeded",
    "TooManyRequests",
    "Failed to fetch",
    "FetchError",
    "NetworkError",
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN",
    "fetch failed",
  ].some((pattern) => errorText.includes(pattern));
}

function formatNearRpcError(nodeUrl: string, error: unknown): string {
  const maybeError = error as {
    status?: number;
    statusCode?: number;
    message?: string;
  };
  const status = maybeError.status ?? maybeError.statusCode;
  const statusText = status ? `HTTP ${status}: ` : "";
  return `${nodeUrl} -> ${statusText}${maybeError.message || String(error)}`;
}

function createNearRpcHttpError(
  nodeUrl: string,
  status: number,
  body: string
): Error {
  const error = new Error(
    `NEAR RPC ${nodeUrl} returned HTTP ${status}: ${body}`
  );
  Object.assign(error, { status, statusCode: status });
  return error;
}

async function sendNearRpc<T>(
  nodeUrl: string,
  method: string,
  params: Record<string, any>
): Promise<T> {
  const response = await fetch(nodeUrl, {
    method: "POST",
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "dontcare",
      method,
      params,
    }),
    headers: {
      "Content-Type": "application/json",
    },
  });

  if (!response.ok) {
    throw createNearRpcHttpError(
      nodeUrl,
      response.status,
      await response.text()
    );
  }

  const payload = await response.json();
  if (payload.error) {
    const error = new Error(
      `NEAR RPC ${nodeUrl} returned error: ${JSON.stringify(payload.error)}`
    );
    Object.assign(error, {
      type: payload.error.name,
      code: payload.error.code,
    });
    throw error;
  }

  return payload.result;
}

async function withNearRpcFailover<T>(
  operation: (nodeUrl: string) => Promise<T>
): Promise<T> {
  const nodeUrls = getNearNodeUrls();
  if (!nodeUrls.length) {
    throw new Error("No NEAR RPC node URLs configured");
  }

  const attempts = getNearNodeUrlAttempts(nodeUrls);
  const transientErrors: string[] = [];

  for (const nodeUrl of attempts) {
    try {
      const result = await operation(nodeUrl);
      setActiveNearNodeUrl(nodeUrl);
      return result;
    } catch (error) {
      if (!isTransientNearRpcError(error)) {
        throw error;
      }

      transientErrors.push(formatNearRpcError(nodeUrl, error));
      if (attempts.length === 1) {
        throw error;
      }
    }
  }

  throw new Error(
    `NEAR RPC request failed for all configured endpoints: ${transientErrors.join(
      "; "
    )}`
  );
}

export async function getNearConnection(
  nodeUrl = config_near.nodeUrl
): Promise<Near> {
  let keyStore: keyStores.KeyStore;
  if (typeof (globalThis as any)["window"] === "undefined") {
    keyStore = new keyStores.InMemoryKeyStore();
  } else {
    keyStore = new keyStores.BrowserLocalStorageKeyStore();
  }
  const connection = await connect({
    keyStore,
    networkId: config_near.networkId,
    nodeUrl,
    provider: new providers.JsonRpcProvider(
      { url: nodeUrl },
      { retries: 1, wait: 0, backoff: 1 }
    ),
  });
  return connection;
}

export async function getAccountConnection(
  accountId?: string,
  nodeUrl?: string
) {
  const connection = await getNearConnection(nodeUrl);
  const account = await connection.account(
    accountId || config_near.LOGIC_CONTRACT_NAME
  );
  return account;
}

export async function view_on_near({
  contractId,
  methodName,
  args = {},
}: {
  contractId: string;
  methodName: string;
  args?: Record<string, any>;
}) {
  return withNearRpcFailover(async (nodeUrl) => {
    const response = await sendNearRpc<{ result?: number[] }>(
      nodeUrl,
      "query",
      {
        request_type: "call_function",
        finality: "optimistic",
        account_id: contractId,
        method_name: methodName,
        args_base64: Buffer.from(JSON.stringify(args)).toString("base64"),
      }
    );

    return (
      response.result &&
      response.result.length > 0 &&
      JSON.parse(Buffer.from(response.result).toString())
    );
  });
}

/** A NEAR RPC `query`, such as `view_account`, with the configured failover. */
export async function query_on_near<T>(
  params: Record<string, any>
): Promise<T> {
  return withNearRpcFailover((nodeUrl) =>
    sendNearRpc<T>(nodeUrl, "query", params)
  );
}

export interface INearTxStatus {
  /** `error` when the transaction, or any receipt it led to, failed. */
  status: "success" | "error" | "pending";
  /** What the transaction's call returned, once it has succeeded. */
  returnValue?: unknown;
  error?: string;
}

interface INearExecutionOutcome {
  outcome?: { status?: unknown };
}

function getNearFailure(status: unknown): unknown {
  return status && typeof status === "object" && "Failure" in status
    ? status.Failure
    : undefined;
}

// From here on every receipt of the transaction has run.
const EXECUTED_TX_STATUSES = ["EXECUTED_OPTIMISTIC", "EXECUTED", "FINAL"];

/**
 * A call's return value arrives as base64 JSON. `undefined` stands for both
 * "returned nothing" and "not JSON", so compare against the exact value you
 * expect instead of trusting that a transaction succeeded.
 */
export function decodeNearReturnValue(successValue: unknown): unknown {
  if (typeof successValue !== "string" || !successValue) return undefined;
  try {
    return JSON.parse(Buffer.from(successValue, "base64").toString("utf8"));
  } catch {
    return undefined;
  }
}

/**
 * The outcome of a transaction and what its call returned.
 * `senderId` is the account that signed it, e.g. the relayer.
 */
export async function get_near_tx_status({
  txHash,
  senderId,
}: {
  txHash: string;
  senderId: string;
}): Promise<INearTxStatus> {
  let lastError: string | undefined;
  // A node that has not seen the transaction answers with an error, so each
  // configured node is asked before the transaction counts as not found yet.
  for (const nodeUrl of getNearNodeUrlAttempts(getNearNodeUrls())) {
    try {
      const res = await sendNearRpc<{
        final_execution_status?: string;
        status?: unknown;
        transaction_outcome?: INearExecutionOutcome;
        receipts_outcome?: INearExecutionOutcome[];
      }>(nodeUrl, "tx", {
        tx_hash: txHash,
        sender_account_id: senderId,
        wait_until: "NONE",
      });
      const outcome = res?.status;
      // A call can answer normally after a call it made has failed, so the
      // receipts are looked at too, not only the final answer.
      const failure = [
        outcome,
        res?.transaction_outcome?.outcome?.status,
        ...(res?.receipts_outcome || []).map(
          (receipt) => receipt?.outcome?.status
        ),
      ]
        .map(getNearFailure)
        .find((found) => found !== undefined);
      if (failure !== undefined)
        return { status: "error", error: JSON.stringify(failure) };
      if (
        outcome &&
        typeof outcome === "object" &&
        "SuccessValue" in outcome &&
        EXECUTED_TX_STATUSES.includes(res.final_execution_status || "")
      )
        return {
          status: "success",
          returnValue: decodeNearReturnValue(outcome.SuccessValue),
        };
      return { status: "pending" };
    } catch (error) {
      lastError = formatNearRpcError(nodeUrl, error);
    }
  }
  return { status: "pending", error: lastError };
}

/**
 * Asks for a transaction's outcome until it has one. Still `pending` after
 * `maxAttempts` means it could not be read, not that it failed.
 */
export async function poll_near_tx_status({
  txHash,
  senderId,
  intervalMs = 1000,
  maxAttempts = 10,
}: {
  txHash: string;
  senderId: string;
  intervalMs?: number;
  maxAttempts?: number;
}): Promise<INearTxStatus> {
  let result: INearTxStatus = { status: "pending" };
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, intervalMs));
    result = await get_near_tx_status({ txHash, senderId });
    if (result.status !== "pending") return result;
  }
  return result;
}

export async function getAccountBalance(accountId: string) {
  return withNearRpcFailover(async (nodeUrl) => {
    const protocolConfig = await sendNearRpc<{
      runtime_config: { storage_amount_per_byte: string };
    }>(nodeUrl, "EXPERIMENTAL_protocol_config", { finality: "final" });
    const state = await sendNearRpc<{
      amount: string;
      locked: string;
      storage_usage: number;
    }>(nodeUrl, "query", {
      request_type: "view_account",
      finality: "optimistic",
      account_id: accountId,
    });

    const costPerByte = BigInt(
      protocolConfig.runtime_config.storage_amount_per_byte
    );
    const stateStaked = BigInt(state.storage_usage) * costPerByte;
    const staked = BigInt(state.locked);
    const total = (BigInt(state.amount) + staked).toString();
    const available = (
      BigInt(total) - (staked > stateStaked ? staked : stateStaked)
    ).toString();
    const accountBalance = Decimal.max(available, 0).toFixed();
    const totalAccountBalance = Decimal.max(total, 0).toFixed();
    return {
      accountBalance,
      totalAccountBalance,
    };
  });
}

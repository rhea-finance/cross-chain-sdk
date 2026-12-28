/**
 * A wallet as the contracts report it: one chain tag mapped to its identity,
 * e.g. `{ EVM: "6da3…" }`. An MCA can hold wallets of chains this SDK does not
 * build messages for, so the tag is not narrowed to `IWallet`.
 */
export type IMcaWalletEntry = Record<string, string>;

export function isMcaWalletEntry(value: unknown): value is IMcaWalletEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length === 1 && typeof entries[0][1] === "string" && !!entries[0][1]
  );
}

// EVM addresses are stored without a fixed case and sometimes with a prefix.
function walletKey(wallet: IMcaWalletEntry) {
  const [type, identity] = Object.entries(wallet)[0];
  return `${type}:${
    type === "EVM" ? identity.replace(/^0x/i, "").toLowerCase() : identity
  }`;
}

/** Whether `wallets` (a wallet list read from a contract) contains `wallet`. */
export function mcaListsWallet(wallets: unknown[], wallet: unknown): boolean {
  if (!isMcaWalletEntry(wallet)) return false;
  const key = walletKey(wallet);
  return wallets.some(
    (item) => isMcaWalletEntry(item) && walletKey(item) === key
  );
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Returns the first of `wallets` that `mca` does not list, or null when it
 * lists them all.
 *
 * A wallet that has just been added can be missing from a single read, so a
 * wallet that is missing is looked for once more after `recheckDelayMs` before
 * it is reported.
 */
export async function findWalletNotListedByMca({
  mca,
  wallets,
  readWallets,
  recheckDelayMs = 2000,
}: {
  mca: string;
  wallets: IMcaWalletEntry[];
  readWallets: (mca: string) => Promise<unknown[]>;
  recheckDelayMs?: number;
}): Promise<IMcaWalletEntry | null> {
  const firstMissing = (listed: unknown[]) =>
    wallets.find((wallet) => !mcaListsWallet(listed, wallet)) ?? null;

  if (!firstMissing(await readWallets(mca))) return null;
  await wait(recheckDelayMs);
  return firstMissing(await readWallets(mca));
}

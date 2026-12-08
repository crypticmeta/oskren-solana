export const WALLET_IMPORT_PENDING_MS = 60_000;

/** A bounded reading lease prevents duplicate reads without stranding abandoned imports. */
export function walletImportIsReading(
  value:
    | { status: string; phase?: "verified" | "reading"; startedAt?: string }
    | undefined,
  now = Date.now(),
): boolean {
  if (
    value?.status !== "pending" ||
    value.phase !== "reading" ||
    !value.startedAt
  )
    return false;
  const started = Date.parse(value.startedAt);
  const age = now - started;
  return Number.isFinite(started) && age >= 0 && age < WALLET_IMPORT_PENDING_MS;
}

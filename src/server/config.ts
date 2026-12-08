import "dotenv/config";

export function solanaRpcUrl() {
  const heliusKey = process.env.HELIUS_API_KEY?.trim();
  if (heliusKey) {
    const url = new URL("https://mainnet.helius-rpc.com/");
    url.searchParams.set("api-key", heliusKey);
    return url.toString();
  }
  return process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
}

export function boundedInteger(
  name: string,
  fallback: number,
  min: number,
  max: number,
  alias?: string,
) {
  const raw = process.env[name] || (alias ? process.env[alias] : undefined);
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw))
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  return value;
}

export function canonicalOrigin(request?: Request) {
  const configured = process.env.APP_URL || process.env.APP_ORIGIN;
  if (!configured) {
    if (process.env.NODE_ENV === "production" || !request)
      throw new Error("APP_URL must specify the application origin.");
    return new URL(request.url).origin;
  }
  const url = new URL(configured);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error(
      "APP_URL must be an HTTP(S) origin with no credentials, path, query or fragment.",
    );
  }
  return url.origin;
}

export function observationMaxAgeSeconds() {
  // The core simulator also rejects anything older than 120 seconds.
  return boundedInteger("MAX_OBSERVATION_AGE_SECONDS", 120, 10, 120);
}

export function marketPollIntervalSeconds() {
  return boundedInteger(
    "MARKET_POLL_INTERVAL_SECONDS",
    60,
    20,
    3600,
    "MARKET_POLL_SECONDS",
  );
}

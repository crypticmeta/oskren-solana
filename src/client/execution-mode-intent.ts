export type ExecutionMode = "paper" | "wallet";

/** Shared settings never grant Live intent; an explicit visit overrides storage. */
export function resolveExecutionMode({
  search,
  hash,
  stored,
}: {
  search: string;
  hash: string;
  stored: string | null;
}): ExecutionMode {
  if (new URLSearchParams(hash.replace(/^#/, "")).has("rule")) return "paper";
  const intent = new URLSearchParams(search).getAll("mode");
  if (intent.length === 1) {
    if (intent[0] === "demo") return "paper";
    if (intent[0] === "live") return "wallet";
  }
  return stored === "wallet" ? "wallet" : "paper";
}

/** Consume the visit intent so a later manual choice survives refresh. */
export function withoutModeIntent(href: string): string {
  const url = new URL(href);
  url.searchParams.delete("mode");
  return url.href;
}

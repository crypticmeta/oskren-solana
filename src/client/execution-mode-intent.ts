export type ExecutionMode = "paper" | "wallet";

/** Every public visit is Live; shared settings still require separate funding approval. */
export function resolveExecutionMode(_intent: {
  search: string;
  hash: string;
  stored: string | null;
}): ExecutionMode {
  return "wallet";
}

/** Consume the visit intent so a later manual choice survives refresh. */
export function withoutModeIntent(href: string): string {
  const url = new URL(href);
  url.searchParams.delete("mode");
  return url.href;
}

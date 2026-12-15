import type { FlowGraph } from "@/core/flow";

/** Compare editor and JSONB graphs without treating object key order as an edit.
 * Array order, exact decimal strings, connections and positions remain significant.
 */
export function flowFingerprint(graph: FlowGraph): string {
  return JSON.stringify(graph, (_key, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return value;
    const object = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, object[key]]),
    );
  });
}

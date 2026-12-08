import { z } from "zod";
import { flowGraphSchema, type FlowGraph } from "../core/flow";
import {
  basketInputSchema,
  conditionSchema,
  planInputSchema,
  entryBudgetSchema,
} from "../core/validation";

export interface RuleTemplate {
  version: 2 | 3 | 4 | 5;
  flow?: FlowGraph;
  signalId: string;
  operator: "lte" | "gte";
  threshold: string;
  sellBps: 2500 | 5000 | 10000;
  direction?: "entry" | "exit" | "both";
  budgetUsdc?: string;
  basket: { name: string; assetIds: string[] };
  entryBasket?: { name: string; assetIds: string[] };
}

const ruleFields = {
  signalId: conditionSchema.shape.signalId,
  operator: conditionSchema.shape.operator,
  threshold: conditionSchema.shape.threshold,
  sellBps: planInputSchema.shape.sellBps,
  basket: basketInputSchema,
};
const templateSchema = z
  .object({
    version: z.literal(2),
    ...ruleFields,
  })
  .strict();
const entryExitTemplateSchema = z
  .object({
    version: z.literal(3),
    ...ruleFields,
    direction: z.enum(["entry", "exit"]),
    budgetUsdc: entryBudgetSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.direction === "entry" && !value.budgetUsdc)
      ctx.addIssue({
        code: "custom",
        message: "An Entry rule needs a USDC budget",
        path: ["budgetUsdc"],
      });
    if (value.direction === "exit" && value.budgetUsdc !== undefined)
      ctx.addIssue({
        code: "custom",
        message: "An Exit rule uses an allocation percentage",
        path: ["budgetUsdc"],
      });
  });
// One condition carries two separately funded actions; no wallet identity is portable.
const combinedTemplateSchema = z
  .object({
    version: z.literal(4),
    ...ruleFields,
    direction: z.literal("both"),
    budgetUsdc: entryBudgetSchema,
    entryBasket: basketInputSchema,
  })
  .strict();
const flowTemplateSchema = z
  .object({
    version: z.literal(5),
    ...ruleFields,
    direction: z.enum(["entry", "exit", "both"]).optional(),
    budgetUsdc: entryBudgetSchema.optional(),
    entryBasket: basketInputSchema.optional(),
    flow: flowGraphSchema,
  })
  .strict();
// Previously shared links remain readable, but their decorative name is discarded.
const legacyTemplateSchema = z
  .object({
    version: z.literal(1),
    name: z.string().trim().min(1).max(80),
    ...ruleFields,
  })
  .strict()
  .transform(({ name: _legacyName, ...template }): RuleTemplate => ({
    ...template,
    version: 2,
  }));
const incomingTemplateSchema = z.union([
  flowTemplateSchema,
  combinedTemplateSchema,
  entryExitTemplateSchema,
  templateSchema,
  legacyTemplateSchema,
]);

const MAX_ENCODED_LENGTH = 8_192;
const MAX_DECODED_BYTES = 6_144;

function encodeBytes(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** Returns only the payload: place it after #rule= so it is not sent in HTTP requests. */
export function encodeRuleTemplate(template: RuleTemplate): string {
  const validated = z
    .union([
      flowTemplateSchema,
      combinedTemplateSchema,
      entryExitTemplateSchema,
      templateSchema,
    ])
    .parse(template);
  const bytes = new TextEncoder().encode(JSON.stringify(validated));
  if (bytes.byteLength > MAX_DECODED_BYTES)
    throw new Error("The rule template is too large to share.");
  const encoded = encodeBytes(bytes);
  if (encoded.length > MAX_ENCODED_LENGTH)
    throw new Error("The rule template is too large to share.");
  return encoded;
}

/** A decoded template is reviewable configuration, never permission to create or activate a plan. */
export function decodeRuleTemplate(raw: string | null): RuleTemplate | null {
  if (
    !raw ||
    raw.length > MAX_ENCODED_LENGTH ||
    raw.length % 4 === 1 ||
    !/^[A-Za-z0-9_-]+$/.test(raw)
  )
    return null;
  try {
    const binary = atob(raw.replaceAll("-", "+").replaceAll("_", "/"));
    if (binary.length > MAX_DECODED_BYTES) return null;
    const bytes = Uint8Array.from(binary, (character) =>
      character.charCodeAt(0),
    );
    if (encodeBytes(bytes) !== raw) return null;
    const json = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed = incomingTemplateSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

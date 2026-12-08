import Decimal from "decimal.js";
import { z } from "zod";
import { isAssetId, getAsset } from "./registry";

export const assetIdSchema = z
  .string()
  .min(1)
  .max(120)
  .refine(isAssetId, "Use a valid token identity");

export const positiveDecimalSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/, "Use a positive decimal number")
  .refine((value) => {
    try {
      return new Decimal(value).isFinite() && new Decimal(value).gt(0);
    } catch {
      return false;
    }
  }, "The value must be greater than zero");

export const conditionSchema = z
  .object({
    signalId: assetIdSchema,
    operator: z.enum(["lte", "gte"]),
    threshold: positiveDecimalSchema,
  })
  .strict();

export const entryBudgetSchema = positiveDecimalSchema
  .refine(
    (value) => /^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value),
    "Use at most six decimal places for the USDC budget",
  )
  .refine((value) => {
    try {
      return new Decimal(value).lte(10000);
    } catch {
      return false;
    }
  }, "The maximum budget is 10,000 USDC");

export const planInputSchema = z
  .object({
    // Accept old clients during rollout; new labels are derived from the rule.
    name: z.string().trim().min(1).max(80).optional(),
    basketId: z.string().min(1).max(120),
    basketVersion: z.number().int().positive(),
    signalId: assetIdSchema,
    operator: z.enum(["lte", "gte"]),
    threshold: positiveDecimalSchema,
    sellBps: z.union([z.literal(2500), z.literal(5000), z.literal(10000)]),
    executionMode: z.enum(["paper", "wallet"]).optional(),
    direction: z.enum(["entry", "exit", "both"]).optional(),
    entryBasketId: z.string().min(1).max(120).optional(),
    entryBasketVersion: z.number().int().positive().optional(),
    budgetUsdc: entryBudgetSchema.optional(),
  })
  .strict();

export const basketInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    assetIds: z
      .array(
        z
          .string()
          .refine(
            (id) =>
              isAssetId(id) &&
              (id.startsWith("solana:") || getAsset(id)?.canSell === true),
            "Only supported Solana sale targets can enter a basket",
          ),
      )
      .min(1)
      .max(5)
      .refine(
        (ids) => new Set(ids).size === ids.length,
        "Choose each asset only once",
      ),
  })
  .strict();

export const marketModeSchema = z.enum(["replay", "live"]);
export type PlanInput = z.infer<typeof planInputSchema>;
export type BasketInput = z.infer<typeof basketInputSchema>;

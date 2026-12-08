import { z } from "zod";
import { decodeRuleTemplate } from "../../../../client/rule-templates";
import { checkOrigin, readBody } from "../../../../server/http";
import { AppError } from "../../../../server/errors";
import { renderRuleCard } from "../../../../server/rule-card";
import { ASSETS, getAsset } from "../../../../core/registry";
import { loadCatalogAssets } from "../../../../server/token-catalog";

export const runtime = "nodejs";
const input = z.object({ template: z.string().min(1).max(8192) }).strict();
const rates = new Map<string, { at: number; count: number }>();

export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
    const now = Date.now();
    const rate = rates.get(ip);
    if (rate && now - rate.at < 60000) {
      if (++rate.count > 12)
        throw new AppError(
          429,
          "You’ve created several images. Wait a minute, then try again.",
        );
    } else {
      if (rates.size >= 10000) rates.clear();
      rates.set(ip, { at: now, count: 1 });
    }
    const body = input.safeParse(await readBody(request));
    const template = body.success
      ? decodeRuleTemplate(body.data.template)
      : null;
    if (!template)
      throw new AppError(400, "Complete the rule before saving its image.");
    const ids = template.flow
      ? template.flow.nodes.flatMap((node) =>
          node.type === "signal"
            ? [node.assetId]
            : node.type === "buy" || node.type === "sell"
              ? node.assetIds
              : [],
        )
      : [
          template.signalId,
          ...template.basket.assetIds,
          ...(template.entryBasket?.assetIds || []),
        ];
    const dynamic = [...new Set(ids)].filter((id) => !getAsset(id));
    const catalog = dynamic.length
      ? [...ASSETS, ...(await loadCatalogAssets(dynamic))]
      : ASSETS;
    return await renderRuleCard(template, catalog);
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof AppError
            ? error.message
            : "The rule image couldn’t be created. Please try again.",
      },
      {
        status: error instanceof AppError ? error.status : 503,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }
}

import {
  authorizeCronRequest,
  cronUnauthorizedResponse,
  noStoreHeaders,
} from "@/lib/cronAuth";
import {
  snapshotCurrentPrices,
  type RefreshTier,
} from "@/services/priceSnapshotService";
import { compactPriceHistory } from "@/services/priceCompactionService";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function parseTier(raw: string | null): RefreshTier {
  if (raw === "hot" || raw === "comparable" || raw === "longtail" || raw === "recovery" || raw === "all") {
    return raw;
  }
  return "all";
}

async function handleRefreshPrices(request: Request) {
  const authorization = authorizeCronRequest(request);

  if (authorization.status !== 200) {
    return cronUnauthorizedResponse(authorization);
  }

  const url = new URL(request.url);
  const tier = parseTier(url.searchParams.get("tier"));
  const rawLimit = Number(url.searchParams.get("limit") ?? "");
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.floor(rawLimit)) : undefined;

  const result = await snapshotCurrentPrices({ tier, limit });
  const compaction =
    result.status === "completed"
      ? await compactPriceHistory()
      : { status: "skipped" as const, reason: `refresh_${result.status}` };

  const body = { ...result, compaction };

  if (result.status === "database_unavailable") {
    return Response.json(body, { headers: noStoreHeaders, status: 503 });
  }

  if (result.status === "error") {
    return Response.json(body, { headers: noStoreHeaders, status: 500 });
  }

  return Response.json(body, { headers: noStoreHeaders });
}

export async function GET(request: Request) {
  return handleRefreshPrices(request);
}

export async function POST(request: Request) {
  return handleRefreshPrices(request);
}

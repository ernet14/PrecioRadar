import {
  authorizeCronRequest,
  cronUnauthorizedResponse,
  noStoreHeaders,
} from "@/lib/cronAuth";
import {
  snapshotCurrentPrices,
  type RefreshMode,
  type RefreshTier,
} from "@/services/priceSnapshotService";
import {
  evaluateAlertsForProducts,
  retryFailedAlertDeliveries,
} from "@/services/alertService";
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
  const mode: RefreshMode = url.searchParams.get("mode") === "catchup" ? "catchup" : "normal";
  const rawLimit = Number(url.searchParams.get("limit") ?? "");
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.floor(rawLimit)) : undefined;
  const rawMaxPerStore = Number(url.searchParams.get("maxPerStore") ?? "");
  const maxPerStore =
    Number.isFinite(rawMaxPerStore) && rawMaxPerStore > 0
      ? Math.min(200, Math.floor(rawMaxPerStore))
      : undefined;
  const rawStaleMin = Number(url.searchParams.get("onlyIfStaleMinutes") ?? "");
  const onlyIfStaleMinutes =
    Number.isFinite(rawStaleMin) && rawStaleMin > 0
      ? Math.min(10_080, Math.floor(rawStaleMin))
      : undefined;
  const rawMaxMs = Number(url.searchParams.get("maxMs") ?? "");
  const maxDurationMs =
    Number.isFinite(rawMaxMs) && rawMaxMs > 0
      ? Math.min(55_000, Math.max(5_000, Math.floor(rawMaxMs)))
      : undefined;
  const skipCompaction = url.searchParams.get("skipCompaction") === "1";

  const result = await snapshotCurrentPrices({
    tier,
    mode,
    limit,
    maxPerStore,
    onlyIfStaleMinutes,
    maxDurationMs,
  });
  const { updatedProductIds = [], ...publicResult } = result;

  // Evaluar de inmediato solo las alertas de los productos cuyo precio/stock cambió
  // (reutiliza la misma ejecución para no perder bajas rápidas entre crons diarios).
  const alerts =
    result.status === "completed" && updatedProductIds.length > 0
      ? await evaluateAlertsForProducts(updatedProductIds, { trigger: "refresh" }).catch(() => ({
          status: "error" as const,
        }))
      : { status: "skipped" as const, reason: "no_changed_products" };

  const alertRetries =
    result.status === "completed" || result.status === "no_offers"
      ? await retryFailedAlertDeliveries().catch(() => ({
          status: "error" as const,
          checked: 0,
          retried: 0,
          sent: 0,
          failed: 0,
          dead: 0,
        }))
      : { status: "skipped" as const };

  const compaction =
    !skipCompaction && result.status === "completed"
      ? await compactPriceHistory()
      : { status: "skipped" as const, reason: skipCompaction ? "requested" : `refresh_${result.status}` };

  const body = { ...publicResult, alerts, alertRetries, compaction };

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

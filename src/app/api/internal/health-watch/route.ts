import { after } from "next/server";
import {
  authorizeCronRequest,
  cronUnauthorizedResponse,
  noStoreHeaders,
} from "@/lib/cronAuth";
import { logger } from "@/lib/logger";
import {
  evaluateAlertsForProducts,
  retryFailedAlertDeliveries,
} from "@/services/alertService";
import { runHealthWatch } from "@/services/monitoringService";
import {
  acquireRefreshFallbackPermit,
  snapshotCurrentPrices,
} from "@/services/priceSnapshotService";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(request: Request) {
  const authorization = authorizeCronRequest(request);
  if (authorization.status !== 200) {
    return cronUnauthorizedResponse(authorization);
  }

  const result = await runHealthWatch();

  // Respaldo automático de refresh-prices: health-watch corre cada 30 min desde
  // cron-job.org. Si la actualización principal (GitHub Actions) falló o lleva
  // > 90 min retrasada, disparamos un lote acotado con `after()` para responder
  // en < 2 s (sin chocar el timeout de 30 s de cron-job.org) ni duplicar corridas.
  let refreshFallback: { scheduled: boolean; reason: string; ageMinutes?: number | null } = {
    scheduled: false,
    reason: "skipped_on_error",
  };
  if (result.status !== "database_unavailable" && result.status !== "error") {
    const staleMin = Math.max(
      30,
      Number.parseInt(process.env.MONITOR_REFRESH_FALLBACK_MINUTES ?? "", 10) || 90,
    );
    const permit = await acquireRefreshFallbackPermit(staleMin).catch(() => ({
      trigger: false,
      reason: "check_error",
      ageMinutes: null as number | null,
    }));
    if (permit.trigger) {
      refreshFallback = { scheduled: true, reason: permit.reason, ageMinutes: permit.ageMinutes };
      const runFallback = async () => {
        try {
          const snap = await snapshotCurrentPrices({
            tier: "all",
            mode: "catchup",
            limit: 80,
            maxPerStore: 25,
            maxDurationMs: 35_000,
            onlyIfStaleMinutes: staleMin,
          });
          if (snap.status === "completed" && (snap.updatedProductIds?.length ?? 0) > 0) {
            await evaluateAlertsForProducts(snap.updatedProductIds!, { trigger: "refresh" }).catch(() => {});
          }
          if (snap.status === "completed" || snap.status === "no_offers") {
            await retryFailedAlertDeliveries().catch(() => {});
          }
          logger.info("health-watch fallback refresh-prices finished.", {
            route: "api/internal/health-watch",
            metadata: { status: snap.status, processed: snap.processed, updated: snap.updated, errors: snap.errors },
          });
        } catch (error) {
          logger.error("health-watch fallback refresh-prices failed.", {
            route: "api/internal/health-watch",
            error,
          });
        }
      };
      try {
        after(runFallback);
      } catch {
        refreshFallback = { scheduled: false, reason: "outside_request_scope", ageMinutes: permit.ageMinutes };
      }
    } else {
      refreshFallback = { scheduled: false, reason: permit.reason, ageMinutes: permit.ageMinutes };
    }
  }

  const httpStatus =
    result.status === "database_unavailable" || result.status === "critical"
      ? 503
      : result.status === "error"
        ? 500
        : 200;

  return Response.json({ ...result, refreshFallback }, { headers: noStoreHeaders, status: httpStatus });
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}

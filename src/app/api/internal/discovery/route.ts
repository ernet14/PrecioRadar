import {
  authorizeCronRequest,
  cronUnauthorizedResponse,
  noStoreHeaders,
} from "@/lib/cronAuth";
import {
  getDiscoveryQueueStats,
  processDiscoveryQueue,
  seedDiscoveryJobs,
} from "@/services/discoveryQueueService";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(request: Request) {
  const authorization = authorizeCronRequest(request);
  if (authorization.status !== 200) {
    return cronUnauthorizedResponse(authorization);
  }

  const url = new URL(request.url);
  const action = url.searchParams.get("action") ?? "both";
  const maxJobs = Math.min(20, Math.max(1, Number(url.searchParams.get("limit") ?? 10) || 10));
  const rawMaxMs = Number(url.searchParams.get("maxMs") ?? "");
  const maxDurationMs =
    Number.isFinite(rawMaxMs) && rawMaxMs > 0
      ? Math.min(55_000, Math.max(5_000, Math.floor(rawMaxMs)))
      : 45_000;

  if (action === "stats") {
    const stats = await getDiscoveryQueueStats();
    return Response.json(
      stats ?? { status: "database_unavailable" },
      { headers: noStoreHeaders, status: stats ? 200 : 503 },
    );
  }

  const queueEnabled = process.env.DISCOVERY_QUEUE_ENABLED === "true";
  const seed =
    action === "seed" || (action === "both" && queueEnabled)
      ? await seedDiscoveryJobs()
      : action === "both"
        ? { status: "disabled" as const, enqueued: 0, byType: {} as Record<string, number> }
        : null;
  const run =
    action === "run" || action === "both"
      ? await processDiscoveryQueue({ maxJobs, maxDurationMs })
      : null;

  const dbDown = seed?.status === "database_unavailable" || run?.status === "database_unavailable";
  return Response.json(
    { action, seed, run },
    { headers: noStoreHeaders, status: dbDown ? 503 : 200 },
  );
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}

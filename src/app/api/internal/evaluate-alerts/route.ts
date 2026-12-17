import {
  authorizeCronRequest,
  cronUnauthorizedResponse,
  noStoreHeaders,
} from "@/lib/cronAuth";
import {
  evaluateAllUserAlerts,
  retryFailedAlertDeliveries,
} from "@/services/alertService";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handleEvaluateAlerts(request: Request) {
  const authorization = authorizeCronRequest(request);

  if (authorization.status !== 200) {
    return cronUnauthorizedResponse(authorization);
  }

  const result = await evaluateAllUserAlerts();

  if (result.status === "evaluated") {
    const retries = await retryFailedAlertDeliveries().catch(() => ({
      status: "error" as const,
      checked: 0,
      retried: 0,
      sent: 0,
      failed: 0,
      dead: 0,
    }));
    return Response.json({ ...result, retries }, { headers: noStoreHeaders });
  }

  if (result.status === "database_unavailable") {
    return Response.json(result, { headers: noStoreHeaders, status: 503 });
  }

  return Response.json(result, { headers: noStoreHeaders, status: 500 });
}

export async function GET(request: Request) {
  return handleEvaluateAlerts(request);
}

export async function POST(request: Request) {
  return handleEvaluateAlerts(request);
}

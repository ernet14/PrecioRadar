import { type NextRequest } from "next/server";
import { rateLimit } from "@/lib/ratelimit";
import { getSearchSuggestions } from "@/services/searchLearningService";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "anonymous";
  const { success } = await rateLimit("suggest", ip);
  if (!success) {
    return Response.json(
      { suggestions: [], didYouMean: null, error: "rate_limited" },
      { status: 429, headers: { "Cache-Control": "no-store" } },
    );
  }

  const rawQuery = (request.nextUrl.searchParams.get("q") ?? "").slice(0, 120);
  const data = await getSearchSuggestions(rawQuery);

  return Response.json(data, {
    headers: {
      "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120",
    },
  });
}

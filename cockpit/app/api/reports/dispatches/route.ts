import { readDispatchHistory } from "@/lib/dispatchHistory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(readDispatchHistory());
}

import {NextRequest, NextResponse} from "next/server";
import {createClient} from "@supabase/supabase-js";
import {siteKeyOk} from "@/lib/site-key";

/* OnWay reports statuses only to /api/onway/webhook here. Orders that live only on the shop site (appliances)
   are not in this database, so the site asks which of its parcels OnWay has reported as delivered.
   POST {trackings: ["106341691", ...]} -> {delivered: [{tracking, at}]}. Only "delivered" is ever returned. */
export const dynamic = "force-dynamic";
const MAX = 200;

export async function POST(req: NextRequest) {
  if (!siteKeyOk(req.headers.get("authorization"))) return NextResponse.json({error: "unauthorized"}, {status: 401});
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return NextResponse.json({error: "not configured"}, {status: 503});

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({error: "bad json"}, {status: 400}); }
  if (!Array.isArray(body?.trackings)) return NextResponse.json({error: "bad json"}, {status: 400});
  const trackings = Array.from(new Set<string>(body.trackings.map((t: unknown) => String(t ?? "").trim()).filter(Boolean))).slice(0, MAX);
  if (!trackings.length) return NextResponse.json({delivered: []});

  const server = createClient(url, serviceKey, {auth: {persistSession: false, autoRefreshToken: false}});
  const {data, error} = await server.from("onway_webhook_events").select("tracking,received_at")
    .eq("delivered", true).in("tracking", trackings).order("received_at", {ascending: false});
  if (error) {
    console.error("[site-onway] delivered lookup failed", error.message);
    return NextResponse.json({error: "lookup failed"}, {status: 500});
  }
  const latest = new Map<string, string>();
  for (const r of data || []) if (!latest.has(r.tracking)) latest.set(r.tracking, r.received_at);
  return NextResponse.json({delivered: Array.from(latest, ([tracking, at]) => ({tracking, at}))}, {headers: {"Cache-Control": "no-store"}});
}

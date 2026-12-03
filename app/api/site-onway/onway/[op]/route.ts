import {NextRequest, NextResponse} from "next/server";
import {timingSafeEqual} from "crypto";

/* Bridge for the shop site (nexo.ge): it calls this route with its own key (SITE_ONWAY_SECRET),
   and the route forwards to the OnWay proxy with this project's NEXO_PROXY_SECRET.
   For "send" it fills in ONWAY_API_USERNAME / ONWAY_API_KEY, so those keys stay only here. */

const OPS = new Set(["price", "send"]);

function keyOk(req: NextRequest): boolean {
  const want = process.env.SITE_ONWAY_SECRET || "";
  const got = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (want.length < 24 || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

export async function POST(req: NextRequest, ctx: {params: Promise<{op: string}>}) {
  const {op} = await ctx.params;
  if (!OPS.has(op)) return NextResponse.json({error: "not found"}, {status: 404});
  if (!keyOk(req)) return NextResponse.json({error: "unauthorized"}, {status: 401});
  const proxySecret = process.env.NEXO_PROXY_SECRET;
  if (!proxySecret) return NextResponse.json({error: "NEXO_PROXY_SECRET არ არის დამატებული."}, {status: 503});

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({error: "bad json"}, {status: 400}); }
  if (!body || typeof body !== "object") return NextResponse.json({error: "bad json"}, {status: 400});
  if (op === "send") {
    body = {...body, username: process.env.ONWAY_API_USERNAME || "", key: process.env.ONWAY_API_KEY || ""};
    if (!body.username || !body.key) return NextResponse.json({error: "ONWAY_API_USERNAME / ONWAY_API_KEY არ არის დამატებული."}, {status: 503});
  }

  const r = await fetch(`https://onway-api.nexo.ge/onway/${op}`, {
    method: "POST",
    headers: {"Content-Type": "application/json", Authorization: `Bearer ${proxySecret}`},
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(op === "send" ? 25000 : 12000),
  }).catch((e: unknown) => ({ok: false, status: 502, text: async () => JSON.stringify({error: String(e)})}) as Response);
  const text = await r.text();
  return new NextResponse(text, {status: r.status, headers: {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"}});
}

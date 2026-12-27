import {timingSafeEqual} from "crypto";

/* The shop site (nexo.ge) signs its calls to /api/site-onway/* with SITE_ONWAY_SECRET as a Bearer key. */
export function siteKeyOk(authorization: string | null): boolean {
  const want = process.env.SITE_ONWAY_SECRET || "";
  const got = (authorization || "").replace(/^Bearer\s+/i, "");
  if (want.length < 24 || got.length !== want.length) return false;
  const a = Buffer.from(got), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

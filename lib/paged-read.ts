import {createClient} from "./supabase-browser";

type Client = ReturnType<typeof createClient>;
const PAGE = 1000; // Supabase returns at most 1000 rows per request by default.

// Reads order_items for many orders without exceeding URL limits (id chunks)
// or the default row cap (range pages). Throws on any error.
export async function readOrderItems<T>(c: Client, orderIds: string[], columns: string): Promise<T[]> {
  const all: T[] = [];
  for (let i = 0; i < orderIds.length; i += 100) {
    const chunk = orderIds.slice(i, i + 100);
    for (let from = 0; ; from += PAGE) {
      const {data, error} = await c.from("order_items").select(columns).in("order_id", chunk)
        .order("id").range(from, from + PAGE - 1);
      if (error) throw error;
      all.push(...((data || []) as unknown as T[]));
      if (!data || data.length < PAGE) break;
    }
  }
  return all;
}

// Reads every order visible to the caller (optionally only those created at/after sinceIso),
// newest first, in pages of 1000.
export async function readAllOrders<T>(c: Client, columns: string, userId?: string, sinceIso?: string): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += PAGE) {
    let query = c.from("orders").select(columns).order("created_at", {ascending: false}).order("id").range(from, from + PAGE - 1);
    if (userId) query = query.or(`created_by.eq.${userId},source.eq.nexo.ge`);   // operators: own orders + orders from nexo.ge
    if (sinceIso) query = query.gte("created_at", sinceIso);
    const {data, error} = await query;
    if (error) throw error;
    all.push(...((data || []) as unknown as T[]));
    if (!data || data.length < PAGE) break;
  }
  return all;
}

// Reads every row of a catalog table (products, product_variants) in pages of 1000,
// so lists don't stop at Supabase's 1000-row cap. Sorted by name, then id for stable pages.
export async function readAllRows<T>(c: Client, table: "products" | "product_variants", onlyActive = false): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += PAGE) {
    let query = c.from(table).select("*").order("name").order("id").range(from, from + PAGE - 1);
    if (onlyActive) query = query.eq("active", true);
    const {data, error} = await query;
    if (error) throw error;
    all.push(...((data || []) as unknown as T[]));
    if (!data || data.length < PAGE) break;
  }
  return all;
}

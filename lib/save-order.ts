// Saves a new order so that pressing "save" again can never create a second one.
// The order row and its products are two requests. When the second one got lost (bad connection), an
// empty order stayed behind and the operator's next click created a duplicate (#1745/#1746, #1770).
// Now the browser chooses the ids once per form: a repeated save finishes the same order.
export type SaveResult = {ok: true} | {ok: false; stage: "order" | "items"; error: string; code?: string};
type DbError = {message?: string; code?: string} | null;
export type SaveOrderDb = {
  insertOrder(row: Record<string, unknown>): Promise<DbError>;
  updateOrder(id: string, row: Record<string, unknown>): Promise<DbError>;
  orderExists(id: string): Promise<boolean | null>; // null = could not ask
  countItems(id: string): Promise<number | null>;   // null = could not ask
  insertItems(rows: Record<string, unknown>[]): Promise<DbError>;
};

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const TRIES = 4;

export async function saveOrderOnce(db: SaveOrderDb, id: string, order: Record<string, unknown>, items: Record<string, unknown>[], wait: (ms: number) => Promise<void> = pause): Promise<SaveResult> {
  const failed = await db.insertOrder({...order, id});
  let mayHaveItems = false;
  if (failed) {
    // Either a repeated save, or the row was written and only the answer got lost.
    if (await db.orderExists(id) !== true) return {ok: false, stage: "order", error: failed.message || "", code: failed.code};
    const count = await db.countItems(id);
    if (count) return {ok: true};
    if (count === 0) {
      // The form may have been corrected since the first try.
      const {created_by: _by, status: _status, ...details} = order;
      const e = await db.updateOrder(id, details);
      if (e) return {ok: false, stage: "items", error: e.message || "", code: e.code};
    }
    mayHaveItems = count === null;
  }

  let last: DbError = null;
  for (let attempt = 0; attempt < TRIES; attempt++) {
    if (attempt) await wait(attempt * 700);
    if (attempt || mayHaveItems) {
      const count = await db.countItems(id);
      if (count) return {ok: true};
      if (count === null) continue;
    }
    last = await db.insertItems(items.map(i => ({...i, order_id: id})));
    if (!last) return {ok: true};
  }
  return {ok: false, stage: "items", error: last?.message || "", code: last?.code};
}

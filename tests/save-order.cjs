// A repeated "save" must finish the same order, never create a second one. Fake database, no network.
const assert = require('node:assert/strict');
const fs = require('node:fs'); const ts = require('typescript');
const out = ts.transpileModule(fs.readFileSync(require('node:path').resolve(__dirname, '../lib/save-order.ts'), 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}}).outputText;
const m = {exports: {}}; new Function('module', 'exports', out)(m, m.exports);
const {saveOrderOnce} = m.exports;
const NET = {message: 'Failed to fetch'};
// faults: per call name, a list of 'ok' | 'lost' (never arrives) | 'noanswer' (written, but the answer is lost)
function db(faults = {}) {
  const orders = new Map(), items = new Map(), take = k => (faults[k] || []).shift() || 'ok';
  const write = (k, fn) => async (...a) => { const f = take(k); if (f === 'lost') return NET; const e = fn(...a); return f === 'noanswer' ? NET : e || null; };
  return {orders, items,
    insertOrder: write('insertOrder', r => { if (orders.has(r.id)) return {code: '23505', message: 'duplicate key'}; orders.set(r.id, r); }),
    updateOrder: write('updateOrder', (id, r) => { orders.set(id, {...orders.get(id), ...r}); }),
    insertItems: write('insertItems', rows => { if (rows.some(r => items.has(r.id))) return {code: '23505', message: 'duplicate key'}; rows.forEach(r => items.set(r.id, r)); }),
    orderExists: async id => take('orderExists') === 'ok' ? orders.has(id) : null,
    countItems: async id => take('countItems') === 'ok' ? [...items.values()].filter(i => i.order_id === id).length : null};
}
const order = {customer_name: 'ტესტი', total: 34, created_by: 'u', status: 'current'};
const lines = [{id: 'a', product_name: 'x'}, {id: 'b', product_name: 'y'}];
const save = (d, o = order) => saveOrderOnce(d, 'O1', o, lines, async () => {});
const complete = d => { assert.equal(d.orders.size, 1); assert.equal(d.items.size, 2); assert.ok([...d.items.values()].every(i => i.order_id === 'O1')); };
(async () => {
  let d = db(); assert.deepEqual(await save(d), {ok: true}); complete(d);
  // products lost once (order 1770): repaired by itself
  d = db({insertItems: ['lost']}); assert.equal((await save(d)).ok, true); complete(d);
  // products written, answer lost: not written twice
  d = db({insertItems: ['noanswer']}); assert.equal((await save(d)).ok, true); complete(d);
  // connection stays down (order 1745): error first, the second click finishes the SAME order with the corrected form
  d = db({insertItems: ['lost', 'lost', 'lost', 'lost']}); let r = await save(d); assert.equal(r.ok, false); assert.equal(r.stage, 'items'); assert.equal(d.items.size, 0);
  assert.equal((await save(d, {...order, total: 40})).ok, true); complete(d); assert.equal(d.orders.get('O1').total, 40); assert.equal(d.orders.get('O1').status, 'current');
  // order written, answer lost
  d = db({insertOrder: ['noanswer']}); assert.equal((await save(d)).ok, true); complete(d);
  // nothing arrived: clean error, a later click creates one order
  d = db({insertOrder: ['lost']}); r = await save(d); assert.equal(r.stage, 'order'); assert.equal(d.orders.size, 0); assert.equal((await save(d)).ok, true); complete(d);
  // saved fully but the operator never saw it, then clicks again
  d = db(); await save(d); assert.equal((await save(d)).ok, true); complete(d);
  console.log('save-order ok');
})().catch(e => { console.error(e); process.exit(1); });

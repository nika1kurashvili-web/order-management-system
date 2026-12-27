// node tests/site-onway-delivered.cjs — no network; Supabase and Next are mocked.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const KEY = 'k'.repeat(32);
const env = {SITE_ONWAY_SECRET: KEY, NEXT_PUBLIC_SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 's'};
function load(file, req) {
  const out = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020},
  }).outputText;
  const mod = {exports: {}};
  vm.runInNewContext(out, {module: mod, exports: mod.exports, Buffer, console: {error() {}}, process: {env}, require: req});
  return mod.exports;
}
let result = {data: [], error: null}, asked = [];
const query = {select: () => query, eq: (c, v) => (asked.push([c, v]), query), in: (c, v) => (asked.push([c, v]), query), order: async () => result};
const {POST} = load('app/api/site-onway/delivered/route.ts', name => ({
  'next/server': {NextResponse: {json: (body, init) => ({body, status: init?.status || 200})}},
  '@supabase/supabase-js': {createClient: () => ({from: () => query})},
  '@/lib/site-key': load('lib/site-key.ts', require),
}[name]));
const call = (body, key = KEY) => POST({headers: {get: () => 'Bearer ' + key}, json: async () => body});
const plain = v => JSON.parse(JSON.stringify(v));
(async () => {
  assert.equal((await call({trackings: ['1']}, 'wrong')).status, 401);
  assert.equal((await call({})).status, 400);
  assert.deepEqual(plain((await call({trackings: []})).body), {delivered: []});
  assert.equal(asked.length, 0);
  result = {data: [{tracking: '1', received_at: 'b'}, {tracking: '1', received_at: 'a'}], error: null};
  assert.deepEqual(plain((await call({trackings: ['1', ' 1 ', '2']})).body), {delivered: [{tracking: '1', at: 'b'}]});
  assert.deepEqual(plain(asked), [['delivered', true], ['tracking', ['1', '2']]]);
  result = {data: null, error: {message: 'x'}};
  assert.equal((await call({trackings: ['1']})).status, 500);
  console.log('ok');
})();

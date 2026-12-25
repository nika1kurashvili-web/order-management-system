const assert = require('node:assert/strict');
const fs = require('node:fs'); const ts = require('typescript');
const out = ts.transpileModule(fs.readFileSync(require('node:path').resolve(__dirname, '../lib/easy-districts.ts'), 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}}).outputText;
const m = {exports: {}}; new Function('module', 'exports', out)(m, m.exports);
const {resolveDistrict: r, suggestDistrict: s, districtQuery: q, districtName} = m.exports;
// ids as Easy really has them (25.12.2026)
const list = [[16, 'ვაკე (თბილისი)'], [17, 'საბურთალო (თბილისი)'], [22, 'მთაწმინდა (თბილისი)'], [31, 'რუსთავი (ქვემო ქართლი)'], [117, 'სოფელი (იმერეთი)'],
  [55, 'ფოთი (სამეგრელო)'], [27, 'ბათუმი (აჭარა)'], [900, 'ბათუმი სოფელი (აჭარა)'], [901, 'გონიო (აჭარა)'], [75, 'თიანეთი (იმერეთი)'], [74, 'თიანეთი (მცხეთა-მთიანეთი)'], [59, 'აბაშა (სამეგრელო)']].map(([id, name]) => ({id, name}));
const id = x => x && x.id;
// site orders: OnWay ids must never pick Easy's district with the same number
assert.equal(id(r(list, 117, 'რუსთავი')), 31);
assert.equal(id(r(list, 22, 'ფოთი')), 55);
assert.equal(id(r(list, 2, 'ბათუმი')), 27);
assert.equal(r(list, 1, 'თბილისი'), null);
assert.equal(r(list, 120, 'თიანეთი'), null);          // two districts with that name
assert.equal(r(list, 16, 'სარფი'), null);
assert.equal(r(list, 5, 'ბათუმი > აჭარისწყალი'), null);
assert.equal(r(list, 5, 'აბაშა > გონიო'), null);
// orders typed here: saved id + name, and a renumbered id
assert.equal(id(r(list, 16, 'ვაკე (თბილისი)')), 16);
assert.equal(id(r(list, 74, 'თიანეთი (მცხეთა-მთიანეთი)')), 74);
assert.equal(id(r(list, 999, 'ვაკე (თბილისი)')), 16);
assert.equal(r(list, null, ''), null); assert.equal(r([], 16, 'ვაკე (თბილისი)'), null);
// suggestion from the address
assert.equal(id(s(list, 'თბილისი', 'ვაკე ილია ჭავჭავაძის 37 3ა')), 16);
assert.equal(s(list, 'თბილისი', 'ვაკე-საბურთალო'), null);
assert.equal(s(list, 'თბილისი', 'რუსთაველის 5'), null);
assert.equal(s(list, 'ქუთაისი', 'ვაკე 3'), null);
assert.equal(q('თბილისი'), 'თბილის'); assert.equal(q('აბაშა > ნორიო'), 'აბაშ'); assert.equal(q(''), '');
assert.equal(districtName(' ვაკე ', 'თბილისი'), 'ვაკე (თბილისი)');
console.log('easy-districts ok');

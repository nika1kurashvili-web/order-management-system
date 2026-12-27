const assert = require('node:assert/strict');
const fs = require('node:fs'); const ts = require('typescript');
const out = ts.transpileModule(fs.readFileSync(require('node:path').resolve(__dirname, '../lib/sms.ts'), 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}}).outputText;
const m = {exports: {}}; new Function('module', 'exports', out)(m, m.exports);
const {normalizePhone, buildOnwayText, buildCourierText} = m.exports;
assert.equal(normalizePhone('555 55 55 55'), '995555555555');
assert.equal(normalizePhone('+995 514 351 331'), '995514351331');
assert.equal(normalizePhone('322123456'), null);
const V = '10% ვაუჩერი გაგიაქტიურდათ.';
assert.equal(buildCourierText({paymentType:'prepaid', total:100}), V + 'შეკვეთა გზაშია,ყურადღებით იყავით ტელეფონთან');
assert.equal(buildCourierText({paymentType:'cod', total:35}), V + 'შეკვეთა გზაშია,კურიერთან გადაიხდით 35ლარს');
assert.equal(buildOnwayText({tracking:'T1', paymentType:'cod', total:40, city:'ბათუმი'}), V + 'T1 გზაშია,კურიერთან 40₾');
assert.equal(buildOnwayText({tracking:'T1', paymentType:'prepaid', total:40, city:'თბილისი'}), V + 'T1 გზაშია,მიწოდების ვადა 2დღე');
assert.equal(buildOnwayText({tracking:'T1', paymentType:'prepaid', total:40, city:'ქუთაისი'}), V + 'T1 გზაშია,მიწოდების ვადა 5დღე');
assert.ok([...buildOnwayText({tracking:'EASYNEXOGE10200', paymentType:'cod', total:9999.99, city:'ბათუმი'})].length <= 70);
// extra.ge orders: never an SMS, whoever asks for it
(async () => {
  const calls = [];
  const db = n => ({from: t => ({select: () => ({eq: () => ({single: async () => ({data: {customer_phone: '599123456', customer_city: 'ბათუმი', tracking_code: 'T1', delivery_method: 'easy', payment_type: 'prepaid', total: 35, site_number: n}})})}), insert: async () => { calls.push(t); return {error: {message: 'duplicate'}}; }})});
  assert.deepEqual(await m.exports.sendOrderSms(db('EXTRA-266325-S-A'), 'x', 'onway', 'T1'), {sent: false, reason: 'extra_order'});
  assert.deepEqual(await m.exports.sendOrderSms(db('EXTRA-266325-S-A'), 'x', 'onway', 'T1', true), {sent: false, reason: 'extra_order'});
  assert.equal(calls.length, 0);
  for (const n of ['NX-1082', null]) assert.equal((await m.exports.sendOrderSms(db(n), 'x', 'onway', 'T1')).reason, 'already_sent');
  assert.equal(calls.length, 2);
  console.log('sms ok');
})();

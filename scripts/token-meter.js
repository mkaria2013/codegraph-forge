'use strict';
/** Token meter table. Run: node scripts/token-meter.js. Baseline = lines x 10 tokens per file (src/rovo/meter.js). */
const { load, resolveId } = require('../src/rovo/sampleRunner');

const QS = [
  ['Who calls BasketService.AddItemToBasket?', 'get-callers', 'BasketService.AddItemToBasket', { depth: '3' }],
  ['What does BasketService.AddItemToBasket call?', 'get-callees', 'BasketService.AddItemToBasket', { depth: '3' }],
  ['Checkout page down to the database', 'get-callees', 'CheckoutModel.OnPost', { depth: '5' }],
  ['Detail of OrderService.CreateOrderAsync', 'get-method-detail', 'OrderService.CreateOrderAsync', {}],
  ['Who calls Basket.AddItem?', 'get-callers', 'Basket.AddItem', { depth: '3' }],
  ['Find AddItemToBasket', 'find-method', null, { name_or_partial: 'AddItemToBasket' }],
  ['Overview of the Service layer', 'get-layer-map', null, { layer: 'Service' }],
  ['Stack of the Checkout feature', 'get-feature-stack', null, { name_or_partial: 'Checkout' }],
  ['Tables touched by checkout', 'get-db-footprint', 'CheckoutModel.OnPost', { depth: '5' }],
  ['Impact of CG-1', 'get-issue-impact', null, { issue_key: 'CG-1' }],
];

(async () => {
  const { handlers } = await load();
  const rows = [];
  for (const [q, action, target, input] of QS) {
    const inp = { ...input };
    if (target) inp.method_id = await resolveId(handlers, target);
    const r = await handlers[action](inp);
    if (!r.meter) { rows.push([q, 'pending', '-', '-']); continue; }
    rows.push([q, r.meter.answerTokens, r.meter.baselineTokens, r.meter.ratio]);
  }
  console.log('question | answerTokens | baselineTokens | ratio');
  rows.forEach((r) => console.log(r.join(' | ')));
  const ok = rows.filter((r) => typeof r[3] === 'number');
  const avg = ok.reduce((s, r) => s + r[3], 0) / (ok.length || 1);
  console.log(`\nAverage ratio over ${ok.length} measured questions (${rows.length - ok.length} pending): ${avg.toFixed(1)}x`);
})();

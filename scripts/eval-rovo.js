'use strict';
/** Tool-level eval of the Rovo routing. Run: node scripts/eval-rovo.js. Questions are also in docs/ROVO.md. */
const { load, resolveId } = require('../src/rovo/sampleRunner');

const ONPOST = 'IndexModel.OnPost';
const QUESTIONS = [
  { q: 'Who calls BasketService.AddItemToBasket?', action: 'get-callers', target: 'BasketService.AddItemToBasket', input: { depth: '3' }, facts: ['IndexModel.OnPost'] },
  { q: 'What does BasketService.AddItemToBasket call?', action: 'get-callees', target: 'BasketService.AddItemToBasket', input: { depth: '2' }, facts: ['Basket.AddItem'] },
  { q: 'Show the detail of CheckoutModel.OnPost', action: 'get-method-detail', target: 'CheckoutModel.OnPost', input: {}, facts: ['Checkout.cshtml.cs'] },
  { q: 'What does the checkout page call, down to the database?', action: 'get-callees', target: 'CheckoutModel.OnPost', input: { depth: '5' }, facts: ['OrderService.CreateOrderAsync'] },
  { q: 'Who calls Order.SetNote?', action: 'get-callers', target: 'Order.SetNote', input: { depth: '3' }, facts: ['OrderService.CreateOrderAsync'] },
  { q: 'Give me an overview of the Service layer', action: 'get-layer-map', input: { layer: 'Service' }, facts: ['BasketService'] },
  { q: 'Show the stack of the Checkout feature', action: 'get-feature-stack', input: { name_or_partial: 'Checkout' }, facts: ['CheckoutModel'] },
  { q: 'What tables does checkout touch?', action: 'get-db-footprint', target: 'CheckoutModel.OnPost', input: { depth: '5' }, facts: [] },
  { q: 'Who uses the table Orders?', action: 'get-table-usage', input: { table: 'Orders' }, facts: [] },
  { q: 'What is the impact of CG-1?', action: 'get-issue-impact', input: { issue_key: 'CG-1' }, facts: ['BasketService.AddItemToBasket'] },
];

async function runQuestion(handlers, item) {
  const input = { ...item.input };
  if (item.target) {
    const id = await resolveId(handlers, item.target);
    if (!id) return { error: `find-method found no ${item.target}` };
    input.method_id = id;
  }
  return handlers[item.action](input);
}

(async () => {
  const { handlers } = await load();
  let pass = 0;
  let pending = 0;
  for (const item of QUESTIONS) {
    const r = await runQuestion(handlers, item);
    let verdict;
    if (!r.success && /not available/.test(r.error || '')) { verdict = 'PENDING (tool not ready)'; pending++; }
    else if (r.error && r.success !== true) verdict = `FAIL (${r.error})`;
    else if (!r.success) verdict = `FAIL (${r.error})`;
    else {
      const text = JSON.stringify(r.data);
      const miss = item.facts.filter((f) => !text.includes(f) && !f.split('.').every((p) => text.includes(p)));
      verdict = miss.length ? `FAIL (missing ${miss.join(', ')})` : 'PASS';
      if (!miss.length) pass++;
    }
    console.log(`${verdict.padEnd(26)} ${item.q}`);
  }
  console.log(`\nScore: ${pass}/${QUESTIONS.length} (${pending} pending)`);
})();

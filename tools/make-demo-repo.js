#!/usr/bin/env node
'use strict';
/**
 * Make the demo repository "acme-shop" with a real git history.
 * Usage: node tools/make-demo-repo.js <output-folder> [JIRA_KEY]
 * It refuses to run if the output folder exists and is not empty. It deletes nothing.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const posix = path.posix;

// ---------- people ----------
const AUTHORS = [
  { name: 'Priya Raman', email: 'priya.raman@example.com' },
  { name: 'Marcus Webb', email: 'marcus.webb@example.com' },
  { name: 'Lena Fischer', email: 'lena.fischer@example.com' },
  { name: 'Diego Alvarez', email: 'diego.alvarez@example.com' },
];
const [PRIYA, MARCUS, LENA, DIEGO] = [0, 1, 2, 3];

// ---------- file specs ----------
// spec: { ex: exported function name, imports: [paths] | (touches)=>[paths], body?: (touches)=>string, test?: true }
const S = {};
function f(p, ex, imports, extra) {
  S[p] = Object.assign({ ex, imports: imports || [] }, extra || {});
}
function t(p, target) {
  S[p] = { ex: 'tests', imports: [target], test: true };
}

// core
f('packages/core/types.ts', 'defaultCurrency');
f('packages/core/rounding.ts', 'roundHalfUp');
f('packages/core/logger.ts', 'log');
f('packages/core/ids.ts', 'newId');
f('packages/core/money.ts', 'toCents', ['packages/core/types.ts', 'packages/core/rounding.ts']);
f('packages/core/currency.ts', 'formatCurrency', ['packages/core/money.ts', 'packages/core/types.ts']);
f('packages/core/vat.ts', 'vatRate', ['packages/core/rounding.ts', 'packages/core/types.ts'], {
  body: (n) =>
    n < 2
      ? `  const rates: Record<string, number> = { DE: 0.19, FR: 0.2, IT: 0.22, ES: 0.21 };\n  return rates[String(input)] || 0.2;`
      : `  // The rate table is in basis points, to avoid float errors.\n  const bp: Record<string, number> = { DE: 1900, FR: 2000, IT: 2200, ES: 2100, NL: 2100 };\n  return roundHalfUp((bp[String(input)] || 2000) / 100) / 100;`,
});
f('packages/core/tax.ts', 'calculateTax', ['packages/core/money.ts', 'packages/core/rounding.ts', 'packages/core/vat.ts'], {
  body: (n) =>
    n < 2
      ? `  const cents = toCents(input);\n  return Math.floor(cents * vatRate(input)) / 100;`
      : n < 3
        ? `  const cents = toCents(input);\n  // EU VAT rounds half up on the line total, not down.\n  return roundHalfUp(cents * vatRate(input)) / 100;`
        : `  const cents = toCents(input);\n  if (vatRate(input) === 0) return 0; // zero-rated goods\n  return roundHalfUp(cents * vatRate(input)) / 100;`,
});
t('packages/core/money.test.ts', 'packages/core/money.ts');
t('packages/core/currency.test.ts', 'packages/core/currency.ts');
t('packages/core/rounding.test.ts', 'packages/core/rounding.ts');

// cart
f('packages/cart/items.ts', 'addItem', ['packages/core/types.ts', 'packages/core/ids.ts']);
f('packages/cart/cart.ts', 'createCart', ['packages/cart/items.ts', 'packages/core/money.ts']);
f('packages/cart/discount.ts', 'applyDiscount', ['packages/core/money.ts']);
f('packages/cart/promo.ts', 'applyPromo', ['packages/cart/discount.ts']);
f('packages/cart/totals.ts', 'cartTotal', ['packages/core/money.ts', 'packages/core/tax.ts', 'packages/cart/discount.ts']);
f('packages/cart/validate.ts', 'validateCart', ['packages/cart/items.ts']);
f('packages/cart/messages.ts', 'emptyCartMessage', [], {
  body: (n) =>
    n < 2
      ? `  return 'Your cart is emtpy. Add an item to start.';`
      : `  return 'Your cart is empty. Add an item to start.';`,
});
f('packages/cart/cartView.ts', 'renderCart', ['packages/cart/messages.ts', 'packages/cart/totals.ts', 'packages/core/currency.ts']);
f('packages/cart/cartStore.ts', 'saveCart', ['packages/cart/cart.ts', 'packages/core/logger.ts']);
t('packages/cart/items.test.ts', 'packages/cart/items.ts');
t('packages/cart/discount.test.ts', 'packages/cart/discount.ts');
t('packages/cart/messages.test.ts', 'packages/cart/messages.ts');

// payments
f('packages/payments/providers.ts', 'listProviders', ['packages/core/types.ts']);
f('packages/payments/fees.ts', 'processingFee', ['packages/core/money.ts', 'packages/core/currency.ts']);
f('packages/payments/card.ts', 'chargeCard', ['packages/payments/providers.ts', 'packages/payments/fees.ts']);
f('packages/payments/paypal.ts', 'chargePaypal', ['packages/payments/providers.ts', 'packages/payments/fees.ts']);
f('packages/payments/applePay.ts', 'chargeApplePay', ['packages/payments/providers.ts', 'packages/payments/fees.ts']);
f('packages/payments/gateway.ts', 'charge', (n) =>
  n >= 2
    ? ['packages/payments/card.ts', 'packages/payments/paypal.ts', 'packages/payments/applePay.ts']
    : ['packages/payments/card.ts', 'packages/payments/paypal.ts']
);
f('packages/payments/webhooks.ts', 'handleWebhook', ['packages/payments/gateway.ts', 'packages/core/logger.ts']);
t('packages/payments/card.test.ts', 'packages/payments/card.ts');

// checkout
f('packages/checkout/order.ts', 'createOrder', ['packages/core/ids.ts', 'packages/core/types.ts'], {
  body: (n) =>
    n < 2
      ? `  return input > 0 ? 1 : 0; // status code: 1 = open`
      : `  return input > 0 ? 1 : 0; // status codes: 1 = open, 0 = closed`,
});
f('packages/checkout/pricing.ts', 'priceItems', ['packages/core/tax.ts', 'packages/core/currency.ts', 'packages/core/money.ts']);
f('packages/checkout/invoice.ts', 'buildInvoice', ['packages/core/tax.ts', 'packages/core/money.ts', 'packages/core/currency.ts']);
f('packages/checkout/summary.ts', 'orderSummary', ['packages/cart/totals.ts', 'packages/core/tax.ts']);
f('packages/checkout/shipping.ts', 'shippingCost', ['packages/core/money.ts', 'packages/core/tax.ts']);
f('packages/checkout/receipt.ts', 'renderReceipt', ['packages/checkout/invoice.ts', 'packages/core/currency.ts']);
f('packages/checkout/refunds.ts', 'refundOrder', ['packages/core/tax.ts', 'packages/core/money.ts', 'packages/checkout/order.ts']);
f('packages/checkout/checkout.ts', 'checkout', [
  'packages/checkout/pricing.ts',
  'packages/checkout/summary.ts',
  'packages/checkout/shipping.ts',
  'packages/payments/gateway.ts',
  'packages/checkout/order.ts',
]);
f('packages/checkout/checkoutFlow.ts', 'runCheckout', [
  'packages/checkout/checkout.ts',
  'packages/checkout/receipt.ts',
  'packages/cart/validate.ts',
]);
t('packages/checkout/order.test.ts', 'packages/checkout/order.ts');

// api
f('packages/api/config.ts', 'loadConfig');
f('packages/api/middleware/logging.ts', 'requestLogger', ['packages/core/logger.ts']);
f('packages/api/middleware/auth.ts', 'authenticate', ['packages/api/config.ts']);
f('packages/api/middleware/errors.ts', 'errorHandler', ['packages/core/logger.ts']);
f('packages/api/routes/health.ts', 'health');
f('packages/api/routes/cart.ts', 'cartRoute', ['packages/cart/cartStore.ts', 'packages/api/middleware/auth.ts']);
f('packages/api/routes/checkout.ts', 'checkoutRoute', ['packages/checkout/checkoutFlow.ts', 'packages/api/middleware/auth.ts']);
f('packages/api/routes/payments.ts', 'paymentsRoute', ['packages/payments/gateway.ts', 'packages/payments/webhooks.ts', 'packages/api/middleware/auth.ts']);
f('packages/api/routes/orders.ts', 'ordersRoute', ['packages/checkout/order.ts', 'packages/api/middleware/auth.ts'], {
  body: (n) =>
    n < 2
      ? `  return createOrder(input);`
      : `  // Show the status label, not the raw code.\n  return createOrder(input);`,
});
f('packages/api/routes/tax.ts', 'taxRoute', ['packages/core/tax.ts']);
f('packages/api/routes/invoices.ts', 'invoicesRoute', ['packages/checkout/invoice.ts', 'packages/checkout/receipt.ts']);
f('packages/api/routes/refunds.ts', 'refundsRoute', ['packages/checkout/refunds.ts']);
f('packages/api/router.ts', 'buildRouter', [
  'packages/api/routes/health.ts',
  'packages/api/routes/cart.ts',
  'packages/api/routes/checkout.ts',
  'packages/api/routes/payments.ts',
  'packages/api/routes/orders.ts',
  'packages/api/routes/tax.ts',
  'packages/api/routes/invoices.ts',
  'packages/api/routes/refunds.ts',
]);
f('packages/api/server.ts', 'startServer', [
  'packages/api/router.ts',
  'packages/api/config.ts',
  'packages/api/middleware/logging.ts',
  'packages/api/middleware/errors.ts',
]);
t('packages/api/routes/health.test.ts', 'packages/api/routes/health.ts');

// ---------- content generation ----------
function relImport(from, to) {
  let r = posix.relative(posix.dirname(from), to.replace(/\.ts$/, ''));
  if (!r.startsWith('.')) r = './' + r;
  return r;
}

function importsOf(spec, touches) {
  return typeof spec.imports === 'function' ? spec.imports(touches) : spec.imports;
}

function gen(p, notes) {
  const spec = S[p];
  const touches = notes.length;
  const lines = [];
  if (spec.test) {
    const target = spec.imports[0];
    lines.push("import { test } from 'node:test';", "import assert from 'node:assert';");
    lines.push(`import { ${S[target].ex} } from '${relImport(p, target)}';`, '');
    lines.push(`test('${posix.basename(target)} returns a number', () => {`);
    lines.push(`  assert.equal(typeof ${S[target].ex}(1), 'number');`, '});', '');
    return lines.join('\n');
  }
  const imports = importsOf(spec, touches);
  for (const target of imports) lines.push(`import { ${S[target].ex} } from '${relImport(p, target)}';`);
  if (imports.length) lines.push('');
  lines.push(`// ${posix.basename(p)} - part of acme-shop.`);
  for (const n of notes.slice(1)) lines.push(`// Change: ${n}`);
  lines.push(`export function ${spec.ex}(input: number): number {`);
  if (spec.body) {
    lines.push(spec.body(touches));
  } else if (imports.length) {
    lines.push('  let total = input;');
    for (const target of imports) lines.push(`  total += ${S[target].ex}(input);`);
    lines.push('  return total;');
  } else {
    lines.push('  return input;');
  }
  lines.push('}', '');
  return lines.join('\n');
}

// ---------- commit plan ----------
// Each commit: days ago, author, message (use {K} for the key), paths to touch. "other" = non-source files.
const PLAN = [
  { d: 29, a: PRIYA, m: 'Initial commit: monorepo scaffold and core basics', p: ['packages/core/types.ts', 'packages/core/rounding.ts', 'packages/core/logger.ts', 'packages/core/ids.ts', 'packages/core/money.ts'], other: ['package.json', 'README.md', 'tsconfig.json'] },
  { d: 28, a: PRIYA, m: 'Add currency, VAT and tax helpers to core', p: ['packages/core/currency.ts', 'packages/core/vat.ts', 'packages/core/tax.ts'] },
  { d: 27, a: MARCUS, m: 'Add cart items, totals and discounts', p: ['packages/cart/items.ts', 'packages/cart/cart.ts', 'packages/cart/discount.ts', 'packages/cart/totals.ts', 'packages/cart/validate.ts', 'packages/cart/messages.ts', 'packages/cart/cartStore.ts', 'packages/cart/items.test.ts', 'packages/cart/discount.test.ts'] },
  { d: 25, a: MARCUS, m: 'Add cart view and a test for cart messages', p: ['packages/cart/cartView.ts', 'packages/cart/messages.test.ts'] },
  { d: 24, a: LENA, m: 'Add payment providers, card and PayPal', p: ['packages/payments/providers.ts', 'packages/payments/fees.ts', 'packages/payments/card.ts', 'packages/payments/paypal.ts', 'packages/payments/gateway.ts', 'packages/payments/card.test.ts'] },
  { d: 22, a: LENA, m: 'Add payment webhooks', p: ['packages/payments/webhooks.ts'] },
  { d: 21, a: DIEGO, m: 'Add checkout pricing, invoice and shipping', p: ['packages/checkout/order.ts', 'packages/checkout/pricing.ts', 'packages/checkout/invoice.ts', 'packages/checkout/summary.ts', 'packages/checkout/shipping.ts', 'packages/checkout/receipt.ts', 'packages/checkout/order.test.ts'] },
  { d: 19, a: DIEGO, m: 'Add checkout flow and refunds', p: ['packages/checkout/refunds.ts', 'packages/checkout/checkout.ts', 'packages/checkout/checkoutFlow.ts'] },
  { d: 18, a: PRIYA, m: 'Add API config, server and middleware', p: ['packages/api/config.ts', 'packages/api/middleware/logging.ts', 'packages/api/middleware/auth.ts', 'packages/api/middleware/errors.ts', 'packages/api/server.ts'] },
  { d: 17, a: MARCUS, m: 'Add API routes for cart, checkout and tax', p: ['packages/api/routes/cart.ts', 'packages/api/routes/checkout.ts', 'packages/api/routes/tax.ts'] },
  { d: 16, a: LENA, m: 'Add API routes for payments, orders, invoices, refunds and health', p: ['packages/api/routes/payments.ts', 'packages/api/routes/orders.ts', 'packages/api/routes/invoices.ts', 'packages/api/routes/refunds.ts', 'packages/api/routes/health.ts', 'packages/api/routes/health.test.ts', 'packages/api/router.ts'] },
  { d: 15, a: PRIYA, m: 'Add unit tests for money, currency and rounding', p: ['packages/core/money.test.ts', 'packages/core/currency.test.ts', 'packages/core/rounding.test.ts'] },
  { d: 14, a: DIEGO, m: '{K}-4: Add loyalty discounts to cart totals', p: ['packages/cart/discount.ts', 'packages/cart/promo.ts', 'packages/cart/totals.ts'], key: 4 },
  { d: 13, a: MARCUS, m: 'Refactor request logging middleware', p: ['packages/api/middleware/logging.ts'] },
  { d: 11, a: MARCUS, m: '{K}-3: Fix typo in cart empty message', p: ['packages/cart/messages.ts'], key: 3 },
  { d: 10, a: PRIYA, m: 'Update README with setup steps', p: [], other: ['README.md'] },
  { d: 9, a: DIEGO, m: '{K}-6: Show clearer order status labels', p: ['packages/checkout/order.ts', 'packages/api/routes/orders.ts'], key: 6 },
  { d: 8, a: LENA, m: '{K}-2: Add Apple Pay to payments', p: ['packages/payments/applePay.ts', 'packages/payments/gateway.ts'], key: 2 },
  { d: 7, a: LENA, m: 'Tidy payment fee names', p: ['packages/payments/fees.ts'] },
  { d: 6, a: PRIYA, m: '{K}-1: Fix tax rounding for EU VAT', p: ['packages/core/tax.ts', 'packages/core/vat.ts'], key: 1 },
  { d: 5, a: MARCUS, m: '{K}-1: Handle zero-rated goods in tax', p: ['packages/core/tax.ts'], key: 1 },
  { d: 4, a: DIEGO, m: '{K}-5: Use the shared currency formatter in invoices', p: ['packages/core/currency.ts', 'packages/checkout/invoice.ts', 'packages/checkout/receipt.ts'], key: 5 },
  { d: 3, a: LENA, m: 'Bump dev dependencies', p: [], other: ['package.json'] },
  { d: 2, a: MARCUS, m: 'Fix lint warnings in API router', p: ['packages/api/router.ts'] },
  { d: 1, a: PRIYA, m: 'Add CHANGELOG', p: [], other: ['CHANGELOG.md'] },
];

// Issue stories. risk = what the demo expects (checked by tools/check-demo-repo.js).
const STORIES = [
  { n: 1, summary: 'Fix tax rounding for EU VAT', description: 'EU VAT amounts are rounded down. They must round half up on the line total. Customers see a 1 cent difference on invoices.', risk: 'high' },
  { n: 2, summary: 'Add Apple Pay to payments', description: 'Let shoppers pay with Apple Pay. Add an Apple Pay charge function and register it in the payment gateway.', risk: 'medium' },
  { n: 3, summary: 'Fix typo in cart empty message', description: 'The empty cart message says "emtpy". Fix the spelling.', risk: 'low' },
  { n: 4, summary: 'Add loyalty discounts to cart totals', description: 'Members get a loyalty discount. Apply it in the cart total before tax.', risk: '__4__' },
  { n: 5, summary: 'Use the shared currency formatter in invoices', description: 'Invoices and receipts format money in their own way. Use the shared currency formatter from core.', risk: '__5__' },
  { n: 6, summary: 'Show clearer order status labels', description: 'The orders API returns raw status codes. Show a readable label.', risk: '__6__' },
];

// Levels for stories 4 to 6 are set after the check run (see docs/DEMO.md).
const EXPECTED = { 4: 'medium', 5: 'high', 6: 'medium' };

// ---------- run ----------
function git(cwd, args, env) {
  return execFileSync('git', args, { cwd, env: Object.assign({}, process.env, env || {}), stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}

function writeFile(root, rel, content) {
  const full = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

const OTHER = {
  'package.json': (n) => JSON.stringify({ name: 'acme-shop', private: true, workspaces: ['packages/*'], devDependencies: n > 1 ? { typescript: '^5.6.0' } : { typescript: '^5.4.0' } }, null, 2) + '\n',
  'README.md': (n) => '# acme-shop\n\nA small demo monorepo for CodeGraph. It has 5 packages: core, cart, payments, checkout and api.\n' + (n > 1 ? '\n## Setup\n\n1. Run `npm install`.\n2. Run `npm test`.\n' : ''),
  'tsconfig.json': () => JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'commonjs', strict: true } }, null, 2) + '\n',
  'CHANGELOG.md': () => '# Changelog\n\n- Tax rounding for EU VAT is fixed.\n- Apple Pay is available.\n',
};

function main() {
  const out = process.argv[2];
  const key = (process.argv[3] || 'SHOP').toUpperCase();
  if (!out) {
    console.error('Usage: node tools/make-demo-repo.js <output-folder> [JIRA_KEY]');
    process.exit(2);
  }
  if (!/^[A-Z][A-Z0-9_]+$/.test(key)) {
    console.error('The Jira project key is not valid. Use capital letters, for example SHOP.');
    process.exit(2);
  }
  const root = path.resolve(out);
  if (fs.existsSync(root)) {
    if (!fs.statSync(root).isDirectory() || fs.readdirSync(root).length > 0) {
      console.error(`The output folder exists and is not empty: ${root}. Choose a new folder.`);
      process.exit(1);
    }
  }
  fs.mkdirSync(root, { recursive: true });

  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'core.autocrlf', 'false']);
  git(root, ['config', 'user.name', AUTHORS[0].name]);
  git(root, ['config', 'user.email', AUTHORS[0].email]);

  const notes = {}; // path -> list of notes (one per touch)
  const otherTouch = {};
  const now = Date.now();
  let count = 0;
  for (const c of PLAN) {
    const msg = c.m.replace(/\{K\}/g, key);
    const subject = msg.replace(/^[A-Z][A-Z0-9_]*-\d+:\s*/, '');
    for (const p of c.p) {
      (notes[p] = notes[p] || []).push(subject);
      writeFile(root, p, gen(p, notes[p]));
    }
    for (const p of c.other || []) {
      otherTouch[p] = (otherTouch[p] || 0) + 1;
      writeFile(root, p, OTHER[p](otherTouch[p]));
    }
    const when = new Date(now - c.d * 86400000);
    when.setUTCHours(8 + (count % 9), (count * 7) % 60, 0, 0);
    const iso = when.toISOString();
    const au = AUTHORS[c.a];
    const env = {
      GIT_AUTHOR_NAME: au.name,
      GIT_AUTHOR_EMAIL: au.email,
      GIT_AUTHOR_DATE: iso,
      GIT_COMMITTER_NAME: au.name,
      GIT_COMMITTER_EMAIL: au.email,
      GIT_COMMITTER_DATE: iso,
    };
    git(root, ['add', '-A'], env);
    git(root, ['commit', '-q', '-m', msg], env);
    count++;
  }

  // DEMO_ISSUES.md (not committed: it is a note for the demo maker, and the repo history stays clean)
  const rows = STORIES.map((s) => {
    const risk = s.risk.startsWith('__') ? EXPECTED[s.n] : s.risk;
    return `| ${key}-${s.n} | ${s.summary} | ${s.description} | ${risk} |`;
  });
  const md = [
    '# Demo issues',
    '',
    `Create these 6 issues in the Jira project with key ${key}. The commit messages in this repository name them.`,
    '',
    '| Key | Summary | Description | Expected risk |',
    '|---|---|---|---|',
    ...rows,
    '',
    `Open ${key}-1 in the video. It changes the tax file that many other files import, so the risk is high.`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(root, 'DEMO_ISSUES.md'), md);

  const files = Object.keys(S).length;
  console.log(`Made ${root}: ${count} commits, ${files} source files, 4 authors, key ${key}.`);
}

main();

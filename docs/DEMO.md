# Demo repository

The demo repository "acme-shop" is a small JavaScript/TypeScript monorepo with 56 source files, 25 commits and 4 fake authors. Its commit messages name the Jira issues SHOP-1 to SHOP-6. Use it to show the CodeGraph issue panel.

## 1. Make the repository

1. Open a terminal in the codegraph folder.
2. Run: `node tools/make-demo-repo.js ../acme-shop-demo SHOP`
3. Run the check: `node tools/check-demo-repo.js ../acme-shop-demo SHOP`

CAUTION: The script stops if the output folder exists and is not empty. It deletes nothing.

The check reads the files and the git log, builds the graph with the CodeGraph engine and prints the risk for each issue. Expected output (scores can change when the risk formula changes):

| Issue | Level | Score at the time of writing |
|---|---|---|
| SHOP-1 | high | 77 |
| SHOP-2 | medium | 60 |
| SHOP-3 | low | 25 |
| SHOP-4 | medium | 58 |
| SHOP-5 | high | 82 |
| SHOP-6 | medium | 54 |

To use another Jira project key, replace SHOP in both commands. The commit messages then use that key.

## 2. Push to a new public GitHub repository

The user runs these commands. The agent does not push.

1. Create an empty public repository named `acme-shop-demo` on GitHub. Do not add a README.
2. Run: `cd ../acme-shop-demo`
3. Run: `git remote add origin https://github.com/<your-user>/acme-shop-demo.git`
4. Run: `git push -u origin main`

The file `DEMO_ISSUES.md` is not committed. Keep it as a local note.

CAUTION: The commits use fake authors with example.com emails. They do not use your name. Check `git log` before you push.

## 3. Create the 6 Jira issues

Create the issues in a Jira project with key SHOP. Create them in this order, so that the numbers are 1 to 6. The file `DEMO_ISSUES.md` has the same table.

| Key | Summary | Description | Expected risk |
|---|---|---|---|
| SHOP-1 | Fix tax rounding for EU VAT | EU VAT amounts are rounded down. They must round half up on the line total. Customers see a 1 cent difference on invoices. | high |
| SHOP-2 | Add Apple Pay to payments | Let shoppers pay with Apple Pay. Add an Apple Pay charge function and register it in the payment gateway. | medium |
| SHOP-3 | Fix typo in cart empty message | The empty cart message says "emtpy". Fix the spelling. | low |
| SHOP-4 | Add loyalty discounts to cart totals | Members get a loyalty discount. Apply it in the cart total before tax. | medium |
| SHOP-5 | Use the shared currency formatter in invoices | Invoices and receipts format money in their own way. Use the shared currency formatter from core. | high |
| SHOP-6 | Show clearer order status labels | The orders API returns raw status codes. Show a readable label. | medium |

## 4. Which issue to open in the video

Open SHOP-1 first. It changes `packages/core/tax.ts` and `packages/core/vat.ts`. 7 files import the changed files directly, and 15 files import them in total. The panel shows a high risk and the reviewers Priya Raman and Marcus Webb.

Then open SHOP-3 to show a low risk (1 changed file with a test), and SHOP-2 to show a medium risk.

## 5. Set up CodeGraph for the demo

1. Open the CodeGraph admin page.
2. Enter the repository URL `https://github.com/<your-user>/acme-shop-demo`.
3. Start the index. The index takes a few seconds.
4. Open the issue SHOP-1 in Jira.

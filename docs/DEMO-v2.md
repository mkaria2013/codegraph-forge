# DEMO-v2: demo story for CodeGraph in Jira

The demo repository is eShopOnWeb (.NET 8). It is at `C:\Users\mohit\cgdemo\eShopOnWeb`, branch `codegraph-demo`. The branch has 9 team-history commits and 15 issue commits on top of `d322896`. Nobody pushed the branch.

## 1. Create the issues in this order

Create the issues in the Jira project CG in this order. Then the keys are CG-1 to CG-6. Do not create other issues first.

## 2. The six issues

### CG-1  Basket total is wrong when the same item is added twice
- Description: A buyer adds the same item two times. The basket total and the item quantity are wrong. Fix the merge of the lines and the total.
- Expected risk: HIGH (many callers).
- Methods that change:
  - `Basket.AddItem` (Basket.cs)
  - `BasketItem.AddQuantity` (BasketItem.cs)
  - `BasketService.AddItemToBasket` (BasketService.cs)
  - `BasketViewModel.Total` (BasketViewModel.cs)
- Commits: 0e1abea, df4dc05, 94b69ec, 69be319.
- Authors: Priya Raman, Marcus Webb.

### CG-2  Add order note to checkout
- Description: A buyer can write a short note on the checkout page. The page sends the note to the order service.
- Expected risk: MEDIUM (checkout path, shared interface).
- Methods that change:
  - `OrderService.CreateOrderAsync` and `IOrderService.CreateOrderAsync`
  - `Order.SetNote`
  - `CheckoutModel.OnPost`
  - Checkout.cshtml (view, no method)
- Commits: f40fd80, 333856e, 0e40714.
- Author: Lena Fischer.

### CG-3  Fix wording of the empty basket message
- Description: The empty basket page shows a short message that reads badly. Change it to "Your basket is empty."
- Expected risk: LOW (one Razor view, no method).
- Files that change: `src/Web/Pages/Basket/Index.cshtml`.
- Commit: 10d4164.
- Author: Tomas Novak.

### CG-4  Catalog list API is slow
- Description: The public API call `GET api/catalog-items` waits 1 second on purpose. Remove the delay and make the page count simple.
- Expected risk: LOW to MEDIUM (PublicApi, one method, many API clients).
- Methods that change: `CatalogItemListPagedEndpoint.HandleAsync`.
- Commits: 4ad285d, 68dd9a6.
- Author: Priya Raman.

### CG-5  Basket item count query is slow
- Description: The header counts basket items on each page. Make the query read-only so EF does not track the data.
- Expected risk: MEDIUM (Infrastructure, runs on every page, reaches the database).
- Methods that change: `BasketQueryService.CountTotalBasketItems`.
- Commit: fb57a08.
- Author: Marcus Webb.

### CG-6  Order history totals show wrong decimals
- Description: The order history total can show more than 2 decimals. Round the total. Add an item count for the order summary.
- Expected risk: MEDIUM (entity used by two features).
- Methods that change: `Order.Total`, `Order.ItemCount`.
- Commits: 06df71a, 96b2258.
- Author: Lena Fischer.

Two commits have no key: 1d9ede0 (`CatalogItemsSpecification` constructor) and 830af5a (`BasketViewModelService.CountTotalBasketItems`). Use them to show that CodeGraph handles commits with no issue.

## 3. Demo flow (2 minutes)

1. 0:00 Show the problem in one sentence: a Jira issue does not tell you what the code change can break.
2. 0:15 Open CG-1. Show the Code impact panel. Point at the 4 changed methods, the risk score (HIGH) and the reviewers.
3. 0:40 Show the path in the panel: Razor Page `IndexModel` -> `BasketService.AddItemToBasket` -> `Basket.AddItem` -> `EfRepository` -> database.
4. 1:00 Open Rovo. Ask: "Who calls BasketService.AddItemToBasket?" Show the callers.
5. 1:20 Ask: "What does the checkout feature touch down to the database?" Show the path from `CheckoutModel.OnPost` to the repository and the database.
6. 1:40 Open CG-3 for 5 seconds. Show LOW risk. Compare it with CG-1.
7. 1:50 Show the token savings: the agent reads only the graph answer, not the source files. Show the numbers from the savings display.
8. 2:00 End.

## 4. Check before the demo
- Index the branch `codegraph-demo` with CodeGraph first.
- Commit messages use keys that match `/\b[A-Z][A-Z0-9_]+-\d+\b/`.
- Unit tests: 44 pass. The solution builds with `dotnet build eShopOnWeb.sln`.

## 5. Team history

Nine small commits come before the 15 issue commits. They have author dates 18 to 28 November 2026 and they have no issue key. They change the same methods as the issues, or the direct callers. The Jira panel uses them to suggest the reviewers. The authors are the four fictional team members.

| Author | Commit message | Method that changes |
|---|---|---|
| Marcus Webb | Tidy basket quantity guard | `Basket.AddItem` |
| Lena Fischer | Skip empty quantity additions | `BasketItem.AddQuantity` |
| Priya Raman | Clarify catalog lookup names in order creation | `OrderService.CreateOrderAsync` |
| Marcus Webb | Rename basket specification local | `BasketService.AddItemToBasket` |
| Lena Fischer | Rename catalog item local on basket page | `IndexModel.OnPost` (Basket/Index) |
| Tomas Novak | Simplify order item mapping and checkout quantities | `OrderService.CreateOrderAsync`, `CheckoutModel.OnPost` |
| Marcus Webb | Clarify total count name in catalog list endpoint | `CatalogItemListPagedEndpoint.HandleAsync` |
| Priya Raman | Clarify basket count variable name | `BasketQueryService.CountTotalBasketItems` |
| Tomas Novak | Clarify loop variable in order total | `Order.Total` |

### Expected suggested reviewers

| Issue | Expected reviewers |
|---|---|
| CG-1 | Lena Fischer, Marcus Webb (Marcus also authors two CG-1 commits, so he can be absent if the tool leaves out issue authors) |
| CG-2 | Priya Raman, Tomas Novak |
| CG-3 | None (Razor view only, no method) |
| CG-4 | Marcus Webb |
| CG-5 | Priya Raman |
| CG-6 | Tomas Novak |

Check after you index the branch again: the upstream contributors must not show in the lists.

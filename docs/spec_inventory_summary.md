# Spec: «كشف مبيعات» + «الأكثر مبيعاً» + «الملخص المخزني»

Branch: `updates/inventory-summary` from `updates/client-credit`. Do not touch main.
Every migration is reviewed and dry-run before it is applied to the live database.
Owner and Admin only: Supabase functions check this with `goal_require_manager()` or equivalent, and the page and sidebar hide it from everyone else.

## Owner decisions (fixed)
- **History:** we import the Murabba year (1/1–30/11/2026). The system takes over from **2026-12-01** (the date inventory deduction started).
- **Stagnant item:** has stock (qty > 0), has had **no sale for 30 days**, and was created more than 30 days ago.
- **«نسبة المبيعات»:** each category's share of the sales in the period.
- **Who sees it:** Owner and Admin only. They can view all branches together, or filter by branch.
- **Currency (2026-12-15):** no dollar conversion and no exchange rate (`goal_settings.usd_rate` is not added).
  - An item bought in dollars (`inventory.purchase_currency = 'USD'`) stays in dollars.
  - Every value figure in every phase comes out as two separate figures, `value_iqd` and `value_usd`, split by the item's (or line's) currency. The two are never added together, and no total mixes them.

---

## 1) Migration A — categories and brands

### `product_categories`
Columns: `id`, `name`, `sort`, `is_service`.
Seed with these rows in this order:
1. زيوت
2. فلاتر
3. دسكات وفرامل
4. بلكات
5. بطاريات
6. إطارات
7. ماء راديتر
8. مضافات ومنظفات
9. هايدروليك
10. خدمات (`is_service = true`)
11. ماسحات
12. أخرى

### `brands`
Columns: `id`, `name`, `aliases text[]`.
- Unify spelling variants into one brand:
  - ليكي مولي / لكوي مولي → **ليكوي مولي**
  - شل هيلوكس → **شل** (aliases «شل هيلوكس» and «helix» only: «هيلوكس» alone is the Toyota Hilux)
  - موبيل 1 → **موبيل**
- Oil brands seeded: كاسترول، فالفولاين، ليكوي مولي، شل، موبيل، كولف، ميغوين، موتل، ستيرلنك، بيزول، مانول (mannol، منول).
- `inventory.category` today mixes brands and suppliers (85 values, e.g. «عامة», «محمد الربيعي», «هندسة السيارات»):
  - A value that is a real brand becomes a brand.
  - Anything else leaves `brand_id` empty, so the item shows under «بدون براند».

### New columns on `inventory`
- `main_category_id` (FK to `product_categories`)
- `brand_id` (FK to `brands`)

Both are nullable.

### `inventory_classify()` — first-pass classification
Classify by the item's name. Do not overwrite a value that was set by hand (`classified_by_hand boolean`).
The first rule that matches wins, in this table's order (2026-12-15: services win over «زيت» + grade, and an oil brand alone comes last before «أخرى»).

| Category | Rule |
| --- | --- |
| فلاتر | The name contains «فلتر» or «شوته» |
| هايدروليك | هايدروليك، ATF، CVT، دهن هايدروليك، DEXRON |
| خدمات | اجور، غسل، فحص، تصفير، ميزانية، هزه، سحب زيت، تبديل |
| زيوت | «زيت» together with a viscosity grade (`\d+w\d+`) |
| بطاريات | بطارية |
| إطارات | تاير، اطار، إطار، or a tyre size such as 225/45/17 or 205/55R16 (`(^|[^0-9])\d{3}/\d{2}/\d{2}`: no digit right before it, so «2018/25 R111» is not a size) |
| دسكات وفرامل | دسك، فحمات، فحمه، بريك، طبلات، طبله |
| بلكات | بلك، شمعات، شمعه، شمعي، بوجي |
| ماء راديتر | ماء راديتر، ماء احمر، ماء اخضر، ماء تبريد، ماء التبريد، تبريد ماء، كولنت; or «ماء»/«ماي» together with احمر، اخضر، مركز، مخفف |
| مضافات ومنظفات | منظف، محسن، فلاش، اوكتان، سيراميك، فيول سستم، مانع، ستوب سموك، سيراتك، واقي، سبري، سبريه، سلكون، سليكون |
| ماسحات | ماسحات، ماسحه، ماسحي، wiper |
| زيوت | An oil brand keyword on its own (كاسترول، فالفولاين، لكوي/ليكي، شل، موبيل، كولف، ميغوين، موتل، ستيرلنك، بيزول، مانول), or دراجات/سكوتر. The weakest sign, so «منظف نوزلات لكوي مولي» stays a cleaner. |
| أخرى | Everything else |

### Settings page «تصنيف المواد»
- Shows the unclassified items, and items in «أخرى».
- Lets the user filter, multi-select, and assign a category and brand in bulk. Anything set here sets `classified_by_hand = true`.

---

## 2) Migration B — sales history and the ledger

### `sales_history` (the Murabba import)

| Column | Notes |
| --- | --- |
| `id` | |
| `source` | Default `'murabba'` |
| `branch_id` | |
| `sold_at timestamptz` | |
| `invoice_no text` | |
| `line_no int` | |
| `customer text` | |
| `item_name text` | |
| `inventory_id uuid null` | |
| `qty numeric` | |
| `unit text` | |
| `sell_price numeric` | |
| `buy_price numeric` | |
| `total numeric` | |
| `cost numeric` | `= qty * buy_price` |
| `currency text` | |
| `is_inter_branch boolean` | |
| `imported_at` | |

- `UNIQUE (source, branch_id, invoice_no, line_no)`
- Indexes: `(branch_id, sold_at)` and `(inventory_id, sold_at)`.
- RLS: SELECT for Owner and Admin only.

### Invoice-level table
Add `sales_history_invoices` from the general statement: `branch_id`, `invoice_no`, `sold_at`, `customer`, `total`, `discount`, `paid`, `remaining`, `is_inter_branch`.
The discount is recorded per invoice, not per line.

### Setting
`goal_settings.sales_cutover DATE DEFAULT '2026-12-01'`

### View `sales_ledger`
One row per sold line, with these columns:
`branch_id, sold_at, source, invoice_no, customer, inventory_id, item_name, main_category_id, brand_id, qty, unit, total, cost, profit, is_service, is_inter_branch`

It is the union of three parts:
1. **`sales_history`** where `sold_at < cutover`.
2. **`inventory_sale_lines`** where `created_at >= cutover`, for **products only**:
   - `total = total_price`
   - `cost = quantity * COALESCE(NULLIF(inventory.purchase_price,0), inventory.last_purchase_price)`
3. **Labour and services from work orders** (`inspection_reports`, status 'تم الانتهاء') from the cutover onward. Include only:
   - service lines with **no** stock line (pure labour);
   - `customServices` without stock.
   These go under «خدمات» with `cost = 0`.

> **Watch for double counting:** an oil change service with a price and stock (`services.engineOil`) is already in `inventory_sale_lines`. Do not count it twice.
> Acceptance test: the ledger total for each branch for 1–13 December must be within ±3% of the sum of the orders' `grandTotal` over the same days.

### Inter-branch sales
`is_inter_branch = true` when the customer starts with «فرع» or «هندسة السيارات فرع» (regex `^\s*(هندسة السيارات\s+)?فرع\s`).
Every page excludes it by default and has a «إظهار البيع بين الفروع» toggle.

---

## 3) Importing the Murabba data

I (the first Claude) do the import, after the tables exist and the owner approves.

- **Source:** 4 detailed statements and 4 general statements.
  - Lines: 48,849 lines, 24,000+ invoices.
  - Dates: up to 30/11 only, to leave a clean cutover.
- **Linking to inventory:** `inventory_id` is matched by item name within the same branch:
  1. exact match;
  2. then a match ignoring spaces and letter case.
  A test sample matched 65 of 66 names exactly.
- **Acceptance numbers after import** (net = total − discount, excluding inter-branch sales and the 28M Abraj al-Amir invoice):

| Branch | October (M) | November (M) |
| --- | --- | --- |
| القطاع | 69.8 | 66.3 |
| الصناعية | 41.2 | 47.2 |
| المجر | 20.7 | 20.4 |
| الكراج | 8.3 | 13.5 |

---

## 4) Monthly snapshot (for the stagnant chart)

### `inventory_monthly_snapshot`

| Column | Notes |
| --- | --- |
| `branch_id` | |
| `month date` | |
| `stock_value` | |
| `items_in_stock` | |
| `stagnant_value` | |
| `stagnant_items` | |
| `stagnant_pct` | |
| `approx boolean` | |
| `taken_at` | |

`PRIMARY KEY (branch_id, month)`

### `inventory_snapshot_take(p_month)`
- Computes the snapshot at the end of the month and stores it.
- If `pg_cron` is available, schedule it for the 1st of every month at 00:10 Baghdad time.
- If not, the summary page calls it once when it is first opened in the month.

### History before December
We have no stock figure for past months, so these months are computed approximately (`approx = true`):
- The base is the items that **have stock today**.
- An item counts as stagnant at the end of month M if it had no ledger sale in the last 30 days of M.

The chart shows these months in a lighter shade, with a note: «تقريبي — قبل بداية النظام».

---

## 5) Functions (SECURITY DEFINER, Owner/Admin)

### `sales_statement(p_branch, p_from, p_to, p_category, p_brand, p_search, p_include_inter, p_limit, p_offset)`
Returns the lines plus totals: sales, cost, profit, profit %, number of invoices, and discount from `sales_history_invoices` and the orders.

### `top_sellers(p_branch, p_from, p_to, p_order 'qty'|'value'|'profit', p_category, p_brand, p_limit)`

### `inventory_summary(p_branch, p_days default 30)`
Returns one JSON object:

| Key | Meaning |
| --- | --- |
| `stock_value_iqd`, `stock_value_usd` | Stock value at purchase price, one figure per currency |
| `stock_items` | Items with stock |
| `unpriced_items` | Items with stock but no price, counted separately |
| `stagnant_value` | Value of stagnant stock |
| `stagnant_items` | Number of stagnant items |
| `stagnant_pct_value` | Stagnant value ÷ stock value |
| `stagnant_pct_items` | Stagnant items ÷ items with stock |
| `top_sellers` | Top 5 by sales value, over the last `p_days` |
| `top_profit` | Top 5 by profit |
| `best_item` | The single most profitable item |
| `sales_share` | Each category's share of sales in the period |
| `stagnant_monthly` | Last 12 months from the snapshot |

### `inventory_breakdown(p_metric, p_branch, p_level, p_category, p_brand, p_days)`
- `p_metric`: `stock_value | stock_items | stagnant_value | stagnant_items | sales | profit | qty`
- `p_level`: `category | brand | item`
- Returns rows of `{id, name, value_iqd, value_usd, count, pct_of_parent}`, where `pct_of_parent` = the row's value ÷ the total of the level above it, worked out per currency.

### Calculation rules
- **Currency:** every value (stock, stagnant, sales, cost, profit) is returned as `*_iqd` and `*_usd`, by the item's `purchase_currency` (or the line's currency). Never converted, never added together. Each card and drill-down shows the two side by side.
- **Unit cost:** `inventory_unit_cost(purchase_price, last_purchase_price)` = `COALESCE(NULLIF(purchase_price,0), last_purchase_price)`, in the item's own currency.
- **Stock value:** `quantity * inventory_unit_cost(...)`, split into `stock_value_iqd` / `stock_value_usd`. Ignore negative quantities and note them as a warning.
- **Profit:**
  - Murabba history: `total − qty*buy_price`.
  - System: `total − cost` as above.
  - Services: profit = sales.
- **Last sale of an item:** the latest `sold_at` for that `inventory_id` in the ledger.

---

## 6) Pages

### «الملخص المخزني»: a tab of `/inventory` (owner decision, 2026-12-19)
It is not a page of its own and not in the sidebar. It is the third tab of the inventory page, next to «المواد» and «استيراد وتحديث», named «الملخص المخزني», shown to Owner and Admin only (the functions check it too).

**Top bar:**
- Branch: الكل / each branch.
- Period for sales metrics: 30 / 90 / 365 days. Stock and stagnant are always as of now (stagnant = 30 days, fixed).

**Cards** (all from `inventory_summary`):
- قيمة المخزن: dinars and dollars, two figures, never added.
- عدد المواد
- قيمة الراكد: dinars and dollars.
- عدد الراكد
- نسبة الراكد: by items, plus by value per currency.
- الأكثر مبيعاً (top 5)
- الأكثر ربحاً (top 5)
- المادة الأكثر ربحاً
- نسبة المبيعات (bars by category)
- Two warnings above the cards: items with stock and no purchase price (valued 0), and items with negative stock (left out).

**Chart:** stagnant % of the items in stock on the Y axis, months on the X axis, the last 12 months from `inventory_monthly_snapshot` plus «هسه». Approximate months are lighter, with the note «تقريبي — قبل بداية النظام».

**Drill-down: a list inside a list (accordion), not a side panel or breadcrumb:**
- Clicking a card opens, right under its row, the card's categories: each with its value and its % of the card's total, largest first.
- Clicking a category opens its brands under it; clicking a brand opens its items under it: value, %, quantity sold in the period, last sale, and stock (الرصيد) in the base unit.
- Each level is indented with ▸/▾ and can be closed and opened again (a level once loaded is kept).
- Each level is fetched from the server when it opens (`inventory_breakdown`, one level per call), never all at once.
- On mobile: the same, at the screen's width.
- Card → metric: قيمة المخزن → stock_value; عدد المواد → stock_items; قيمة الراكد → stagnant_value; عدد الراكد and نسبة الراكد → stagnant_items; الأكثر مبيعاً and نسبة المبيعات → sales; الأكثر ربحاً and المادة الأكثر ربحاً → profit.
- «غير مصنف» / «بدون براند» come back with the nil uuid as their id and are asked for with it.

### As built (migration 20261249)
- `inventory_monthly_snapshot` keeps every value per currency: `stock_value_iqd/usd`, `stagnant_value_iqd/usd` (not one `stock_value`), plus `items_in_stock`, `stagnant_items`, `stagnant_pct` (by items), `approx`, `taken_at`.
- `inventory_snapshot_take(p_month)` stores the end of an ended month per branch; an exact row (taken by the job) is never replaced by an approximate one. `inventory_snapshot_fill()` takes the missing months of the last 12 (and retakes approximate ones taken before the latest Murabba import); the tab calls it when it opens. pg_cron job `inventory-monthly-snapshot` at 00:10 Baghdad on the 1st (`10 21 28-31 * *` UTC, acting only when Baghdad's day is the 1st).
- A month is approximate when it is before the cutover month, or taken more than a day after it ended (today's stock is used; the stagnant test uses that month's last 30 days of ledger sales).
- Services (category «خدمات») are left out of stock. A stock service item with no buying price costs 0 and its profit is the sale, like labour.

### «كشف مبيعات» fixes (2026-12-19)
- Quantity: stock lines show the quantity as sold, `inventory_sale_lines.quantity` + `package_unit` («2 لتر»), from the ledger's `sale_qty` / `sale_unit`. The base unit (`qty` / `unit`) stays only for adding up (الأكثر مبيعاً, the drill-down).
- Profit: two cards, never one figure. «ربح المواد» and its % over the materials with a dinar cost only (labour left out); «ربح الأجور» where the sales are the profit. «ربح غير محسوب» shows its lines and their sales.

### `/sales-statement` «كشف مبيعات»
- **Filters:** date range, branch, category, brand, search, the inter-branch toggle.
- **Table:** date, invoice, customer, item, quantity, price, total, cost, profit.
- **Footer:** totals.
- **Export:** to Excel.
- **Paging:** 100 lines per page, loaded from the server.

### `/top-sellers` «الأكثر مبيعاً»
- Same filters.
- Sort by quantity, value, or profit.
- Shows each item's share of total sales.

---

## 7) Phases

1. **Migration A + the «تصنيف المواد» page.** Then the owner reviews the classification.
2. **Migration B + views and functions.** Then I import the Murabba data and check it against the numbers in section 3.
3. **The «كشف مبيعات» and «الأكثر مبيعاً» pages.**
4. **The snapshot + the «الملخص المخزني» tab of /inventory with the accordion drill-down** (migration 20261249).
5. **Acceptance tests** on Preview, for all branches and per branch, then the owner reviews, then merge.

## Notes
- **فرع قطع الغيار:** 655 items in stock with no purchase prices, so its value shows as 0. Show it under «بدون سعر» until prices are filled in.
- **الكراج:** it is the warehouse that supplies the other branches, so most of its sales are inter-branch. Its stagnant stock (~117M) needs a «نقل مقترح» indicator later.

### Part «ج» stored (migration 20261250)
- `sales_order_lines` holds part «ج» (labour, unlinked materials, direct-sale products with no sale lines), written when an order changes; the ledger reads it with a plain SELECT, no guess at read time.
- A trigger never stops the change that fired it: errors are caught (RAISE WARNING 'sales_order_lines: …'), the order keeps its last lines, and the rebuild (order by order if one fails) skips only an order that still cannot be written.
- Rewritten by triggers on: inspection_reports (status, selected_services, completed_at, created_at, order_type, branch_id, vehicle_id, report_number), inventory_sale_lines, inventory (category/brand/name of a linked product), clients.name, vehicles.client_id; full rebuild when goal_settings.sales_cutover or product_categories change; nightly full rebuild 03:20 Baghdad (brands/aliases/service names).
- Live dry run 2026-12-19: 1152 lines, old vs new identical; check 1 unchanged; 365 days all branches: summary 580 ms, statement 922 ms, top sellers 276 ms (were 13.4 s, 11.1 s, 10.4 s); full rebuild 2.5 s.

## الواجهة: شاشات بدل القوائم المنسدلة (2026-12-19)

- «الملخص المخزني» زر تبويب بأيقونة، بنفس شكل «المواد» و«استيراد وتحديث». التبويب المفتوح محفوظ بالرابط (`?tab=summary`).
- التنقل بشاشات: البطاقات › الأقسام › البراندات › المواد. كل شاشة فوكها زر «رجوع» (مستوى واحد) ومسار ينضغط.
- الرابط يحفظ المستوى: `?tab=summary&card=…&cat=…&brand=…` (ويه `sbranch` و`days` إذا غير 30). زر الرجوع بالمتصفح والتحديث يرجعون لنفس الشاشة.
- البطاقات: صف أول 5 (قيمة المخزن، عدد المواد، قيمة الراكد، عدد الراكد، نسبة الراكد)، صف ثاني 4 (الأكثر مبيعاً، الأكثر ربحاً، المادة الأكثر ربحاً، نسبة المبيعات)، بعدهم الرسم.
- الرسم الشهري: خط منحني، نقطة لكل شهر ويه الرقم عند التمرير، الأشهر التقريبية خط متقطع وأفتح، المحور نسبة مئوية.
- الجداول: رأس ثابت، أرقام على جهة وحدة بفواصل، دينار ودولار بعمودين، شريط النسبة، صفوف متناوبة، سطر مجموع، ترتيب من الأكبر وبالضغط على الرأس، بحث. بالموبايل كل صف كارت.
- ملاحظة: «الكمية المباعة» بالمواد ما تحسب النقل بين الفروع، بس «آخر بيع» يحسبه، فممكن مادة تبين «—» بالكمية ويه آخر بيع قريب.

## واجهة «كشف مبيعات» و«الأكثر مبيعاً» (2026-12-19، بدون migration)

- شريط فلاتر واحد للصفحتين (`SalesFilterBar` في `src/lib/salesLedger.tsx`): الفترة (اليوم، 7 أيام، هالشهر، الشهر الماضي، 90 يوم، السنة = من 1 كانون الثاني، مخصص)، الفرع، القسم، البراند، البحث (كشف المبيعات بس)، «مع البيع بين الفروع»، «مسح الفلاتر». يبقى ثابت فوك وقت التمرير. بالموبايل ينطوي بزر «فلترة» ويه عدد الفلاتر المفعّلة.
- الرابط يحفظ: `p` (الفترة؛ هالشهر ما ينكتب)، `from`/`to` (للمخصص)، `br`، `cat`، `brand`، `q`، `inter=1`، والصفحة `pg`. كشف المبيعات: `sort`/`dir`، `by=invoice`. الأكثر مبيعاً: `o` (value/qty/profit)، `n` (20/50/100)، `item`.
- رؤوس الجداول (والملخص المخزني) `position: sticky` تحت شريط الفلاتر (المتغير `--sticky-bar-h`)، والتمرير صار تمرير الصفحة. سطر المجموع ثابت تحت. الجدول من عرض 1280px، وتحته كل سطر كارت.
- ترتيب الكشف بأي عمود و«حسب الفاتورة» يحتاج كل أسطر الفلاتر: لحد 5,000 سطر تنجاب كلها (2,500 بالطلب) وتترتب بالصفحة. فوك 5,000 الترتيب أو التجميع داخل الصفحة بس، ويطلع تنبيه.
- شاشة المادة (`?item=<inventory_id>` أو `n:<الاسم>` للمادة غير المربوطة):
  - مبيعاتها بآخر 12 شهر من `sales_statement` (مضيّقة بقسم وبراند المادة، أو باسمها).
  - الأسطر تنحسب للمادة إذا `inventory_id` من صفوف المخزن اللي بنفس الاسم، أو إذا الاسم نفسه للأسطر غير المربوطة.
  - رصيدها هسه من صفوف `inventory` بنفس الاسم بكل فرع. ما ينجمع إذا الوحدات مختلفة بين الفروع.
- «غير محسوب» رمادي ويه تلميح يشرح السبب (كلفة بالدولار أو ما اكو سعر شراء). الربح الموجب أخضر والسالب أحمر.

## «الملخص المخزني» — التبويبات الفرعية (2026-12-20، migration 20261251)

نقل ميزات المدير (فرع `claude/adoring-bell-b80frt`) كمنطق فقط، بشكل واجهتنا. تبويب «المواد» و«استيراد وتحديث» ما تغيّروا.
الكود: `src/app/inventory/InventorySummary.tsx` + `src/app/inventory/summary/` (`shared.tsx`، `model.ts`، `ctx.ts`، `Tabs.tsx`، `ItemScreen.tsx`).

- **بدون قوائم منسدلة وبدون accordion**: الفرع والفترة صفوف أزرار، وأي شي ينفتح شاشة بـ«رجوع» والمسار فوگ. العنوان يحفظ المستوى:
  `tab=summary`، `sub` (sales | buy | stagnant | count | alerts)، `sbranch`، `days` (30 | 90 | 180 | 365)، `card/cat/brand` (تفصيل البطاقات)،
  `status` (حالة المخزن)، `view`، `supplier`، `group`، `act`، `kind`، `cover`، `growth`، `item` (شاشة المادة من أي تبويب).
- **راكد بتعريف واحد**: بيها رصيد، ما انباعت N يوم، وانضافت قبل أكثر من N يوم. N = زر الفترة (الافتراضي 30). `inventory_summary` و`inventory_breakdown`
  صارت تاخذ N من `p_days`، و`inventory_insights` ترجع نفس العلامة (الحقل 24). التجربة على القاعدة: 30 يوم = 1,922 بالثلاثة، 90 يوم = 1,357 بالثلاثة.
  رسم «نسبة الراكد شهرياً» يبقى على الصور الشهرية المحفوظة (30 يوم)، ونقطة «هسه» على N، ومكتوب جنبه.
- **الكميات بوحدة المادة**: `inventory_ledger_base_qty` تحوّل سطر المربع المباع بوحدة ثانية (لتر لمادة بالكارتون) بـ`inventory_stock_per_package`.
  سطر وحدته مو من تعبئات المادة ما ينحسب بالكمية وينعد (الحقل 25). الرصيد ينعرض مثل صفحة المواد (`formatInventoryStock`).
  مادة تنعد بالقطعة (إطار، بطارية، فلتر، دسك، بلك، ماسحة) ومسجلة بتعبئة وحدة لتر/كارتون/دبة/غالون تنعرض «قطعة» بالملخص، وتطلع بتنبيه «وحدة غير مناسبة» (البيانات ما تتغير).
- **السرعة**: `inventory_insights` تجمع حسب (المادة، وحدة البيع) قبل التحويل: ~0.45 ثانية على القاعدة الحية (أول طلب بارد أبطأ)، 5,746 مادة، ~2 MB.
- **التبويبات**: نظرة عامة (البطاقات + حالة المخزن + الرسم)، البيع والربح، المشتريات (حسب المورد، شاشة لكل مورد، Excel بورقة لكل مورد)،
  الراكد والتصريف (القسم/الفرع/العمر، خطة: نقل، باقة صيانة، عرض سعر، مراقبة؛ السعر = −15% بس مو أقل من الشراء + 5%، مقرّب لـ250)،
  الجرد (ABC بمبيعات 365 يوم: A 80%، B 15%؛ A كل 4 أسابيع، B 13، C 26؛ السالب مستعجل؛ ورقة عمياء «تحديث الكميات»)، تنبيهات المواد.
- **الصلاحيات**: التبويب للـOwner والـAdmin (`inventory_require_manager`). الأسعار والكلفة والربح بس بـ`inventory.price_sell` / `inventory.price_purchase`.

# سجل الـ migrations

كل الملفات بـ `supabase/migrations/`. **كلها لحد 20261292 منطبقة على القاعدة الحية** (Carsiq، 24/12/2026).
أي migration جديدة: أضف سطرها هنا بعد التطبيق (الرقم، الاسم، شنو تسوي، وأي أرشيف).

## قبل كانون الأول 2026
`20260620_security_lockdown` لـ `20261232`: الأساس (الأمان، أوامر العمل، العدّاد، نوع الطلب، الموظفين، المخزن الأول…). التفاصيل بتعليقات كل ملف.

## كانون الأول 2026

| الرقم | الاسم | شنو تسوي |
|---|---|---|
| 20261233 | purchase_currency | سعر الشراء بالدولار يبقى دولار (purchase_currency). |
| 20261234 | work_order_workflow (+ fix1–3) | رحلة أمر العمل: المراحل، السجل، الإشعارات، المشرف وقت الاستلام، «خدمة إضافية». |
| 20261235 | geo_attendance | «دوامي»: الحضور من الموبايل حسب موقع الفرع. |
| 20261236 | attendance_auto_end | نهاية دوام مخططة لكل موظف. |
| 20261237 | goals_bonus | «أهدافي»: أهداف شهرية لكل خدمة ومكافأة مخفية عن الموظف. |
| 20261238 | goals_new_staff | أهداف للموظف الجديد واللي يلتحق بنص الشهر. |
| 20261239 | tasks_delete | حذف من مسودة المهام الشهرية. |
| 20261240 | goals_no_cancel | إلغاء قاعدة «الخصم فوق 5% يلغي المكافآت». |
| 20261241 | client_credit | «الآجل» للزبون العادي. |
| 20261242 | daily_tasks_announcements | «مهامي» اليومية، «أهدافي» الشهرية، «التبليغات». |
| 20261243 | goals_branch_scope | مهمة على مستوى الفرع (scope='branch'). |
| 20261244 | goal_workdays_all_days | كل الأيام أيام عمل (الجمعة هم). |
| 20261245 | goals_branch_plan | توليد الأهداف على الفرع. |
| 20261246 | goals_zero_archive | أرشفة مهمة شهرية. |
| 20261247 | inventory_categories_brands | الملخص المخزني م1: الأقسام، البراندات، التصنيف، كلفة الوحدة. |
| 20261248 | sales_history_ledger | سجل مبيعات المربع + دفتر مبيعات موحد، «كشف مبيعات» و«الأكثر مبيعاً». |
| 20261249 | inventory_summary | تبويب «الملخص المخزني» والنزول للتفاصيل وsnapshot الراكد. |
| 20261250 | sales_order_lines | جزء «ج» من دفتر المبيعات مخزون بجدول (sales_order_lines). |
| 20261251 | inventory_insights | تبويبات فرعية للملخص (جزء منها انأرشف بـ20261260). |
| 20261252–53, 59, 73 | service_items* | «مادة خدمية» (item_kind='service'): بلا رصيد ولا سعر شراء. |
| 20261254 | item_master_security | قائمة المواد الموحدة للمالك والمدير بس. |
| 20261255 | murabba_import | «استيراد وتحديث» يقرا أي ملف من المربع، apply_murabba_import. |
| 20261256 | summary_item_kind | الملخص يميّز الخدمة بـ item_kind. |
| 20261257 | inventory_oversight | «الرقابة» بالملخص (قراءة بس). |
| 20261258 | inventory_transactions_numeric | الكميات numeric. |
| 20261260 | archive_manager_inventory_functions | أرشفة دالتين من 20261251. |
| 20261261 | inventory_last_sales_fast | تسريع الملخص. |
| 20261263 | close_old_import | سد الاستيراد القديم بـ«الفرع + ت». |
| 20261264 | sales_history_relink | تصحيح «الراكد». |
| 20261265 | inventory_summary_by_group | الملخص حسب مجموعة/شركة المربع. |
| 20261266 | inventory_barcode | عمود الباركود. |
| 20261267 | summary_merge_branches_by_name | قوائم المبيعات على «كل الفروع» تجمع نفس الاسم (للعرض بس). |
| 20261268 | order_review | «طلب البضاعة» خ1: «بلا مورد». |
| 20261269 | purchase_orders | «من الشركات»: الكراج يشتري للكل. |
| 20261270 | branch_orders | «بين الأفرع». |
| 20261271 | order_sales | مبيعات الطلبيات (المربع + النظام)، الهامش، الإضافة اليدوية. |
| 20261272 | branch_orders_independent | كل فرع طلبيته حسب مبيعاته. |
| 20261274 | branch_orders_by_company | طلبيات الأفرع بكارت لكل شركة. |
| 20261275–76 | order_sales_relink / speed | ربط سطور المبيعات الغلط وتسريعها. |
| 20261277 | item_links | ربط مادة فرع بمادة الكراج (inventory_item_links). |
| 20261278 | lock_exec_sql | `exec_sql` مقفول عن anon/authenticated. |
| 20261279 | sales_name_map | `inventory_sales_name_map`: مطابقة أسماء المبيعات الما انحسبت (61 سطر). |
| 20261280 | branch_needs_garage_match | رصيد الكراج بطلبيات الأفرع: ربط ← نفس الاسم ← قريب (≈) — للعرض بس. |
| 20261281 | staff_inventory_tabs_and_branches | صلاحيات `inventory.summary` و`inventory.orders`؛ `employees.branch_ids` + `switch_my_branch`. |
| 20261282 | daily_tasks_overview | «مهام اليوم للأفرع». |
| 20261283 | pre_merge_hardening | `inventory_require_access` ما ينطلب مباشرة. |
| 20261284 | staff_points_feedback | `service_feedback` + `staff_points`: مهمة +5، يوم كامل +10، هدف شهر +50، إيجابي +15، مشكلة −20 (−10 إذا انحلت). |
| 20261285 | feedback_backfill_dec | آراء شيت كانون الأول (183). أرشيف: `archive.feedback_backfill_20261285`. |
| 20261286 | account_summary_no_sales | «ملخص الشهر» بدون مبيعات للموظف. |
| 20261287 | feedback_price_kind | نوع `price` لشكاوى الأسعار، بلا نقاط. |
| 20261288 | employee_goals_of | أهداف المبيعات بملف الموظف بنفس أرقام «أهدافي» (أعداد بس). |
| 20261289 | import_quantities_without_prices | «الكميات بس» تحتاج `inventory.import` وحدها (لفرع الموظف)؛ الأسعار و«الكل» تحتاج صلاحيات الأسعار هم. |
| 20261290 | inventory_dedup_same_branch | شال 61 نسخة مكررة بنفس الفرع (مقارنة تقريبية، انصلحت بـ20261292). الارتباطات انتقلت للنسخة الباقية؛ أمرين مغلقين تغيّر بيهن رقم المادة بس (work_order_stock موقّف لهالخطوة). أرشيف: `archive.inventory_dedup_20261290` (+`_reports`، `_refs`). ملاحظة: `keeper_row` انحفظ بالغلط كنص المفتاح؛ المادة الباقية بـ `keeper_id`. |
| 20261291 | inventory_unique_name_per_branch | trigger `inventory_unique_name` + unique index على (branch_id, اسم). |
| 20261292 | inventory_exact_names | `inventory_name_key` = النص حرفياً (trim، فراغ واحد، lower)؛ رجعت 14 مادة دمجها 20261290 وأسماؤها تختلف (`restored_at`). |
| 20261293 | added_stock_service_log | **ما منطبقة بعد.** `wo_log_added_service` تعرف السطر المختار من المخزن بـ customServices، حتى ينسجل «خدمة إضافية» بسجل الأمر. بدون تغيير بيانات. |
| 20261294 | service_price_on_sale | `save_inventory_sale` تقبل سعر المادة الخدمية المكتوب بالبيع المباشر (صفر بس ويه سبب). المواد تبقى بسعر المخزن، وسعر الخدمة بالمخزن ما يتغير. |
| 20261295 | murabba_finance_sync | منطبق 25/12. schema `murabba`: نسخة كاملة من كل جداول المربع (`murabba.raw` jsonb + `raw_tables`)، يرفعها `tools/murabba-agent` برمز لكل قاعدة (`murabba.sources`، الرمز مخزون sha256). عروض مرتبة (bills، bill_items، bonds، accounts، items، quantities، stores، currencies) ودوال للإدارة بس (`murabba.finance` = Owner/Admin): `murabba_summary/daily/balances/stock/stock_value/bill_changes/tables/sources`. المعاني: بيع 2، شراء 9؛ سند قبض 0، دفع 1، صرف 5. |
| 20261296 | murabba_app | منطبق 25/12. شاشات «مالية المربع» بترتيب «مربعي»: `murabba_app_home/week/list/accounts/accounts_total/statement/bill/items/groups/notifications`. عروض `murabba.ledger` (movments بـ movDetail 0/1)، `balances` (tAccounts)، `account_info`. يمسح عمود Password من نسخة Users (بدون أرشفة) وtrigger يشيل أي عمود باسورد. |
| 20261297 | murabba_edited_bills | منطبق 25/12. الإشعارات تفرّق تعديل القائمة (صف محذوف وله بديل حي بنفس BillId والنوع) عن حذفها، ويه المبلغ القديم والجديد. |
| 20261298 | murabba_min_date | منطبق 25/12 22:28 + `VACUUM FULL murabba.raw`. `murabba.sources.min_date` (القطاع = 2026-01-01): صفوف الحركات (Bills، BillItems، Bonds، movments، WaitingBills/Items، ItemsLog) الأقدم منه ما تنخزن؛ الجداول الثابتة كاملة. جداول LogFiles، ItemMovments، MyIndices، MyIndexForSales، MyIndexForWaitingSales ما تنخزن لأي فرع. الـ trigger يشيل الحقول الفارغة (null، ""، تواريخ 1900/0001) من الصفوف الجديدة. انشال ~117 ألف صف بدون أرشفة (نسخة من المربع). القاعدة 339→213 ميغا. |
| 20261299 | murabba_facts | منطبق 26/12 17:10. جدول مختصر `murabba.fx` (Bills، Bonds، movments، tAccounts، accounts، accountTypes) يتعبى بـ trigger `raw_fx_sync` من `murabba.raw`، وانملى على دفعات بـ `murabba.fx_backfill` ثم ANALYZE. العروض ledger/balances/account_info ودوال home/week تقرا منه. الأرقام طابقت قبل وبعد؛ الرئيسية 0.09 ثانية بدل ~4–5. |
| 20261300 | murabba_item_fills | منطبق 26/12 18:27. `murabba_app_items` يرجّع `fills` [{unit, per, price}] من Items (Fill1/2/3، FillNumber، VS1/VS2، SalePrice1/2/3). الكمية وBuyPrice بالتعبئة الأولى. شاشة المواد: مفصّلة/الكبيرة/الصغيرة. |
| 20261301 | murabba_sanaiya_min_date | منطبق 26/12 20:42. الصناعية min_date = 2026-12-01 (انستبدل بـ 20261302 قبل أول سحب). |
| 20261302 | murabba_sanaiya_6_months | منطبق 26/12 20:45. الصناعية min_date = 2026-06-26 (آخر 6 أشهر، طلب المالك). |
| 20261303 | murabba_majar_6_months | منطبق 27/12 16:39. المجر min_date = 2026-06-27. |
| 20261304 | murabba_parts_6_months | منطبق 27/12 17:27. فرع قطع الغيار min_date = 2026-06-27. |
| 20261305 | murabba_disable_unused_sources | منطبق 27/12 23:05. تعطيل (disabled_at) مصدر المجر 16:31 ومصدر قطع الغيار 16:43 الفارغين. |
| 20261306 | murabba_majar_2026 | منطبق 28/12 17:55. المجر min_date = 2026-01-01 + last_rv = 0 لـ Bills/BillItems/movments/WaitingBills/WaitingBillItems؛ وانمسح hash_MorabaaDB.Bonds من state على حاسبة المجر حتى ترجع السندات. 18:41: الفواتير والسندات كاملة 1→12، القيود بعدها تكمل. |
| 20261307 | import_maysan_old_clients | منطبق 28/12 20:13 (شغّله المالك بـ SQL Editor لأن الملف ~200KB). 3,099 زبون جديد + 3,337 سيارة من شيت «قاعدة بيانات زبائن هندسة السيارات ميسان» (القطاع/الصناعية/الكراج/المجر). مطابقة بالرقم الموحّد بس (آخر 10 أرقام)، الموجودين ما انلمسوا، 3,055 سطر بلا رقم صالح انتركت، أرقام 074/076 انستبعدت. زبائن 5,682→8,781، سيارات 6,274→9,611. سجل الزيارات ما انرفع. |
| 20261308 | legacy_visits | منطبق 28/12 20:58 (شغّله المالك بـ SQL Editor، ~790KB). جدول جديد `legacy_visits` (RLS: قراءة is_staff) + 7,769 زيارة قديمة من شيت ميسان قبل بداية السستم بكل فرع (القطاع 6,054 / المجر 977 / الصناعية 738)، 4,792 زبون، 5,934 مربوطة بسيارة، مجموع الأسعار 566,011,281. التواريخ منظفة (3 صيغ + 127 ملتبس حسب الجيران + 9 أخطاء سنة)، الخام بـ date_raw. ما يلمس أوامر العمل ولا المبيعات. |
| 20261309 | booklet_odometer_unit | منطبق 30/12 16:03. `get_public_booklet` نفسها + حقل `odometer_unit` حتى الدفتر الرقمي يعرض ميل/كم صح. ماكو تغيير بيانات؛ صلاحية anon باقية. |
| 20261310 | murabba_notifications_speed | منطبق 30/12 16:20. `murabba_app_notifications` تقرا القوائم من fx + DISTINCT ON (نفس النتيجة، مقارنة 2,125 سطر بلا فرق) + فهرس `raw_tbl_source_live_idx (tbl, source_id) WHERE gone_at IS NULL`. إشعارات القطاع من >60s إلى ~4.5s. |
| 20261311 | murabba_raw_lookup_indexes | منطبق 30/12 16:32. فهرسين على murabba.raw: `raw_users_idx (source_id, pk) WHERE tbl=Users` و `raw_src_tbl_pk_live_idx (source_id, tbl, pk) WHERE gone_at IS NULL`. إشعارات القطاع: ~3s أول فتحة، 0.05s بعدها. |

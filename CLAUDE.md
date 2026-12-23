# نظام هندسة السيارات — دليل العمل لـ Claude

هذا الملف ينقرا بكل جلسة. القواعد بيه **ثابتة** وضعها المالك (عباس فاضل). أي شي يتعارض وياها: اسأل قبل لا تسوي.

## اللغة والأسلوب
- رد بالعراقي، مختصر وواضح. المصطلحات التقنية بالإنكليزي عادي.
- قبل أي تعديل كبير: جملة وحدة شنو راح تسوي. بالآخر: شنو تغيّر وشنو الباقي على المالك.
- لا تكتب تقارير طويلة. الجداول للأرقام بس.

## المشروع
- Next.js 16 (App Router) + React 19 + Supabase + Vercel. الكود بـ `src/`، الـ migrations بـ `supabase/migrations/`.
- المستودع: `engineeringcodecar-stack/car_workshops`.
- Supabase الحي: مشروع **Carsiq**، id `ucedzewyiqaejzktkpmh` (ماكو قاعدة تجريبية؛ كل شي على الحية بحذر).
- Vercel: project `prj_Eikw0XXWitMBv05hsafOuK4SYbz1`، team `team_qys0u9V6actiNbAs370GEC3b`.
- الموقع الحي: **handsacars.com** = فرع `main`.
- فرع العمل: `updates/purchase-orders` — معاينته: https://car-workshop-git-updates-purchase-orders-carsiq.vercel.app (تنبني تلقائياً بعد كل push، ~90 ثانية).

## قواعد Git (صارمة)
- **`main` ما ينلمس.** الشغل كله على فرع العمل.
- الدمج لـ `main` **بس** لما المالك يكتب «ادمج». الدمج fast-forward من فرع العمل، وبعده تأكد إن نشر production صار READY.
- قبل الدمج: `npx tsc --noEmit -p .` نظيف. أخطاء eslint من نوع `no-explicit-any` بالملفات القديمة (settings، AuthProvider، my/tasks، EmployeeProfileView) موجودة من قبل؛ لا تضيف أخطاء جديدة.
- رسالة الـ commit بالعربي وتوصف التغيير.

## قواعد قاعدة البيانات (صارمة)
1. **أي تعديل بالقاعدة = migration** بملف `supabase/migrations/2026MMDD##_name.sql` (الرقم التالي بعد آخر ملف). لا تعدل القاعدة بـ SQL مباشر.
2. **تجربة بدون حفظ أول** على الحية: `BEGIN; <الملف> ; DO $$ ... RAISE EXCEPTION 'DRYRUN ...' $$; ROLLBACK;` — والـ RAISE يطلّع الأرقام المهمة (كم صف تغيّر، عينة، فحص صلاحيات). اعرض النتيجة على المالك.
3. **ما تنطبق إلا** لما المالك يكتب `طبق` + **الاسم الكامل** للـ migration. إذا الاسم ناقص أو مختلف: اسأل.
4. بعد التطبيق: تحقق باستعلام صغير، وحدّث `docs/MIGRATIONS.md`.
5. **أرشفة بدل حذف**: قبل أي حذف، انسخ الصفوف كاملة لجدول بـ schema `archive` (`archive.<شي>_<رقم الـ migration>`).
6. **بيانات أوامر العمل** (`inspection_reports`) ما تتعدل بدون موافقة صريحة. الفواتير المحاسَبة محمية بـ `closed_invoice_guard`، و`work_order_stock` يعيد حساب سحب المخزن عند تغيير المواد — انتبه لهم.
7. لتجربة دالة كمستخدم: `select set_config('request.jwt.claims','{"sub":"<auth uuid>","role":"authenticated"}',true);`
   - المالك (مهيمن): `07f51e18-a431-45c9-ba41-5b72e352cc02`
   - استقبال تجريبي testiq (القطاع): `4a9a6743-a1f5-4c29-8906-0c88e03e7955`
   - مدير فرع admina / علي صلاح (الصناعية): `e7dd72f4-297c-432d-a3cd-7fb3595d9830`

## الأفرع
| الفرع | id |
|---|---|
| الصناعية | `a9d32e9b-57ba-4d58-aced-8fe797113ea7` |
| القطاع | `62d96405-eab3-4f45-b337-f131f8f42540` |
| المجر | `71228c07-ec29-41fe-87e3-5cb618d499c6` |
| فرع الكراج | `bd75538a-c839-40e0-9586-e5430feea69b` |
| فرع قطع الغيار | `2ba82a90-b12a-4432-88ab-b406a433352b` |

## قواعد العمل (من المالك)
- **الموظف ما يشوف بيانات مالية** (مبيعات، أسعار شراء، أرباح) — بس الإدارة (Owner/Admin) أو صلاحية صريحة. أي شاشة جديدة: افحصها بحساب موظف.
- **اسم المادة ما يتكرر بنفس الفرع، حرفياً مثل المربع**: الأقواس، ة/ه، أ/ا، الشرطة… كلها تفرق؛ بس الفراغات الزايدة وحالة الأحرف ما تفرق (`public.inventory_name_key` + `exactName` بـ `src/lib/murabbaImport.ts`). نفس الاسم بفرع ثاني عادي، و**ما ندمج مواد بين الفروع بالاسم**. ممنوع أي دمج بالاسم التقريبي.
- **لا تحويل دولار**: المادة المشتراة بالدولار تبقى دولار، والدينار والدولار ما ينجمعن.
- **تقريب سعر البيع لأدنى 500**. **البيع بالسالب مسموح**. الاستيراد يكتب العدد اللي بالملف مثل ما هو.
- **شكاوى غلاء الأسعار** حالة استثنائية: نوعها `price` وما تنحسب نقاطها على الموظفين.
- **المربع (برنامج المخزن والمبيعات) و AnyDesk: قراءة بس**، لا تضغط حفظ ولا تعدل شي.
- **لا تدخل كلمات مرور** ولا تسوي دفعات؛ هاي على المالك.

## خريطة الكود السريعة
- الصلاحيات: `src/lib/permissions.ts` (شجرة التبويبات والإجراءات) + `public.has_permission(key)` بالقاعدة. شاشة الصلاحيات: `src/app/settings/PermissionTree.tsx`.
- المستخدم والفرع النشط: `src/lib/AuthProvider.tsx` (`employeeBranchIds`، `switchMyBranch`).
- المخزن: `src/app/inventory/` — `page.tsx` (المواد والتبويبات)، `MurabbaImport.tsx` + `src/lib/murabbaImport.ts` (استيراد وتحديث)، `InventorySummary.tsx` (الملخص المخزني)، `PurchaseOrders.tsx` (طلب البضاعة: من الشركات + طلبيات الأفرع).
- ملف الموظف والنقاط: `src/components/employees/EmployeeProfileView.tsx`، `src/lib/staffLevel.ts`، دالة `staff_points`.
- الأهداف والمهام: `src/lib/goals.ts`، `src/app/my/`، `src/components/goals/`.

## مراجع
- `docs/HANDOFF.md` — آخر حالة للشغل، وشنو منطبق وشنو منتظر.
- `docs/MIGRATIONS.md` — شنو تسوي كل migration.
- `docs/TODO.md` — الشغل الباقي بالأولوية.
- `docs/spec_inventory_summary.md` — مواصفة الملخص المخزني والمبيعات.
- `docs/release_inventory_dec21.md` — تشيك لست ما قبل الدمج.

## بعد كل جلسة شغل
حدّث `docs/HANDOFF.md` (الحالة، آخر commit، شنو منطبق، شنو منتظر من المالك) و`docs/TODO.md`.

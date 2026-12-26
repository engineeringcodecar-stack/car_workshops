-- 20261303_murabba_full_history
-- المالك رقّى Supabase لخطة Pro (26/12 22:42؛ 8 غيغا وتتوسع). نرجّع كل سنين القطاع والصناعية بدل الفلترة بالتاريخ
-- (20261298 / 20261302). min_date = null، ونصفّر آخر RowVersion للجداول المؤرخة اللي بيها RowVersion حتى البرنامج
-- على حاسبة الفرع يعيد إرسالها كاملة بالدورة الجاية (الصفوف الموجودة تتحدث بنفس المفتاح، ما تتكرر).
-- السندات (Bonds) وسجل المواد (ItemsLog) بدون RowVersion: البرنامج يتذكر بصمتها محلياً، فالقديم منها يرجع بس بعد ما
-- ينمسح ملف hash_MorabaaDB.Bonds.txt (وItemsLog) من مجلد state على حاسبة الفرع (AnyDesk).

UPDATE murabba.sources SET min_date = NULL
WHERE branch_id IN ('62d96405-eab3-4f45-b337-f131f8f42540',    -- القطاع
                    'a9d32e9b-57ba-4d58-aced-8fe797113ea7');   -- الصناعية

UPDATE murabba.raw_tables t SET last_rv = 0
FROM murabba.sources s
WHERE t.source_id = s.id
  AND s.branch_id IN ('62d96405-eab3-4f45-b337-f131f8f42540', 'a9d32e9b-57ba-4d58-aced-8fe797113ea7')
  AND t.tbl IN ('Bills', 'BillItems', 'movments', 'WaitingBills', 'WaitingBillItems')
  AND t.has_rv;

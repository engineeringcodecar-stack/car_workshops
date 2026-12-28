-- 20261306_murabba_majar_2026
-- المالك 28/12: «اريد بيانات المجر سنة كاملة» — المجر من 1/1/2026 بدل 27/6/2026 (20261303).
-- ونصفّر آخر RowVersion للجداول المؤرخة اللي بيها RowVersion حتى البرنامج يعيد إرسالها كاملة (الموجود يتحدث، ما يتكرر).
-- السندات (Bonds) وسجل المواد (ItemsLog) بدون RowVersion: يرجعن بعد مسح hash_MorabaaDB.Bonds.txt
-- وhash_MorabaaDB.ItemsLog.txt من D:\murabba-agent\state على حاسبة المجر.
UPDATE murabba.sources SET min_date = DATE '2026-01-01'
WHERE id = '9d9345d5-b079-4e03-9217-5dee3e4cd3ba';   -- المجر (الرمز الشغال)

UPDATE murabba.raw_tables SET last_rv = 0
WHERE source_id = '9d9345d5-b079-4e03-9217-5dee3e4cd3ba'
  AND tbl IN ('Bills', 'BillItems', 'movments', 'WaitingBills', 'WaitingBillItems')
  AND has_rv;

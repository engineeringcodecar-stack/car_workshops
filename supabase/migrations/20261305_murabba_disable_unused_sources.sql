-- 20261305_murabba_disable_unused_sources
-- وكت ربط المجر وقطع الغيار (27/12) انسوى رمز إضافي لكل فرع وما انستعمل (بدون أي صف).
-- نعطّلهن (disabled_at) بدل الحذف: رمزهن ما يعود يُقبل، وما يطلعن بالصفحة. بس إذا بعدهن فارغات.
UPDATE murabba.sources s SET disabled_at = now()
WHERE s.id IN ('fc2274dd-3a57-4b07-8a8b-0eb3f50a501f',    -- المجر 16:31
               'a0661acf-83cd-4dbb-9f5b-3cf55e8f07ba')    -- قطع الغيار 16:43
  AND s.disabled_at IS NULL AND s.last_sync_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM murabba.raw r WHERE r.source_id = s.id);

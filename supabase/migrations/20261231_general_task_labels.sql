-- General daily tasks were labelled «تبديل <service>», which reads wrong for additives
-- («تبديل أوكتان بنزين»). The label is now the service name alone; fix the saved ones and
-- the titles of the tasks already handed out (a system write, as refresh_my_sales_tasks does).
BEGIN;
SELECT set_config('app.sales_tasks', 'on', true);
UPDATE public.general_tasks SET label = regexp_replace(label, '^تبديل ', '') WHERE label LIKE 'تبديل %';
UPDATE public.employee_tasks SET title = replace(title, ' سيارة — تبديل ', ' سيارة — ')
WHERE source = 'auto' AND auto_key LIKE 'general:%' AND title LIKE '% سيارة — تبديل %';
COMMIT;

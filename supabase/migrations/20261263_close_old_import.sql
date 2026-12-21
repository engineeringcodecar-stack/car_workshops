-- The old template import import_inventory_rows (matched by «الفرع + ت»: «ت» is a row number in المربع that is
-- renumbered by the filter and moves when an item is added or deleted; it wrote the balances of 20/12) is closed:
-- no one in the app may run it any more (PUBLIC, anon, authenticated). Its body stays as it is, the server roles
-- keep it. The import is «استيراد وتحديث» (apply_murabba_import, 20261255: matched by the name inside the branch),
-- which writes the file's number as it is (a negative balance too: −5 and the file 15 -> 15).

COMMENT ON FUNCTION public.import_inventory_rows(text, jsonb) IS
    'الاستيراد القديم بـ «ت» (الفرع + رقم السطر بالمربع، والرقم يتغيّر). مسدود من 20261263: محد بالتطبيق يشغله، والاستيراد صار بـ apply_murabba_import (بالاسم).';
REVOKE EXECUTE ON FUNCTION public.import_inventory_rows(text, jsonb) FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';

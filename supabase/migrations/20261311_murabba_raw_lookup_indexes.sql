-- 20261311_murabba_raw_lookup_indexes
-- بعد 20261310 الإشعارات بقت ~4.5 ثانية للقطاع لسببين: أسماء المستخدمين (Users) تنقرا بمسح كل murabba.raw (401MB)،
-- والقوائم المحذوفة تنجاب من raw بدون فهرس يطابق (source_id, tbl, pk) لأن المفتاح الأساسي بيه db بالنص.
-- فهرسين بس، ماكو تغيير دوال ولا بيانات. التجربة: إشعارات القطاع 44ms (والكل ~4.4s أول مرة من القرص).
CREATE INDEX IF NOT EXISTS raw_users_idx ON murabba.raw (source_id, pk) WHERE tbl = 'Users';
CREATE INDEX IF NOT EXISTS raw_src_tbl_pk_live_idx ON murabba.raw (source_id, tbl, pk) WHERE gone_at IS NULL;

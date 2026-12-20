-- Applied on the live database on 2026-12-20 (version 20261220001729, item_master_temp_loader) from outside
-- this repository; added here as it was applied. It loaded the unified item list once; the function is
-- dropped by 20261254_item_master_security.
--
-- Temporary loader for the unified item list; dropped right after loading.
create or replace function public._tmp_load_item_master(p_data text)
returns json language plpgsql security invoker set search_path = public as $fn$
declare r json;
begin
  with
  u as (select ord-1 i, s from unnest(array['تك','دبة','قطعة','كارتون','لتر']::text[]) with ordinality t(s,ord)),
  sp as (select ord-1 i, s from unnest(array['GOLD STAR','WOLF','car4u','اسوار وهج بغداد','الجزيرة','الخدمات','الدولي','الرحمة','الرحمة كوري','الشركه التقنيه','المعتمد','الهرو','اوميا','ايكو','تاير مول / مهيمن','تيوتا طريق الكحلاء','دلتا الرشيد','ريدي بارت','سردار','سيد مصطفى','شركة الدخيل / مهيمن','شركة رواد الجودة للتجارة العامة','فولدكس','لؤلؤه الصين','مجال الطاقة','مجمع الانوار','مجمع المسار','محلات الموسوي','مركز دبي','مسار بابل','موتل العراق','نشوان']::text[]) with ordinality t(s,ord)),
  c as (select ord-1 i, cat, pfx from unnest(array['زيوت','فلاتر','دسكات وفرامل','بلكات','بطاريات','إطارات','ماء راديتر','مضافات ومنظفات','هايدروليك','خدمات','ماسحات','أخرى'], array['OIL','FLT','BRK','PLG','BAT','TYR','RAD','ADD','HYD','SRV','WIP','OTH']) with ordinality t(cat,pfx,ord)),
  fl as (select * from (values ('D','مكررة بنفس الفرع'),('U','الوحدة مو واضحة بين الأفرع'),('C','التصنيف مختلف بين الأفرع'),('S','خدمة مسجلة كمادة؟'),('P','بلا سعر شراء'),('R','سعر الشراء يختلف بين الأفرع'),('G','مورد الكراج مو معروف'),('T','تاجر محل القطع مو معروف'),('O','تصنيف «أخرى»: يحتاج تصنيف'),('N','رصيد سالب'),('I','استهلاك داخلي لو ينباع؟'),('X','نفس رقم القطعة ويا مادة ثانية')) v(k,t)),
  bl as (select * from (values ('a','الصناعية'),('b','القطاع'),('c','المجر'),('d','فرع الكراج'),('e','فرع قطع الغيار')) v(k,n)),
  raw as (select string_to_array(l,'|') f from unnest(string_to_array(p_data, chr(10))) l where l<>''),
  m as (select f[1]::int ci, f[2]::int num, f[3] typ, f[4]::int ui, f[5] st, f[6] flags, nullif(f[7],'')::int gi, nullif(f[8],'')::int pi, f[9]::int ni, string_to_array(f[10],' ') links from raw),
  mc as (select m.*, c.cat, c.pfx||'-'||lpad(m.num::text,4,'0') code from m join c on c.i=m.ci),
  lk as (select mc.code, k.ord-1 li, i.id inventory_id, i.branch_id, b.n bname, i.name, i.brand_id, i.purchase_price, i.purchase_currency,
           case when coalesce(i.unit2,'')<>'' and coalesce(i.unit1_to_unit2,0)>1 then i.unit1_to_unit2 else 1 end factor, i.unit1
         from mc cross join lateral unnest(mc.links) with ordinality k(key,ord)
         join bl b on b.k=left(k.key,1) join branches br on br.name=b.n
         join inventory i on i.branch_id=br.id and i.item_code=substr(k.key,2)),
  agg as (select code,
            (array_agg(trim(replace(name,chr(160),' ')) order by li))[1+ (select ni from mc where mc.code=lk.code)] nm,
            mode() within group (order by brand_id) filter (where brand_id is not null) brand_id,
            percentile_cont(0.5) within group (order by (case when purchase_currency='USD' then purchase_price*1670 else purchase_price end)/factor) filter (where purchase_price>0) pp,
            array_agg(distinct trim(replace(name,chr(160),' '))) aliases
          from lk group by code),
  ok as (select (select count(*) from lk) = (select sum(array_length(links,1)) from m) and not exists (select 1 from agg where nm is null) v),
  ins as (insert into public.item_master (code,name,item_type,item_type_confirmed,category_id,brand_id,base_unit,garage_supplier,parts_shop_supplier,purchase_price_iqd,status,needs_review,review_reasons,aliases)
    select mc.code, agg.nm, case mc.typ when 'p' then 'product' when 's' then 'service' else 'internal_use' end, mc.typ<>'i',
      pc.id, agg.brand_id, u.s, g.s, p.s, round(agg.pp::numeric,2), case mc.st when 'a' then 'archived' else 'active' end,
      mc.st='v' and mc.flags<>'',
      coalesce((select array_agg(fl.t order by fl.k) from fl where position(fl.k in mc.flags)>0),'{}'),
      agg.aliases
    from mc join agg on agg.code=mc.code join u on u.i=mc.ui left join sp g on g.i=mc.gi left join sp p on p.i=mc.pi
    left join product_categories pc on pc.name=mc.cat
    where (select v from ok)
    returning id, code),
  insl as (insert into public.item_master_links (inventory_id,item_id,branch_id,unit_factor,supply_route)
    select lk.inventory_id, ins.id, lk.branch_id, lk.factor, case lk.bname when 'فرع الكراج' then 'garage_external' when 'فرع قطع الغيار' then 'parts_shop_external' else 'from_garage' end
    from lk join ins on ins.code=lk.code returning inventory_id),
  insu as (insert into public.item_master_units (item_id,unit_name,factor)
    select distinct on (ins.id, coalesce(nullif(lk.unit1,''),'كارتون')) ins.id, coalesce(nullif(lk.unit1,''),'كارتون'), lk.factor
    from lk join ins on ins.code=lk.code where lk.factor>1 order by ins.id, coalesce(nullif(lk.unit1,''),'كارتون'), lk.factor desc returning item_id)
  select json_build_object('lines',(select count(*) from m),'masters',(select count(*) from ins),'links',(select count(*) from insl),'units',(select count(*) from insu),'keys_in',(select sum(array_length(links,1)) from m),'lk',(select count(*) from lk),'ok',(select v from ok)) into r;
  return r;
end $fn$;
revoke all on function public._tmp_load_item_master(text) from public, anon, authenticated;

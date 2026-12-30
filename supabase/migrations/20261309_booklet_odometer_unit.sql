-- 20261309_booklet_odometer_unit
-- دفتر الزبون الرقمي (/b/<serial>) كان يعرض العداد دائماً «كم» لأن الدالة ما ترجع وحدة العداد.
-- نفس الدالة بالضبط + حقل 'odometer_unit'. ماكو تغيير بيانات. الصلاحيات (anon/authenticated) تبقى مثل ما هي.
CREATE OR REPLACE FUNCTION public.get_public_booklet(p_serial text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case when v.id is null then null else jsonb_build_object(
    'vehicle', jsonb_build_object(
      'id', v.id, 'make', v.make, 'model', v.model,
      'plate_number', v.plate_number, 'engine_size', v.engine_size,
      'booklet_serial', v.booklet_serial,
      'clients', case when c.id is null then null
                 else jsonb_build_object(
                   'id', null,
                   'name', c.name,
                   'phone', case
                     when c.phone is null or length(trim(c.phone)) <= 6 then c.phone
                     else left(trim(c.phone), 4) || repeat('*', greatest(length(trim(c.phone)) - 6, 2)) || right(trim(c.phone), 2)
                   end
                 ) end
    ),
    'reports', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'report_number', r.report_number, 'status', r.status,
        'total_price', r.total_price,
        'selected_services',
          case
            when jsonb_typeof(r.selected_services) = 'array'
                 and (r.selected_services->0->>'is_paper_v2_format') = 'true'
            then jsonb_build_array(
              ((r.selected_services->0)
                 - 'technicians' - 'pricing' - 'booklet'
                 - 'receptionistName' - 'engineColorOnReceipt' - 'futureOdometer')
              || jsonb_build_object('pricing', jsonb_build_object(
                   'accounted', coalesce(r.selected_services->0->'pricing'->'accounted', 'false'::jsonb)))
            )
            else coalesce(r.selected_services, '[]'::jsonb)
          end,
        'odometer_reading', r.odometer_reading,
        'odometer_unit', coalesce(r.odometer_unit, 'km'),
        'created_at', r.created_at,
        'branches', case when b.id is null then null else jsonb_build_object('name', b.name) end,
        'receptionist', case when e.id is null then null else jsonb_build_object('name', e.name) end
      ) order by r.created_at desc)
      from inspection_reports r
      left join branches b on b.id = r.branch_id
      left join employees  e on e.id = r.receptionist_id
      where r.vehicle_id = v.id
    ), '[]'::jsonb)
  ) end
  from vehicles v
  left join clients c on c.id = v.client_id
  where v.booklet_serial = p_serial
  limit 1;
$function$;

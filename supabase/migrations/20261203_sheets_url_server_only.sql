-- Google Sheets: the server now sends each order to the sheet (/api/sheets-sync), so the
-- sheet's web-app address no longer needs to reach staff browsers. Anyone holding it could
-- write rows into the owner's sheet, so only Owner/Admin may read it (for the settings page).
-- Run after 20261202_parts_requests.sql. Safe to run again.
do $$
begin
  if to_regclass('public.workshop_settings') is not null then
    alter table public.workshop_settings enable row level security;
    drop policy if exists workshop_settings_read_only on public.workshop_settings;
    create policy workshop_settings_read_only on public.workshop_settings
      for select to authenticated using (
        (select public.is_staff())
        and (setting_key <> 'google_sheets_webhook_url'
             or (select public.staff_manages_branch(null::uuid, false)))
      );
  end if;
end $$;

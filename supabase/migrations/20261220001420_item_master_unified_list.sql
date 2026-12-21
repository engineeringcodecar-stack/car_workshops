-- Applied on the live database on 2026-12-20 (version 20261220001420, item_master_unified_list) from outside
-- this repository; added here as it was applied, so the repository has the tables. Its read policies are
-- narrowed by 20261254_item_master_security.
--
-- Unified item list (قائمة المواد الموحدة). Additive only: new tables, nothing existing changes.
-- Undo: drop table public.item_master_merge_candidates, public.item_master_links, public.item_master_units, public.item_master;

create table public.item_master (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  item_type text not null check (item_type in ('product','service','package','internal_use')),
  item_type_confirmed boolean not null default true,
  category_id uuid references public.product_categories(id),
  brand_id uuid references public.brands(id),
  base_unit text not null,
  garage_supplier text,
  parts_shop_supplier text,
  purchase_price_iqd numeric(14,2),
  status text not null default 'active' check (status in ('active','archived')),
  needs_review boolean not null default false,
  review_reasons text[] not null default '{}',
  aliases text[] not null default '{}',
  part_numbers text[] not null default '{}',
  source text not null default 'proposal_2026_12_20',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.item_master is 'قائمة المواد الموحدة: مادة وحدة برمز واحد لكل الأفرع. النوع: product مادة للبيع، service خدمة، package باقة، internal_use استهلاك داخلي.';
comment on column public.item_master.garage_supplier is 'مورد الكراج الخارجي المقترح (الأفرع تشتري من الكراج)';
comment on column public.item_master.parts_shop_supplier is 'تاجر محل قطع الغيار (يشتري مباشرة)';
create index item_master_category_idx on public.item_master(category_id);
create index item_master_review_idx on public.item_master(needs_review) where needs_review;

create table public.item_master_units (
  item_id uuid not null references public.item_master(id) on delete cascade,
  unit_name text not null,
  factor numeric(12,4) not null check (factor > 0),
  is_purchase_unit boolean not null default true,
  primary key (item_id, unit_name)
);
comment on table public.item_master_units is 'وحدات المادة: كل وحدة بيها كم وحدة أساسية (مثلاً كارتون = 16 لتر).';

create table public.item_master_links (
  inventory_id uuid primary key references public.inventory(id) on delete cascade,
  item_id uuid not null references public.item_master(id) on delete cascade,
  branch_id uuid references public.branches(id),
  unit_factor numeric(12,4) not null default 1 check (unit_factor > 0),
  supply_route text not null check (supply_route in ('garage_external','from_garage','parts_shop_external')),
  created_at timestamptz not null default now()
);
comment on table public.item_master_links is 'ربط كل سطر مخزن فرع بالمادة الموحدة. unit_factor: كل وحدة فرع = كم وحدة أساسية. supply_route: الكراج من مورد خارجي، الأفرع من الكراج، محل القطع من تجّاره.';
create index item_master_links_item_idx on public.item_master_links(item_id);
create index item_master_links_branch_idx on public.item_master_links(branch_id);

create table public.item_master_merge_candidates (
  id uuid primary key default gen_random_uuid(),
  item_a uuid not null references public.item_master(id) on delete cascade,
  item_b uuid not null references public.item_master(id) on delete cascade,
  shared_part_numbers text[] not null default '{}',
  decision text not null default 'pending' check (decision in ('pending','merge','alternatives')),
  created_at timestamptz not null default now(),
  unique (item_a, item_b)
);
comment on table public.item_master_merge_candidates is 'مواد بنفس رقم القطعة وأسماء مختلفة: دمج إذا نفس الماركة، وإلا بدائل.';
create index item_master_merge_candidates_b_idx on public.item_master_merge_candidates(item_b);

alter table public.item_master enable row level security;
alter table public.item_master_units enable row level security;
alter table public.item_master_links enable row level security;
alter table public.item_master_merge_candidates enable row level security;

create policy item_master_read on public.item_master for select to authenticated using ((select public.is_staff()));
create policy item_master_units_read on public.item_master_units for select to authenticated using ((select public.is_staff()));
create policy item_master_links_read on public.item_master_links for select to authenticated using ((select public.is_staff()));
create policy item_master_merge_candidates_read on public.item_master_merge_candidates for select to authenticated using ((select public.is_staff()));

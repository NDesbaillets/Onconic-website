-- Lettres d'assurance : page de gestion (étape 2b, 09.12.2026).
-- Colonne updated_at (déclencheur), base de prise en charge (coverage) et colonnes de recherche dérivées de drugs,
-- RPC de liste, de décomptes, d'identifiants et de contrôle d'intégrité. Aucune extension : la recherche texte utilise ilike
-- sur la colonne repliée « search » (pg_trgm non vérifié sur les deux projets). Les nouvelles colonnes ne figurent pas dans
-- letter_versions : letters_snapshot, letters_restore et letters_sync ne changent pas (listes de colonnes explicites).
-- Transactionnelle et réexécutable.
begin;

-- 1. Fonctions pures (immutables, utilisables dans les colonnes générées) ------------------------------------------------------
-- Minuscules sans accents, apostrophe typographique ramenée à l'apostrophe droite
create or replace function public.letters_fold(p text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select translate(lower(coalesce(p, '')), 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿ’', 'aaaaaaceeeeiiiinooooouuuuyy''');
$$;
revoke execute on function public.letters_fold(text) from public, anon;
grant execute on function public.letters_fold(text) to authenticated;

-- Motif LIKE « contient » d'un texte replié (null si vide) ; % _ et \ du texte sont neutralisés
create or replace function public.letters_like(p text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when btrim(public.letters_fold(p)) = '' then null
    else '%' || replace(replace(replace(btrim(public.letters_fold(p)), '\', '\\'), '%', '\%'), '_', '\_') || '%' end;
$$;
revoke execute on function public.letters_like(text) from public, anon;
grant execute on function public.letters_like(text) to authenticated;

-- Base de prise en charge d'une lettre, d'après le texte « code » de chaque médicament (plusieurs bases possibles)
create or replace function public.letters_coverage(p_drugs jsonb) returns text[]
language sql immutable set search_path = public, pg_temp as $$
  with c as (
    select public.letters_fold(d ->> 'code') as t
    from jsonb_array_elements(case when jsonb_typeof(p_drugs) = 'array' then p_drugs else '[]'::jsonb end) d
  )
  select coalesce(array(
    select distinct b from (
      select 'art71' || m[1] as b from c, regexp_matches(c.t, '71\s*([a-d])', 'g') m
      union all select 'ls_sans_lim' from c where c.t like '%sans lim%'
      union all select 'ls_sans_code' from c where c.t like '%sans code%'
      union all select 'ls_code' from c where c.t ~ '\d{4,6}\.\d{2}'
      union all select 'autre' from c where c.t !~ '71\s*[a-d]' and c.t not like '%sans lim%' and c.t not like '%sans code%' and c.t !~ '\d{4,6}\.\d{2}'
    ) x order by b
  ), '{}');
$$;
revoke execute on function public.letters_coverage(jsonb) from public, anon;
grant execute on function public.letters_coverage(jsonb) to authenticated;

-- Valeurs repliées et dédoublonnées d'un champ des médicaments (substance, brand, company)
create or replace function public.letters_drug_values(p_drugs jsonb, p_key text) returns text[]
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(array(
    select distinct v from (
      select public.letters_fold(btrim(d ->> p_key)) as v
      from jsonb_array_elements(case when jsonb_typeof(p_drugs) = 'array' then p_drugs else '[]'::jsonb end) d
    ) x where v <> '' order by v
  ), '{}');
$$;
revoke execute on function public.letters_drug_values(jsonb, text) from public, anon;
grant execute on function public.letters_drug_values(jsonb, text) to authenticated;

-- Texte des médicaments pour la recherche libre
create or replace function public.letters_drug_text(p_drugs jsonb) returns text
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(string_agg(coalesce(d ->> 'substance', '') || ' ' || coalesce(d ->> 'brand', '') || ' ' || coalesce(d ->> 'company', '')
    || ' ' || coalesce(d ->> 'code', ''), ' '), '')
  from jsonb_array_elements(case when jsonb_typeof(p_drugs) = 'array' then p_drugs else '[]'::jsonb end) d;
$$;
revoke execute on function public.letters_drug_text(jsonb) from public, anon;
grant execute on function public.letters_drug_text(jsonb) to authenticated;

-- 2. Colonnes générées (stockées) ------------------------------------------------------------------------------------------------
alter table public.letters
  add column if not exists coverage text[] generated always as (public.letters_coverage(drugs)) stored,
  add column if not exists substances text[] generated always as (public.letters_drug_values(drugs, 'substance')) stored,
  add column if not exists brands text[] generated always as (public.letters_drug_values(drugs, 'brand')) stored,
  add column if not exists companies text[] generated always as (public.letters_drug_values(drugs, 'company')) stored,
  add column if not exists search text generated always as (public.letters_fold(
    coalesce(title, '') || ' ' || coalesce(file, '') || ' ' || coalesce(diagnosis, '') || ' ' || coalesce(markers, '') || ' '
    || coalesce(trial, '') || ' ' || coalesce(keywords, '') || ' ' || public.letters_drug_text(drugs))) stored;

create index if not exists letters_coverage_gin on public.letters using gin (coverage);
create index if not exists letters_substances_gin on public.letters using gin (substances);
create index if not exists letters_companies_gin on public.letters using gin (companies);

-- 3. updated_at : reprise de la dernière version, sans créer de version ; déclencheur ensuite ---------------------------------
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'letters' and column_name = 'updated_at') then
    alter table public.letters add column updated_at timestamptz not null default now();
    -- la reprise ne doit pas produire de version : le déclencheur de cliché est suspendu le temps de la mise à jour
    alter table public.letters disable trigger letters_snapshot;
    update public.letters l set updated_at = coalesce((select max(v.created_at) from public.letter_versions v where v.letter_id = l.id), l.updated_at);
    alter table public.letters enable trigger letters_snapshot;
  end if;
end $$;

-- La valeur ne change que si une colonne de contenu change (colonnes dérivées et updated_at exclues)
create or replace function public.letters_touch() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  new.updated_at := old.updated_at;
  if (new.position, new.file, new.title, new.clinic, new.diagnosis, new.markers, new.lines, new.trial, new.keywords, new.note, new.drugs, new.html, new.docx)
     is distinct from
     (old.position, old.file, old.title, old.clinic, old.diagnosis, old.markers, old.lines, old.trial, old.keywords, old.note, old.drugs, old.html, old.docx) then
    new.updated_at := now();
  end if;
  return new;
end;
$$;
revoke execute on function public.letters_touch() from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'letters_touch' and tgrelid = 'public.letters'::regclass) then
    create trigger letters_touch before update on public.letters for each row execute function public.letters_touch();
  end if;
end $$;

-- 4. Filtres : identifiants des lettres correspondantes (security invoker : la RLS de lecture s'applique) -------------------------
-- Filtres (jsonb) : q (tous les mots), clinics[], coverage[], lines[], routes[] (au moins un parmi les valeurs d'un même filtre),
-- substance, co_substance (la lettre contient aussi cette substance : au moins deux médicaments), brand, company, diagnosis, marker
-- (contient, accents et casse ignorés), substance_exact, brand_exact, company_exact (valeur entière, accents et casse ignorés : valeur
-- choisie dans la liste des décomptes), managed (true : seulement les lettres des cliniques gérées par l'appelant).
create or replace function public.letters_match(p_filters jsonb default '{}'::jsonb)
returns setof bigint language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare
  f jsonb := case when jsonb_typeof(p_filters) = 'object' then p_filters else '{}'::jsonb end;
  v_q text[]; v_clinics text[]; v_cov text[]; v_lines text[]; v_routes text[];
  v_sub text := public.letters_like(f ->> 'substance');
  v_co text := public.letters_like(f ->> 'co_substance');
  v_brand text := public.letters_like(f ->> 'brand');
  v_company text := public.letters_like(f ->> 'company');
  v_sub_x text := nullif(btrim(public.letters_fold(f ->> 'substance_exact')), '');
  v_brand_x text := nullif(btrim(public.letters_fold(f ->> 'brand_exact')), '');
  v_company_x text := nullif(btrim(public.letters_fold(f ->> 'company_exact')), '');
  v_dx text := public.letters_like(f ->> 'diagnosis');
  v_mk text := public.letters_like(f ->> 'marker');
  v_managed boolean := coalesce(f ->> 'managed', 'false') in ('true', 't', '1');
  v_my text[]; v_all boolean := true; v_mykeys text[] := '{}';
begin
  v_q := array(select public.letters_like(w) from unnest(regexp_split_to_array(btrim(public.letters_fold(f ->> 'q')), '\s+')) w where w <> '');
  if cardinality(v_q) = 0 then v_q := null; end if;
  v_clinics := case when jsonb_typeof(f -> 'clinics') = 'array' then array(select public.letters_clinic_key(x) from jsonb_array_elements_text(f -> 'clinics') x) end;
  v_cov := case when jsonb_typeof(f -> 'coverage') = 'array' then array(select x from jsonb_array_elements_text(f -> 'coverage') x) end;
  v_lines := case when jsonb_typeof(f -> 'lines') = 'array' then array(select x from jsonb_array_elements_text(f -> 'lines') x) end;
  v_routes := case when jsonb_typeof(f -> 'routes') = 'array' then array(select x from jsonb_array_elements_text(f -> 'routes') x) end;
  if cardinality(v_clinics) = 0 then v_clinics := null; end if;
  if cardinality(v_cov) = 0 then v_cov := null; end if;
  if cardinality(v_lines) = 0 then v_lines := null; end if;
  if cardinality(v_routes) = 0 then v_routes := null; end if;
  if v_managed then
    v_my := public.letters_my_clinics();
    v_all := v_my is null;
    v_mykeys := array(select public.letters_clinic_key(c) from unnest(coalesce(v_my, '{}')) c);
  end if;
  return query
  select l.id from public.letters l
  where (v_q is null or l.search ilike all (v_q))
    and (v_clinics is null or public.letters_clinic_key(l.clinic) = any (v_clinics))
    and (v_cov is null or l.coverage && v_cov)
    and (v_lines is null or l.lines && v_lines)
    and (v_routes is null or exists (select 1 from jsonb_array_elements(l.drugs) d where d ->> 'route' = any (v_routes)))
    and (v_sub is null or exists (select 1 from unnest(l.substances) s where s like v_sub))
    and (v_co is null or (jsonb_array_length(l.drugs) >= 2 and exists (select 1 from unnest(l.substances) s where s like v_co)))
    and (v_brand is null or exists (select 1 from unnest(l.brands) s where s like v_brand))
    and (v_company is null or exists (select 1 from unnest(l.companies) s where s like v_company))
    and (v_sub_x is null or v_sub_x = any (l.substances))
    and (v_brand_x is null or v_brand_x = any (l.brands))
    and (v_company_x is null or v_company_x = any (l.companies))
    and (v_dx is null or public.letters_fold(l.diagnosis) like v_dx)
    and (v_mk is null or public.letters_fold(l.markers) like v_mk)
    and (not v_managed or v_all or public.letters_clinic_key(l.clinic) = any (v_mykeys));
end;
$$;
revoke execute on function public.letters_match(jsonb) from public, anon;
grant execute on function public.letters_match(jsonb) to authenticated;

-- 5. Liste paginée : sans html ni docx ; tri « title », « clinic », « updated_at », « position », préfixe « - » pour décroissant ---
create or replace function public.letters_list(p_filters jsonb default '{}'::jsonb, p_sort text default 'title', p_limit int default 50, p_offset int default 0)
returns table (id bigint, "position" int, file text, title text, clinic text, diagnosis text, markers text, lines text[], trial text,
  keywords text, note text, drugs jsonb, coverage text[], updated_at timestamptz, total bigint)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_key text := ltrim(coalesce(nullif(p_sort, ''), 'title'), '-');
  v_desc boolean := left(coalesce(p_sort, ''), 1) = '-';
  v_lim int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_off int := greatest(coalesce(p_offset, 0), 0);
begin
  if v_key not in ('title', 'clinic', 'updated_at', 'position') then
    raise exception 'tri inconnu : %', v_key;
  end if;
  return query
  select l.id, l.position, l.file, l.title, l.clinic, l.diagnosis, l.markers, l.lines, l.trial, l.keywords, l.note, l.drugs,
    l.coverage, l.updated_at, count(*) over ()
  from public.letters l
  where l.id in (select m from public.letters_match(p_filters) m)
  order by
    case when v_key = 'title' and not v_desc then public.letters_fold(l.title) end asc,
    case when v_key = 'title' and v_desc then public.letters_fold(l.title) end desc,
    case when v_key = 'clinic' and not v_desc then public.letters_fold(l.clinic) end asc,
    case when v_key = 'clinic' and v_desc then public.letters_fold(l.clinic) end desc,
    case when v_key = 'updated_at' and not v_desc then l.updated_at end asc,
    case when v_key = 'updated_at' and v_desc then l.updated_at end desc,
    case when v_key = 'position' and not v_desc then l.position end asc,
    case when v_key = 'position' and v_desc then l.position end desc,
    l.position, l.id
  limit v_lim offset v_off;
end;
$$;
revoke execute on function public.letters_list(jsonb, text, int, int) from public, anon;
grant execute on function public.letters_list(jsonb, text, int, int) to authenticated;

-- 6. Décomptes : chaque groupe est calculé sans son propre filtre (on voit ce que l'on gagnerait en cochant une autre case) ------
create or replace function public.letters_drug_facet(p_filters jsonb, p_key text, p_limit int)
returns jsonb language sql stable security invoker set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('v', y.v, 'n', y.n) order by y.n desc, y.v), '[]'::jsonb) from (
    select min(x.label) as v, count(*) as n from (
      select l.id, public.letters_fold(btrim(d ->> p_key)) as k, min(btrim(d ->> p_key)) as label
      from public.letters l, jsonb_array_elements(l.drugs) d
      where l.id in (select m from public.letters_match(p_filters) m) and btrim(coalesce(d ->> p_key, '')) <> ''
      group by l.id, public.letters_fold(btrim(d ->> p_key))
    ) x group by x.k order by count(*) desc, min(x.label) limit p_limit
  ) y;
$$;
revoke execute on function public.letters_drug_facet(jsonb, text, int) from public, anon;
grant execute on function public.letters_drug_facet(jsonb, text, int) to authenticated;

create or replace function public.letters_facets(p_filters jsonb default '{}'::jsonb)
returns jsonb language sql stable security invoker set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'total', (select count(*) from public.letters_match(fl.v)),
    'clinics', coalesce((select jsonb_agg(jsonb_build_object('v', x.v, 'n', x.n) order by x.n desc, x.v) from (
        select min(l.clinic) as v, count(*) as n from public.letters l
        where l.clinic is not null and btrim(l.clinic) <> '' and l.id in (select m from public.letters_match(fl.v - 'clinics') m)
        group by public.letters_clinic_key(l.clinic)) x), '[]'::jsonb),
    'coverage', coalesce((select jsonb_agg(jsonb_build_object('v', x.v, 'n', x.n) order by x.n desc, x.v) from (
        select c as v, count(*) as n from public.letters l, unnest(l.coverage) c
        where l.id in (select m from public.letters_match(fl.v - 'coverage') m) group by c) x), '[]'::jsonb),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('v', x.v, 'n', x.n) order by x.v) from (
        select c as v, count(*) as n from public.letters l, unnest(l.lines) c
        where l.id in (select m from public.letters_match(fl.v - 'lines') m) group by c) x), '[]'::jsonb),
    'routes', coalesce((select jsonb_agg(jsonb_build_object('v', x.v, 'n', x.n) order by x.v) from (
        select r as v, count(*) as n from (
          select l.id, d ->> 'route' as r from public.letters l, jsonb_array_elements(l.drugs) d
          where l.id in (select m from public.letters_match(fl.v - 'routes') m) and coalesce(d ->> 'route', '') <> ''
          group by l.id, d ->> 'route') z group by r) x), '[]'::jsonb),
    'companies', public.letters_drug_facet(fl.v - 'company' - 'company_exact', 'company', 50),
    'brands', public.letters_drug_facet(fl.v - 'brand' - 'brand_exact', 'brand', 50),
    'substances', public.letters_drug_facet(fl.v - 'substance' - 'substance_exact', 'substance', 50)
  ) from (select case when jsonb_typeof(p_filters) = 'object' then p_filters else '{}'::jsonb end as v) fl;
$$;
revoke execute on function public.letters_facets(jsonb) from public, anon;
grant execute on function public.letters_facets(jsonb) to authenticated;

-- 7. Identifiants de tous les résultats (plafond 2000) ------------------------------------------------------------------------
create or replace function public.letters_ids(p_filters jsonb default '{}'::jsonb)
returns bigint[] language sql stable security invoker set search_path = public, pg_temp as $$
  select coalesce(array(
    select l.id from public.letters l where l.id in (select m from public.letters_match(p_filters) m) order by l.position, l.id limit 2000
  ), '{}');
$$;
revoke execute on function public.letters_ids(jsonb) from public, anon;
grant execute on function public.letters_ids(jsonb) to authenticated;

-- 8. Rapport d'intégrité (administrateurs des lettres ; par clinique : leurs cliniques seulement) --------------------------------
create or replace function public.letters_integrity()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_my text[];
  v_all boolean;
  v_keys text[];
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  v_my := public.letters_my_clinics();
  v_all := v_my is null;
  v_keys := array(select public.letters_clinic_key(c) from unnest(coalesce(v_my, '{}')) c);
  return (
    with s as (
      select l.id, l.title, l.clinic, l.file, l.position, l.drugs, l.lines, l.coverage from public.letters l
      where v_all or public.letters_clinic_key(l.clinic) = any (v_keys)
    ), cats as (
      select 'no_drugs' as k, s.* from s where jsonb_array_length(s.drugs) = 0
      union all select 'no_clinic', s.* from s where s.clinic is null or btrim(s.clinic) = ''
      union all select 'no_line', s.* from s where cardinality(s.lines) = 0
      union all select 'coverage_autre', s.* from s where 'autre' = any (s.coverage)
      union all select 'dup_file', s.* from s where normalize(s.file, nfc) in (select normalize(t.file, nfc) from s t group by 1 having count(*) > 1)
      union all select 'dup_title', s.* from s where (public.letters_clinic_key(s.clinic), public.letters_fold(s.title)) in
        (select public.letters_clinic_key(t.clinic), public.letters_fold(t.title) from s t group by 1, 2 having count(*) > 1)
      union all select 'dup_position', s.* from s where s.position in (select t.position from s t group by 1 having count(*) > 1)
    ), ranked as (
      select cats.*, row_number() over (partition by cats.k order by cats.title, cats.id) as rn from cats
    ), agg as (
      select r.k, jsonb_build_object('n', count(*), 'items', coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'clinic', r.clinic, 'file', r.file)
        order by r.rn) filter (where r.rn <= 500), '[]'::jsonb)) as o
      from ranked r group by r.k
    )
    select jsonb_object_agg(k.k, coalesce(a.o, jsonb_build_object('n', 0, 'items', '[]'::jsonb)))
    from (values ('no_drugs'), ('no_clinic'), ('no_line'), ('coverage_autre'), ('dup_file'), ('dup_title'), ('dup_position')) k(k)
    left join agg a on a.k = k.k
  );
end;
$$;
revoke execute on function public.letters_integrity() from public, anon;
grant execute on function public.letters_integrity() to authenticated;

commit;

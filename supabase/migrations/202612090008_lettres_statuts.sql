-- Lettres d'assurance : statuts, dates de révision et alertes (étape 5b, 09.12.2026).
-- Colonnes letters.status (draft, active, archived ; défaut active), review_due, reviewed_at, reviewed_by ; status, review_due, reviewed_at et
-- reviewed_by dans letter_versions (anciennes versions : null = active, sans échéance) ; politique de lecture de letters : les médecins ne lisent
-- que les lettres actives, un administrateur global lit tout, un administrateur par clinique lit les actives et toutes celles de ses cliniques.
-- Les fonctions de lecture letters_match, letters_list, letters_facets et letters_ids sont security invoker : la politique les couvre.
-- Fonctions redéfinies à partir de la version en vigueur : letters_snapshot et letters_restore_apply (0007), letters_touch (0004), letters_match,
-- letters_list, letters_facets (0004), letters_batch_apply et letters_integrity (0006). Nouvelles : letters_today, letters_set_status,
-- letters_mark_reviewed, letters_review_overview, letters_review_info. Les migrations 0001 à 0007 ne sont pas modifiées. Transactionnelle et réexécutable.
begin;

-- 1. Colonnes -------------------------------------------------------------------------------------------------------------------------
alter table public.letters
  add column if not exists status text not null default 'active' check (status in ('draft', 'active', 'archived')),
  add column if not exists review_due date,
  add column if not exists reviewed_at timestamptz,
  add column if not exists reviewed_by uuid references auth.users (id) on delete set null;
alter table public.letter_versions
  add column if not exists status text,
  add column if not exists review_due date,
  add column if not exists reviewed_at timestamptz,
  add column if not exists reviewed_by uuid;   -- sans clé étrangère : les versions survivent aux comptes
create index if not exists letters_review_due_idx on public.letters (review_due) where status = 'active' and review_due is not null;

-- Date du jour à Zurich (les échéances sont des dates civiles suisses)
create or replace function public.letters_today() returns date
language sql stable set search_path = public, pg_temp as $$ select (now() at time zone 'Europe/Zurich')::date $$;
revoke execute on function public.letters_today() from public, anon;
grant execute on function public.letters_today() to authenticated;

-- 2. Politique de lecture de letters ----------------------------------------------------------------------------------------------------
-- (select ...) autour des fonctions : évaluées une fois par requête (avis auth_rls_initplan). letters_my_clinics() : null = administrateur global.
do $$
declare v_using constant text := $q$((select public.has_tool('lettres')) and (status = 'active'
    or (select public.letters_my_clinics() is null)
    or public.letters_clinic_key(clinic) = any (array(select public.letters_clinic_key(c) from unnest((select public.letters_my_clinics())) c))))$q$;
begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'letters' and policyname = 'letters: CHUV clinicians read') then
    execute 'alter policy "letters: CHUV clinicians read" on public.letters using ' || v_using;
  else
    execute 'create policy "letters: CHUV clinicians read" on public.letters for select to authenticated using ' || v_using;
  end if;
end $$;

-- 3. Fonctions de versionnement (version de 0007 + statut et révision) ---------------------------------------------------------------
create or replace function public.letters_touch() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  new.updated_at := old.updated_at;
  if (new.position, new.file, new.title, new.clinic, new.diagnosis, new.markers, new.lines, new.trial, new.keywords, new.note, new.drugs, new.html, new.docx,
      new.status, new.review_due, new.reviewed_at, new.reviewed_by)
     is distinct from
     (old.position, old.file, old.title, old.clinic, old.diagnosis, old.markers, old.lines, old.trial, old.keywords, old.note, old.drugs, old.html, old.docx,
      old.status, old.review_due, old.reviewed_at, old.reviewed_by) then
    new.updated_at := now();
  end if;
  return new;
end;
$$;
revoke execute on function public.letters_touch() from public, anon, authenticated;

create or replace function public.letters_snapshot()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.letters;
  v_n int;
  v_prev text;
  v_has_prev boolean;
  v_same boolean := false;
  v_action text;
begin
  if tg_op = 'UPDATE' and new is not distinct from old then return null; end if;
  if tg_op = 'DELETE' then r := old; v_action := 'delete';
  else r := new; v_action := lower(tg_op); end if;

  select coalesce(max(n), 0) + 1 into v_n from public.letter_versions where letter_id = r.id;
  select true, v.docx into v_has_prev, v_prev
  from public.letter_versions v where v.letter_id = r.id and not v.docx_same order by v.n desc limit 1;
  if coalesce(v_has_prev, false) and r.docx is not distinct from v_prev then v_same := true; end if;

  insert into public.letter_versions (letter_id, n, action, created_by, reason, position, file, title, clinic, diagnosis,
    markers, lines, trial, keywords, note, drugs, html, docx, docx_same, batch_id, docx_md5, status, review_due, reviewed_at, reviewed_by)
  values (r.id, v_n, v_action, auth.uid(), coalesce(nullif(current_setting('onconic.letter_reason', true), ''), 'modification'),
    r.position, r.file, r.title, r.clinic, r.diagnosis, r.markers, r.lines, r.trial, r.keywords, r.note, r.drugs, r.html,
    case when v_same then null else r.docx end, v_same, nullif(current_setting('onconic.letter_batch', true), '')::bigint, r.docx_md5,
    r.status, r.review_due, r.reviewed_at, r.reviewed_by);
  return null;
end;
$$;
revoke execute on function public.letters_snapshot() from public, anon, authenticated;

-- Une version antérieure à 5b (status null) se restaure en « active », sans échéance ni relecture
create or replace function public.letters_restore_apply(p_version_id bigint, p_reason text)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.letter_versions;
  v_docx text;
  v_md5 text;
  v_by uuid;
begin
  select * into v from public.letter_versions where id = p_version_id;
  if not found then raise exception 'version introuvable'; end if;
  select x.docx into v_docx from public.letter_versions x
  where x.letter_id = v.letter_id and x.n <= v.n and not x.docx_same order by x.n desc limit 1;
  v_md5 := coalesce(v.docx_md5, md5(coalesce(v.html, '')));
  v_by := (select u.id from auth.users u where u.id = v.reviewed_by);   -- compte supprimé depuis : null
  perform set_config('onconic.letter_reason', p_reason, true);
  perform set_config('onconic.letter_batch', '', true);
  perform set_config('onconic.word_md5', v_md5, true);
  if exists (select 1 from public.letters where id = v.letter_id) then
    update public.letters set position = v.position, file = v.file, title = v.title, clinic = v.clinic, diagnosis = v.diagnosis,
      markers = v.markers, lines = v.lines, trial = v.trial, keywords = v.keywords, note = v.note, drugs = v.drugs,
      html = v.html, docx = v_docx, docx_md5 = v_md5,
      status = coalesce(v.status, 'active'), review_due = v.review_due, reviewed_at = v.reviewed_at, reviewed_by = v_by
    where id = v.letter_id;
  else
    if exists (select 1 from public.letters where file = v.file) then
      raise exception 'une lettre de même nom de fichier existe déjà : restaurez plutôt une version de celle-ci';
    end if;
    insert into public.letters (id, position, file, title, clinic, diagnosis, markers, lines, trial, keywords, note, drugs, html, docx, docx_md5,
      status, review_due, reviewed_at, reviewed_by)
    overriding system value
    values (v.letter_id, v.position, v.file, v.title, v.clinic, v.diagnosis, v.markers, v.lines, v.trial, v.keywords, v.note,
      v.drugs, v.html, v_docx, v_md5, coalesce(v.status, 'active'), v.review_due, v.reviewed_at, v_by);
  end if;
  perform set_config('onconic.word_md5', '', true);
  update public.letters_meta set imported_at = now(), row_count = (select count(*) from public.letters) where id = 1;
  if not found then
    insert into public.letters_meta (id, source_file, imported_at, row_count)
    values (1, 'ajouts manuels', now(), (select count(*) from public.letters));
  end if;
  return v.letter_id;
end;
$$;
revoke execute on function public.letters_restore_apply(bigint, text) from public, anon, authenticated;

-- 4. Statut et relecture d'une ou de quelques lettres ---------------------------------------------------------------------------------
-- 1 à 200 lettres ; les lettres d'une clinique non gérée sont ignorées (motif droit). Une version par lettre, motif « statut : archivée ».
create or replace function public.letters_set_status(p_ids bigint[], p_status text, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  l public.letters;
  v_id bigint;
  v_applied int := 0;
  v_skipped jsonb := '[]'::jsonb;
  v_reason text;
begin
  if not public.letters_is_admin_any() then raise exception 'admin only' using errcode = '42501'; end if;
  if p_status is null or p_status not in ('draft', 'active', 'archived') then raise exception 'statut inconnu' using errcode = '22023'; end if;
  if p_ids is null or cardinality(p_ids) not between 1 and 200 then raise exception 'indiquez 1 à 200 lettres' using errcode = '22023'; end if;
  v_reason := 'statut : ' || case p_status when 'draft' then 'brouillon' when 'active' then 'active' else 'archivée' end
    || coalesce(' (' || nullif(left(btrim(p_reason), 150), '') || ')', '');
  perform set_config('onconic.letter_batch', '', true);
  for v_id in select distinct x from unnest(p_ids) x where x is not null order by x loop
    select * into l from public.letters where id = v_id for update;
    if not found then v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'introuvable'); continue; end if;
    if not public.letters_can_manage(l.clinic) then v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'droit'); continue; end if;
    if l.status = p_status then v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'identique'); continue; end if;
    perform set_config('onconic.letter_reason', v_reason, true);
    update public.letters set status = p_status where id = v_id;
    v_applied := v_applied + 1;
  end loop;
  if v_applied > 0 then update public.letters_meta set imported_at = now() where id = 1; end if;
  return jsonb_build_object('applied', v_applied, 'skipped', v_skipped);
end;
$$;
revoke execute on function public.letters_set_status(bigint[], text, text) from public, anon;
grant execute on function public.letters_set_status(bigint[], text, text) to authenticated;

-- Relecture : date et auteur, échéance dans p_months mois (1 à 120 ; null : sans échéance). p_base : updated_at lu à l'ouverture (40001 si périmé).
create or replace function public.letters_mark_reviewed(p_id bigint, p_months int, p_base timestamptz, p_note text default null)
returns timestamptz language plpgsql security definer set search_path = public, pg_temp as $$
declare
  l public.letters;
  v_new timestamptz;
begin
  if not public.letters_is_admin_any() then raise exception 'admin only' using errcode = '42501'; end if;
  select * into l from public.letters where id = p_id for update;
  if not found then raise exception 'lettre introuvable'; end if;
  perform public.letters_assert_manage(l.clinic);
  if p_months is not null and p_months not between 1 and 120 then raise exception 'durée invalide (1 à 120 mois, ou aucune échéance)' using errcode = '22023'; end if;
  if p_note is not null and char_length(btrim(p_note)) > 200 then raise exception 'note trop longue (200 caractères au plus)' using errcode = '22023'; end if;
  if p_base is null then raise exception 'base manquante' using errcode = '22023'; end if;
  if l.updated_at is distinct from p_base then raise exception 'conflit : la lettre a été modifiée' using errcode = '40001'; end if;
  perform set_config('onconic.letter_batch', '', true);
  perform set_config('onconic.letter_reason', 'relecture' || coalesce(' : ' || nullif(btrim(p_note), ''), ''), true);
  update public.letters set reviewed_at = now(), reviewed_by = auth.uid(),
    review_due = case when p_months is null then null else (public.letters_today() + make_interval(months => p_months))::date end
  where id = p_id returning updated_at into v_new;
  update public.letters_meta set imported_at = now() where id = 1;
  return v_new;
end;
$$;
revoke execute on function public.letters_mark_reviewed(bigint, int, timestamptz, text) from public, anon;
grant execute on function public.letters_mark_reviewed(bigint, int, timestamptz, text) to authenticated;

-- Dernière relecture d'une lettre (nom du relecteur, absent de la table)
create or replace function public.letters_review_info(p_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare l public.letters;
begin
  if not public.letters_is_admin_any() then raise exception 'admin only' using errcode = '42501'; end if;
  select * into l from public.letters where id = p_id;
  if not found then raise exception 'lettre introuvable'; end if;
  perform public.letters_assert_manage(l.clinic);
  return jsonb_build_object('status', l.status, 'review_due', l.review_due, 'reviewed_at', l.reviewed_at,
    'reviewed_by_name', case when l.reviewed_by is null then null else public.member_name(l.reviewed_by) end);
end;
$$;
revoke execute on function public.letters_review_info(bigint) from public, anon;
grant execute on function public.letters_review_info(bigint) to authenticated;

-- Vue d'ensemble des révisions : cliniques gérées de l'appelant seulement ; listes de 500 au plus
-- overdue : actives à l'échéance dépassée ; soon : actives dont l'échéance tombe entre aujourd'hui et dans p_within_days jours ; no_due : actives sans échéance
create or replace function public.letters_review_overview(p_within_days int default 60)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_my text[];
  v_all boolean;
  v_keys text[];
  v_days int := least(greatest(coalesce(p_within_days, 60), 1), 365);
  v_today date := public.letters_today();
begin
  if not public.letters_is_admin_any() then raise exception 'admin only' using errcode = '42501'; end if;
  v_my := public.letters_my_clinics();
  v_all := v_my is null;
  v_keys := array(select public.letters_clinic_key(c) from unnest(coalesce(v_my, '{}')) c);
  return (
    with s as (
      select l.id, l.title, l.clinic, l.status, l.review_due from public.letters l
      where v_all or public.letters_clinic_key(l.clinic) = any (v_keys)
    ), cats as (
      select 'overdue' as k, s.* from s where s.status = 'active' and s.review_due < v_today
      union all select 'soon', s.* from s where s.status = 'active' and s.review_due between v_today and v_today + v_days
      union all select 'no_due', s.* from s where s.status = 'active' and s.review_due is null
      union all select 'draft', s.* from s where s.status = 'draft'
      union all select 'archived', s.* from s where s.status = 'archived'
    ), ranked as (
      select cats.*, row_number() over (partition by cats.k order by cats.review_due nulls last, cats.title, cats.id) as rn from cats
    ), agg as (
      select r.k, jsonb_build_object('n', count(*), 'items', coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'clinic', r.clinic,
        'due', r.review_due) order by r.rn) filter (where r.rn <= 500), '[]'::jsonb)) as o
      from ranked r group by r.k
    )
    select jsonb_build_object('today', v_today, 'within_days', v_days) || jsonb_object_agg(k.k, coalesce(a.o, jsonb_build_object('n', 0, 'items', '[]'::jsonb)))
    from (values ('overdue'), ('soon'), ('no_due'), ('draft'), ('archived')) k(k)
    left join agg a on a.k = k.k
  );
end;
$$;
revoke execute on function public.letters_review_overview(int) from public, anon;
grant execute on function public.letters_review_overview(int) to authenticated;

-- 5. Filtres, liste et décomptes (security invoker : la politique de lecture s'applique) --------------------------------------------------
-- Version de 0004 + filtres status (liste parmi draft, active, archived) et review (lettres actives seulement : overdue, d30, d60 : échéance entre aujourd'hui et dans 30 ou 60 jours, none : sans échéance)
create or replace function public.letters_match(p_filters jsonb default '{}'::jsonb)
returns setof bigint language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare
  f jsonb := case when jsonb_typeof(p_filters) = 'object' then p_filters else '{}'::jsonb end;
  v_q text[]; v_clinics text[]; v_cov text[]; v_lines text[]; v_routes text[]; v_status text[];
  v_review text := nullif(f ->> 'review', '');
  v_today date := public.letters_today();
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
  if v_review is not null and v_review not in ('overdue', 'd30', 'd60', 'none') then raise exception 'filtre de révision inconnu' using errcode = '22023'; end if;
  v_q := array(select public.letters_like(w) from unnest(regexp_split_to_array(btrim(public.letters_fold(f ->> 'q')), '\s+')) w where w <> '');
  if cardinality(v_q) = 0 then v_q := null; end if;
  v_clinics := case when jsonb_typeof(f -> 'clinics') = 'array' then array(select public.letters_clinic_key(x) from jsonb_array_elements_text(f -> 'clinics') x) end;
  v_cov := case when jsonb_typeof(f -> 'coverage') = 'array' then array(select x from jsonb_array_elements_text(f -> 'coverage') x) end;
  v_lines := case when jsonb_typeof(f -> 'lines') = 'array' then array(select x from jsonb_array_elements_text(f -> 'lines') x) end;
  v_routes := case when jsonb_typeof(f -> 'routes') = 'array' then array(select x from jsonb_array_elements_text(f -> 'routes') x) end;
  v_status := case when jsonb_typeof(f -> 'status') = 'array' then array(select x from jsonb_array_elements_text(f -> 'status') x) end;
  if cardinality(v_clinics) = 0 then v_clinics := null; end if;
  if cardinality(v_cov) = 0 then v_cov := null; end if;
  if cardinality(v_lines) = 0 then v_lines := null; end if;
  if cardinality(v_routes) = 0 then v_routes := null; end if;
  if cardinality(v_status) = 0 then v_status := null; end if;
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
    and (v_status is null or l.status = any (v_status))
    and (v_review is null or l.status = 'active' and case v_review
           when 'overdue' then l.review_due < v_today
           when 'd30' then l.review_due between v_today and v_today + 30
           when 'd60' then l.review_due between v_today and v_today + 60
           else l.review_due is null end)
    and (not v_managed or v_all or public.letters_clinic_key(l.clinic) = any (v_mykeys));
end;
$$;
revoke execute on function public.letters_match(jsonb) from public, anon;
grant execute on function public.letters_match(jsonb) to authenticated;

-- Liste paginée : colonnes status, review_due et reviewed_at en plus (la signature de sortie change : suppression puis création) ; tri « review_due » (sans échéance en dernier)
do $$
begin
  if exists (select 1 from pg_proc where oid = 'public.letters_list(jsonb, text, integer, integer)'::regprocedure
             and pg_get_function_result(oid) not like '%review_due%') then
    drop function public.letters_list(jsonb, text, int, int);
  end if;
end $$;
create or replace function public.letters_list(p_filters jsonb default '{}'::jsonb, p_sort text default 'title', p_limit int default 50, p_offset int default 0)
returns table (id bigint, "position" int, file text, title text, clinic text, diagnosis text, markers text, lines text[], trial text,
  keywords text, note text, drugs jsonb, coverage text[], updated_at timestamptz, status text, review_due date, reviewed_at timestamptz, total bigint)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_key text := ltrim(coalesce(nullif(p_sort, ''), 'title'), '-');
  v_desc boolean := left(coalesce(p_sort, ''), 1) = '-';
  v_lim int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_off int := greatest(coalesce(p_offset, 0), 0);
begin
  if v_key not in ('title', 'clinic', 'updated_at', 'position', 'review_due') then
    raise exception 'tri inconnu : %', v_key;
  end if;
  return query
  select l.id, l.position, l.file, l.title, l.clinic, l.diagnosis, l.markers, l.lines, l.trial, l.keywords, l.note, l.drugs,
    l.coverage, l.updated_at, l.status, l.review_due, l.reviewed_at, count(*) over ()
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
    case when v_key = 'review_due' and not v_desc then l.review_due end asc nulls last,
    case when v_key = 'review_due' and v_desc then l.review_due end desc nulls last,
    l.position, l.id
  limit v_lim offset v_off;
end;
$$;
revoke execute on function public.letters_list(jsonb, text, int, int) from public, anon;
grant execute on function public.letters_list(jsonb, text, int, int) to authenticated;

-- Décomptes : version de 0004 + statuses (par statut) et review (par échéance), chacun calculé sans son propre filtre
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
    'statuses', coalesce((select jsonb_agg(jsonb_build_object('v', x.v, 'n', x.n) order by x.v) from (
        select l.status as v, count(*) as n from public.letters l
        where l.id in (select m from public.letters_match(fl.v - 'status') m) group by l.status) x), '[]'::jsonb),
    'review', (select jsonb_build_object('overdue', count(*) filter (where l.status = 'active' and l.review_due < t.d),
        'd30', count(*) filter (where l.status = 'active' and l.review_due between t.d and t.d + 30),
        'd60', count(*) filter (where l.status = 'active' and l.review_due between t.d and t.d + 60), 'none', count(*) filter (where l.status = 'active' and l.review_due is null))
      from public.letters l, (select public.letters_today() as d) t
      where l.id in (select m from public.letters_match(fl.v - 'review') m)),
    'companies', public.letters_drug_facet(fl.v - 'company' - 'company_exact', 'company', 50),
    'brands', public.letters_drug_facet(fl.v - 'brand' - 'brand_exact', 'brand', 50),
    'substances', public.letters_drug_facet(fl.v - 'substance' - 'substance_exact', 'substance', 50)
  ) from (select case when jsonb_typeof(p_filters) = 'object' then p_filters else '{}'::jsonb end as v) fl;
$$;
revoke execute on function public.letters_facets(jsonb) from public, anon;
grant execute on function public.letters_facets(jsonb) to authenticated;

-- 6. Lots : application par paquets (version de 0006 + champs status, review_due et reviewed) ---------------------------------------------
-- fields.status : draft, active ou archived ; fields.review_due : date AAAA-MM-JJ ou null ; fields.reviewed : true (reviewed_at = maintenant, reviewed_by = appelant)
create or replace function public.letters_batch_apply(p_batch bigint, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  b public.letter_batches;
  it jsonb; f jsonb; fk text; l public.letters;
  v_id bigint; v_base timestamptz;
  v_applied int := 0; v_skipped jsonb := '[]'::jsonb; v_keys text[] := '{}';
  n_html text; n_drugs jsonb; n_docx text; n_clinic text; n_lines text[]; n_trial text; n_keywords text; n_note text; n_diagnosis text; n_markers text;
  n_status text; n_due date; n_rev_at timestamptz; n_rev_by uuid;
  v_reason text;
  c_lines constant text[] := array['neoadj', 'adj', '1L', '2L', '3L'];   -- codes de LetterParse.LINES
  c_status constant text[] := array['draft', 'active', 'archived'];
  c_fields constant text[] := array['clinic', 'lines', 'trial', 'keywords', 'note', 'diagnosis', 'markers', 'status', 'review_due', 'reviewed'];
begin
  if not public.letters_is_admin_any() then raise exception 'admin only' using errcode = '42501'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 25 then
    raise exception 'paquet invalide : 1 à 25 lettres' using errcode = '22023';
  end if;
  if octet_length(p_items::text) > 8388608 then raise exception 'paquet trop volumineux (8 Mo au maximum)' using errcode = '22023'; end if;
  select * into b from public.letter_batches where id = p_batch for update;
  if not found then raise exception 'lot introuvable'; end if;
  if b.created_by is distinct from auth.uid() and not coalesce(public.is_app_admin('lettres'), false) then
    raise exception 'admin only : lot créé par une autre personne' using errcode = '42501';
  end if;
  if b.status <> 'open' then raise exception 'lot déjà clos' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) x where jsonb_typeof(x) is distinct from 'object') then
    raise exception 'élément de paquet invalide' using errcode = '22023';
  end if;
  if (select count(*) <> count(distinct x ->> 'id') from jsonb_array_elements(p_items) x) then
    raise exception 'lettre en double dans le paquet' using errcode = '22023';
  end if;
  v_reason := left('lot n° ' || b.id || ' : ' || b.label, 200);

  for it in select x from jsonb_array_elements(p_items) x loop
    if exists (select 1 from jsonb_object_keys(it) k where k not in ('id', 'base', 'html', 'drugs', 'docx', 'fields', 'delete')) then
      raise exception 'clé non autorisée dans un élément de paquet' using errcode = '22023';
    end if;
    v_id := (it ->> 'id')::bigint;
    v_base := (it ->> 'base')::timestamptz;
    if v_id is null or v_base is null then raise exception 'id et base obligatoires' using errcode = '22023'; end if;

    select * into l from public.letters where id = v_id for update;
    if not found then v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'introuvable'); continue; end if;
    if not public.letters_can_manage(l.clinic) then v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'droit'); continue; end if;
    if l.updated_at is distinct from v_base then v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'conflit'); continue; end if;
    if coalesce(it ->> 'delete', 'false') = 'true' then
      perform set_config('onconic.letter_reason', v_reason, true);
      perform set_config('onconic.letter_batch', b.id::text, true);
      v_keys := v_keys || public.letters_clinic_key(l.clinic);
      delete from public.letters where id = l.id;
      perform set_config('onconic.letter_batch', '', true);
      v_applied := v_applied + 1;
      continue;
    end if;

    n_html := l.html; n_drugs := l.drugs; n_docx := l.docx; n_clinic := l.clinic; n_lines := l.lines; n_trial := l.trial;
    n_keywords := l.keywords; n_note := l.note; n_diagnosis := l.diagnosis; n_markers := l.markers;
    n_status := l.status; n_due := l.review_due; n_rev_at := l.reviewed_at; n_rev_by := l.reviewed_by;
    if it ? 'html' then
      if jsonb_typeof(it -> 'html') <> 'string' or btrim(it ->> 'html') = '' then raise exception 'texte vide ou invalide' using errcode = '22023'; end if;
      if octet_length(it ->> 'html') > 2097152 then raise exception 'texte trop long (2 Mo au maximum)' using errcode = '22023'; end if;
      n_html := it ->> 'html';
    end if;
    if it ? 'drugs' then
      if jsonb_typeof(it -> 'drugs') <> 'array' then raise exception 'liste de médicaments invalide' using errcode = '22023'; end if;
      if octet_length((it -> 'drugs')::text) > 524288 then raise exception 'liste de médicaments trop longue' using errcode = '22023'; end if;
      n_drugs := it -> 'drugs';
    end if;
    if it ? 'docx' and jsonb_typeof(it -> 'docx') = 'string' then n_docx := it ->> 'docx'; end if;
    f := it -> 'fields';
    if jsonb_typeof(f) = 'null' then f := null; end if;
    if f is not null and jsonb_typeof(f) <> 'object' then raise exception 'champs invalides' using errcode = '22023'; end if;
    for fk in select jsonb_object_keys(f) loop
      if fk <> all (c_fields) then raise exception 'champ non autorisé : %', fk using errcode = '22023'; end if;
      if fk = 'clinic' then
        select s.clinic into n_clinic from public.absence_clinic_settings s
        where s.clinic not in ('Plateforme', 'Administration') and public.letters_clinic_key(s.clinic) = public.letters_clinic_key(f ->> 'clinic') limit 1;
        if n_clinic is null then raise exception 'clinique de destination inconnue' using errcode = '22023'; end if;
        if public.letters_clinic_key(n_clinic) <> public.letters_clinic_key(l.clinic) then
          if not public.letters_can_manage(n_clinic) then raise exception 'admin only : clinique de destination non gérée' using errcode = '42501'; end if;
          v_keys := v_keys || public.letters_clinic_key(n_clinic);
        end if;
      elsif fk = 'lines' then
        if jsonb_typeof(f -> 'lines') <> 'array' or exists (select 1 from jsonb_array_elements(f -> 'lines') x where jsonb_typeof(x) <> 'string' or (x #>> '{}') <> all (c_lines)) then
          raise exception 'ligne thérapeutique inconnue' using errcode = '22023';
        end if;
        n_lines := array(select c from unnest(c_lines) c where c in (select x #>> '{}' from jsonb_array_elements(f -> 'lines') x));
      elsif fk = 'status' then
        if jsonb_typeof(f -> 'status') <> 'string' or (f ->> 'status') <> all (c_status) then raise exception 'statut inconnu' using errcode = '22023'; end if;
        n_status := f ->> 'status';
      elsif fk = 'review_due' then
        if jsonb_typeof(f -> 'review_due') = 'null' then n_due := null;
        elsif jsonb_typeof(f -> 'review_due') = 'string' and (f ->> 'review_due') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
          begin n_due := (f ->> 'review_due')::date;
          exception when others then raise exception 'date de révision invalide' using errcode = '22023'; end;
          if n_due not between date '2000-01-01' and date '2100-12-31' then raise exception 'date de révision invalide' using errcode = '22023'; end if;
        else raise exception 'date de révision invalide' using errcode = '22023';
        end if;
      elsif fk = 'reviewed' then
        if f -> 'reviewed' is distinct from 'true'::jsonb then raise exception 'relecture : true attendu' using errcode = '22023'; end if;
        n_rev_at := now(); n_rev_by := auth.uid();
      else
        if jsonb_typeof(f -> fk) not in ('string', 'null') or char_length(coalesce(f ->> fk, '')) > 4000 then raise exception 'valeur invalide pour %', fk using errcode = '22023'; end if;
        if fk = 'trial' then n_trial := nullif(btrim(f ->> fk), '');
        elsif fk = 'keywords' then n_keywords := nullif(btrim(f ->> fk), '');
        elsif fk = 'note' then n_note := nullif(btrim(f ->> fk), '');
        elsif fk = 'diagnosis' then n_diagnosis := nullif(btrim(f ->> fk), '');
        else n_markers := nullif(btrim(f ->> fk), '');
        end if;
      end if;
    end loop;

    if (n_html, n_drugs, n_docx, n_clinic, n_lines, n_trial, n_keywords, n_note, n_diagnosis, n_markers, n_status, n_due, n_rev_at, n_rev_by)
       is not distinct from (l.html, l.drugs, l.docx, l.clinic, l.lines, l.trial, l.keywords, l.note, l.diagnosis, l.markers, l.status, l.review_due, l.reviewed_at, l.reviewed_by) then
      v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'identique');
      continue;
    end if;
    v_keys := v_keys || public.letters_clinic_key(l.clinic);
    perform set_config('onconic.letter_reason', v_reason, true);
    perform set_config('onconic.letter_batch', b.id::text, true);
    update public.letters set html = n_html, drugs = n_drugs, docx = n_docx, clinic = n_clinic, lines = n_lines, trial = n_trial,
      keywords = n_keywords, note = n_note, diagnosis = n_diagnosis, markers = n_markers,
      status = n_status, review_due = n_due, reviewed_at = n_rev_at, reviewed_by = n_rev_by where id = l.id;
    perform set_config('onconic.letter_batch', '', true);
    v_applied := v_applied + 1;
  end loop;

  update public.letter_batches set letters_done = letters_done + v_applied, letters_skipped = letters_skipped + jsonb_array_length(v_skipped),
    clinics = coalesce(array(select distinct k from unnest(clinics || v_keys) k order by 1), '{}') where id = b.id;
  if v_applied > 0 then
    update public.letters_meta set imported_at = now(), row_count = (select count(*) from public.letters) where id = 1;
  end if;
  return jsonb_build_object('applied', v_applied, 'skipped', v_skipped);
end;
$$;
revoke execute on function public.letters_batch_apply(bigint, jsonb) from public, anon;
grant execute on function public.letters_batch_apply(bigint, jsonb) to authenticated;

-- 7. Rapport d'intégrité : 10e catégorie review_overdue (version de 0006) ---------------------------------------------------------------------
-- review_overdue : lettres actives dont l'échéance de révision est dépassée ; chaque élément porte en plus « due » (AAAA-MM-JJ)
create or replace function public.letters_integrity()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_my text[];
  v_all boolean;
  v_keys text[];
  v_res jsonb;
  v_today date := public.letters_today();
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  v_my := public.letters_my_clinics();
  v_all := v_my is null;
  v_keys := array(select public.letters_clinic_key(c) from unnest(coalesce(v_my, '{}')) c);
  v_res := (
    with s as (
      select l.id, l.title, l.clinic, l.file, l.position, l.drugs, l.lines, l.coverage, l.docx_current, l.status, l.review_due from public.letters l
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
      union all select 'word_stale', s.* from s where not s.docx_current
      union all select 'review_overdue', s.* from s where s.status = 'active' and s.review_due < v_today
    ), ranked as (
      select cats.*, row_number() over (partition by cats.k order by cats.title, cats.id) as rn from cats
    ), agg as (
      select r.k, jsonb_build_object('n', count(*), 'items', coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'clinic', r.clinic, 'file', r.file)
        || case when r.k = 'review_overdue' then jsonb_build_object('due', r.review_due) else '{}'::jsonb end
        order by r.rn) filter (where r.rn <= 500), '[]'::jsonb)) as o
      from ranked r group by r.k
    )
    select jsonb_object_agg(k.k, coalesce(a.o, jsonb_build_object('n', 0, 'items', '[]'::jsonb)))
    from (values ('no_drugs'), ('no_clinic'), ('no_line'), ('coverage_autre'), ('dup_file'), ('dup_title'), ('dup_position'), ('word_stale'), ('review_overdue')) k(k)
    left join agg a on a.k = k.k
  );
  -- Lot interrompu : id = numéro du lot, title = description, clinic = cliniques touchées, file = date de création
  return v_res || jsonb_build_object('batch_open', (
    select jsonb_build_object('n', count(*), 'items', coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.label,
      'clinic', array_to_string(x.clinics, ', '), 'file', x.created_at) order by x.id) filter (where x.rn <= 500), '[]'::jsonb))
    from (select b.*, row_number() over (order by b.id) as rn from public.letter_batches b
          where b.status = 'open' and b.created_at < now() - interval '1 hour' and public.letters_batch_visible(b.clinics, b.created_by)) x));
end;
$$;
revoke execute on function public.letters_integrity() from public, anon;
grant execute on function public.letters_integrity() to authenticated;

commit;

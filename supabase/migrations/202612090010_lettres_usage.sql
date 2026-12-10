-- Lettres d'assurance : favoris, récentes et signalements (étape 6b, 10.12.2026).
-- Tables letter_favorites (lecture et écriture directes, par utilisateur), letter_recents (lecture directe, écriture par letters_touch(bigint)) et
-- letter_reports (écriture par RPC seulement). Fonctions : letters_touch(bigint) (surcharge du déclencheur letters_touch() de 0008, signature différente),
-- letters_report, letters_report_list, letters_report_handle, letters_report_mine, letters_reports_count.
-- Aucune écriture dans letters ni letter_versions. Les migrations 0001 à 0008 ne sont pas modifiées. Transactionnelle et réexécutable.
-- Un réimport complet (letters_replace) supprime puis recrée les lettres : favoris, récentes et signalements sont effacés en cascade (accepté).
begin;

-- 1. Favoris ---------------------------------------------------------------------------------------------------------------------------
create table if not exists public.letter_favorites (
  user_id uuid not null references auth.users (id) on delete cascade,
  letter_id bigint not null references public.letters (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, letter_id)
);
create index if not exists letter_favorites_letter_idx on public.letter_favorites (letter_id);
alter table public.letter_favorites enable row level security;
revoke all on table public.letter_favorites from anon, authenticated, public;
grant select, insert, delete on table public.letter_favorites to authenticated;

-- 2. Récentes --------------------------------------------------------------------------------------------------------------------------
create table if not exists public.letter_recents (
  user_id uuid not null references auth.users (id) on delete cascade,
  letter_id bigint not null references public.letters (id) on delete cascade,
  last_at timestamptz not null default now(),
  primary key (user_id, letter_id)
);
create index if not exists letter_recents_user_last_idx on public.letter_recents (user_id, last_at desc);
create index if not exists letter_recents_letter_idx on public.letter_recents (letter_id);
alter table public.letter_recents enable row level security;
revoke all on table public.letter_recents from anon, authenticated, public;
grant select on table public.letter_recents to authenticated;

-- 3. Signalements ----------------------------------------------------------------------------------------------------------------------
create table if not exists public.letter_reports (
  id bigint generated always as identity primary key,
  letter_id bigint not null references public.letters (id) on delete cascade,
  reporter uuid not null references auth.users (id) on delete cascade,
  reason text not null check (char_length(reason) between 3 and 500),
  created_at timestamptz not null default now(),
  handled_at timestamptz,
  handled_by uuid references auth.users (id) on delete set null,
  handled_note text check (handled_note is null or char_length(handled_note) <= 500)
);
create index if not exists letter_reports_open_idx on public.letter_reports (letter_id) where handled_at is null;
create index if not exists letter_reports_reporter_idx on public.letter_reports (reporter);
create index if not exists letter_reports_handled_by_idx on public.letter_reports (handled_by);
alter table public.letter_reports enable row level security;
revoke all on table public.letter_reports from anon, authenticated, public;
grant select on table public.letter_reports to authenticated;

-- 4. Politiques (supprimées puis recréées si elles existent) ----------------------------------------------------------------------------
do $$
declare
  p record;
begin
  for p in select * from (values
    ('letter_favorites', 'letter_favorites: own select', 'select', 'user_id = (select auth.uid())', null),
    ('letter_favorites', 'letter_favorites: own insert', 'insert', null,
      'user_id = (select auth.uid()) and (select public.has_tool(''lettres'')) and exists (select 1 from public.letters l where l.id = letter_id)'),
    ('letter_favorites', 'letter_favorites: own delete', 'delete', 'user_id = (select auth.uid())', null),
    ('letter_recents', 'letter_recents: own select', 'select', 'user_id = (select auth.uid())', null),
    ('letter_reports', 'letter_reports: reporter or manager select', 'select',
      'reporter = (select auth.uid()) or public.letters_can_manage((select l.clinic from public.letters l where l.id = letter_id))', null)
  ) v(tbl, pol, cmd, using_sql, check_sql) loop
    if exists (select 1 from pg_policies where schemaname = 'public' and tablename = p.tbl and policyname = p.pol) then
      execute format('drop policy %I on public.%I', p.pol, p.tbl);
    end if;
    execute format('create policy %I on public.%I for %s to authenticated%s%s', p.pol, p.tbl, p.cmd,
      case when p.using_sql is null then '' else ' using (' || p.using_sql || ')' end,
      case when p.check_sql is null then '' else ' with check (' || p.check_sql || ')' end);
  end loop;
end $$;

-- 5. Récentes : letters_touch(bigint) --------------------------------------------------------------------------------------------------
-- Lettre inexistante ou non visible (même règle que la politique de lecture de letters) : retour silencieux. Garde les 8 plus récentes.
create or replace function public.letters_touch(p_letter_id bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not coalesce(public.has_tool('lettres'), false) then raise exception 'accès refusé' using errcode = '42501'; end if;
  if not exists (select 1 from public.letters l where l.id = p_letter_id and (l.status = 'active' or public.letters_can_manage(l.clinic))) then return; end if;
  insert into public.letter_recents (user_id, letter_id, last_at) values (v_uid, p_letter_id, now())
  on conflict (user_id, letter_id) do update set last_at = now();
  delete from public.letter_recents r where r.user_id = v_uid and r.letter_id not in
    (select x.letter_id from public.letter_recents x where x.user_id = v_uid order by x.last_at desc, x.letter_id limit 8);
end;
$$;
revoke execute on function public.letters_touch(bigint) from public, anon;
grant execute on function public.letters_touch(bigint) to authenticated;

-- 6. Signalements : RPC -----------------------------------------------------------------------------------------------------------------
create or replace function public.letters_report(p_letter_id bigint, p_reason text) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := regexp_replace(btrim(coalesce(p_reason, '')), '\s+', ' ', 'g');
  v_id bigint;
begin
  if v_uid is null or not coalesce(public.has_tool('lettres'), false) then raise exception 'accès refusé' using errcode = '42501'; end if;
  if not exists (select 1 from public.letters l where l.id = p_letter_id and l.status = 'active') then
    raise exception 'lettre introuvable ou non active' using errcode = '22023';
  end if;
  if char_length(v_reason) not between 3 and 500 then raise exception 'motif de 3 à 500 caractères requis' using errcode = '22023'; end if;
  if (select count(*) from public.letter_reports r where r.reporter = v_uid and r.letter_id = p_letter_id and r.handled_at is null) >= 5 then
    raise exception 'limite atteinte : 5 signalements ouverts au plus sur une même lettre' using errcode = '54000';
  end if;
  if (select count(*) from public.letter_reports r where r.reporter = v_uid and r.created_at > now() - interval '24 hours') >= 30 then
    raise exception 'limite atteinte : 30 signalements au plus par 24 heures' using errcode = '54000';
  end if;
  insert into public.letter_reports (letter_id, reporter, reason) values (p_letter_id, v_uid, v_reason) returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.letters_report(bigint, text) from public, anon;
grant execute on function public.letters_report(bigint, text) to authenticated;

-- Liste pour les administrateurs : cliniques gérées (toutes pour l'administrateur global) ; ouverts du plus ancien au plus récent, traités ensuite
create or replace function public.letters_report_list(p_only_open boolean default true, p_limit int default 200) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.letters_is_admin_any() then raise exception 'admin only' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'letter_id', x.letter_id, 'title', x.title, 'clinic', x.clinic, 'reason', x.reason,
      'created_at', x.created_at, 'reporter_name', public.member_name(x.reporter), 'handled_at', x.handled_at,
      'handled_by_name', case when x.handled_by is null then null else public.member_name(x.handled_by) end, 'handled_note', x.handled_note)
      order by x.handled_at is not null, x.created_at, x.id)
    from (
      select r.*, l.title, l.clinic from public.letter_reports r join public.letters l on l.id = r.letter_id
      where (not coalesce(p_only_open, true) or r.handled_at is null) and public.letters_can_manage(l.clinic)
      order by r.handled_at is not null, r.created_at, r.id
      limit least(greatest(coalesce(p_limit, 200), 1), 500)
    ) x
  ), '[]'::jsonb);
end;
$$;
revoke execute on function public.letters_report_list(boolean, int) from public, anon;
grant execute on function public.letters_report_list(boolean, int) to authenticated;

create or replace function public.letters_report_handle(p_id bigint, p_note text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_clinic text;
  v_done timestamptz;
  v_note text := nullif(regexp_replace(btrim(coalesce(p_note, '')), '\s+', ' ', 'g'), '');
begin
  select l.clinic, r.handled_at into v_clinic, v_done from public.letter_reports r join public.letters l on l.id = r.letter_id where r.id = p_id for update of r;
  if not found then raise exception 'signalement introuvable' using errcode = '22023'; end if;
  perform public.letters_assert_manage(v_clinic);
  if char_length(coalesce(v_note, '')) > 500 then raise exception 'note trop longue (500 caractères au plus)' using errcode = '22023'; end if;
  if v_done is not null then return; end if;
  update public.letter_reports set handled_at = now(), handled_by = auth.uid(), handled_note = v_note where id = p_id;
end;
$$;
revoke execute on function public.letters_report_handle(bigint, text) from public, anon;
grant execute on function public.letters_report_handle(bigint, text) to authenticated;

-- État de ses propres signalements (une lettre ou toutes, 50 au plus)
create or replace function public.letters_report_mine(p_letter_id bigint default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not coalesce(public.has_tool('lettres'), false) then raise exception 'accès refusé' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'letter_id', x.letter_id, 'title', x.title, 'reason', x.reason, 'created_at', x.created_at,
      'handled_at', x.handled_at, 'handled_note', x.handled_note) order by x.created_at desc, x.id desc)
    from (
      select r.*, l.title from public.letter_reports r join public.letters l on l.id = r.letter_id
      where r.reporter = auth.uid() and (p_letter_id is null or r.letter_id = p_letter_id)
      order by r.created_at desc, r.id desc limit 50
    ) x
  ), '[]'::jsonb);
end;
$$;
revoke execute on function public.letters_report_mine(bigint) from public, anon;
grant execute on function public.letters_report_mine(bigint) to authenticated;

-- Nombre de signalements ouverts dans les cliniques gérées ; 0 pour un non-administrateur (jamais d'exception : tuile de The Hive)
create or replace function public.letters_reports_count() returns int
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.letters_is_admin_any() then return 0; end if;
  return (select count(*)::int from public.letter_reports r join public.letters l on l.id = r.letter_id
    where r.handled_at is null and public.letters_can_manage(l.clinic));
end;
$$;
revoke execute on function public.letters_reports_count() from public, anon;
grant execute on function public.letters_reports_count() to authenticated;

-- 7. Contrôle final ---------------------------------------------------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array['letters_touch(bigint)', 'letters_report(bigint,text)', 'letters_report_list(boolean,integer)', 'letters_report_handle(bigint,text)',
    'letters_report_mine(bigint)', 'letters_reports_count()'] loop
    if to_regprocedure('public.' || f) is null then raise exception 'fonction absente : %', f; end if;
    if has_function_privilege('anon', to_regprocedure('public.' || f), 'execute') then raise exception 'anon peut exécuter %', f; end if;
  end loop;
end $$;

commit;

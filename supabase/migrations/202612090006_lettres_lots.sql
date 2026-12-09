-- Lettres d'assurance : lots numérotés et annulation d'un lot (étape 4, 09.12.2026).
-- Table letter_batches, numéro de lot dans les versions (letters_snapshot redéfini, même signature), RPC d'application par paquets
-- avec contrôle de concurrence par lettre (base = updated_at), liste, aperçu et annulation d'un lot, 9e catégorie batch_open de
-- letters_integrity(). letters_restore est refactorée : le corps commun passe dans letters_restore_apply (sans contrôle de droit,
-- non appelable directement). Les migrations 0001 à 0005 ne sont pas modifiées. letters_log_change et letters_changes restent en base.
-- Transactionnelle et réexécutable.
begin;

-- 1. Table des lots ----------------------------------------------------------------------------------------------------------
create table if not exists public.letter_batches (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  kind text not null,                                   -- brand_company, drug_code, text_replace, fields, delete (contrôlé par letters_batch_begin)
  label text not null check (char_length(label) between 1 and 200),
  params jsonb not null default '{}' check (octet_length(params::text) <= 8192),
  clinics text[] not null default '{}',                 -- clés letters_clinic_key des cliniques touchées
  letters_total int not null default 0,
  letters_done int not null default 0,
  letters_skipped int not null default 0,
  status text not null default 'open' check (status in ('open', 'closed', 'undone', 'partly_undone')),
  closed_at timestamptz,
  undone_at timestamptz,
  undone_by uuid references auth.users (id) on delete set null,
  undo_summary jsonb
);
alter table public.letter_batches enable row level security;
revoke all on public.letter_batches from anon, authenticated;
grant select on public.letter_batches to authenticated;

-- Lot visible : administrateur global ; sinon administrateur par clinique qui l'a créé ou dont une clinique est touchée
create or replace function public.letters_batch_visible(p_clinics text[], p_created_by uuid) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m text[];
begin
  if auth.uid() is null then return false; end if;
  if coalesce(public.is_app_admin('lettres'), false) then return true; end if;
  if not public.letters_is_admin_any() then return false; end if;
  if p_created_by = auth.uid() then return true; end if;
  m := public.letters_my_clinics();
  return exists (select 1 from unnest(coalesce(p_clinics, '{}')) c, unnest(coalesce(m, '{}')) k where c = public.letters_clinic_key(k));
end;
$$;
revoke execute on function public.letters_batch_visible(text[], uuid) from public, anon;
grant execute on function public.letters_batch_visible(text[], uuid) to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'letter_batches' and policyname = 'letter_batches: read') then
    create policy "letter_batches: read" on public.letter_batches for select to authenticated
      using ((select public.letters_batch_visible(clinics, created_by)));
  end if;
end $$;

-- 2. Numéro de lot dans les versions ---------------------------------------------------------------------------------------------
alter table public.letter_versions add column if not exists batch_id bigint;   -- sans clé étrangère : survit à la suppression
create index if not exists letter_versions_batch_idx on public.letter_versions (batch_id) where batch_id is not null;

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
    markers, lines, trial, keywords, note, drugs, html, docx, docx_same, batch_id)
  values (r.id, v_n, v_action, auth.uid(), coalesce(nullif(current_setting('onconic.letter_reason', true), ''), 'modification'),
    r.position, r.file, r.title, r.clinic, r.diagnosis, r.markers, r.lines, r.trial, r.keywords, r.note, r.drugs, r.html,
    case when v_same then null else r.docx end, v_same, nullif(current_setting('onconic.letter_batch', true), '')::bigint);
  return null;
end;
$$;
revoke execute on function public.letters_snapshot() from public, anon, authenticated;

-- 3. Restauration : corps commun sans contrôle de droit (utilisé par letters_restore et l'annulation d'un lot) -------------------
create or replace function public.letters_restore_apply(p_version_id bigint, p_reason text)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.letter_versions;
  v_docx text;
begin
  select * into v from public.letter_versions where id = p_version_id;
  if not found then raise exception 'version introuvable'; end if;
  select x.docx into v_docx from public.letter_versions x
  where x.letter_id = v.letter_id and x.n <= v.n and not x.docx_same order by x.n desc limit 1;
  perform set_config('onconic.letter_reason', p_reason, true);
  perform set_config('onconic.letter_batch', '', true);
  if exists (select 1 from public.letters where id = v.letter_id) then
    update public.letters set position = v.position, file = v.file, title = v.title, clinic = v.clinic, diagnosis = v.diagnosis,
      markers = v.markers, lines = v.lines, trial = v.trial, keywords = v.keywords, note = v.note, drugs = v.drugs,
      html = v.html, docx = v_docx
    where id = v.letter_id;
  else
    if exists (select 1 from public.letters where file = v.file) then
      raise exception 'une lettre de même nom de fichier existe déjà : restaurez plutôt une version de celle-ci';
    end if;
    insert into public.letters (id, position, file, title, clinic, diagnosis, markers, lines, trial, keywords, note, drugs, html, docx)
    overriding system value
    values (v.letter_id, v.position, v.file, v.title, v.clinic, v.diagnosis, v.markers, v.lines, v.trial, v.keywords, v.note,
      v.drugs, v.html, v_docx);
  end if;
  update public.letters_meta set imported_at = now(), row_count = (select count(*) from public.letters) where id = 1;
  if not found then
    insert into public.letters_meta (id, source_file, imported_at, row_count)
    values (1, 'ajouts manuels', now(), (select count(*) from public.letters));
  end if;
  return v.letter_id;
end;
$$;
revoke execute on function public.letters_restore_apply(bigint, text) from public, anon, authenticated;

create or replace function public.letters_restore(p_version_id bigint)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.letter_versions;
  v_cur text;
  v_found boolean;
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select * into v from public.letter_versions where id = p_version_id;
  if not found then raise exception 'version introuvable'; end if;
  perform public.letters_assert_manage(v.clinic);
  select clinic, true into v_cur, v_found from public.letters where id = v.letter_id;
  if coalesce(v_found, false) then perform public.letters_assert_manage(v_cur); end if;
  return public.letters_restore_apply(p_version_id, 'restauration de la version ' || v.n);
end;
$$;
revoke execute on function public.letters_restore(bigint) from public, anon;
grant execute on function public.letters_restore(bigint) to authenticated;

-- 4. Historique d'une lettre : colonne batch_id en plus (la signature de sortie change : suppression puis création) ----------------
do $$
begin
  if exists (select 1 from pg_proc where oid = 'public.letters_history(bigint)'::regprocedure
             and pg_get_function_result(oid) not like '%batch_id%') then
    drop function public.letters_history(bigint);
  end if;
end $$;
create or replace function public.letters_history(p_letter bigint)
returns table (version_id bigint, n int, action text, created_at timestamptz, author text, reason text, title text, batch_id bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_cur text; v_found boolean;
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select clinic, true into v_cur, v_found from public.letters where id = p_letter;
  if not coalesce(v_found, false) then
    select x.clinic into v_cur from public.letter_versions x where x.letter_id = p_letter order by x.n desc limit 1;
  end if;
  perform public.letters_assert_manage(v_cur);
  return query
    select v.id, v.n, v.action, v.created_at, case when v.created_by is null then null else public.member_name(v.created_by) end, v.reason, v.title, v.batch_id
    from public.letter_versions v where v.letter_id = p_letter order by v.n desc;
end;
$$;
revoke execute on function public.letters_history(bigint) from public, anon;
grant execute on function public.letters_history(bigint) to authenticated;

-- 5. Ouverture, application par paquets, clôture ---------------------------------------------------------------------------------
create or replace function public.letters_batch_begin(p_kind text, p_label text, p_params jsonb, p_total int)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id bigint; v_params jsonb := coalesce(p_params, '{}'::jsonb);
begin
  if not public.letters_is_admin_any() then raise exception 'admin only' using errcode = '42501'; end if;
  if p_kind is null or p_kind not in ('brand_company', 'drug_code', 'text_replace', 'fields', 'delete') then
    raise exception 'type de lot inconnu' using errcode = '22023';
  end if;
  if p_label is null or btrim(p_label) = '' or char_length(p_label) > 200 then raise exception 'description du lot invalide (1 à 200 caractères)' using errcode = '22023'; end if;
  if jsonb_typeof(v_params) is distinct from 'object' or octet_length(v_params::text) > 8192 then raise exception 'paramètres du lot invalides (objet de 8 Ko au plus)' using errcode = '22023'; end if;
  if p_total is null or p_total < 1 or p_total > 500 then raise exception 'un lot porte sur 1 à 500 lettres' using errcode = '22023'; end if;
  insert into public.letter_batches (kind, label, params, letters_total) values (p_kind, btrim(p_label), v_params, p_total) returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.letters_batch_begin(text, text, jsonb, int) from public, anon;
grant execute on function public.letters_batch_begin(text, text, jsonb, int) to authenticated;

-- Paquet de 1 à 25 lettres, une transaction. Élément : { id, base, html?, drugs?, docx?, fields?, delete? }
-- Retourne { applied, skipped: [{ id, reason }] } ; motifs : conflit, introuvable, droit, identique
create or replace function public.letters_batch_apply(p_batch bigint, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  b public.letter_batches;
  it jsonb; f jsonb; fk text; l public.letters;
  v_id bigint; v_base timestamptz;
  v_applied int := 0; v_skipped jsonb := '[]'::jsonb; v_keys text[] := '{}';
  n_html text; n_drugs jsonb; n_docx text; n_clinic text; n_lines text[]; n_trial text; n_keywords text; n_note text; n_diagnosis text; n_markers text;
  v_reason text;
  c_lines constant text[] := array['neoadj', 'adj', '1L', '2L', '3L'];   -- codes de LetterParse.LINES
  c_fields constant text[] := array['clinic', 'lines', 'trial', 'keywords', 'note', 'diagnosis', 'markers'];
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

    if (n_html, n_drugs, n_docx, n_clinic, n_lines, n_trial, n_keywords, n_note, n_diagnosis, n_markers)
       is not distinct from (l.html, l.drugs, l.docx, l.clinic, l.lines, l.trial, l.keywords, l.note, l.diagnosis, l.markers) then
      v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'identique');
      continue;
    end if;
    v_keys := v_keys || public.letters_clinic_key(l.clinic);
    perform set_config('onconic.letter_reason', v_reason, true);
    perform set_config('onconic.letter_batch', b.id::text, true);
    update public.letters set html = n_html, drugs = n_drugs, docx = n_docx, clinic = n_clinic, lines = n_lines, trial = n_trial,
      keywords = n_keywords, note = n_note, diagnosis = n_diagnosis, markers = n_markers where id = l.id;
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

-- Clôture : le créateur du lot ou l'administrateur global ; sans effet sur un lot déjà clos ou annulé
create or replace function public.letters_batch_close(p_batch bigint)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare b public.letter_batches;
begin
  if not public.letters_is_admin_any() then raise exception 'admin only' using errcode = '42501'; end if;
  select * into b from public.letter_batches where id = p_batch for update;
  if not found or not public.letters_batch_visible(b.clinics, b.created_by) then raise exception 'lot introuvable'; end if;
  if b.created_by is distinct from auth.uid() and not coalesce(public.is_app_admin('lettres'), false) then
    raise exception 'admin only : lot créé par une autre personne' using errcode = '42501';
  end if;
  if b.status = 'open' then update public.letter_batches set status = 'closed', closed_at = now() where id = b.id; end if;
end;
$$;
revoke execute on function public.letters_batch_close(bigint) from public, anon;
grant execute on function public.letters_batch_close(bigint) to authenticated;

-- 6. Liste, aperçu et annulation -------------------------------------------------------------------------------------------------
create or replace function public.letters_batch_list(p_limit int default 50, p_offset int default 0)
returns table (id bigint, created_at timestamptz, author text, kind text, label text, params jsonb, clinics text[], letters_total int,
  letters_done int, letters_skipped int, status text, closed_at timestamptz, undone_at timestamptz, undone_by_name text, undo_summary jsonb, total bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  if not public.letters_is_admin_any() then raise exception 'admin only' using errcode = '42501'; end if;
  return query
    select b.id, b.created_at, case when b.created_by is null then null else public.member_name(b.created_by) end, b.kind, b.label, b.params,
      b.clinics, b.letters_total, b.letters_done, b.letters_skipped, b.status, b.closed_at, b.undone_at,
      case when b.undone_by is null then null else public.member_name(b.undone_by) end, b.undo_summary, count(*) over ()
    from public.letter_batches b
    where public.letters_batch_visible(b.clinics, b.created_by)
    order by b.created_at desc, b.id desc
    limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0);
end;
$$;
revoke execute on function public.letters_batch_list(int, int) from public, anon;
grant execute on function public.letters_batch_list(int, int) to authenticated;

-- État de chaque lettre d'un lot (interne), indépendant des droits : restorable (aucune version plus récente que celles du lot),
-- already (déjà annulée), modified_since ; allowed = l'appelant gère la clinique actuelle et celle d'avant le lot
create or replace function public.letters_batch_classify(p_batch bigint)
returns table (letter_id bigint, title text, clinic text, state text, prev_id bigint, allowed boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select x.letter_id, x.title, x.clinic,
    case when x.contiguous and x.prev_id is not null then 'restorable' when x.was_undone then 'already' else 'modified_since' end,
    x.prev_id,
    public.letters_can_manage(x.clinic) and (x.prev_id is null or public.letters_can_manage(x.prev_clinic))
  from (
    select b.letter_id, lv.title, lv.clinic, pv.id as prev_id, pv.clinic as prev_clinic,
      not exists (select 1 from public.letter_versions u where u.letter_id = b.letter_id and u.n > b.n_min and u.batch_id is distinct from p_batch) as contiguous,
      exists (select 1 from public.letter_versions u where u.letter_id = b.letter_id and u.n > b.n_min and u.reason = 'annulation du lot n° ' || p_batch) as was_undone
    from (select v.letter_id, min(v.n) as n_min from public.letter_versions v where v.batch_id = p_batch group by v.letter_id) b
    cross join lateral (select t.title, t.clinic from public.letter_versions t where t.letter_id = b.letter_id order by t.n desc limit 1) lv
    left join lateral (select p.id, p.clinic from public.letter_versions p where p.letter_id = b.letter_id and p.n = b.n_min - 1) pv on true
  ) x;
$$;
revoke execute on function public.letters_batch_classify(bigint) from public, anon, authenticated;

create or replace function public.letters_batch_undo_preview(p_batch bigint)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare b public.letter_batches;
begin
  if not public.letters_is_admin_any() then raise exception 'admin only' using errcode = '42501'; end if;
  select * into b from public.letter_batches where id = p_batch;
  if not found or not public.letters_batch_visible(b.clinics, b.created_by) then raise exception 'lot introuvable'; end if;
  return (
    with c as (select * from public.letters_batch_classify(p_batch)),
    i as (select * from c where allowed order by state, title, letter_id limit 500)
    select jsonb_build_object('batch', b.id, 'label', b.label, 'status', b.status,
      'restorable', (select count(*) from c where allowed and state = 'restorable'), 'modified_since', (select count(*) from c where allowed and state = 'modified_since'),
      'forbidden', (select count(*) from c where not allowed), 'already', (select count(*) from c where allowed and state = 'already'),
      'items', coalesce((select jsonb_agg(jsonb_build_object('id', letter_id, 'title', title, 'clinic', clinic, 'state', state) order by state, title, letter_id) from i), '[]'::jsonb))
  );
end;
$$;
revoke execute on function public.letters_batch_undo_preview(bigint) from public, anon;
grant execute on function public.letters_batch_undo_preview(bigint) to authenticated;

create or replace function public.letters_batch_undo(p_batch bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  b public.letter_batches;
  r record;
  v_ok int := 0; v_failed bigint[] := '{}'; v_late bigint[] := '{}'; v_mod bigint[]; v_forb int; v_left int; v_status text;
  v_summary jsonb;
begin
  if not public.letters_is_admin_any() then raise exception 'admin only' using errcode = '42501'; end if;
  select * into b from public.letter_batches where id = p_batch for update;
  if not found or not public.letters_batch_visible(b.clinics, b.created_by) then raise exception 'lot introuvable'; end if;
  perform set_config('onconic.letter_batch', '', true);
  for r in select * from public.letters_batch_classify(p_batch) where allowed and state = 'restorable' order by letter_id loop
    perform 1 from public.letters where id = r.letter_id for update;   -- verrou, puis revérification d'une version intercalée depuis le classement
    if exists (select 1 from public.letter_versions u where u.letter_id = r.letter_id and u.batch_id is distinct from p_batch
               and u.n > (select min(m.n) from public.letter_versions m where m.letter_id = r.letter_id and m.batch_id = p_batch)) then
      v_late := v_late || r.letter_id; continue;
    end if;
    begin
      perform public.letters_restore_apply(r.prev_id, 'annulation du lot n° ' || p_batch);
      v_ok := v_ok + 1;
    exception when others then
      v_failed := v_failed || r.letter_id;   -- ex. un autre fichier porte désormais le même nom : la lettre reste dans son état actuel
    end;
  end loop;
  select coalesce(array_agg(letter_id order by letter_id) filter (where allowed and state = 'modified_since'), '{}'),
    count(*) filter (where not allowed and state <> 'already'),
    count(*) filter (where state <> 'already')
  into v_mod, v_forb, v_left from public.letters_batch_classify(p_batch);
  v_mod := (select coalesce(array_agg(distinct x order by x), '{}') from unnest(v_mod || v_late) x);
  v_summary := jsonb_build_object('restored', v_ok, 'modified_since', to_jsonb(v_mod), 'failed', to_jsonb(v_failed), 'forbidden', v_forb);
  v_status := case when v_left = 0 then 'undone' else 'partly_undone' end;
  if v_ok > 0 then
    update public.letter_batches set status = v_status, undone_at = now(), undone_by = auth.uid(), undo_summary = v_summary where id = b.id;
  end if;
  return v_summary || jsonb_build_object('status', case when v_ok > 0 then v_status else b.status end);
end;
$$;
revoke execute on function public.letters_batch_undo(bigint) from public, anon;
grant execute on function public.letters_batch_undo(bigint) to authenticated;

-- 7. Rapport d'intégrité : 9e catégorie batch_open (lots restés ouverts depuis plus d'une heure) -----------------------------------
create or replace function public.letters_integrity()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_my text[];
  v_all boolean;
  v_keys text[];
  v_res jsonb;
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  v_my := public.letters_my_clinics();
  v_all := v_my is null;
  v_keys := array(select public.letters_clinic_key(c) from unnest(coalesce(v_my, '{}')) c);
  v_res := (
    with s as (
      select l.id, l.title, l.clinic, l.file, l.position, l.drugs, l.lines, l.coverage, l.docx_current from public.letters l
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
    ), ranked as (
      select cats.*, row_number() over (partition by cats.k order by cats.title, cats.id) as rn from cats
    ), agg as (
      select r.k, jsonb_build_object('n', count(*), 'items', coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'clinic', r.clinic, 'file', r.file)
        order by r.rn) filter (where r.rn <= 500), '[]'::jsonb)) as o
      from ranked r group by r.k
    )
    select jsonb_object_agg(k.k, coalesce(a.o, jsonb_build_object('n', 0, 'items', '[]'::jsonb)))
    from (values ('no_drugs'), ('no_clinic'), ('no_line'), ('coverage_autre'), ('dup_file'), ('dup_title'), ('dup_position'), ('word_stale')) k(k)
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

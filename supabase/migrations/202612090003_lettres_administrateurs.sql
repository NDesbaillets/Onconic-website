-- Lettres d'assurance : « administrateur des lettres » par clinique (étape 2a, 09.12.2026).
-- Un CDC ou médecin cadre, désigné par l'admin pour certaines cliniques, gère les lettres de ces cliniques (ajout, modification,
-- lot, suppression restaurable, restauration, historique). La lecture ne change pas. L'admin et le pharmacien autorisé
-- (is_app_admin('lettres')) restent administrateurs de toutes les cliniques ; letters_replace reste réservée à eux.
-- Les fonctions de l'étape 1 (0001, 0002) sont redéfinies avec le corps le plus récent, seul le contrôle de droit change.
-- admin_set_role est redéfinie avec le corps de 202611180002, plus une ligne qui vide letters_clinics.
-- Transactionnelle et réexécutable.
begin;

-- 1. Colonne ------------------------------------------------------------------------------------------------------------------
alter table public.profiles add column if not exists letters_clinics text[] not null default '{}';
comment on column public.profiles.letters_clinics is 'Cliniques dont le CDC ou médecin cadre administre les lettres d''assurance (attribuée par l''admin seulement).';
-- Jamais modifiable par l'utilisateur : seules les colonnes listées par user_profile.sql sont ouvertes en écriture
revoke update (letters_clinics) on public.profiles from authenticated, anon;

-- 2. Fonctions de droit -------------------------------------------------------------------------------------------------------
-- Clé de comparaison d'une clinique : minuscules, sans accents, sans espaces superflus
create or replace function public.letters_clinic_key(p text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select lower(translate(btrim(p), 'àâäáãçéèêëíìîïñóòôöõúùûüýÿÀÂÄÁÃÇÉÈÊËÍÌÎÏÑÓÒÔÖÕÚÙÛÜÝ', 'aaaaaceeeeiiiinooooouuuuyyaaaaaceeeeiiiinooooouuuuy'));
$$;
revoke execute on function public.letters_clinic_key(text) from public, anon;
grant execute on function public.letters_clinic_key(text) to authenticated;

-- Cliniques gérées : null = toutes (admin, pharmacien autorisé) ; liste pour un CDC ou cadre administrateur ; vide sinon
create or replace function public.letters_my_clinics() returns text[]
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if coalesce(public.is_app_admin('lettres'), false) then return null; end if;
  if coalesce(public.current_role_name() in ('cdc', 'cadre'), false) and coalesce(public.tool_allowed(auth.uid(), 'lettres'), false) then
    return coalesce((select p.letters_clinics from public.profiles p where p.id = auth.uid()), '{}');
  end if;
  return '{}';
end;
$$;
revoke execute on function public.letters_my_clinics() from public, anon;
grant execute on function public.letters_my_clinics() to authenticated;

-- Peut gérer les lettres de cette clinique (null : administrateur global seulement)
create or replace function public.letters_can_manage(p_clinic text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m text[] := public.letters_my_clinics();
begin
  if auth.uid() is null then return false; end if;
  if coalesce(public.is_app_admin('lettres'), false) then return true; end if;
  if p_clinic is null or m is null then return false; end if;
  return exists (select 1 from unnest(m) c where public.letters_clinic_key(c) = public.letters_clinic_key(p_clinic));
end;
$$;
revoke execute on function public.letters_can_manage(text) from public, anon;
grant execute on function public.letters_can_manage(text) to authenticated;

-- Administrateur global ou par clinique (sert à l'interface et à l'accès aux outils d'administration)
create or replace function public.letters_is_admin_any() returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m text[] := public.letters_my_clinics();
begin
  if auth.uid() is null then return false; end if;
  return coalesce(public.is_app_admin('lettres'), false) or coalesce(array_length(m, 1), 0) > 0;
end;
$$;
revoke execute on function public.letters_is_admin_any() from public, anon;
grant execute on function public.letters_is_admin_any() to authenticated;

-- Contrôle interne : exception 42501 si la clinique n'est pas gérée (non appelable directement)
create or replace function public.letters_assert_manage(p_clinic text) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.letters_can_manage(p_clinic) then
    raise exception 'admin only : clinique non gérée (%)', coalesce(p_clinic, 'sans clinique') using errcode = '42501';
  end if;
end;
$$;
revoke execute on function public.letters_assert_manage(text) from public, anon, authenticated;

-- 3. Attribution (admin seulement) --------------------------------------------------------------------------------------------
-- Cliniques valides : celles des réglages d'absences (liste de référence), hors Plateforme et Administration
create or replace function public.admin_set_letters_admin(p_user uuid, p_clinics text[])
returns text[] language plpgsql security definer set search_path = public, pg_temp as $$
declare r text; bad text; v text[];
begin
  if not coalesce(public.current_role_name() = 'admin', false) then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select role into r from public.profiles where id = p_user;
  if r is null or r not in ('cdc', 'cadre') then raise exception 'Réservé aux membres du rôle CDC ou Cadre.'; end if;
  v := coalesce(array(select distinct btrim(c) from unnest(coalesce(p_clinics, '{}')) c where btrim(c) <> '' order by 1), '{}');
  select c into bad from unnest(v) c
    where not exists (select 1 from public.absence_clinic_settings s where s.clinic = c and s.clinic not in ('Plateforme', 'Administration')) limit 1;
  if bad is not null then raise exception 'Clinique inconnue : %', bad; end if;
  update public.profiles set letters_clinics = v where id = p_user;
  return v;
end;
$$;
revoke execute on function public.admin_set_letters_admin(uuid, text[]) from public, anon;
grant execute on function public.admin_set_letters_admin(uuid, text[]) to authenticated;

-- Cliniques attribuées, pour la page Membres (admin seulement)
create or replace function public.admin_letters_admins() returns table (id uuid, letters_clinics text[])
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not coalesce(public.current_role_name() = 'admin', false) then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return query select p.id, p.letters_clinics from public.profiles p where p.role in ('cdc', 'cadre');
end;
$$;
revoke execute on function public.admin_letters_admins() from public, anon;
grant execute on function public.admin_letters_admins() to authenticated;

-- Changement de rôle : corps de 202611180002, plus la remise à zéro de letters_clinics hors cdc et cadre
create or replace function public.admin_set_role(p_user uuid, p_role text)
 returns void
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare cur text;
begin
  if not public.is_direction_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  if p_user = auth.uid() then
    raise exception 'Vous ne pouvez pas modifier votre propre rôle.';
  end if;
  if p_role not in ('member', 'clinician', 'cdc', 'cadre', 'assistant', 'pharmacist', 'direction', 'nurse', 'admin') then
    raise exception 'Rôle inconnu : %', p_role;
  end if;
  select role into cur from public.profiles where id = p_user;
  if cur is null then raise exception 'Membre introuvable.'; end if;
  if public.current_role_name() = 'direction' and (p_role in ('admin', 'direction') or cur in ('admin', 'direction')) then
    raise exception 'Seul un administrateur donne ou retire les rôles admin et direction.' using errcode = '42501';
  end if;
  update public.profiles set role = p_role,
    cdc_clinics = case when p_role in ('cdc', 'cadre') then cdc_clinics else '{}' end,
    letters_clinics = case when p_role in ('cdc', 'cadre') then letters_clinics else '{}' end,
    clinics = case when p_role in ('clinician', 'cdc', 'cadre') then clinics else '{}' end,
    absence_validator = case when p_role in ('cadre', 'direction') then absence_validator else false end,
    admin_lead = case when p_role = 'assistant' then admin_lead else false end,
    agenda_manager = case when p_role = 'assistant' then agenda_manager else false end,
    agenda_clinics = case when p_role = 'assistant' then agenda_clinics else '{}'::text[] end,
    cadre_secretary = case when p_role = 'assistant' then cadre_secretary else false end
    where id = p_user;
  if p_role <> 'assistant' then delete from public.cadre_secretaries where secretary_id = p_user; end if;
  if p_role not in ('cadre', 'direction') then delete from public.absence_validators where user_id = p_user; end if;
  delete from public.tool_access where user_id = p_user;
  perform public.absence_recheck();
end;
$function$;
revoke execute on function public.admin_set_role(uuid, text) from public, anon;
grant execute on function public.admin_set_role(uuid, text) to authenticated;

-- 4. Lecture des clichés : administrateur global ou clinique du cliché gérée ----------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'letter_versions' and policyname = 'letter_versions: manage read') then
    create policy "letter_versions: manage read" on public.letter_versions for select to authenticated
      using ((select public.letters_can_manage(clinic)));
  end if;
  -- l'ancienne politique (administrateur global seulement) est incluse dans la nouvelle
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'letter_versions' and policyname = 'letter_versions: admin read') then
    drop policy "letter_versions: admin read" on public.letter_versions;
  end if;
end $$;

-- 5. Fonctions de l'étape 1 : corps de 0001 et 0002, contrôle de droit par clinique ---------------------------------------------
create or replace function public.letters_upsert(p_row jsonb)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id bigint; v_cur text; v_found boolean;
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  v_id := coalesce((p_row ->> 'id')::bigint, (select id from public.letters where file = p_row ->> 'file' limit 1));
  -- clinique actuelle de la lettre (si elle existe) et clinique demandée : toutes deux gérées
  if v_id is not null then
    select clinic, true into v_cur, v_found from public.letters where id = v_id;
    if coalesce(v_found, false) then perform public.letters_assert_manage(v_cur); end if;
  end if;
  perform public.letters_assert_manage(p_row ->> 'clinic');
  perform set_config('onconic.letter_reason', 'ajout ou modification', true);
  if v_id is null then
    insert into public.letters (position, file, title, clinic, diagnosis, markers, lines, trial, keywords, note, drugs, html, docx)
    values ((select coalesce(max(position), 0) + 1 from public.letters),
      p_row ->> 'file', p_row ->> 'title', p_row ->> 'clinic', p_row ->> 'diagnosis', p_row ->> 'markers',
      coalesce(array(select jsonb_array_elements_text(p_row -> 'lines')), '{}'), p_row ->> 'trial', p_row ->> 'keywords',
      p_row ->> 'note', coalesce(p_row -> 'drugs', '[]'), p_row ->> 'html', p_row ->> 'docx')
    returning id into v_id;
  else
    update public.letters set
      file = coalesce(p_row ->> 'file', file), title = p_row ->> 'title', clinic = p_row ->> 'clinic',
      diagnosis = p_row ->> 'diagnosis', markers = p_row ->> 'markers',
      lines = coalesce(array(select jsonb_array_elements_text(p_row -> 'lines')), '{}'),
      trial = p_row ->> 'trial', keywords = p_row ->> 'keywords', note = p_row ->> 'note',
      drugs = coalesce(p_row -> 'drugs', drugs), html = coalesce(p_row ->> 'html', html), docx = coalesce(p_row ->> 'docx', docx)
    where id = v_id;
    if not found then raise exception 'lettre introuvable'; end if;
  end if;
  update public.letters_meta set imported_at = now(), row_count = (select count(*) from public.letters) where id = 1;
  if not found then
    insert into public.letters_meta (id, source_file, imported_at, row_count)
    values (1, 'ajouts manuels', now(), (select count(*) from public.letters));
  end if;
  return v_id;
end;
$$;
revoke execute on function public.letters_upsert(jsonb) from public, anon;
grant execute on function public.letters_upsert(jsonb) to authenticated;

create or replace function public.letters_delete(p_id bigint)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_cur text; v_found boolean;
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select clinic, true into v_cur, v_found from public.letters where id = p_id;
  if coalesce(v_found, false) then perform public.letters_assert_manage(v_cur); end if;
  perform set_config('onconic.letter_reason', 'suppression', true);
  delete from public.letters where id = p_id;
  update public.letters_meta set imported_at = now(), row_count = (select count(*) from public.letters) where id = 1;
end;
$$;
revoke execute on function public.letters_delete(bigint) from public, anon;
grant execute on function public.letters_delete(bigint) to authenticated;

create or replace function public.letters_patch(p_id bigint, p_html text, p_drugs jsonb, p_docx text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_cur text; v_found boolean;
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select clinic, true into v_cur, v_found from public.letters where id = p_id;
  if not coalesce(v_found, false) then raise exception 'lettre introuvable'; end if;
  perform public.letters_assert_manage(v_cur);
  perform set_config('onconic.letter_reason', 'modification en bloc ou texte', true);
  update public.letters set html = p_html, drugs = coalesce(p_drugs, drugs), docx = coalesce(p_docx, docx) where id = p_id;
  if not found then raise exception 'lettre introuvable'; end if;
  update public.letters_meta set imported_at = now() where id = 1;
end;
$$;
revoke execute on function public.letters_patch(bigint, text, jsonb, text) from public, anon;
grant execute on function public.letters_patch(bigint, text, jsonb, text) to authenticated;

-- Historique : clinique de la lettre, sinon (lettre supprimée) celle de sa dernière version
create or replace function public.letters_history(p_letter bigint)
returns table (version_id bigint, n int, action text, created_at timestamptz, author text, reason text, title text)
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
    select v.id, v.n, v.action, v.created_at, case when v.created_by is null then null else public.member_name(v.created_by) end, v.reason, v.title
    from public.letter_versions v where v.letter_id = p_letter order by v.n desc;
end;
$$;
revoke execute on function public.letters_history(bigint) from public, anon;
grant execute on function public.letters_history(bigint) to authenticated;

-- Corbeille : seulement les lettres des cliniques gérées
create or replace function public.letters_trash()
returns table (version_id bigint, letter_id bigint, title text, clinic text, created_at timestamptz, author text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return query
    select d.id, d.letter_id, d.title, d.clinic, d.created_at, case when d.created_by is null then null else public.member_name(d.created_by) end
    from (select distinct on (v.letter_id) v.* from public.letter_versions v
          where not exists (select 1 from public.letters l where l.id = v.letter_id)
          order by v.letter_id, v.n desc) d
    where public.letters_can_manage(d.clinic)
    order by d.created_at desc limit 200;
end;
$$;
revoke execute on function public.letters_trash() from public, anon;
grant execute on function public.letters_trash() to authenticated;

-- Restauration : clinique du cliché, et clinique actuelle si la lettre existe
create or replace function public.letters_restore(p_version_id bigint)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.letter_versions;
  v_docx text;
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
  select x.docx into v_docx from public.letter_versions x
  where x.letter_id = v.letter_id and x.n <= v.n and not x.docx_same order by x.n desc limit 1;
  perform set_config('onconic.letter_reason', 'restauration de la version ' || v.n, true);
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
revoke execute on function public.letters_restore(bigint) from public, anon;
grant execute on function public.letters_restore(bigint) to authenticated;

-- Import par nom de fichier : toutes les lignes sont contrôlées avant la moindre écriture
create or replace function public.letters_sync(p_rows jsonb, p_source text, p_keep_meta boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_src int;
  v_dup text;
  v_ins int;
  v_upd int;
  v_abs int;
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'import invalide : tableau de lettres attendu';
  end if;
  perform set_config('onconic.letter_reason', 'import par nom de fichier', true);

  select count(*) into v_src from jsonb_to_recordset(p_rows) as r(file text);
  if exists (select 1 from jsonb_to_recordset(p_rows) as r(file text) where nullif(btrim(r.file), '') is null) then
    raise exception 'nom de fichier vide dans l''import';
  end if;
  select min(r.file) into v_dup from jsonb_to_recordset(p_rows) as r(file text) group by normalize(r.file, nfc) having count(*) > 1 limit 1;
  if v_dup is not null then
    raise exception 'nom de fichier en double dans l''import : %', v_dup;
  end if;

  -- Droits par clinique : lettre existante (sa clinique, et la clinique demandée si les champs sont remplacés) ou nouvelle lettre (sa clinique)
  if not coalesce(public.is_app_admin('lettres'), false) and exists (
    select 1 from jsonb_to_recordset(p_rows) as s(file text, clinic text)
    left join public.letters x on normalize(x.file, nfc) = normalize(s.file, nfc)
    where case when x.id is not null then not public.letters_can_manage(x.clinic) or (not p_keep_meta and not public.letters_can_manage(s.clinic))
               else not public.letters_can_manage(s.clinic) end
  ) then
    raise exception 'admin only' using errcode = '42501';
  end if;

  -- Lettres existantes : seulement si quelque chose change (sinon ni mise à jour ni version)
  update public.letters l set position = n.position, title = n.title, clinic = n.clinic, diagnosis = n.diagnosis,
    markers = n.markers, lines = n.lines, trial = n.trial, keywords = n.keywords, note = n.note,
    drugs = n.drugs, html = n.html, docx = n.docx
  from (
    select x.id,
      case when p_keep_meta then x.position else s.position end as position,
      case when p_keep_meta then x.title else s.title end as title,
      case when p_keep_meta then x.clinic else s.clinic end as clinic,
      case when p_keep_meta then x.diagnosis else s.diagnosis end as diagnosis,
      case when p_keep_meta then x.markers else s.markers end as markers,
      case when p_keep_meta then x.lines else coalesce(s.lines, '{}') end as lines,
      case when p_keep_meta then x.trial else s.trial end as trial,
      case when p_keep_meta then x.keywords else s.keywords end as keywords,
      case when p_keep_meta then x.note else s.note end as note,
      case when p_keep_meta and jsonb_array_length(coalesce(s.drugs, '[]')) = 0 then x.drugs else coalesce(s.drugs, '[]') end as drugs, s.html as html, coalesce(s.docx, x.docx) as docx
    from public.letters x
    join jsonb_to_recordset(p_rows) as s(position int, file text, title text, clinic text, diagnosis text, markers text,
      lines text[], trial text, keywords text, note text, drugs jsonb, html text, docx text) on normalize(s.file, nfc) = normalize(x.file, nfc)
  ) n
  where l.id = n.id
    and (l.position, l.title, l.clinic, l.diagnosis, l.markers, l.lines, l.trial, l.keywords, l.note, l.drugs, l.html, l.docx)
      is distinct from (n.position, n.title, n.clinic, n.diagnosis, n.markers, n.lines, n.trial, n.keywords, n.note, n.drugs, n.html, n.docx);
  get diagnostics v_upd = row_count;

  -- Lettres nouvelles
  insert into public.letters (position, file, title, clinic, diagnosis, markers, lines, trial, keywords, note, drugs, html, docx)
  select case when p_keep_meta then (select coalesce(max(position), 0) from public.letters) + row_number() over (order by s.position)
              else s.position end,
    s.file, s.title, s.clinic, s.diagnosis, s.markers, coalesce(s.lines, '{}'), s.trial, s.keywords, s.note,
    coalesce(s.drugs, '[]'), s.html, s.docx
  from jsonb_to_recordset(p_rows) as s(position int, file text, title text, clinic text, diagnosis text, markers text,
    lines text[], trial text, keywords text, note text, drugs jsonb, html text, docx text)
  where not exists (select 1 from public.letters x where normalize(x.file, nfc) = normalize(s.file, nfc));
  get diagnostics v_ins = row_count;

  select count(*) into v_abs from public.letters x
  where not exists (select 1 from jsonb_to_recordset(p_rows) as r(file text) where normalize(r.file, nfc) = normalize(x.file, nfc));

  update public.letters_meta set source_file = p_source, imported_at = now(), row_count = (select count(*) from public.letters) where id = 1;
  if not found then
    insert into public.letters_meta (id, source_file, imported_at, row_count)
    values (1, p_source, now(), (select count(*) from public.letters));
  end if;

  return jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'unchanged', v_src - v_ins - v_upd, 'absent', v_abs);
end;
$$;
revoke execute on function public.letters_sync(jsonb, text, boolean) from public, anon;
grant execute on function public.letters_sync(jsonb, text, boolean) to authenticated;

-- Journal des lots (lettres_bulk.sql) : accessible aux administrateurs par clinique ; letters_changes reste lisible par is_app_admin
create or replace function public.letters_log_change(p_substance text, p_old_brand text, p_new_brand text, p_old_company text,
  p_new_company text, p_in_body boolean, p_letters int, p_occurrences int)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  insert into public.letters_changes (substance, old_brand, new_brand, old_company, new_company, in_body, letters, occurrences)
  values (left(p_substance, 100), left(p_old_brand, 200), left(p_new_brand, 200), left(p_old_company, 200), left(p_new_company, 200),
    coalesce(p_in_body, false), coalesce(p_letters, 0), coalesce(p_occurrences, 0));
end;
$$;
revoke execute on function public.letters_log_change(text, text, text, text, text, boolean, int, int) from public, anon;
grant execute on function public.letters_log_change(text, text, text, text, text, boolean, int, int) to authenticated;

commit;

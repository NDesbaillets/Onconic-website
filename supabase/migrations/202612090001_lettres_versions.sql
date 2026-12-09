-- Lettres d'assurance : versionnement (étape 1). Toute écriture dans public.letters crée une version restaurable.
-- Les signatures de letters_replace, letters_upsert, letters_patch et letters_delete ne changent pas.
-- Transactionnelle et réexécutable. Les tables letters et letters_meta existent déjà.
begin;

-- Cliché immuable d'une lettre ; pas de clé étrangère : les versions survivent à la suppression de la lettre
create table if not exists public.letter_versions (
  id bigint generated always as identity primary key,
  letter_id bigint not null,
  n int not null,
  action text not null check (action in ('insert', 'update', 'delete')),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  reason text,
  position int,
  file text,
  title text,
  clinic text,
  diagnosis text,
  markers text,
  lines text[],
  trial text,
  keywords text,
  note text,
  drugs jsonb,
  html text,
  docx text,                                   -- null si identique à la version précédente (voir docx_same)
  docx_same boolean not null default false,    -- true : Word identique à celui de la version précédente de cette lettre
  unique (letter_id, n)
);
create index if not exists letter_versions_letter_idx on public.letter_versions (letter_id, n desc);

alter table public.letter_versions enable row level security;
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'letter_versions' and policyname = 'letter_versions: admin read') then
    create policy "letter_versions: admin read" on public.letter_versions for select to authenticated
      using ((select public.is_app_admin('lettres')));
  end if;
end $$;
revoke all on public.letter_versions from anon, authenticated;
grant select on public.letter_versions to authenticated;

-- Déclencheur : un cliché après chaque insertion, modification réelle ou suppression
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
  -- Word de la version précédente, reconstitué via la dernière version qui le contient
  select true, v.docx into v_has_prev, v_prev
  from public.letter_versions v where v.letter_id = r.id and not v.docx_same order by v.n desc limit 1;
  if coalesce(v_has_prev, false) and r.docx is not distinct from v_prev then v_same := true; end if;

  insert into public.letter_versions (letter_id, n, action, created_by, reason, position, file, title, clinic, diagnosis,
    markers, lines, trial, keywords, note, drugs, html, docx, docx_same)
  values (r.id, v_n, v_action, auth.uid(), coalesce(nullif(current_setting('onconic.letter_reason', true), ''), 'modification'),
    r.position, r.file, r.title, r.clinic, r.diagnosis, r.markers, r.lines, r.trial, r.keywords, r.note, r.drugs, r.html,
    case when v_same then null else r.docx end, v_same);
  return null;
end;
$$;
revoke execute on function public.letters_snapshot() from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'letters_snapshot' and tgrelid = 'public.letters'::regclass) then
    create trigger letters_snapshot after insert or update or delete on public.letters
      for each row execute function public.letters_snapshot();
  end if;
end $$;

-- Fonctions existantes : corps identiques, plus le motif de la version
create or replace function public.letters_replace(p_rows jsonb, p_source text)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  if not public.is_app_admin('lettres') then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform set_config('onconic.letter_reason', 'import complet', true);
  delete from public.letters where true;
  insert into public.letters (position, file, title, clinic, diagnosis, markers, lines, trial, keywords, note, drugs, html, docx)
  select r.position, r.file, r.title, r.clinic, r.diagnosis, r.markers, coalesce(r.lines, '{}'), r.trial, r.keywords,
         r.note, coalesce(r.drugs, '[]'), r.html, r.docx
  from jsonb_to_recordset(p_rows) as r(position int, file text, title text, clinic text, diagnosis text, markers text,
       lines text[], trial text, keywords text, note text, drugs jsonb, html text, docx text);
  get diagnostics n = row_count;
  insert into public.letters_meta (id, source_file, imported_at, row_count) values (1, p_source, now(), n)
  on conflict (id) do update set source_file = excluded.source_file, imported_at = excluded.imported_at,
    row_count = excluded.row_count;
  return n;
end;
$$;
revoke execute on function public.letters_replace(jsonb, text) from public, anon;
grant execute on function public.letters_replace(jsonb, text) to authenticated;

create or replace function public.letters_upsert(p_row jsonb)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id bigint;
begin
  if not public.is_app_admin('lettres') then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform set_config('onconic.letter_reason', 'ajout ou modification', true);
  v_id := coalesce((p_row ->> 'id')::bigint, (select id from public.letters where file = p_row ->> 'file' limit 1));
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
begin
  if not public.is_app_admin('lettres') then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform set_config('onconic.letter_reason', 'suppression', true);
  delete from public.letters where id = p_id;
  update public.letters_meta set imported_at = now(), row_count = (select count(*) from public.letters) where id = 1;
end;
$$;
revoke execute on function public.letters_delete(bigint) from public, anon;
grant execute on function public.letters_delete(bigint) to authenticated;

create or replace function public.letters_patch(p_id bigint, p_html text, p_drugs jsonb, p_docx text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_app_admin('lettres') then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform set_config('onconic.letter_reason', 'modification en bloc ou texte', true);
  update public.letters set html = p_html, drugs = coalesce(p_drugs, drugs), docx = coalesce(p_docx, docx) where id = p_id;
  if not found then raise exception 'lettre introuvable'; end if;
  update public.letters_meta set imported_at = now() where id = 1;
end;
$$;
revoke execute on function public.letters_patch(bigint, text, jsonb, text) from public, anon;
grant execute on function public.letters_patch(bigint, text, jsonb, text) to authenticated;

-- Historique d'une lettre (admins)
create or replace function public.letters_history(p_letter bigint)
returns table (version_id bigint, n int, action text, created_at timestamptz, author text, reason text, title text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_app_admin('lettres') then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return query
    select v.id, v.n, v.action, v.created_at, case when v.created_by is null then null else public.member_name(v.created_by) end, v.reason, v.title
    from public.letter_versions v where v.letter_id = p_letter order by v.n desc;
end;
$$;
revoke execute on function public.letters_history(bigint) from public, anon;
grant execute on function public.letters_history(bigint) to authenticated;

-- Lettres supprimées : dernière version de chaque lettre qui n'existe plus
create or replace function public.letters_trash()
returns table (version_id bigint, letter_id bigint, title text, clinic text, created_at timestamptz, author text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_app_admin('lettres') then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return query
    select d.id, d.letter_id, d.title, d.clinic, d.created_at, case when d.created_by is null then null else public.member_name(d.created_by) end
    from (select distinct on (v.letter_id) v.* from public.letter_versions v
          where not exists (select 1 from public.letters l where l.id = v.letter_id)
          order by v.letter_id, v.n desc) d
    order by d.created_at desc limit 200;
end;
$$;
revoke execute on function public.letters_trash() from public, anon;
grant execute on function public.letters_trash() to authenticated;

-- Restauration d'une version (lettre existante : mise à jour ; supprimée : recréée avec le même id)
create or replace function public.letters_restore(p_version_id bigint)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.letter_versions;
  v_docx text;
begin
  if not public.is_app_admin('lettres') then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select * into v from public.letter_versions where id = p_version_id;
  if not found then raise exception 'version introuvable'; end if;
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

-- Reprise de l'existant : état initial des lettres sans version (insertion directe, sans passer par le déclencheur)
insert into public.letter_versions (letter_id, n, action, created_by, reason, position, file, title, clinic, diagnosis,
  markers, lines, trial, keywords, note, drugs, html, docx, docx_same)
select l.id, 1, 'insert', null, 'état initial', l.position, l.file, l.title, l.clinic, l.diagnosis, l.markers, l.lines,
  l.trial, l.keywords, l.note, l.drugs, l.html, l.docx, false
from public.letters l
where not exists (select 1 from public.letter_versions v where v.letter_id = l.id);

commit;

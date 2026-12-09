-- Lettres d'assurance : mise à jour par nom de fichier (remplace l'import complet côté interface).
-- Conserve les identifiants et l'historique, ne supprime jamais rien. letters_replace reste en base, inchangée.
-- Noms de fichier comparés en NFC ; en mode sans index, une liste de médicaments vide dans l'import n'efface pas l'existante.
-- Transactionnelle et réexécutable.
begin;

create or replace function public.letters_sync(p_rows jsonb, p_source text, p_keep_meta boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_src int;
  v_dup text;
  v_ins int;
  v_upd int;
  v_abs int;
begin
  if not public.is_app_admin('lettres') then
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

commit;

-- Lettres d'assurance : Word (étape 5a, 09.12.2026).
-- letters_save_word (dépôt ou régénération du Word d'une lettre, contrôle optimiste, droits par clinique), letters_version_get (lecture du
-- texte d'une version pour la comparaison), type de lot docx_regen dans letters_batch_begin (seule la liste des types change).
-- letters_word_md5 : un Word déposé SANS texte correspondant (p_html absent) laisse la lettre « Word périmé » ; dans tous les autres cas
-- l'empreinte est celle du texte écrit. letters_snapshot, letters_restore_apply et letters_batch_apply ne changent pas : un lot qui ne modifie
-- que le Word est déjà appliqué (les versions et l'annulation sont couvertes par tests/absences/lettres-word.test.mjs).
-- Les migrations 0001 à 0006 ne sont pas modifiées. Transactionnelle et réexécutable.
begin;

-- 1. Empreinte du texte au moment où le Word change -----------------------------------------------------------------------------------
-- Version de 202612090005 + le réglage local onconic.word_stale (posé par letters_save_word seulement) : empreinte volontairement
-- différente de md5(html), donc docx_current faux.
create or replace function public.letters_word_md5() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' or new.docx is distinct from old.docx then
    if tg_op = 'UPDATE' and current_setting('onconic.word_stale', true) = 'on' then
      new.docx_md5 := md5('word-sans-texte:' || coalesce(new.html, ''));
    else
      new.docx_md5 := md5(coalesce(new.html, ''));
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.letters_word_md5() from public, anon, authenticated;

-- 2. Enregistrement du Word d'une lettre ---------------------------------------------------------------------------------------------
-- p_docx : Word en base64 (obligatoire, 20 Mo de texte au plus, signature ZIP). p_html (2 Mo) et p_drugs (512 Ko) : facultatifs ; fournis,
-- ils remplacent le texte et les médicaments (le Word devient « à jour » : régénération, ou dépôt avec texte), absents ils sont conservés (le
-- Word déposé seul laisse la lettre « Word périmé »). p_base : updated_at lu avant l'envoi, autre valeur : SQLSTATE 40001, rien n'est écrit.
-- Retourne le nouvel updated_at (l'ancien si rien ne change).
create or replace function public.letters_save_word(p_id bigint, p_docx text, p_html text default null, p_drugs jsonb default null,
  p_base timestamptz default null, p_reason text default null)
returns timestamptz language plpgsql security definer set search_path = public, pg_temp as $$
declare
  l public.letters;
  v_html text;
  v_drugs jsonb;
  v_new timestamptz;
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select * into l from public.letters where id = p_id for update;
  if not found then raise exception 'lettre introuvable'; end if;
  perform public.letters_assert_manage(l.clinic);

  if p_docx is null or btrim(p_docx) = '' then raise exception 'Word vide' using errcode = '22023'; end if;
  if octet_length(p_docx) > 20971520 then raise exception 'Word trop volumineux (20 Mo au maximum)' using errcode = '22023'; end if;
  if left(p_docx, 4) <> 'UEsD' or p_docx !~ '^[A-Za-z0-9+/=\r\n]+$' then raise exception 'Word invalide (fichier .docx attendu, en base64)' using errcode = '22023'; end if;
  if p_html is not null then
    if btrim(p_html) = '' then raise exception 'texte vide' using errcode = '22023'; end if;
    if octet_length(p_html) > 2097152 then raise exception 'texte trop long (2 Mo au maximum)' using errcode = '22023'; end if;
  end if;
  if p_drugs is not null then
    if jsonb_typeof(p_drugs) is distinct from 'array' then raise exception 'liste de médicaments invalide' using errcode = '22023'; end if;
    if octet_length(p_drugs::text) > 524288 then raise exception 'liste de médicaments trop longue' using errcode = '22023'; end if;
  end if;
  if p_base is null then raise exception 'base manquante' using errcode = '22023'; end if;
  if l.updated_at is distinct from p_base then
    raise exception 'conflit : la lettre a été modifiée' using errcode = '40001';
  end if;

  v_html := coalesce(p_html, l.html);
  v_drugs := coalesce(p_drugs, l.drugs);
  if l.docx is not distinct from p_docx and l.html is not distinct from v_html and l.drugs is not distinct from v_drugs then
    return l.updated_at;
  end if;

  perform set_config('onconic.letter_reason', coalesce(nullif(left(btrim(p_reason), 200), ''), 'Word régénéré'), true);
  perform set_config('onconic.word_stale', case when p_html is null then 'on' else '' end, true);
  -- docx_md5 explicite : le texte peut changer sans que le Word change (le déclencheur ne recalcule que si le Word change)
  update public.letters set docx = p_docx, html = v_html, drugs = v_drugs,
    docx_md5 = case when p_html is null then docx_md5 else md5(v_html) end
  where id = p_id
  returning updated_at into v_new;
  perform set_config('onconic.word_stale', '', true);
  update public.letters_meta set imported_at = now() where id = 1;
  return v_new;
end;
$$;
revoke execute on function public.letters_save_word(bigint, text, text, jsonb, timestamptz, text) from public, anon;
grant execute on function public.letters_save_word(bigint, text, text, jsonb, timestamptz, text) to authenticated;

-- 3. Lecture d'une version (comparaison) ----------------------------------------------------------------------------------------------
-- Même droit que letters_history : clinique actuelle de la lettre, ou dernière clinique connue si elle a été supprimée.
create or replace function public.letters_version_get(p_version_id bigint)
returns table (html text, drugs jsonb, title text, docx_same boolean, n int, created_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare v public.letter_versions; v_cur text; v_found boolean;
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select * into v from public.letter_versions x where x.id = p_version_id;
  if not found then raise exception 'version introuvable'; end if;
  select l.clinic, true into v_cur, v_found from public.letters l where l.id = v.letter_id;
  if not coalesce(v_found, false) then
    select x.clinic into v_cur from public.letter_versions x where x.letter_id = v.letter_id order by x.n desc limit 1;
  end if;
  perform public.letters_assert_manage(v_cur);
  return query select v.html, v.drugs, v.title, v.docx_same, v.n, v.created_at;
end;
$$;
revoke execute on function public.letters_version_get(bigint) from public, anon;
grant execute on function public.letters_version_get(bigint) to authenticated;

-- 4. Type de lot docx_regen (version de 202612090006 : seule la liste des types change) -----------------------------------------
create or replace function public.letters_batch_begin(p_kind text, p_label text, p_params jsonb, p_total int)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id bigint; v_params jsonb := coalesce(p_params, '{}'::jsonb);
begin
  if not public.letters_is_admin_any() then raise exception 'admin only' using errcode = '42501'; end if;
  if p_kind is null or p_kind not in ('brand_company', 'drug_code', 'text_replace', 'fields', 'delete', 'docx_regen') then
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

commit;

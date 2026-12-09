-- Lettres d'assurance : éditeur du texte (étape 3, 09.12.2026).
-- RPC letters_save_html (contrôle optimiste, droits par clinique), suivi du Word d'origine (docx_md5, docx_current)
-- et 8e catégorie « word_stale » du rapport d'intégrité. Les listes de colonnes explicites de letters_snapshot, letters_touch,
-- letters_restore, letters_sync, letters_patch et letters_upsert ne changent pas (les nouvelles colonnes sont dérivées).
-- letters_list n'est pas modifié : la page lit docx_current avec la lettre ouverte.
-- Transactionnelle et réexécutable.
begin;

-- 1. Word périmé : empreinte du texte au moment où le Word a été déposé -------------------------------------------------------------
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'letters' and column_name = 'docx_md5') then
    alter table public.letters add column docx_md5 text;
    -- la reprise ne doit pas produire de version : le déclencheur de cliché est suspendu le temps de la mise à jour
    alter table public.letters disable trigger letters_snapshot;
    update public.letters set docx_md5 = md5(coalesce(html, ''));
    alter table public.letters enable trigger letters_snapshot;
  end if;
end $$;

-- Renseignée à l'insertion et chaque fois que le Word change ; un changement du seul texte la laisse telle quelle
create or replace function public.letters_word_md5() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' or new.docx is distinct from old.docx then
    new.docx_md5 := md5(coalesce(new.html, ''));
  end if;
  return new;
end;
$$;
revoke execute on function public.letters_word_md5() from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'letters_word_md5' and tgrelid = 'public.letters'::regclass) then
    create trigger letters_word_md5 before insert or update on public.letters for each row execute function public.letters_word_md5();
  end if;
end $$;

alter table public.letters
  add column if not exists docx_current boolean generated always as (docx is null or docx_md5 = md5(html)) stored;

-- 2. Enregistrement du texte d'une lettre ---------------------------------------------------------------------------------------------
-- p_base : updated_at lu à l'ouverture de l'éditeur. Autre valeur : SQLSTATE 40001, rien n'est écrit.
create or replace function public.letters_save_html(p_id bigint, p_html text, p_drugs jsonb, p_title text, p_base timestamptz, p_reason text default null)
returns timestamptz language plpgsql security definer set search_path = public, pg_temp as $$
declare
  l public.letters;
  v_title text;
  v_new timestamptz;
begin
  if not public.letters_is_admin_any() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select * into l from public.letters where id = p_id for update;
  if not found then raise exception 'lettre introuvable'; end if;
  perform public.letters_assert_manage(l.clinic);

  if p_html is null or btrim(p_html) = '' then raise exception 'texte vide' using errcode = '22023'; end if;
  if octet_length(p_html) > 2097152 then raise exception 'texte trop long (2 Mo au maximum)' using errcode = '22023'; end if;
  if p_title is not null and btrim(p_title) = '' then raise exception 'titre vide' using errcode = '22023'; end if;
  if jsonb_typeof(p_drugs) is distinct from 'array' then raise exception 'liste de médicaments invalide' using errcode = '22023'; end if;
  if octet_length(p_drugs::text) > 524288 then raise exception 'liste de médicaments trop longue' using errcode = '22023'; end if;

  if l.updated_at is distinct from p_base then
    raise exception 'conflit : la lettre a été modifiée' using errcode = '40001';
  end if;

  v_title := case when p_title is null then l.title else btrim(p_title) end;
  if l.html is not distinct from p_html and l.drugs is not distinct from p_drugs and l.title is not distinct from v_title then
    return l.updated_at;
  end if;

  perform set_config('onconic.letter_reason', coalesce(nullif(left(btrim(p_reason), 200), ''), 'modification du texte'), true);
  update public.letters set html = p_html, drugs = p_drugs, title = v_title where id = p_id
  returning updated_at into v_new;
  update public.letters_meta set imported_at = now() where id = 1;
  return v_new;
end;
$$;
revoke execute on function public.letters_save_html(bigint, text, jsonb, text, timestamptz, text) from public, anon;
grant execute on function public.letters_save_html(bigint, text, jsonb, text, timestamptz, text) to authenticated;

-- 3. Rapport d'intégrité : 8e catégorie word_stale --------------------------------------------------------------------------------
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
end;
$$;
revoke execute on function public.letters_integrity() from public, anon;
grant execute on function public.letters_integrity() to authenticated;

commit;

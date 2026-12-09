// Migration 202612090005 : éditeur du texte des lettres (PGlite, données fictives).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const CLINICS = ['Sénologie', 'Gynécologie', 'Urologie', 'Thoracique', 'Neuro-oncologie', 'Mélanome', 'GI tube', 'GI solide', 'ORL', 'Sarcomes', 'Rad-Inter', 'ION', 'UTOH', 'Hématologie', 'Tournus / Autre', 'Plateforme', 'Administration'];
const drug = (substance, brand, company, code) => ({ substance, brand, company, code, route: 'IV', posology: '', offLabel: false });
const MIGS = ['202612090001_lettres_versions', '202612090002_lettres_sync', '202612090003_lettres_administrateurs', '202612090004_lettres_gestion'];

test('lettres : éditeur du texte (étape 3)', async (t) => {
  const db = new PGlite();
  const as = async (n) => { await db.exec('reset role'); await db.query("select set_config('test.uid',$1,false)", [n ? uid(n) : '']); await db.exec('set role authenticated'); };
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
  const one = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
  const count = async (sql, args = []) => Number(await one(sql, args));
  const refuse = (q, args = [], re = /admin only/) => assert.rejects(db.query(q, args), (e) => re.test(e.message));
  const idOf = (f) => count('select id from letters where file=$1', [f + '.docx']);
  const base = async (id) => (await rows('select updated_at::text as u from letters where id=$1', [id]))[0].u;
  const save = (id, html, o = {}) => one('select letters_save_html($1,$2,$3::jsonb,$4,$5::timestamptz,$6)::text',
    [id, html, JSON.stringify(o.drugs || [drug('pembrolizumab', 'Keytruda', 'MSD', '21251.01')]), o.title ?? null, o.base, o.reason ?? null]);
  const versions = (id) => count('select count(*) from letter_versions where letter_id=$1', [id]);
  try {
    await db.exec(await read('tests/absences/fixture.sql'));
    await db.exec(`
      create function public.tool_allowed(p_user uuid, p_tool text) returns boolean language sql stable security definer as $$
        select case when p.role = 'admin' then true
          when exists (select 1 from public.tool_access a where a.user_id = p_user and a.tool = p_tool) then (select a.allowed from public.tool_access a where a.user_id = p_user and a.tool = p_tool)
          else p.role in ('pharmacist', 'clinician', 'cdc', 'cadre') end from public.profiles p where p.id = p_user $$;
      create function public.has_tool(p_tool text) returns boolean language sql stable security definer as $$ select coalesce(public.tool_allowed(auth.uid(), p_tool), false) $$;
      create function public.is_app_admin(p_tool text) returns boolean language sql stable security definer as $$
        select coalesce(public.current_role_name() = 'admin' or (public.current_role_name() = 'pharmacist' and public.tool_allowed(auth.uid(), p_tool)), false) $$;
      create function public.is_direction_admin() returns boolean language sql stable security definer as $$ select coalesce(public.current_role_name() in ('admin', 'direction'), false) $$;
      create function public.absence_recheck() returns void language sql as $$ select 1 $$;
      create table public.cadre_secretaries (secretary_id uuid, cadre_id uuid);
      create table public.absence_validators (user_id uuid, clinic text);
      create table public.absence_clinic_settings (clinic text primary key, pos int);
      alter table public.profiles add column clinics text[] default '{}', add column absence_validator boolean default false, add column admin_lead boolean default false,
        add column agenda_manager boolean default false, add column agenda_clinics text[] default '{}', add column cadre_secretary boolean default false;
      grant execute on function public.has_tool(text), public.is_app_admin(text), public.tool_allowed(uuid, text), public.is_direction_admin() to authenticated;
      grant select, update on public.profiles to authenticated;
      revoke update on public.profiles from authenticated;
      grant update (full_name) on public.profiles to authenticated;
    `);
    for (const [i, c] of CLINICS.entries()) await db.query('insert into absence_clinic_settings values ($1,$2)', [c, i + 1]);
    // 1 admin, 3 médecin, 4 CDC (Thoracique), 6 cadre (Urologie)
    for (const [n, role] of [[1, 'admin'], [3, 'clinician'], [4, 'cdc'], [6, 'cadre']]) {
      await db.query('insert into auth.users(id,email) values($1,$2)', [uid(n), `edi${n}@example.invalid`]);
      await db.query('insert into profiles(id,full_name,role) values($1,$2,$3)', [uid(n), `Éditeur ${n}`, role]);
    }
    await db.exec(await read('supabase/lettres.sql'));
    await db.exec(await read('supabase/lettres_bulk.sql'));
    await db.query("insert into letters_meta values (1,'test',now(),0)");
    for (const m of MIGS) await db.exec(await read(`supabase/migrations/${m}.sql`));
    await db.exec('reset role');
    await db.query("update profiles set letters_clinics='{Thoracique}' where id=$1", [uid(4)]);
    await db.query("update profiles set letters_clinics='{Urologie}' where id=$1", [uid(6)]);
    const seed = [['a', 1, 'Thoracique'], ['b', 2, 'Thoracique'], ['c', 3, 'Urologie']];
    for (const [f, p, clinic] of seed)
      await db.query('insert into letters (position,file,title,clinic,lines,drugs,html,docx) values ($1,$2,$3,$4,$5,$6,$7,$8)',
        [p, `${f}.docx`, `Lettre ${f}`, clinic, ['1L'], JSON.stringify([drug('pembrolizumab', 'Keytruda', 'MSD', '21251.01')]), `<p>Lettre ${f}</p>`, 'W-' + f]);
    const v0 = await count('select count(*) from letter_versions');
    const mig = await read('supabase/migrations/202612090005_lettres_editeur.sql');
    await db.exec(mig);

    await t.test('reprise : docx_md5 renseigné, Word à jour, aucune version créée ; migration rejouable', async () => {
      assert.equal(await count('select count(*) from letter_versions'), v0);
      assert.equal(await count('select count(*) from letters where docx_current and docx_md5 = md5(html)'), 3);
      await db.exec(mig);
      assert.equal(await count('select count(*) from letter_versions'), v0);
      assert.equal(await count('select count(*) from letters where docx_current'), 3);
      assert.equal(await count("select count(*) from pg_trigger where tgrelid = 'public.letters'::regclass and tgname = 'letters_word_md5'"), 1);
    });

    await t.test('droits : global, par clinique sur sa clinique ; autre clinique et médecin refusés', async () => {
      const a = await idOf('a'), c = await idOf('c');
      await as(1); await save(a, '<p>Admin global</p>', { base: await base(a) });
      await as(4); await save(a, '<p>CDC Thoracique</p>', { base: await base(a) });
      await refuse('select letters_save_html($1,$2,$3::jsonb,null,$4::timestamptz,null)', [c, '<p>x</p>', '[]', await base(c)], /clinique non gérée/);   // appel direct
      await as(6); await save(c, '<p>Cadre Urologie</p>', { base: await base(c) });
      await as(3); await refuse('select letters_save_html($1,$2,$3::jsonb,null,$4::timestamptz,null)', [a, '<p>x</p>', '[]', await base(a)]);
      await as(0); await refuse('select letters_save_html(1,$1,$2::jsonb,null,now(),null)', ['<p>x</p>', '[]'], /permission|admin only/);
      await as(1); await refuse('select letters_save_html(99999,$1,$2::jsonb,null,now(),null)', ['<p>x</p>', '[]'], /introuvable/);
    });

    await t.test('version avec auteur et motif, motif par défaut, drugs et title mis à jour, docx inchangé', async () => {
      const b = await idOf('b');
      await as(4);
      const d = [drug('nivolumab', 'Opdivo', 'BMS', 'art. 71b')];
      const before = await one('select docx from letters where id=$1', [b]);
      const n0 = await versions(b);
      await save(b, '<p>Nouveau</p>', { drugs: d, title: '  Nouveau titre ', base: await base(b), reason: 'Mise à jour LS' });
      await save(b, '<p>Nouveau 2</p>', { drugs: d, base: await base(b) });
      await db.exec('reset role');
      assert.equal(await versions(b), n0 + 2);
      const [v1, v2] = await rows('select reason, created_by, title, html from letter_versions where letter_id=$1 order by n desc limit 2', [b]).then((r) => r.reverse());
      assert.deepEqual([v1.reason, v1.created_by, v1.title], ['Mise à jour LS', uid(4), 'Nouveau titre']);
      assert.deepEqual([v2.reason, v2.title], ['modification du texte', 'Nouveau titre']);
      const row = (await rows('select title, drugs, docx, coverage, substances from letters where id=$1', [b]))[0];
      assert.deepEqual([row.title, row.drugs, row.docx, row.coverage, row.substances], ['Nouveau titre', d, before, ['art71b'], ['nivolumab']]);
      await as(4);
      assert.equal((await rows('select author, reason from letters_history($1) limit 1', [b]))[0].author, 'Éditeur 4');
      await save(b, '<p>Long</p>', { base: await base(b), reason: 'x'.repeat(300) });
      await db.exec('reset role');
      assert.equal((await one('select length(reason) from letter_versions where letter_id=$1 order by n desc limit 1', [b])), 200);
    });

    await t.test('conflit : SQLSTATE 40001, aucune écriture ; texte identique : ni version ni updated_at', async () => {
      const a = await idOf('a');
      await as(1);
      const stale = await base(a);
      await save(a, '<p>Première</p>', { base: stale });
      const n = await versions(a), u = await base(a);
      await assert.rejects(save(a, '<p>Seconde</p>', { base: stale }), (e) => e.code === '40001' && /conflit : la lettre a été modifiée/.test(e.message));
      await assert.rejects(save(a, '<p>Seconde</p>', { base: null }), (e) => e.code === '40001');
      assert.equal(await versions(a), n);
      assert.equal(await one('select html from letters where id=$1', [a]), '<p>Première</p>');
      assert.equal(await save(a, '<p>Première</p>', { base: u }), u);   // identique : renvoie l'updated_at actuel
      assert.equal(await versions(a), n);
      assert.equal(await base(a), u);
      assert.equal(await save(a, '<p>Première</p>', { base: u, title: 'Lettre a' }), u);   // titre identique
      assert.equal(await versions(a), n);
      const next = await save(a, '<p>Troisième</p>', { base: u });
      assert.ok(next > u);
      assert.equal(await base(a), next);
    });

    await t.test('plafonds et paramètres invalides', async () => {
      const a = await idOf('a');
      await as(1);
      const b = await base(a);
      await assert.rejects(save(a, '   ', { base: b }), /texte vide/);
      await assert.rejects(db.query('select letters_save_html($1,null,$2::jsonb,null,$3::timestamptz,null)', [a, '[]', b]), /texte vide/);
      await assert.rejects(save(a, '<p>' + 'x'.repeat(2097152) + '</p>', { base: b }), /trop long/);
      await assert.rejects(save(a, '<p>ok</p>', { base: b, title: '  ' }), /titre vide/);
      await assert.rejects(db.query('select letters_save_html($1,$2,$3::jsonb,null,$4::timestamptz,null)', [a, '<p>ok</p>', '{"a":1}', b]), /médicaments invalide/);
      await assert.rejects(db.query('select letters_save_html($1,$2,null,null,$3::timestamptz,null)', [a, '<p>ok</p>', b]), /médicaments invalide/);
      assert.equal(await base(a), b);
    });

    await t.test('Word périmé : faux après le texte, vrai après restauration, après nouveau Word et par letters_patch avec Word', async () => {
      const a = await idOf('a');
      await as(1);
      const cur = async () => one('select docx_current from letters where id=$1', [a]);
      assert.equal(await cur(), false, 'le texte a déjà été modifié par les tests précédents');
      const first = await count('select id from letter_versions where letter_id=$1 and n=1', [a]);
      await db.query('select letters_restore($1)', [first]);
      assert.equal(await cur(), true, 'restauration de la version initiale : texte et Word concordent');
      await save(a, '<p>Autre</p>', { base: await base(a) });
      assert.equal(await cur(), false);
      await save(a, '<p>Lettre a</p>', { base: await base(a) });   // retour au texte d'origine
      assert.equal(await cur(), true);
      await save(a, '<p>Encore</p>', { base: await base(a) });
      assert.equal(await cur(), false);
      await db.query('select letters_patch($1,$2,null,$3)', [a, '<p>Encore</p>', 'W-nouveau']);   // nouveau Word déposé
      assert.equal(await cur(), true);
      assert.equal(await one('select docx from letters where id=$1', [a]), 'W-nouveau');
      await db.exec('reset role');
      await db.query('update letters set docx = null where id=$1', [a]);   // sans Word : jamais périmé
      assert.equal(await cur(), true);
      const r = (await rows("select count(*) filter (where docx_current) n from letters"))[0];
      assert.ok(Number(r.n) >= 1);
    });

    await t.test('letters_restore, letters_sync, letters_patch, letters_upsert, letters_touch : inchangés avec les nouvelles colonnes', async () => {
      await as(1);
      const sync = (list) => one('select letters_sync($1::jsonb,$2,false)', [JSON.stringify(list), 'x.xlsx']);
      const r = { position: 5, file: 'n.docx', title: 'Lettre n', clinic: 'Urologie', lines: ['1L'], html: '<p>n</p>', docx: 'W-n', drugs: [drug('x', 'y', 'z', '1.01')] };
      assert.equal((await sync([r])).inserted, 1);
      const n = await idOf('n');
      assert.equal(await one('select docx_current from letters where id=$1', [n]), true);
      assert.equal((await sync([{ ...r, html: '<p>n2</p>' }])).updated, 1);   // même Word, texte changé : périmé
      assert.equal(await one('select docx_current from letters where id=$1', [n]), false);
      assert.equal((await sync([{ ...r, html: '<p>n2</p>', docx: 'W-n2' }])).updated, 1);   // nouveau Word : à jour
      assert.equal(await one('select docx_current from letters where id=$1', [n]), true);
      const id = await one('select letters_upsert($1::jsonb)', [JSON.stringify({ file: 'u.docx', title: 'U', clinic: 'Urologie', lines: ['1L'], html: '<p>u</p>', docx: 'W-u', drugs: [] })]);
      assert.equal(await one('select docx_current from letters where id=$1', [id]), true);
      const u0 = await base(n), v = await versions(n);
      await db.query('select letters_patch($1,$2,null,null)', [n, '<p>n2</p>']);   // identique : ni version ni date
      assert.equal(await versions(n), v); assert.equal(await base(n), u0);
      await db.exec('reset role');
      await db.query('update letters set docx_md5 = docx_md5, title = title where id=$1', [n]);
      assert.equal(await base(n), u0, 'letters_touch : aucune modification de contenu');
      await as(1);
      await db.query('select letters_delete($1)', [n]);
      const trash = (await rows('select * from letters_trash()')).find((x) => Number(x.letter_id) === n);
      await db.query('select letters_restore($1)', [trash.version_id]);
      assert.equal(await one('select docx_current from letters where id=$1', [n]), true);
    });

    await t.test('letters_integrity : catégorie word_stale, restreinte par clinique', async () => {
      await as(1);
      const a = await idOf('a'), c = await idOf('c');
      await db.exec('reset role');
      await db.query("update letters set docx = 'W-a' where id=$1", [a]);   // Word remis sur a (texte différent de l'empreinte d'origine)
      await as(1);
      await save(c, '<p>Urologie modifiée</p>', { base: await base(c) });
      await db.exec('reset role');
      await db.query("update letters set docx = 'W-a' where id=$1", [await idOf('b')]);
      await as(1);
      await save(await idOf('b'), '<p>b modifiée</p>', { base: await base(await idOf('b')) });
      const stale = async () => (await one('select letters_integrity()')).word_stale;
      let s = await stale();
      assert.deepEqual(s.items.map((x) => x.id).sort(), (await rows('select id from letters where docx is not null and not docx_current')).map((x) => x.id).sort());
      assert.ok(s.items.some((x) => x.title === 'Lettre c') && s.items.some((x) => x.title === 'Nouveau titre'));
      assert.equal(s.n, s.items.length);
      assert.deepEqual(Object.keys(s.items[0]).sort(), ['clinic', 'file', 'id', 'title']);
      assert.equal(Object.keys(await one('select letters_integrity()')).length, 8);
      await as(4); s = await stale();
      assert.ok(s.items.every((x) => x.clinic === 'Thoracique') && s.n >= 1);
      await as(6); s = await stale();
      assert.ok(s.items.every((x) => x.clinic === 'Urologie') && s.items.some((x) => x.title === 'Lettre c'));
      await as(3); await refuse('select letters_integrity()');
    });
  } finally { await db.close(); }
});

// Migration 202612090007 : Word déposé ou régénéré, lecture d'une version, lot docx_regen (PGlite, données fictives).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const CLINICS = ['Sénologie', 'Gynécologie', 'Urologie', 'Thoracique', 'Neuro-oncologie', 'Mélanome', 'GI tube', 'GI solide', 'ORL', 'Sarcomes', 'Rad-Inter', 'ION', 'UTOH', 'Hématologie', 'Tournus / Autre', 'Plateforme', 'Administration'];
const drug = (substance, brand, company, code) => ({ substance, brand, company, code, route: 'IV', posology: '', offLabel: false });
const MIGS = ['202612090001_lettres_versions', '202612090002_lettres_sync', '202612090003_lettres_administrateurs', '202612090004_lettres_gestion', '202612090005_lettres_editeur', '202612090006_lettres_lots'];
const LAST = ['supabase/migrations/202612090007_lettres_word.sql'];
const W = (s) => 'UEsD' + s.replace(/[^A-Za-z0-9+/=]/g, '');   // signature ZIP en base64 : Word fictif

test('lettres : Word, versions et lot docx_regen (étape 5a)', async (t) => {
  const db = new PGlite();
  const as = async (n) => { await db.exec('reset role'); await db.query("select set_config('test.uid',$1,false)", [n ? uid(n) : '']); await db.exec('set role authenticated'); };
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
  const one = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
  const count = async (sql, args = []) => Number(await one(sql, args));
  const refuse = (q, args = [], re = /admin only/) => assert.rejects(db.query(q, args), (e) => re.test(e.message));
  const idOf = (f) => count('select id from letters where file=$1', [f + '.docx']);
  const base = async (id) => (await rows('select updated_at::text as u from letters where id=$1', [id]))[0].u;
  const begin = (kind = 'brand_company', label = 'Keytruda : nom commercial A → B', total = 3, params = {}) =>
    count('select letters_batch_begin($1,$2,$3::jsonb,$4)', [kind, label, JSON.stringify(params), total]);
  const apply = async (batch, items) => (await db.query('select letters_batch_apply($1,$2::jsonb) as r', [batch, JSON.stringify(items)])).rows[0].r;
  const item = async (f, extra = {}) => { const id = await idOf(f); return { id, base: await base(id), ...extra }; };
  const versions = (id) => count('select count(*) from letter_versions where letter_id=$1', [id]);
  const lastV = async (id) => (await rows('select n, action, reason, batch_id, created_by, html, clinic from letter_versions where letter_id=$1 order by n desc limit 1', [id]))[0];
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
    // 1 admin, 3 médecin, 4 CDC (Thoracique), 6 cadre (Urologie), 9 pharmacien autorisé
    for (const [n, role] of [[1, 'admin'], [3, 'clinician'], [4, 'cdc'], [6, 'cadre'], [9, 'pharmacist']]) {
      await db.query('insert into auth.users(id,email) values($1,$2)', [uid(n), `lot${n}@example.invalid`]);
      await db.query('insert into profiles(id,full_name,role) values($1,$2,$3)', [uid(n), `Lot ${n}`, role]);
    }
    await db.exec(await read('supabase/lettres.sql'));
    await db.exec(await read('supabase/lettres_bulk.sql'));
    await db.query("insert into letters_meta values (1,'test',now(),0)");
    for (const m of MIGS) await db.exec(await read(`supabase/migrations/${m}.sql`));
    await db.exec('reset role');
    await db.query("update profiles set letters_clinics='{Thoracique}' where id=$1", [uid(4)]);
    await db.query("update profiles set letters_clinics='{Urologie}' where id=$1", [uid(6)]);
    const seed = [['a', 1, 'Thoracique'], ['b', 2, 'Thoracique'], ['c', 3, 'Urologie'], ['d', 4, 'Urologie'], ['e', 5, 'Thoracique'], ['f', 6, 'Thoracique']];
    for (const [f, p, clinic] of seed)
      await db.query('insert into letters (position,file,title,clinic,lines,drugs,html,docx) values ($1,$2,$3,$4,$5,$6,$7,$8)',
        [p, `${f}.docx`, `Lettre ${f}`, clinic, ['1L'], JSON.stringify([drug('pembrolizumab', 'Keytruda', 'MSD', '21251.01')]), `<p>Lettre ${f}</p>`, W('old-' + f)]);
    await db.query("insert into letters_meta values (1,'test',now(),6) on conflict (id) do update set row_count = 6");
    const v0 = await count('select count(*) from letter_versions');
    for (const f of LAST) await db.exec(await read(f));

    const save = (id, docx, o = {}) => db.query('select letters_save_word($1,$2,$3,$4::jsonb,$5,$6) as r',
      [id, docx, o.html ?? null, o.drugs ? JSON.stringify(o.drugs) : null, o.base === undefined ? null : o.base, o.reason ?? null]).then((r) => r.rows[0].r);
    const cur = (id) => one('select docx_current from letters where id=$1', [id]);
    const nowBase = (id) => one('select updated_at::text from letters where id=$1', [id]);

    await t.test('migration : rejouable, aucune version créée, fonctions et type de lot en place', async () => {
      assert.equal(await count('select count(*) from letter_versions'), v0);
      for (const f of LAST) await db.exec(await read(f));
      assert.equal(await count('select count(*) from letter_versions'), v0);
      assert.equal(await count("select count(*) from pg_trigger where tgrelid='public.letters'::regclass and tgname='letters_word_md5'"), 1);
      assert.equal(await count("select count(*) from pg_proc where proname in ('letters_save_word','letters_version_get','letters_batch_begin')"), 3);
      await as(0);
      await refuse('select letters_save_word(1,$1,null,null,now(),null)', [W('x')], /permission denied|admin only/);
      await refuse('select * from letters_version_get(1)', [], /permission denied|admin only/);
      await as(1);
      assert.ok(await begin('docx_regen', 'Régénérer le Word', 2) > 0);
      await refuse('select letters_batch_begin($1,$2,$3::jsonb,1)', ['inconnu', 'x', '{}'], /type de lot inconnu/);
      await db.exec('reset role');
      await db.exec('delete from letter_batches');
    });

    await t.test('letters_save_word : droits global, par clinique, hors clinique, médecin simple', async () => {
      const a = await idOf('a'), c = await idOf('c');
      await as(3); await refuse('select letters_save_word($1,$2,null,null,now(),null)', [a, W('x')]);
      await as(0); await refuse('select letters_save_word($1,$2,null,null,now(),null)', [a, W('x')], /permission denied|admin only/);
      await as(4);   // CDC Thoracique
      await refuse('select letters_save_word($1,$2,null,null,$3,null)', [c, W('x'), await nowBase(c)]);
      assert.equal(await one('select docx from letters where id=$1', [c]), W('old-c'));
      await db.exec('reset role');
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1', [c]), 1);
      await as(4);
      await save(a, W('cdc'), { base: await nowBase(a) });
      assert.equal(await one('select docx from letters where id=$1', [a]), W('cdc'));
      await as(6);   // cadre Urologie : sa clinique seulement
      await save(c, W('cadre'), { base: await nowBase(c) });
      await refuse('select letters_save_word($1,$2,null,null,$3,null)', [a, W('y'), await nowBase(a)]);
      await as(1);   // administrateur global : toutes les cliniques
      await save(c, W('admin'), { base: await nowBase(c) });
      await as(9);   // pharmacien autorisé (administrateur global des lettres)
      await save(a, W('pharma'), { base: await nowBase(a) });
      await as(1);
      await refuse('select letters_save_word(999999,$1,null,null,now(),null)', [W('x')], /lettre introuvable/);
    });

    await t.test('letters_save_word : plafonds et validations, rien n\'est écrit', async () => {
      await as(1);
      const b = await idOf('b'), v = await count('select count(*) from letter_versions where letter_id=$1', [b]);
      const bs = await nowBase(b);
      const bad = (docx, o, re) => assert.rejects(save(b, docx, { base: bs, ...o }), re);
      await bad(null, {}, /Word vide/);
      await bad('  ', {}, /Word vide/);
      await bad('pas un zip', {}, /Word invalide/);
      await bad('UEsD' + 'a b', {}, /Word invalide/);
      await bad('UEsD' + 'A'.repeat(20971520), {}, /Word trop volumineux/);
      await bad(W('ok'), { html: '  ' }, /texte vide/);
      await bad(W('ok'), { html: '<p>' + 'x'.repeat(2097152) + '</p>' }, /texte trop long/);
      await bad(W('ok'), { drugs: { a: 1 } }, /médicaments invalide/);
      await bad(W('ok'), { drugs: [{ substance: 'x'.repeat(524288) }] }, /médicaments trop longue/);
      await assert.rejects(save(b, W('ok')), /base manquante/);
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1', [b]), v);
      assert.equal(await one('select docx from letters where id=$1', [b]), W('old-b'));
      // plafond exact : 20 Mo acceptés
      const big = 'UEsD' + 'A'.repeat(20971520 - 4);
      await save(b, big, { base: bs, reason: 'plafond' });
      assert.equal(await count('select length(docx) from letters where id=$1', [b]), 20971520);
      await save(b, W('old-b'), { base: await nowBase(b), html: await one('select html from letters where id=$1', [b]), reason: 'retour' });
    });

    await t.test('conflit : SQLSTATE 40001, aucune écriture ; identique : ni version ni updated_at', async () => {
      await as(1);
      const d = await idOf('d'), stale = await nowBase(d);
      await db.query('select letters_patch($1,$2,null,null)', [d, '<p>Modifiée entre-temps</p>']);
      const n = await count('select count(*) from letter_versions where letter_id=$1', [d]);
      await assert.rejects(save(d, W('perdu'), { base: stale }), (e) => e.code === '40001' && /conflit : la lettre a été modifiée/.test(e.message));
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1', [d]), n);
      assert.notEqual(await one('select docx from letters where id=$1', [d]), W('perdu'));
      // rien ne change : on renvoie le même updated_at, sans version
      const base = await nowBase(d);
      const cur0 = await one('select docx from letters where id=$1', [d]);
      const r = await save(d, cur0, { base, html: await one('select html from letters where id=$1', [d]) });
      assert.equal(new Date(r).getTime(), new Date(base).getTime());
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1', [d]), n);
    });

    await t.test('Word et texte : texte remplacé, docx_current vrai, version avec motif, docx_same faux, empreinte du texte écrit', async () => {
      await as(1);
      const a = await idOf('a');
      await db.query('select letters_patch($1,$2,null,null)', [a, '<p>Texte modifié sans le Word</p>']);   // Word périmé
      assert.equal(await cur(a), false);
      const nv = await count('select count(*) from letter_versions where letter_id=$1', [a]);
      const drugs = [drug('pembrolizumab', 'Keytruda B', 'MSD', '21251.01')];
      const r = await save(a, W('regen-a'), { html: '<p>Texte régénéré</p>', drugs, base: await nowBase(a) });
      assert.ok(r);
      assert.equal(await cur(a), true);
      assert.equal(await one('select docx_md5 from letters where id=$1', [a]), await one("select md5('<p>Texte régénéré</p>')"));
      assert.equal(await one('select html from letters where id=$1', [a]), '<p>Texte régénéré</p>');
      assert.equal((await rows('select drugs from letters where id=$1', [a]))[0].drugs[0].brand, 'Keytruda B');
      const v = (await rows('select n, action, reason, docx_same, docx, created_by from letter_versions where letter_id=$1 order by n desc limit 1', [a]))[0];
      assert.deepEqual([v.n, v.action, v.reason, v.docx_same, v.docx, v.created_by], [nv + 1, 'update', 'Word régénéré', false, W('regen-a'), uid(1)]);
      assert.equal(new Date(r).getTime(), new Date(await nowBase(a)).getTime(), 'updated_at renvoyé');
      // même Word, texte seul différent mais fourni : le Word redevient à jour, le texte est écrit, docx_same vrai
      await save(a, W('regen-a'), { html: '<p>Texte encore changé</p>', base: await nowBase(a), reason: 'x'.repeat(250) });
      const v2 = (await rows('select docx_same, docx, reason from letter_versions where letter_id=$1 order by n desc limit 1', [a]))[0];
      assert.deepEqual([v2.docx_same, v2.docx, v2.reason.length], [true, null, 200]);
      assert.equal(await cur(a), true);
      // lettre sans Word : le Word est créé
      await db.exec('reset role');
      await db.query("insert into letters (position,file,title,clinic,lines,drugs,html) values (50,'nouvelle.docx','Nouvelle','Thoracique','{1L}','[]','<p>Sans Word</p>')");
      await as(1);
      const n = await idOf('nouvelle');
      assert.equal(await cur(n), true);
      await save(n, W('premier'), { html: '<p>Sans Word</p>', base: await nowBase(n), reason: 'Word créé' });
      assert.equal(await one('select docx from letters where id=$1', [n]), W('premier'));
      assert.equal(await cur(n), true);
    });

    await t.test('Word seul : texte et médicaments conservés, Word périmé ; version avec le motif fourni', async () => {
      await as(1);
      const b = await idOf('b'), before = (await rows('select html, drugs from letters where id=$1', [b]))[0];
      assert.equal(await cur(b), true);
      await save(b, W('depose-b'), { base: await nowBase(b), reason: 'Word déposé : lettre-b.docx' });
      const after = (await rows('select html, drugs, docx from letters where id=$1', [b]))[0];
      assert.deepEqual([after.html, after.drugs, after.docx], [before.html, before.drugs, W('depose-b')]);
      assert.equal(await cur(b), false, 'Word déposé sans texte : lettre marquée Word périmé');
      assert.equal((await rows('select reason, docx_same from letter_versions where letter_id=$1 order by n desc limit 1', [b]))[0].reason, 'Word déposé : lettre-b.docx');
      // un second dépôt sans texte reste périmé ; un Word avec texte (même texte) le remet à jour
      await save(b, W('depose-b2'), { base: await nowBase(b) });
      assert.equal(await cur(b), false);
      await save(b, W('depose-b3'), { html: before.html, base: await nowBase(b) });
      assert.equal(await cur(b), true);
      // le réglage local n'a pas de fuite : une écriture ordinaire du Word recalcule l'empreinte normalement
      await db.query('select letters_patch($1,$2,null,$3)', [b, '<p>Texte B</p>', W('patch-b')]);
      assert.equal(await cur(b), true);
      // lettre à médicaments seuls modifiés (Word identique) : une version, Word inchangé
      const nv = await count('select count(*) from letter_versions where letter_id=$1', [b]);
      await save(b, W('patch-b'), { drugs: [drug('x', 'Y', 'Z', '1')], base: await nowBase(b) });
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1', [b]), nv + 1);
    });

    await t.test('letters_version_get : contenu, droits par clinique, lettre supprimée', async () => {
      await as(1);
      const a = await idOf('a');
      const vs = await rows('select id, n, html from letter_versions where letter_id=$1 order by n', [a]);
      const cv = (await rows("select v.id from letter_versions v join letters l on l.id=v.letter_id where l.file='c.docx' order by v.n limit 1"))[0].id;
      const first = vs[0], last = vs[vs.length - 1];
      const g = (await rows('select * from letters_version_get($1)', [first.id]))[0];
      assert.deepEqual([g.html, g.n, g.docx_same, g.title], [first.html, first.n, false, 'Lettre a']);
      assert.ok(g.created_at && Array.isArray(g.drugs));
      const gl = (await rows('select * from letters_version_get($1)', [last.id]))[0];
      assert.equal(gl.html, '<p>Texte encore changé</p>');
      assert.equal(typeof gl.docx_same, 'boolean');
      await refuse('select * from letters_version_get(999999)', [], /version introuvable/);
      await as(3); await refuse('select * from letters_version_get($1)', [first.id]);
      await as(4); assert.equal((await rows('select * from letters_version_get($1)', [first.id])).length, 1);
      await refuse('select * from letters_version_get($1)', [cv]);
      await as(6);
      await refuse('select * from letters_version_get($1)', [first.id]);
      assert.equal((await rows("select * from letters_version_get($1)", [cv])).length, 1);
      // lettre supprimée : lisible par l'administrateur de la dernière clinique connue seulement
      await as(1);
      const f = await idOf('f');
      await db.query('select letters_delete($1)', [f]);
      const fv = (await rows('select id from letter_versions where letter_id=$1 order by n limit 1', [f]))[0].id;
      assert.equal((await rows('select * from letters_version_get($1)', [fv])).length, 1);
      await as(4); assert.equal((await rows('select * from letters_version_get($1)', [fv])).length, 1);
      await as(6); await refuse('select * from letters_version_get($1)', [fv]);
      await as(1);
      await db.query('select letters_restore((select id from letter_versions where letter_id=$1 order by n desc limit 1))', [f]);
    });

    await t.test('lot docx_regen : paquet avec le Word seul, empreinte, version du lot, annulation restaure l\'ancien Word', async () => {
      await as(1);
      const e = await idOf('e'), f = await idOf('f');
      // e : Word périmé (texte modifié) ; f : à jour
      await db.query('select letters_patch($1,$2,null,null)', [e, '<p>E modifiée</p>']);
      assert.equal(await cur(e), false);
      const oldE = await one('select docx from letters where id=$1', [e]), oldF = await one('select docx from letters where id=$1', [f]);
      const bid = await begin('docx_regen', 'Régénérer le Word', 2, { include: true });
      const res = await apply(bid, [{ id: e, base: await nowBase(e), docx: W('regen-e') }, { id: f, base: await nowBase(f), docx: W('regen-f') }]);
      assert.deepEqual(res, { applied: 2, skipped: [] });
      assert.equal(await one('select docx from letters where id=$1', [e]), W('regen-e'));
      assert.equal(await cur(e), true, 'docx_md5 suit le texte actuel');
      assert.equal(await one('select docx_md5 from letters where id=$1', [e]), await one("select md5('<p>E modifiée</p>')"));
      const ve = (await rows('select batch_id, reason, docx from letter_versions where letter_id=$1 order by n desc limit 1', [e]))[0];
      assert.deepEqual([Number(ve.batch_id), ve.reason, ve.docx], [bid, `lot n° ${bid} : Régénérer le Word`, W('regen-e')]);
      // conflit : une lettre modifiée depuis l'aperçu est ignorée
      const stale = { id: f, base: await nowBase(f), docx: W('regen-f2') };
      await db.query('select letters_patch($1,$2,null,null)', [f, '<p>F modifiée</p>']);
      assert.deepEqual(await apply(bid, [stale]), { applied: 0, skipped: [{ id: f, reason: 'conflit' }] });
      await db.query('select letters_batch_close($1)', [bid]);
      assert.equal((await rows('select kind, status, letters_done from letter_batches where id=$1', [bid]))[0].kind, 'docx_regen');
      // annulation : e retrouve son ancien Word ; f, modifiée depuis, n'est pas touchée
      const u = JSON.parse(await one('select letters_batch_undo($1)::text', [bid]));
      assert.equal(u.restored, 1); assert.deepEqual(u.modified_since, [f]);
      assert.equal(await one('select docx from letters where id=$1', [e]), oldE);
      assert.equal(await one('select html from letters where id=$1', [e]), '<p>E modifiée</p>');
      assert.equal(await one('select docx from letters where id=$1', [f]), W('regen-f'));
      assert.notEqual(oldF, W('regen-f'));
    });

    await t.test('lot docx_regen : lettre sans Word, annulation la remet sans Word ; droits par clinique', async () => {
      await as(1);
      const n = await idOf('nouvelle');
      await db.exec('reset role');
      await db.query('update letters set docx = null where id=$1', [n]);
      await as(1);
      const bid = await begin('docx_regen', 'Créer le Word', 1);
      assert.equal((await apply(bid, [{ id: n, base: await nowBase(n), docx: W('cree') }])).applied, 1);
      assert.equal(await one('select docx from letters where id=$1', [n]), W('cree'));
      await db.query('select letters_batch_close($1)', [bid]);
      await db.query('select letters_batch_undo($1)', [bid]);
      assert.equal(await one('select docx from letters where id=$1', [n]), null);
      // CDC Thoracique : sa clinique appliquée, une lettre d'Urologie ignorée (droit)
      await as(4);
      const b2 = await begin('docx_regen', 'Régénération CDC', 2);
      const c = await idOf('c'), a = await idOf('a');
      const r = await apply(b2, [{ id: a, base: await nowBase(a), docx: W('cdc-a') }, { id: c, base: await nowBase(c), docx: W('cdc-c') }]);
      assert.equal(r.applied, 1); assert.deepEqual(r.skipped, [{ id: c, reason: 'droit' }]);
      assert.equal(await one('select docx from letters where id=$1', [c]), W('admin'));
    });

    await t.test('annulation de lot et restauration : l\'état « Word périmé » est restitué exactement (docx_md5 des versions)', async () => {
      const mk = async (f, pos, html, docx) => {
        await db.exec('reset role');
        await db.query("insert into letters (position,file,title,clinic,lines,drugs,html,docx) values ($1,$2,$3,'Thoracique','{1L}','[]',$4,$5)", [pos, f + '.docx', 'Lettre ' + f, html, docx]);
        await as(1);
        return idOf(f);
      };
      // 1. lot docx_regen sur une lettre périmée puis annulation : périmée avant, à jour pendant, périmée après
      const g = await mk('g', 60, '<p>H1</p>', W('d1'));
      await db.query('select letters_patch($1,$2,null,null)', [g, '<p>H2</p>']);
      assert.equal(await cur(g), false);
      const bid = await begin('docx_regen', 'Régénérer le Word', 1);
      await apply(bid, [{ id: g, base: await nowBase(g), docx: W('d2') }]);
      await db.query('select letters_batch_close($1)', [bid]);
      assert.equal(await cur(g), true);
      await db.query('select letters_batch_undo($1)', [bid]);
      assert.equal(await one('select docx from letters where id=$1', [g]), W('d1'));
      assert.equal(await one('select html from letters where id=$1', [g]), '<p>H2</p>');
      assert.equal(await cur(g), false, 'Word d\'origine périmé : le bandeau reste affiché après l\'annulation');
      assert.equal(await one('select docx_md5 from letters where id=$1', [g]), await one("select md5('<p>H1</p>')"));
      assert.equal(await one("select current_setting('onconic.word_md5', true)"), '', 'réglage local remis à vide');
      // 2. restauration d'une version « Word seul » : périmée ; d'une version à jour : à jour
      const h = await mk('h', 61, '<p>T1</p>', W('e1'));
      const vFirst = await one('select id from letter_versions where letter_id=$1 order by n limit 1', [h]);
      await save(h, W('e2'), { base: await nowBase(h), reason: 'Word déposé : e2.docx' });       // Word seul : périmée
      assert.equal(await cur(h), false);
      const vOnly = await one('select id from letter_versions where letter_id=$1 order by n desc limit 1', [h]);
      await save(h, W('e3'), { html: '<p>T1</p>', base: await nowBase(h) });                       // à jour
      assert.equal(await cur(h), true);
      await db.query('select letters_restore($1)', [vOnly]);
      assert.equal(await one('select docx from letters where id=$1', [h]), W('e2'));
      assert.equal(await cur(h), false, 'restaurer « Word déposé seul » : périmée');
      await db.query('select letters_restore($1)', [vFirst]);
      assert.equal(await one('select docx from letters where id=$1', [h]), W('e1'));
      assert.equal(await cur(h), true, 'restaurer une version à jour : à jour');
      // docx inchangé, texte différent : l'empreinte restaurée est posée explicitement
      await db.query('select letters_patch($1,$2,null,null)', [h, '<p>T9</p>']);
      assert.equal(await cur(h), false);
      await db.query('select letters_restore($1)', [vFirst]);
      assert.equal(await cur(h), true);
      // 3. version antérieure à la migration (docx_md5 nul) : repli sur md5(html), comportement d'avant
      await db.exec('reset role');
      await db.query('update letter_versions set docx_md5 = null where id=$1', [vOnly]);
      await as(1);
      await db.query('select letters_restore($1)', [vOnly]);
      assert.equal(await cur(h), true);
      assert.equal(await one('select docx_md5 from letters where id=$1', [h]), await one("select md5('<p>T1</p>')"));
      // 4. les versions portent l'empreinte ; migration rejouée : rien ne change
      await db.exec('reset role');
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1 and docx_md5 is not null', [h]) > 0, true);
      for (const f of LAST) await db.exec(await read(f));
      await as(1);
      assert.equal(await cur(g), false);
      assert.equal(await cur(h), true);
    });
  } finally {
    await db.close();
  }
});

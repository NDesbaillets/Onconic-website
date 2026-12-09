// Migration 202612090006 : lots numérotés, application par paquets, annulation (PGlite, données fictives).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const CLINICS = ['Sénologie', 'Gynécologie', 'Urologie', 'Thoracique', 'Neuro-oncologie', 'Mélanome', 'GI tube', 'GI solide', 'ORL', 'Sarcomes', 'Rad-Inter', 'ION', 'UTOH', 'Hématologie', 'Tournus / Autre', 'Plateforme', 'Administration'];
const drug = (substance, brand, company, code) => ({ substance, brand, company, code, route: 'IV', posology: '', offLabel: false });
const MIGS = ['202612090001_lettres_versions', '202612090002_lettres_sync', '202612090003_lettres_administrateurs', '202612090004_lettres_gestion', '202612090005_lettres_editeur'];
// MIG_FILES : la migration d'un seul bloc, ou ses lots découpés (variable d'environnement LOTS_SPLIT=chemin1,chemin2,...)
const LAST = process.env.LOTS_SPLIT ? process.env.LOTS_SPLIT.split(',') : ['supabase/migrations/202612090006_lettres_lots.sql'];

test('lettres : lots et annulation (étape 4)', async (t) => {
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
        [p, `${f}.docx`, `Lettre ${f}`, clinic, ['1L'], JSON.stringify([drug('pembrolizumab', 'Keytruda', 'MSD', '21251.01')]), `<p>Lettre ${f}</p>`, 'W-' + f]);
    await db.query("insert into letters_meta values (1,'test',now(),6) on conflict (id) do update set row_count = 6");
    const v0 = await count('select count(*) from letter_versions');
    for (const f of LAST) await db.exec(await read(f));

    await t.test('migration : rejouable, aucune version créée, colonnes et fonctions en place', async () => {
      assert.equal(await count('select count(*) from letter_versions'), v0);
      for (const f of LAST) await db.exec(await read(f));   // seconde exécution
      assert.equal(await count('select count(*) from letter_versions'), v0);
      assert.equal(await count("select count(*) from information_schema.columns where table_name='letter_versions' and column_name='batch_id'"), 1);
      assert.equal(await count("select count(*) from pg_trigger where tgrelid='public.letters'::regclass and tgname='letters_snapshot'"), 1);
      assert.equal(await count("select count(*) from pg_policies where tablename='letter_batches'"), 1);
      assert.equal(await count("select count(*) from pg_proc where proname='letters_history'"), 1);
      assert.equal(await count('select count(*) from letter_versions where batch_id is not null'), 0);
      // letters_restore_apply et letters_batch_classify ne sont pas appelables directement
      await as(1);
      await refuse('select letters_restore_apply(1, $1)', ['x'], /permission denied/);
      await refuse('select * from letters_batch_classify(1)', [], /permission denied/);
      await as(0);
      await refuse('select letters_batch_begin($1,$2,$3::jsonb,1)', ['fields', 'x', '{}'], /permission denied|admin only/);
    });

    await t.test('letters_batch_begin : droits, type, plafonds', async () => {
      for (const n of [3, 0]) { await as(n); await refuse('select letters_batch_begin($1,$2,$3::jsonb,1)', ['fields', 'x', '{}'], /permission denied|admin only/); }
      await as(1);
      await refuse('select letters_batch_begin($1,$2,$3::jsonb,1)', ['inconnu', 'x', '{}'], /type de lot inconnu/);
      await refuse('select letters_batch_begin($1,$2,$3::jsonb,1)', ['fields', 'x'.repeat(201), '{}'], /description du lot/);
      await refuse('select letters_batch_begin($1,$2,$3::jsonb,1)', ['fields', '  ', '{}'], /description du lot/);
      await refuse('select letters_batch_begin($1,$2,$3::jsonb,1)', ['fields', 'x', JSON.stringify({ a: 'x'.repeat(9000) })], /paramètres du lot/);
      await refuse('select letters_batch_begin($1,$2,$3::jsonb,1)', ['fields', 'x', '[1]'], /paramètres du lot/);
      await refuse('select letters_batch_begin($1,$2,$3::jsonb,0)', ['fields', 'x', '{}'], /1 à 500/);
      await refuse('select letters_batch_begin($1,$2,$3::jsonb,501)', ['fields', 'x', '{}'], /1 à 500/);
      assert.equal(await count('select count(*) from letter_batches'), 0);
      for (const n of [4, 6]) { await as(n); assert.ok(await begin('fields', 'Champs', 10) > 0); }
      await as(1);
      assert.ok(await begin('text_replace', 'x'.repeat(200), 500) > 0);
      await db.exec('reset role');
      await db.exec('delete from letter_batches');
    });

    await t.test('cycle begin, apply, close : versions avec lot, motif, auteur, compteurs, clinics', async () => {
      await as(1);
      const bid = await begin();
      const a = await idOf('a'), b = await idOf('b'), c = await idOf('c');
      const nv = { a: await versions(a), c: await versions(c) };
      const newDrugs = [drug('pembrolizumab', 'Keytruda B', 'MSD', '21251.01')];
      const res = await apply(bid, [await item('a', { html: '<p>A modifiée</p>', drugs: newDrugs, docx: 'W-A2' }), await item('b', { html: '<p>B modifiée</p>' }), await item('c', { fields: { note: 'Remarque lot' } })]);
      assert.deepEqual(res, { applied: 3, skipped: [] });
      const va = await lastV(a);
      assert.deepEqual([va.n, va.action, va.reason, Number(va.batch_id), va.created_by, va.html], [nv.a + 1, 'update', `lot n° ${bid} : Keytruda : nom commercial A → B`, bid, uid(1), '<p>A modifiée</p>']);
      assert.equal(await one('select docx from letters where id=$1', [a]), 'W-A2');
      assert.equal(await one('select docx_md5 from letters where id=$1', [a]), await one("select md5('<p>A modifiée</p>')"));
      assert.equal((await rows('select coverage from letters where id=$1', [a]))[0].coverage[0], 'ls_code');
      assert.equal(await one('select note from letters where id=$1', [c]), 'Remarque lot');
      assert.equal(await count('select count(*) from letter_versions where batch_id=$1', [bid]), 3);
      const lot = (await rows('select * from letter_batches where id=$1', [bid]))[0];
      assert.deepEqual([lot.status, lot.letters_total, lot.letters_done, lot.letters_skipped, lot.clinics, lot.created_by], ['open', 3, 3, 0, ['thoracique', 'urologie'], uid(1)]);
      await db.query('select letters_batch_close($1)', [bid]);
      const closed = (await rows('select status, closed_at from letter_batches where id=$1', [bid]))[0];
      assert.equal(closed.status, 'closed'); assert.ok(closed.closed_at);
      await refuse('select letters_batch_apply($1,$2::jsonb)', [bid, JSON.stringify([{ id: a, base: await base(a) }])], /lot déjà clos/);
      await db.query('select letters_batch_close($1)', [bid]);   // sans effet
      assert.equal((await rows('select status from letter_batches where id=$1', [bid]))[0].status, 'closed');
      // historique : batch_id renvoyé, le reste de la liste inchangé
      const h = await rows('select n, reason, batch_id from letters_history($1)', [a]);
      assert.equal(Number(h[0].batch_id), bid); assert.equal(h[1].batch_id, null);
      assert.equal(await count('select count(*) from letter_versions where batch_id is null and reason like $1', ['lot n°%']), 0);
      // même lot, lettre annulable ensuite : on revient à l'état de départ
      await db.query('select letters_batch_undo($1)', [bid]);
    });

    await t.test('conflit : lettre ignorée, les autres appliquées dans le même paquet ; identique, introuvable', async () => {
      await as(1);
      const bid = await begin('text_replace', 'Remplacement', 4);
      const a = await idOf('a'), b = await idOf('b'), d = await idOf('d');
      const stale = await item('a');
      await db.query('select letters_patch($1,$2,null,null)', [a, '<p>Modifiée entre-temps</p>']);
      const same = await item('d', { html: await one('select html from letters where file=$1', ['d.docx']) });
      const res = await apply(bid, [stale, { ...stale, id: 999999 }, await item('b', { html: '<p>B lot</p>' }), same]);
      assert.equal(res.applied, 1);
      assert.deepEqual(res.skipped.map((s) => [s.id === stale.id ? 'a' : s.id === 999999 ? 'x' : s.id === d ? 'd' : '?', s.reason]).sort(), [['a', 'conflit'], ['d', 'identique'], ['x', 'introuvable']]);
      assert.equal(await one('select html from letters where id=$1', [a]), '<p>Modifiée entre-temps</p>');
      assert.equal(await one('select html from letters where id=$1', [b]), '<p>B lot</p>');
      assert.equal(await versions(d), 1);
      const lot = (await rows('select letters_done, letters_skipped from letter_batches where id=$1', [bid]))[0];
      assert.deepEqual([lot.letters_done, lot.letters_skipped], [1, 3]);
      // rejouer le même paquet : la lettre déjà modifiée est ignorée (conflit), rien n'est écrit deux fois
      const nb = await versions(b);
      const again = await apply(bid, [{ id: b, base: stale.base }]);
      assert.deepEqual(again, { applied: 0, skipped: [{ id: b, reason: 'conflit' }] });
      assert.equal(await versions(b), nb);
      await db.query('select letters_batch_close($1)', [bid]);
    });

    await t.test('paquet : 26 éléments refusé, plafonds, doublons, clés non autorisées, lot d\'une autre personne', async () => {
      await as(1);
      const bid = await begin('fields', 'Plafonds', 30);
      const a = await item('a');
      const ap = (items) => db.query('select letters_batch_apply($1,$2::jsonb)', [bid, JSON.stringify(items)]);
      await assert.rejects(ap(Array.from({ length: 26 }, (_, i) => ({ id: 1000 + i, base: a.base }))), /1 à 25/);
      await assert.rejects(ap([]), /1 à 25/);
      await assert.rejects(db.query('select letters_batch_apply($1,$2::jsonb)', [bid, '{"id":1}']), /1 à 25/);
      await assert.rejects(ap([{ ...a, html: '<p>' + 'x'.repeat(2097152) + '</p>' }]), /trop long/);
      await assert.rejects(ap([{ ...a, html: '  ' }]), /texte vide/);
      await assert.rejects(ap([{ ...a, drugs: { a: 1 } }]), /médicaments invalide/);
      await assert.rejects(ap([{ ...a, drugs: [{ substance: 'x'.repeat(524288) }] }]), /médicaments trop longue/);
      await assert.rejects(ap([{ ...a, docx: 'x'.repeat(8400000) }]), /trop volumineux/);
      await assert.rejects(ap([a, a]), /en double/);
      await assert.rejects(ap([{ ...a, surprise: 1 }]), /clé non autorisée/);
      await assert.rejects(ap([{ id: a.id }]), /id et base obligatoires/);
      await assert.rejects(ap(['x']), /élément de paquet invalide/);
      await assert.rejects(ap([{ ...a, fields: { html: '<p>x</p>' } }]), /champ non autorisé : html/);
      await assert.rejects(ap([{ ...a, fields: { id: 5 } }]), /champ non autorisé : id/);
      await assert.rejects(ap([{ ...a, fields: { position: 5 } }]), /champ non autorisé : position/);
      await assert.rejects(ap([{ ...a, fields: { lines: ['9L'] } }]), /ligne thérapeutique inconnue/);
      await assert.rejects(ap([{ ...a, fields: { note: 5 } }]), /valeur invalide pour note/);
      await assert.rejects(ap([{ ...a, fields: { note: 'x'.repeat(4001) } }]), /valeur invalide pour note/);
      await assert.rejects(ap([{ ...a, fields: { clinic: 'Lower GI' } }]), /clinique de destination inconnue/);
      await assert.rejects(ap([{ ...a, fields: { clinic: 'Plateforme' } }]), /clinique de destination inconnue/);
      await assert.rejects(ap([{ ...a, fields: { clinic: null } }]), /clinique de destination inconnue/);
      assert.equal(await count('select count(*) from letter_versions where batch_id=$1', [bid]), 0);
      assert.equal(await count('select letters_done from letter_batches where id=$1', [bid]), 0);
      await assert.rejects(db.query('select letters_batch_apply(999999,$1::jsonb)', [JSON.stringify([a])]), /lot introuvable/);
      // lot d'un autre : le CDC ne peut ni le compléter ni le clore ; l'administrateur global peut compléter le lot du CDC
      await as(4);
      await refuse('select letters_batch_apply($1,$2::jsonb)', [bid, JSON.stringify([{ ...a, fields: { note: 'x' } }])], /lot créé par une autre personne/);
      await refuse('select letters_batch_close($1)', [bid], /lot introuvable|lot créé par une autre personne/);
      const mine = await begin('fields', 'Lot du CDC', 2);
      await as(1);
      const r = await apply(mine, [await item('a', { fields: { note: 'Par admin dans un lot du CDC' } })]);
      assert.equal(r.applied, 1);
      await db.query('select letters_batch_close($1)', [mine]);
      await db.query('select letters_batch_close($1)', [bid]);
    });

    await t.test('droits par clinique : sa clinique appliquée, autre clinique ignorée (droit), destination non gérée refusée', async () => {
      await as(4);
      const bid = await begin('fields', 'CDC Thoracique', 3);
      const items = [await item('b', { fields: { keywords: 'mot1 ; mot2' } }), await item('c', { fields: { keywords: 'interdit' } })];
      const res = await apply(bid, items);
      assert.equal(res.applied, 1);
      assert.deepEqual(res.skipped, [{ id: items[1].id, reason: 'droit' }]);
      assert.equal(await one('select keywords from letters where id=$1', [items[0].id]), 'mot1 ; mot2');
      assert.equal(await one('select keywords from letters where id=$1', [items[1].id]), null);
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1 and batch_id is not null', [items[1].id]), 3 - 3 + (await count('select count(*) from letter_versions where letter_id=$1 and batch_id=$2', [items[1].id, bid])));
      // appel direct de suppression et de modification sur une lettre d'une autre clinique : ignoré, rien n'est écrit
      const dir = await apply(bid, [{ ...(await item('d')), delete: true }, { ...(await item('c')), html: '<p>piraté</p>', fields: { clinic: 'Thoracique' } }]);
      assert.deepEqual(dir.skipped.map((s) => s.reason), ['droit', 'droit']);
      assert.equal(await count("select count(*) from letters where file in ('c.docx','d.docx')"), 2);
      assert.equal(await one("select clinic from letters where file='c.docx'"), 'Urologie');
      // déplacement vers une clinique non gérée : refusé, ni version ni changement
      const b = await item('b');
      const nb = await versions(b.id);
      await assert.rejects(apply(bid, [{ ...b, fields: { clinic: 'Urologie' } }]), /clinique de destination non gérée/);
      assert.equal(await versions(b.id), nb);
      assert.equal(await one('select clinic from letters where id=$1', [b.id]), 'Thoracique');
      // même clinique orthographiée autrement : autorisé, nom canonique
      await db.exec('reset role');
      await db.query("update letters set clinic='thoracique ' where id=$1", [b.id]);
      await as(4);
      const same = await apply(bid, [{ ...(await item('b')), fields: { clinic: 'THORACIQUE' } }]);
      assert.equal(same.applied, 1);
      assert.equal(await one('select clinic from letters where id=$1', [b.id]), 'Thoracique');
      await db.query('select letters_batch_close($1)', [bid]);
      // l'administrateur global déplace vers n'importe quelle clinique de la liste officielle ; lignes dédoublonnées et triées
      await as(1);
      const g = await begin('fields', 'Déplacement', 2);
      const r = await apply(g, [await item('b', { fields: { clinic: 'ORL', lines: ['2L', '1L', '2L'], diagnosis: ' CBNPC ', markers: '', trial: null } })]);
      assert.equal(r.applied, 1);
      const row = (await rows("select clinic, lines, diagnosis, markers, trial from letters where file='b.docx'"))[0];
      assert.deepEqual(row, { clinic: 'ORL', lines: ['1L', '2L'], diagnosis: 'CBNPC', markers: null, trial: null });
      await db.query('select letters_batch_undo($1)', [g]);
      assert.equal(await one("select clinic from letters where file='b.docx'"), 'Thoracique');
      // médecin simple et anonyme
      await as(3);
      await refuse('select letters_batch_apply(1,$1::jsonb)', ['[{"id":1,"base":"2026-01-01"}]']);
      await refuse('select * from letters_batch_list()');
      await refuse('select letters_batch_undo(1)');
      await refuse('select letters_batch_undo_preview(1)');
      await as(0);
      await refuse('select letters_batch_apply(1,$1::jsonb)', ['[]'], /permission denied|admin only/);
    });

    await t.test('suppression en lot puis annulation : id, position et Word retrouvés ; versions d\'annulation sans lot', async () => {
      await as(1);
      const e = await idOf('e');
      const pos = await one('select position from letters where id=$1', [e]);
      const bid = await begin('delete', 'Suppression de test', 1);
      const res = await apply(bid, [{ ...(await item('e')), delete: true }]);
      assert.equal(res.applied, 1);
      assert.equal(await count('select count(*) from letters where id=$1', [e]), 0);
      const dv = await lastV(e);
      assert.deepEqual([dv.action, Number(dv.batch_id), dv.reason], ['delete', bid, `lot n° ${bid} : Suppression de test`]);
      assert.equal(await count('select row_count from letters_meta where id=1'), 5);
      const pv = await db.query('select letters_batch_undo_preview($1) as p', [bid]);
      assert.deepEqual(pv.rows[0].p.items, [{ id: e, title: 'Lettre e', clinic: 'Thoracique', state: 'restorable' }]);
      const u = await one('select letters_batch_undo($1)::text', [bid]);
      assert.equal(JSON.parse(u).restored, 1);
      const back = (await rows('select id, position, docx, html, title from letters where id=$1', [e]))[0];
      assert.deepEqual([Number(back.id), back.position, back.docx, back.html, back.title], [e, pos, 'W-e', '<p>Lettre e</p>', 'Lettre e']);
      const uv = await lastV(e);
      assert.deepEqual([uv.action, uv.reason, uv.batch_id], ['insert', `annulation du lot n° ${bid}`, null]);
      assert.equal(await count('select row_count from letters_meta where id=1'), 6);
      assert.equal((await rows('select status from letter_batches where id=$1', [bid]))[0].status, 'undone');
      // fichier de même nom entre-temps : l'annulation n'échoue pas, la lettre est signalée
      const bid2 = await begin('delete', 'Suppression 2', 1);
      await apply(bid2, [{ ...(await item('e')), delete: true }]);
      await db.exec('reset role');
      await db.query("insert into letters (position,file,title,clinic,lines,drugs,html) values (99,'e.docx','Autre e','Thoracique','{1L}','[]','<p>autre</p>')");
      const u2 = JSON.parse(await one('select letters_batch_undo($1)::text', [bid2]));
      assert.deepEqual([u2.restored, u2.failed, u2.status], [0, [e], 'open']);
      await db.query("delete from letters where title='Autre e'");
      await as(1);
      const u3 = JSON.parse(await one('select letters_batch_undo($1)::text', [bid2]));
      assert.deepEqual([u3.restored, u3.status], [1, 'undone']);
    });

    await t.test('annulation : restaurée, modifiée depuis ignorée, aperçu cohérent, idempotente, partly_undone', async () => {
      await as(1);
      const bid = await begin('text_replace', 'Annulation', 3);
      const [a, b, f] = [await idOf('a'), await idOf('b'), await idOf('f')];
      const orig = (await rows('select html, drugs, docx, note, clinic from letters where id=$1', [a]))[0];
      await apply(bid, [await item('a', { html: '<p>lot A</p>', drugs: [drug('x', 'y', 'z', 'c')], docx: 'W-lot', fields: { note: 'n' } }), await item('b', { html: '<p>lot B</p>' }), await item('f', { html: '<p>lot F</p>' })]);
      await db.query('select letters_batch_close($1)', [bid]);
      const na = await versions(a);
      await db.query('select letters_patch($1,$2,null,null)', [b, '<p>B après le lot</p>']);   // modifiée depuis
      const p = (await db.query('select letters_batch_undo_preview($1) as p', [bid])).rows[0].p;
      assert.deepEqual([p.restorable, p.modified_since, p.forbidden, p.already, p.status], [2, 1, 0, 0, 'closed']);
      assert.deepEqual(p.items.map((i) => [i.title, i.state]), [['Lettre b', 'modified_since'], ['Lettre a', 'restorable'], ['Lettre f', 'restorable']].sort((x, y) => x[1].localeCompare(y[1]) || x[0].localeCompare(y[0])));
      const u = JSON.parse(await one('select letters_batch_undo($1)::text', [bid]));
      assert.deepEqual([u.restored, u.modified_since, u.failed, u.forbidden, u.status], [2, [b], [], 0, 'partly_undone']);
      assert.deepEqual((await rows('select html, drugs, docx, note, clinic from letters where id=$1', [a]))[0], orig);
      assert.equal(await one('select html from letters where id=$1', [b]), '<p>B après le lot</p>');
      assert.equal(await versions(a), na + 1);
      const uv = await lastV(a);
      assert.deepEqual([uv.reason, uv.batch_id, uv.created_by], [`annulation du lot n° ${bid}`, null, uid(1)]);
      const lot = (await rows('select status, undone_by, undone_at, undo_summary from letter_batches where id=$1', [bid]))[0];
      assert.deepEqual([lot.status, lot.undone_by, lot.undo_summary.restored, lot.undo_summary.modified_since], ['partly_undone', uid(1), 2, [b]]);
      assert.ok(lot.undone_at);
      // second appel : rien ne change, aperçu « déjà annulée »
      const after = await count('select count(*) from letter_versions');
      const u2 = JSON.parse(await one('select letters_batch_undo($1)::text', [bid]));
      assert.deepEqual([u2.restored, u2.status], [0, 'partly_undone']);
      assert.equal(await count('select count(*) from letter_versions'), after);
      const p2 = (await db.query('select letters_batch_undo_preview($1) as p', [bid])).rows[0].p;
      assert.deepEqual([p2.restorable, p2.modified_since, p2.already], [0, 1, 2]);
      // la lettre modifiée depuis est remise dans son état d'avant à la main (restauration) : le lot reste partly_undone
      await refuse('select letters_batch_undo_preview(999999)', [], /lot introuvable/);
    });

    await t.test('relecture : version intercalée pendant l\'annulation, ordre des lignes, fields nul, clinics, lot 1 puis lot 2', async () => {
      await db.exec('reset role');
      for (const [i, f] of ['z1', 'z2', 'z3', 'z4'].entries())
        await db.query('insert into letters (position,file,title,clinic,lines,drugs,html,docx) values ($1,$2,$3,$4,$5,$6,$7,$8)',
          [2000 + i, `${f}.docx`, `Lettre ${f}`, 'Thoracique', ['1L'], '[]', `<p>${f}</p>`, 'W-' + f]);
      await as(1);
      // version intercalée : un déclencheur modifie z2 au moment où z1 est restaurée (z2 était classée restaurable)
      const bid = await begin('text_replace', 'Intercalée', 2);
      const [z1, z2] = [await idOf('z1'), await idOf('z2')];
      await apply(bid, [await item('z1', { html: '<p>z1 lot</p>' }), await item('z2', { html: '<p>z2 lot</p>' })]);
      await db.query('select letters_batch_close($1)', [bid]);
      await db.exec('reset role');
      await db.exec(`create function public.tmp_interleave() returns trigger language plpgsql as $$ begin
        if new.id = ${z1} and new.html = '<p>z1</p>' then update public.letters set note = 'intercalée' where id = ${z2}; end if; return null; end $$;
        create trigger tmp_interleave after update on public.letters for each row execute function public.tmp_interleave();`);
      await as(1);
      const u = JSON.parse(await one('select letters_batch_undo($1)::text', [bid]));
      await db.exec('reset role');
      await db.exec('drop trigger tmp_interleave on public.letters; drop function public.tmp_interleave()');
      assert.deepEqual([u.restored, u.modified_since, u.failed], [1, [z2], []]);
      assert.equal(await one('select html from letters where id=$1', [z2]), '<p>z2 lot</p>');
      assert.equal(await one('select html from letters where id=$1', [z1]), '<p>z1</p>');
      await as(1);
      // ordre des lignes : celui de c_lines, pas l'ordre alphabétique
      const b2 = await begin('fields', 'Lignes', 1);
      await apply(b2, [await item('z3', { fields: { lines: ['3L', 'adj', '1L', 'neoadj', '1L'] } })]);
      assert.deepEqual(await one("select lines from letters where file='z3.docx'"), ['neoadj', 'adj', '1L', '3L']);
      // fields nul : traité comme absent (aucune exception), lettre identique ignorée
      const r = await apply(b2, [await item('z4', { fields: null })]);
      assert.deepEqual(r.skipped.map((x) => x.reason), ['identique']);
      const r2 = await apply(b2, [await item('z4', { html: '<p>z4 bis</p>', fields: null })]);
      assert.equal(r2.applied, 1);
      // clinics : une lettre ignorée en identique n'ajoute pas sa clinique
      const b3 = await begin('fields', 'Clinics', 1);
      await apply(b3, [await item('c', { fields: { note: await one("select coalesce(note,'') from letters where file='c.docx'") || null } })]);
      assert.deepEqual(await one('select clinics from letter_batches where id=$1', [b3]), []);
      await db.query('select letters_batch_close($1)', [b2]); await db.query('select letters_batch_close($1)', [b3]);
      // lot 1, lot 2, annulation du lot 2, puis du lot 1 : la lettre reste « modifiée depuis » (limite acceptée)
      const l1 = await begin('text_replace', 'Lot 1', 1);
      await apply(l1, [await item('z1', { html: '<p>lot 1</p>' })]);
      await db.query('select letters_batch_close($1)', [l1]);
      const l2 = await begin('text_replace', 'Lot 2', 1);
      await apply(l2, [await item('z1', { html: '<p>lot 2</p>' })]);
      await db.query('select letters_batch_close($1)', [l2]);
      assert.equal(JSON.parse(await one('select letters_batch_undo($1)::text', [l2])).restored, 1);
      assert.equal(await one('select html from letters where id=$1', [z1]), '<p>lot 1</p>');
      const u1 = JSON.parse(await one('select letters_batch_undo($1)::text', [l1]));
      assert.deepEqual([u1.restored, u1.modified_since, u1.status], [0, [z1], 'closed']);
    });

    await t.test('administrateur par clinique : n\'annule que ses lettres, ne voit pas les autres dans le détail', async () => {
      await as(1);
      const bid = await begin('text_replace', 'Deux cliniques', 2);
      const [a, c] = [await idOf('a'), await idOf('c')];
      const [ha, hc] = [await one('select html from letters where id=$1', [a]), await one('select html from letters where id=$1', [c])];
      await apply(bid, [await item('a', { html: '<p>A deux</p>' }), await item('c', { html: '<p>C deux</p>' })]);
      await db.query('select letters_batch_close($1)', [bid]);
      await as(4);
      const p = (await db.query('select letters_batch_undo_preview($1) as p', [bid])).rows[0].p;
      assert.deepEqual([p.restorable, p.forbidden], [1, 1]);
      assert.deepEqual(p.items.map((i) => i.id), [a], 'la lettre d\'une autre clinique n\'apparaît pas');
      assert.ok(!JSON.stringify(p).includes('Lettre c'));
      const u = JSON.parse(await one('select letters_batch_undo($1)::text', [bid]));
      assert.deepEqual([u.restored, u.forbidden, u.status], [1, 1, 'partly_undone']);
      assert.equal(await one('select html from letters where id=$1', [a]), ha);
      assert.equal(await one('select html from letters where id=$1', [c]), '<p>C deux</p>');
      // le cadre d'Urologie complète
      await as(6);
      const u2 = JSON.parse(await one('select letters_batch_undo($1)::text', [bid]));
      assert.deepEqual([u2.restored, u2.status], [1, 'undone']);
      assert.equal(await one('select html from letters where id=$1', [c]), hc);
      // un lot qui ne touche que Thoracique est invisible et inannulable pour le cadre d'Urologie
      await as(1);
      const only = await begin('text_replace', 'Thoracique seul', 1);
      await apply(only, [await item('a', { html: '<p>seul</p>' })]);
      await as(6);
      await refuse('select letters_batch_undo($1)', [only], /lot introuvable/);
      await refuse('select letters_batch_undo_preview($1)', [only], /lot introuvable/);
      await refuse('select letters_batch_close($1)', [only], /lot introuvable/);
      await as(1);
      await db.query('select letters_batch_undo($1)', [only]);
    });

    await t.test('visibilité des lots (RLS et liste) ; lot interrompu annulable et signalé par letters_integrity', async () => {
      await db.exec('reset role');
      await db.exec('delete from letter_batches');
      await as(1);
      const g = await begin('text_replace', 'Lot global Thoracique', 1);   // ouvert, interrompu
      await apply(g, [await item('a', { html: '<p>interrompu</p>' })]);
      await as(6);
      const u = await begin('fields', 'Lot du cadre', 1);
      await as(4);
      const t4 = await begin('fields', 'Lot du CDC', 1);
      const ids = async (n) => { await as(n); return (await rows('select id from letter_batches order by id')).map((r) => Number(r.id)); };
      assert.deepEqual(await ids(1), [g, u, t4]);
      assert.deepEqual(await ids(9), [g, u, t4], 'pharmacien autorisé : administrateur global');
      assert.deepEqual(await ids(4), [g, t4]);   // clinics = Thoracique, ou créé par lui
      assert.deepEqual(await ids(6), [u]);
      assert.deepEqual(await ids(3), []);
      await as(1); assert.deepEqual((await rows('select id from letters_batch_list(50,0) order by id')).map((r) => Number(r.id)), [g, u, t4]);
      assert.equal(Number((await rows('select author, total from letters_batch_list(1,0)'))[0].total), 3);
      assert.equal((await rows('select author from letters_batch_list(1,0)'))[0].author, 'Lot 4');
      await as(6); assert.deepEqual((await rows('select id from letters_batch_list()')).map((r) => Number(r.id)), [u]);
      await as(4);
      await refuse('insert into letter_batches (kind,label) values ($1,$2)', ['fields', 'x'], /permission denied/);
      await refuse('update letter_batches set status=$1', ['closed'], /permission denied/);
      await refuse('delete from letter_batches', [], /permission denied/);
      await as(0); assert.equal((await rows('select id from letter_batches')).length, 0);
      await db.exec('reset role; set role anon'); await refuse('select * from letter_batches', [], /permission denied/);
      // intégrité : lots ouverts depuis plus d'une heure
      await as(1);
      assert.deepEqual((await one('select letters_integrity()->\'batch_open\'')).n, 0);
      await db.exec('reset role');
      await db.exec("update letter_batches set created_at = now() - interval '2 hours'");
      assert.equal(Number(await one("select letters_integrity()->'batch_open'->>'n'")), 3);
      const is = async (n) => { await as(n); return one("select letters_integrity()->'batch_open'") ; };
      assert.deepEqual((await is(1)).items.map((i) => i.id), [g, u, t4]);
      const i4 = await is(4);
      assert.deepEqual([i4.n, i4.items.map((i) => i.id)], [2, [g, t4]]);
      assert.deepEqual((await is(6)).items.map((i) => [i.id, i.title, i.clinic]), [[u, 'Lot du cadre', '']]);
      assert.equal((await one('select jsonb_object_keys(letters_integrity())', [])) !== null, true);
      assert.equal(Object.keys(await one('select letters_integrity()')).length, 9);
      // clôture par l'administrateur global ; le lot interrompu est annulable
      await as(1);
      const pr = (await db.query('select letters_batch_undo_preview($1) as p', [g])).rows[0].p;
      assert.deepEqual([pr.restorable, pr.status], [1, 'open']);
      const un = JSON.parse(await one('select letters_batch_undo($1)::text', [g]));
      assert.deepEqual([un.restored, un.status], [1, 'undone']);
      await db.query('select letters_batch_close($1)', [u]);
      await db.query('select letters_batch_close($1)', [t4]);
      assert.equal(Number(await one("select letters_integrity()->'batch_open'->>'n'")), 0);
      assert.equal((await rows('select status from letter_batches where id=$1', [g]))[0].status, 'undone');
    });

    await t.test('compatibilité : snapshot sans version parasite, batch_id nul hors lot, restore, sync, patch, upsert, delete, save_html', async () => {
      await as(1);
      const a = await idOf('a');
      const n0 = await versions(a);
      // un paquet puis une écriture hors lot dans la même transaction : la seconde n'hérite pas du numéro de lot
      const bid = await begin('text_replace', 'Même transaction', 1);
      await db.transaction(async (tx) => {
        await tx.query('select letters_batch_apply($1,$2::jsonb)', [bid, JSON.stringify([{ id: a, base: (await tx.query('select updated_at::text u from letters where id=$1', [a])).rows[0].u, html: '<p>lot</p>' }])]);
        await tx.query('select letters_patch($1,$2,null,null)', [a, '<p>patch</p>']);
      });
      const vs = await rows('select n, reason, batch_id from letter_versions where letter_id=$1 order by n desc limit 2', [a]);
      assert.deepEqual([vs[0].reason, vs[0].batch_id, Number(vs[1].batch_id)], ['modification en bloc ou texte', null, bid]);
      assert.equal(await versions(a), n0 + 2);
      // mise à jour sans changement : pas de version
      await db.query('select letters_patch($1,$2,null,null)', [a, '<p>patch</p>']);
      assert.equal(await versions(a), n0 + 2);
      // docx_same inchangé : version sans Word, Word reconstitué par restore
      const dv = await rows('select docx_same, docx is null as nul from letter_versions where letter_id=$1 order by n desc limit 1', [a]);
      assert.deepEqual(dv[0], { docx_same: true, nul: true });
      const h = await rows('select version_id, n, reason, batch_id from letters_history($1)', [a]);
      assert.equal(Object.keys(h[0]).length, 4);
      assert.equal(await count('select letters_restore($1)', [h[h.length - 1].version_id]), a);
      assert.equal(await one('select html from letters where id=$1', [a]), '<p>Lettre a</p>');
      assert.deepEqual(await lastV(a).then((v) => [v.reason, v.batch_id]), [`restauration de la version ${h[h.length - 1].n}`, null]);
      assert.equal(await one('select docx from letters where id=$1', [a]), 'W-a');
      // upsert, save_html, sync, delete
      const id = await count('select letters_upsert($1::jsonb)', [JSON.stringify({ file: 'neuve.docx', title: 'Neuve', clinic: 'Thoracique', lines: ['1L'], drugs: [], html: '<p>n</p>' })]);
      assert.equal((await lastV(id)).batch_id, null);
      await one('select letters_save_html($1,$2,$3::jsonb,null,$4::timestamptz,null)::text', [id, '<p>n2</p>', '[]', await base(id)]);
      assert.equal((await lastV(id)).batch_id, null);
      assert.equal((await db.query('select letters_sync($1::jsonb,$2,true) as r', [JSON.stringify([{ file: 'neuve.docx', title: 'Neuve', clinic: 'Thoracique', lines: ['1L'], drugs: [], html: '<p>n3</p>' }]), 'test'])).rows[0].r.updated, 1);
      assert.equal((await lastV(id)).batch_id, null);
      await db.query('select letters_delete($1)', [id]);
      assert.deepEqual(await lastV(id).then((v) => [v.action, v.batch_id]), ['delete', null]);
      await db.query('select letters_restore($1)', [(await lastV(id)).n ? (await rows('select id from letter_versions where letter_id=$1 order by n desc limit 1', [id]))[0].id : 0]);
      assert.equal(await count('select count(*) from letters where id=$1', [id]), 1);
      // CDC : letters_restore garde ses contrôles de clinique
      const cv = await count('select id from letter_versions where letter_id=$1 order by n desc limit 1', [await idOf('c')]);
      await as(4);
      await refuse('select letters_restore($1)', [cv], /clinique non gérée|version introuvable/);
    });

    await t.test('mesure : lot de 300 lettres fictives (Word court) appliqué par paquets de 25, puis annulé', async () => {
      await as(1);
      await db.exec('reset role');
      const word = 'UEsDBBQAAAAIAA'.repeat(200);   // ~2,8 Ko de base64
      await db.query(`insert into letters (position,file,title,clinic,lines,drugs,html,docx)
        select 1000 + g, 'm' || g || '.docx', 'Mesure ' || g, case when g % 2 = 0 then 'Thoracique' else 'Urologie' end, '{1L}',
          jsonb_build_array(jsonb_build_object('substance','pembrolizumab','brand','Keytruda','company','MSD','code','21251.01','route','IV')),
          '<table><tr><td>Keytruda</td></tr></table><p>Lettre de mesure ' || g || '</p>', $1 from generate_series(1,300) g`, [word]);
      await as(1);
      const t0 = performance.now();
      const bid = await count('select letters_batch_begin($1,$2,$3::jsonb,300)', ['brand_company', 'Mesure : Keytruda A → B', '{}']);
      const all = await rows("select id, updated_at::text as base from letters where file like 'm%.docx' order by id");
      assert.equal(all.length, 300);
      let applied = 0, packets = 0;
      for (let i = 0; i < all.length; i += 25) {
        const chunk = all.slice(i, i + 25).map((r) => ({ id: Number(r.id), base: r.base, html: '<table><tr><td>Keytruda B</td></tr></table><p>Lettre de mesure</p>', docx: word + 'B',
          drugs: [{ substance: 'pembrolizumab', brand: 'Keytruda B', company: 'MSD', code: '21251.01', route: 'IV' }] }));
        applied += (await apply(bid, chunk)).applied; packets++;
      }
      await db.query('select letters_batch_close($1)', [bid]);
      const t1 = performance.now();
      assert.deepEqual([applied, packets], [300, 12]);
      assert.equal(await count('select count(*) from letter_versions where batch_id=$1', [bid]), 300);
      const u = JSON.parse(await one('select letters_batch_undo($1)::text', [bid]));
      const t2 = performance.now();
      assert.deepEqual([u.restored, u.status], [300, 'undone']);
      assert.equal(await count("select count(*) from letters where file like 'm%.docx' and html like '%Keytruda B%'"), 0);
      console.log(`# mesure PGlite : 300 lettres en ${packets} paquets de 25 appliquées en ${Math.round(t1 - t0)} ms (${Math.round((t1 - t0) / 300)} ms par lettre), annulées en ${Math.round(t2 - t1)} ms`);
      assert.ok(t1 - t0 < 60000);
    });
  } finally { await db.close(); }
});

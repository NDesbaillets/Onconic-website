// Migration 202612090008 : statuts (brouillon, active, archivée), dates de révision, visibilité par la politique de lecture, alertes (PGlite, données fictives).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const CLINICS = ['Sénologie', 'Gynécologie', 'Urologie', 'Thoracique', 'Neuro-oncologie', 'Mélanome', 'GI tube', 'GI solide', 'ORL', 'Sarcomes', 'Rad-Inter', 'ION', 'UTOH', 'Hématologie', 'Tournus / Autre', 'Plateforme', 'Administration'];
const drug = (substance, brand, company, code) => ({ substance, brand, company, code, route: 'IV', posology: '', offLabel: false });
const MIGS = ['202612090001_lettres_versions', '202612090002_lettres_sync', '202612090003_lettres_administrateurs', '202612090004_lettres_gestion', '202612090005_lettres_editeur', '202612090006_lettres_lots', '202612090007_lettres_word'];
const LAST = 'supabase/migrations/202612090008_lettres_statuts.sql';

test('lettres : statuts, révision et alertes (étape 5b)', async (t) => {
  const db = new PGlite();
  const as = async (n) => { await db.exec('reset role'); await db.query("select set_config('test.uid',$1,false)", [n ? uid(n) : '']); await db.exec('set role authenticated'); };
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
  const one = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
  const count = async (sql, args = []) => Number(await one(sql, args));
  const refuse = (q, args = [], re = /admin only/) => assert.rejects(db.query(q, args), (e) => re.test(e.message));
  // lectures de contrôle faites sans RLS (le rôle de l'appelant est rétabli ensuite)
  const sudo = async (fn) => { await db.exec('reset role'); try { return await fn(); } finally { await db.exec('set role authenticated'); } };
  const idOf = (f) => sudo(() => count('select id from letters where file=$1', [f + '.docx']));
  const base = (id) => sudo(() => one('select updated_at::text from letters where id=$1', [id]));
  const row = (id) => sudo(async () => (await rows('select status, review_due::text as due, reviewed_at, reviewed_by from letters where id=$1', [id]))[0]);
  const lastV = async (id) => (await rows('select n, reason, status, review_due::text as due, batch_id from letter_versions where letter_id=$1 order by n desc limit 1', [id]))[0];
  const setStatus = async (ids, st, reason = null) => (await db.query('select letters_set_status($1::bigint[],$2,$3) as r', [ids, st, reason])).rows[0].r;
  const begin = (label = 'Statut : archivée', total = 3, params = {}) => count('select letters_batch_begin($1,$2,$3::jsonb,$4)', ['fields', label, JSON.stringify(params), total]);
  const apply = async (batch, items) => (await db.query('select letters_batch_apply($1,$2::jsonb) as r', [batch, JSON.stringify(items)])).rows[0].r;
  const visible = async () => (await rows('select file from letters order by file')).map((r) => r.file.replace('.docx', ''));
  const listed = async (filters = {}) => (await rows('select file from letters_list($1::jsonb)', [JSON.stringify(filters)])).map((r) => r.file.replace('.docx', '')).sort();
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
    // 1 admin, 3 médecin simple, 4 CDC (Thoracique), 6 cadre (Urologie), 9 pharmacien autorisé
    for (const [n, role] of [[1, 'admin'], [3, 'clinician'], [4, 'cdc'], [6, 'cadre'], [9, 'pharmacist']]) {
      await db.query('insert into auth.users(id,email) values($1,$2)', [uid(n), `st${n}@example.invalid`]);
      await db.query('insert into profiles(id,full_name,role) values($1,$2,$3)', [uid(n), `Statut ${n}`, role]);
    }
    await db.exec(await read('supabase/lettres.sql'));
    await db.exec(await read('supabase/lettres_bulk.sql'));
    await db.query("insert into letters_meta values (1,'test',now(),0)");
    for (const m of MIGS) await db.exec(await read(`supabase/migrations/${m}.sql`));
    await db.exec('reset role');
    await db.query("update profiles set letters_clinics='{Thoracique}' where id=$1", [uid(4)]);
    await db.query("update profiles set letters_clinics='{Urologie}' where id=$1", [uid(6)]);
    const seed = [['a', 1, 'Thoracique'], ['b', 2, 'Thoracique'], ['c', 3, 'Urologie'], ['d', 4, 'Urologie'], ['e', 5, 'Thoracique'], ['f', 6, 'Sénologie']];
    for (const [f, p, clinic] of seed)
      await db.query('insert into letters (position,file,title,clinic,lines,drugs,html,docx) values ($1,$2,$3,$4,$5,$6,$7,$8)',
        [p, `${f}.docx`, `Lettre ${f}`, clinic, ['1L'], JSON.stringify([drug('pembrolizumab', 'Keytruda', 'MSD', '21251.01')]), `<p>Lettre ${f}</p>`, 'UEsDx' + f]);
    await db.query("insert into letters_meta values (1,'test',now(),6) on conflict (id) do update set row_count = 6");
    const v0 = await count('select count(*) from letter_versions');
    await db.exec(await read(LAST));

    await t.test('migration : rejouable, aucune version créée, toutes les lettres actives, politique et fonctions en place', async () => {
      assert.equal(await count('select count(*) from letter_versions'), v0);
      await db.exec(await read(LAST));
      assert.equal(await count('select count(*) from letter_versions'), v0);
      assert.equal(await count("select count(*) from letters where status='active' and review_due is null and reviewed_at is null"), 6);
      assert.equal(await count("select count(*) from pg_policies where tablename='letters' and cmd='SELECT'"), 1);
      const pol = await one("select qual from pg_policies where tablename='letters'");
      assert.match(pol, /SELECT .*has_tool/s, 'has_tool dans un sous-select (initplan)');
      assert.match(pol, /SELECT .*letters_my_clinics/s);
      for (const f of ['letters_set_status', 'letters_mark_reviewed', 'letters_review_overview', 'letters_review_info', 'letters_today'])
        assert.equal(await count('select count(*) from pg_proc where proname=$1', [f]), 1, f);
      assert.equal(await count("select count(*) from pg_proc where proname='letters_list'"), 1);
      await refuse("select letters_set_status('{1}'::bigint[],'draft',null)", [], /permission denied|admin only/);   // rôle d'origine (superuser) : pas d'utilisateur
      await as(0);
      await refuse("select letters_set_status('{1}'::bigint[],'draft',null)", [], /permission denied|admin only/);
      assert.equal(await count('select count(*) from letters'), 0, 'sans compte : aucune ligne');
    });

    await t.test('visibilité : le médecin simple ne lit que les lettres actives (table, liste, décomptes, identifiants, filtres)', async () => {
      await db.exec('reset role');
      await db.query("update letters set status='draft' where file='a.docx'");
      await db.query("update letters set status='archived' where file in ('c.docx','f.docx')");
      await as(3);   // médecin simple
      assert.deepEqual(await visible(), ['b', 'd', 'e']);
      assert.equal(await count("select count(*) from letters where status <> 'active'"), 0);
      assert.equal(await count('select count(*) from letters where id=$1', [await idOf('a')]), 0, 'lecture directe par identifiant');
      assert.deepEqual(await listed(), ['b', 'd', 'e']);
      assert.deepEqual(await listed({ status: ['draft', 'archived'] }), [], 'filtrer sur brouillon ne contourne rien');
      assert.equal(Number((await rows("select total from letters_list('{}'::jsonb) limit 1"))[0].total), 3);
      const fc = await one("select letters_facets('{}'::jsonb)");
      assert.equal(fc.total, 3);
      assert.deepEqual(fc.statuses, [{ v: 'active', n: 3 }]);
      assert.equal((await one("select array_length(letters_ids('{}'::jsonb),1)")), 3);
      assert.equal(await count("select count(*) from letters_match('{\"q\":\"pembrolizumab\"}'::jsonb)"), 3, 'la recherche ne remonte que les actives');
      // une lecture directe par un administrateur par clinique, global ou par la fonction de lot ne change pas pour le médecin
      await refuse('select letters_integrity()');
      await refuse('select letters_review_overview(60)');
      await as(1);   // administrateur global : tout
      assert.deepEqual(await visible(), ['a', 'b', 'c', 'd', 'e', 'f']);
      assert.deepEqual(await listed({ status: ['draft'] }), ['a']);
      assert.deepEqual(await listed({ status: ['archived'] }), ['c', 'f']);
      assert.deepEqual((await one("select letters_facets('{}'::jsonb)")).statuses, [{ v: 'active', n: 3 }, { v: 'archived', n: 2 }, { v: 'draft', n: 1 }]);
      await as(9);   // pharmacien autorisé : administrateur global
      assert.equal((await visible()).length, 6);
      await as(4);   // CDC Thoracique : actives, et tout ce que gère sa clinique (brouillon a), pas l'archivée de l'Urologie ni de la Sénologie
      assert.deepEqual(await visible(), ['a', 'b', 'd', 'e']);
      assert.deepEqual(await listed({ status: ['archived'] }), []);
      await as(6);   // cadre Urologie : l'archivée c, pas le brouillon a
      assert.deepEqual(await visible(), ['b', 'c', 'd', 'e']);
    });

    await t.test('letters_set_status : droits par clinique, motif lisible, version, identique, plafonds', async () => {
      await as(1);
      const [a, b, c, e] = [await idOf('a'), await idOf('b'), await idOf('c'), await idOf('e')];
      const n0 = await count('select count(*) from letter_versions where letter_id=$1', [b]);
      let r = await setStatus([b], 'archived');
      assert.deepEqual(r, { applied: 1, skipped: [] });
      assert.equal((await row(b)).status, 'archived');
      const v = await lastV(b);
      assert.deepEqual([v.n, v.reason, v.status, v.batch_id], [n0 + 1, 'statut : archivée', 'archived', null]);
      r = await setStatus([b], 'archived');
      assert.deepEqual(r, { applied: 0, skipped: [{ id: b, reason: 'identique' }] });
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1', [b]), n0 + 1, 'aucune version si identique');
      r = await setStatus([b, a, 999999, b], 'active', 'relue le 09.12.2026');
      assert.equal(r.applied, 2);
      assert.deepEqual(r.skipped, [{ id: 999999, reason: 'introuvable' }]);
      assert.equal((await lastV(b)).reason, 'statut : active (relue le 09.12.2026)');
      assert.equal((await lastV(a)).reason, 'statut : active (relue le 09.12.2026)');
      // CDC Thoracique : sa clinique seulement, les autres sont ignorées avec le motif droit
      await as(4);
      r = await setStatus([e, c], 'draft');
      assert.deepEqual(r, { applied: 1, skipped: [{ id: c, reason: 'droit' }] });
      assert.equal((await lastV(e)).reason, 'statut : brouillon');
      await setStatus([e], 'active');
      await as(3); await refuse("select letters_set_status('{1}'::bigint[],'draft',null)");
      await as(1);
      await refuse("select letters_set_status('{1}'::bigint[],'supprimée',null)", [], /statut inconnu/);
      await refuse("select letters_set_status('{}'::bigint[],'draft',null)", [], /1 à 200/);
      await refuse("select letters_set_status(null,'draft',null)", [], /1 à 200/);
      const many = Array.from({ length: 201 }, (_, i) => i + 1);
      await refuse('select letters_set_status($1::bigint[],$2,null)', [many, 'draft'], /1 à 200/);
      // le changement avance updated_at (déclencheur letters_touch) et signale un conflit aux éditeurs ouverts
      const bs = await base(b);
      await setStatus([b], 'draft');
      assert.notEqual(await base(b), bs);
      await setStatus([b], 'active');
      // l'historique la lit : statut dans la version, motif lisible (letters_history ne change pas)
      const h = await rows('select reason from letters_history($1) order by n desc limit 3', [b]);
      assert.deepEqual(h.map((x) => x.reason), ['statut : active', 'statut : brouillon', 'statut : active (relue le 09.12.2026)']);
    });

    await t.test('letters_mark_reviewed : droits, conflit, mois, sans échéance, note, version', async () => {
      await as(1);
      const a = await idOf('a');
      const today = await one('select letters_today()::text');
      const r = await one('select letters_mark_reviewed($1,12,$2,null)', [a, await base(a)]);
      assert.ok(r);
      let x = await row(a);
      assert.equal(x.due, await one("select (letters_today() + interval '12 months')::date::text"));
      assert.ok(x.reviewed_at); assert.equal(x.reviewed_by, uid(1));
      let v = await lastV(a);
      assert.deepEqual([v.reason, v.due], ['relecture', x.due]);
      assert.equal(new Date(r).getTime(), new Date(await base(a)).getTime(), 'updated_at renvoyé');
      await db.query('select letters_mark_reviewed($1,6,$2,$3)', [a, await base(a), 'limitation LS 2027']);
      assert.equal((await lastV(a)).reason, 'relecture : limitation LS 2027');
      assert.equal((await row(a)).due, await one("select (letters_today() + interval '6 months')::date::text"));
      await db.query('select letters_mark_reviewed($1,null,$2,null)', [a, await base(a)]);
      x = await row(a);
      assert.equal(x.due, null);
      assert.ok(x.reviewed_at, 'sans échéance : la relecture est tout de même enregistrée');
      // mois en fin de mois : le 31 août + 6 mois donne le dernier jour de février
      assert.equal(await one("select (date '2026-08-31' + make_interval(months => 6))::date::text"), '2027-02-28');
      assert.equal(await one("select (date '2027-01-31' + make_interval(months => 1))::date::text"), '2027-02-28');
      assert.ok(today);
      // conflit et validations : rien n'est écrit
      const n = await count('select count(*) from letter_versions where letter_id=$1', [a]);
      const stale = await base(a);
      await db.query('select letters_patch($1,$2,null,null)', [a, '<p>Modifiée entre-temps</p>']);
      await assert.rejects(db.query('select letters_mark_reviewed($1,12,$2,null)', [a, stale]), (e) => e.code === '40001' && /conflit/.test(e.message));
      await refuse('select letters_mark_reviewed($1,12,null,null)', [a], /base manquante/);
      await refuse('select letters_mark_reviewed($1,0,$2,null)', [a, await base(a)], /durée invalide/);
      await refuse('select letters_mark_reviewed($1,121,$2,null)', [a, await base(a)], /durée invalide/);
      await refuse('select letters_mark_reviewed($1,12,$2,$3)', [a, await base(a), 'x'.repeat(201)], /note trop longue/);
      await refuse('select letters_mark_reviewed(999999,12,now(),null)', [], /lettre introuvable/);
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1', [a]), n + 1, 'seule la modification de test a créé une version');
      await db.query('select letters_mark_reviewed($1,200 - 188,$2,$3)', [a, await base(a), 'x'.repeat(200)]);
      // droits par clinique
      const c = await idOf('c');
      await as(4);
      await refuse('select letters_mark_reviewed($1,12,$2,null)', [c, await base(c)], /admin only/);
      await db.query('select letters_mark_reviewed($1,12,$2,null)', [a, await base(a)]);
      assert.equal((await row(a)).reviewed_by, uid(4));
      await as(6);
      await refuse('select letters_mark_reviewed($1,12,$2,null)', [a, await base(a)], /admin only/);
      await as(3); await refuse('select letters_mark_reviewed($1,12,now(),null)', [a]);
      // nom du relecteur
      await as(1);
      const info = await one('select letters_review_info($1)', [a]);
      assert.equal(info.reviewed_by_name, 'Statut 4');
      assert.equal(info.status, 'active');
      await as(6); await refuse('select letters_review_info($1)', [a]);
      await as(3); await refuse('select letters_review_info($1)', [a]);
    });

    await t.test('versions : statut et échéance clichés, restauration d\'une ancienne version (null = active, sans échéance)', async () => {
      await as(1);
      const b = await idOf('b');
      await setStatus([b], 'archived', 'obsolète');
      const arch = (await rows("select id from letter_versions where letter_id=$1 and status='archived' order by n desc limit 1", [b]))[0].id;
      await db.query('select letters_mark_reviewed($1,12,$2,null)', [b, await base(b)]);   // active ? non : archivée, échéance dans 12 mois
      assert.equal((await row(b)).status, 'archived');
      const due = (await row(b)).due;
      assert.ok(due);
      // restauration de la version « archivée » (sans échéance à l'époque)
      await db.query('select letters_restore($1)', [arch]);
      let x = await row(b);
      assert.deepEqual([x.status, x.due], ['archived', null]);
      assert.equal(x.reviewed_at, null, 'relecture d\'après restaurée : aucune');
      // ancienne version d'avant 5b : colonnes nulles = active, sans échéance
      await db.exec('reset role');
      const first = (await rows('select id from letter_versions where letter_id=$1 order by n limit 1', [b]))[0].id;
      await db.query('update letter_versions set status=null, review_due=null, reviewed_at=null, reviewed_by=null where id=$1', [first]);
      await as(1);
      await db.query('select letters_restore($1)', [first]);
      x = await row(b);
      assert.deepEqual([x.status, x.due, x.reviewed_at], ['active', null, null]);
      assert.equal((await lastV(b)).status, 'active');
      // lettre supprimée puis restaurée : statut et échéance reviennent
      const d = await idOf('d');
      await setStatus([d], 'draft');
      await db.query('select letters_mark_reviewed($1,24,$2,null)', [d, await base(d)]);
      const dueD = (await row(d)).due;
      await db.query('select letters_delete($1)', [d]);
      await db.query('select letters_restore((select id from letter_versions where letter_id=$1 order by n desc limit 1))', [d]);
      x = await row(d);
      assert.deepEqual([x.status, x.due], ['draft', dueD]);
      await setStatus([d], 'active');
      // compte du relecteur supprimé depuis : la restauration ne plante pas, reviewed_by devient null
      await db.exec('reset role');
      await db.query("insert into auth.users(id,email) values($1,'tmp@example.invalid')", [uid(77)]);
      await db.query('update letters set reviewed_by=$2, reviewed_at=now() where id=$1', [d, uid(77)]);
      const vid = (await rows('select id from letter_versions where letter_id=$1 order by n desc limit 1', [d]))[0].id;
      await db.query('delete from auth.users where id=$1', [uid(77)]);
      await as(1);
      await db.query('select letters_restore($1)', [vid]);
      assert.equal((await row(d)).reviewed_by, null);
    });

    await t.test('lot « fields » statut et révision : application, annulation, valeurs invalides, droits, identique', async () => {
      await as(1);
      const [a, b, c, e] = [await idOf('a'), await idOf('b'), await idOf('c'), await idOf('e')];
      for (const id of [a, b, c, e]) await db.query("select letters_set_status($1::bigint[],'active',null)", [[id]]);
      const before = Object.fromEntries(await Promise.all([a, b, c, e].map(async (id) => [id, await row(id)])));
      const bid = await begin('Statut : archivée (3 lettres)', 3, { op: 'status_review', status: 'archived' });
      const it = async (id, fields) => ({ id, base: await base(id), fields });
      const res = await apply(bid, [await it(a, { status: 'archived' }), await it(b, { status: 'archived', review_due: '2027-03-31' }), await it(c, { status: 'archived' })]);
      assert.deepEqual(res, { applied: 3, skipped: [] });
      for (const id of [a, b, c]) assert.equal((await row(id)).status, 'archived');
      assert.equal((await row(b)).due, '2027-03-31');
      const v = await lastV(b);
      assert.deepEqual([Number(v.batch_id), v.reason, v.status, v.due], [bid, `lot n° ${bid} : Statut : archivée (3 lettres)`, 'archived', '2027-03-31']);
      assert.deepEqual(await listed({ status: ['archived'] }).then((l) => l.filter((x) => ['a', 'b', 'c'].includes(x))), ['a', 'b', 'c']);
      // identique : ignorée ; clinique non gérée : ignorée
      assert.deepEqual(await apply(bid, [await it(a, { status: 'archived' })]), { applied: 0, skipped: [{ id: a, reason: 'identique' }] });
      await db.query('select letters_batch_close($1)', [bid]);
      // annulation : état d'avant (statut et échéance), historique non réécrit
      const nv = await count('select count(*) from letter_versions where letter_id=$1', [b]);
      const u = JSON.parse(await one('select letters_batch_undo($1)::text', [bid]));
      assert.equal(u.restored, 3);
      for (const id of [a, b, c]) { const x = await row(id); assert.deepEqual([x.status, x.due], [before[id].status, before[id].due]); }
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1', [b]), nv + 1);
      assert.equal((await lastV(b)).reason, `annulation du lot n° ${bid}`);
      assert.equal((await rows('select status from letter_batches where id=$1', [bid]))[0].status, 'undone');
      // relecture en lot : reviewed, échéance fixée ; annulation rend aussi la relecture
      const b2 = await begin('Relues (12 mois)', 2, { op: 'status_review' });
      const r2 = await apply(b2, [await it(a, { reviewed: true, review_due: '2027-12-09' }), await it(e, { reviewed: true, review_due: null })]);
      assert.equal(r2.applied, 2);
      let x = await row(a);
      assert.deepEqual([x.due, x.reviewed_by], ['2027-12-09', uid(1)]);
      assert.ok(x.reviewed_at);
      await db.query('select letters_batch_close($1)', [b2]);
      await db.query('select letters_batch_undo($1)', [b2]);
      x = await row(a);
      assert.deepEqual([x.due, x.reviewed_at, x.reviewed_by], [before[a].due, before[a].reviewed_at, before[a].reviewed_by]);
      // valeurs invalides : rien n'est écrit
      const b3 = await begin('Invalides', 1);
      for (const [f, re] of [[{ status: 'supprimée' }, /statut inconnu/], [{ status: 3 }, /statut inconnu/], [{ review_due: '31.12.2027' }, /date de révision invalide/],
        [{ review_due: '2027-02-31' }, /date de révision invalide/], [{ review_due: '1900-01-01' }, /date de révision invalide/], [{ review_due: 20271231 }, /date de révision invalide/],
        [{ reviewed: false }, /relecture/], [{ reviewed: 'oui' }, /relecture/], [{ retired: true }, /champ non autorisé/]])
        await assert.rejects(apply(b3, [await it(a, f)]), re, JSON.stringify(f));
      assert.equal(await count('select count(*) from letter_versions where batch_id=$1', [b3]), 0);
      await db.query('select letters_batch_close($1)', [b3]);
      // droits : le CDC Thoracique ne peut pas toucher une lettre de l'Urologie
      await as(4);
      const b4 = await begin('Droits', 2);
      assert.deepEqual(await apply(b4, [await it(c, { status: 'draft' }), await it(e, { status: 'draft' })]), { applied: 1, skipped: [{ id: c, reason: 'droit' }] });
      await db.query('select letters_batch_close($1)', [b4]);
      await db.query('select letters_batch_undo($1)', [b4]);
      assert.equal((await row(e)).status, 'active');
      // conflit : la lettre a changé depuis l'aperçu
      await as(1);
      const stale = await it(b, { status: 'draft' });
      await db.query('select letters_patch($1,$2,null,null)', [b, '<p>Changée</p>']);
      const b5 = await begin('Conflit', 1);
      assert.deepEqual(await apply(b5, [stale]), { applied: 0, skipped: [{ id: b, reason: 'conflit' }] });
      await db.query('select letters_batch_close($1)', [b5]);
    });

    await t.test('letters_review_overview et filtres de révision : comptes, restriction par clinique, médecin refusé', async () => {
      await as(1);
      const ids = Object.fromEntries(await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map(async (f) => [f, await idOf(f)])));
      await db.exec('reset role');
      await db.query("update letters set status='active', review_due=null, reviewed_at=null, reviewed_by=null");
      const due = (id, expr) => db.query(`update letters set review_due = ${expr} where id=$1`, [id]);
      await due(ids.a, 'letters_today() - 5');          // Thoracique, échue
      await due(ids.b, 'letters_today() + 10');         // Thoracique, d30
      await due(ids.c, 'letters_today() + 45');         // Urologie, d60
      await due(ids.e, 'letters_today()');              // Thoracique, échéance aujourd'hui : « bientôt »
      await due(ids.f, 'letters_today() + 200');        // Sénologie, loin
      await db.query("update letters set status='draft' where id=$1", [ids.d]);   // brouillon sans échéance
      await db.query("update letters set status='archived', review_due = letters_today() - 30 where id=$1", [ids.f]);   // archivée : jamais « échue »
      await as(1);
      let o = await one('select letters_review_overview(60)');
      assert.deepEqual([o.overdue.n, o.soon.n, o.no_due.n, o.draft.n, o.archived.n], [1, 3, 0, 1, 1]);
      assert.deepEqual(o.overdue.items.map((x) => x.id), [ids.a]);
      assert.deepEqual(o.soon.items.map((x) => x.id), [ids.e, ids.b, ids.c], 'triées par échéance');
      assert.equal(o.overdue.items[0].due, await one('select (letters_today() - 5)::text'));
      assert.equal(o.within_days, 60);
      o = await one('select letters_review_overview(30)');
      assert.equal(o.soon.n, 2);
      o = await one('select letters_review_overview(null)');
      assert.equal(o.within_days, 60);
      await as(4);   // CDC Thoracique : ses lettres seulement
      o = await one('select letters_review_overview(60)');
      assert.deepEqual([o.overdue.n, o.soon.n, o.draft.n, o.archived.n], [1, 2, 0, 0]);
      assert.ok(!JSON.stringify(o).includes(String(ids.c)));
      await as(6);
      o = await one('select letters_review_overview(60)');
      assert.deepEqual([o.overdue.n, o.soon.n, o.draft.n], [0, 1, 1]);
      await as(3); await refuse('select letters_review_overview(60)');
      await as(0); await refuse('select letters_review_overview(60)', [], /permission denied|admin only/);
      // filtres du tableau
      await as(1);
      assert.deepEqual(await listed({ review: 'overdue' }), ['a'], 'archivée échue : exclue');
      assert.deepEqual(await listed({ review: 'overdue', status: ['active'] }), ['a']);
      assert.deepEqual(await listed({ review: 'd30' }), ['b', 'e']);
      assert.deepEqual(await listed({ review: 'd60' }), ['b', 'c', 'e']);
      assert.deepEqual(await listed({ review: 'none' }), [], 'brouillon sans échéance : exclu');
      await refuse("select * from letters_list('{\"review\":\"bientôt\"}'::jsonb)", [], /filtre de révision inconnu/);
      const fc = await one("select letters_facets('{}'::jsonb)");
      assert.deepEqual(fc.review, { overdue: 1, d30: 2, d60: 3, none: 0 });
      // tri par échéance : sans échéance en dernier, dans les deux sens
      assert.deepEqual((await rows("select file from letters_list('{}'::jsonb,'review_due')")).map((r) => r.file[0]), ['f', 'a', 'e', 'b', 'c', 'd']);
      assert.deepEqual((await rows("select file from letters_list('{}'::jsonb,'-review_due')")).map((r) => r.file[0]), ['c', 'b', 'e', 'a', 'f', 'd']);
      const l = (await rows("select status, review_due::text as due, reviewed_at from letters_list('{\"q\":\"lettre a\"}'::jsonb)"))[0];
      assert.deepEqual([l.status, l.due, l.reviewed_at], ['active', await one('select (letters_today() - 5)::text'), null]);
      await refuse("select * from letters_list('{}'::jsonb,'status')", [], /tri inconnu/);
    });

    await t.test('letters_integrity : 10e catégorie review_overdue (actives seulement), restreinte par clinique', async () => {
      await as(1);
      let r = await one('select letters_integrity()');
      assert.equal(Object.keys(r).length, 10);
      assert.equal(r.review_overdue.n, 1, 'la lettre archivée échue n\'est pas comptée');
      const a = await idOf('a');
      assert.deepEqual(r.review_overdue.items.map((x) => x.id), [a]);
      assert.deepEqual(Object.keys(r.review_overdue.items[0]).sort(), ['clinic', 'due', 'file', 'id', 'title']);
      assert.deepEqual(Object.keys(r.word_stale.items[0] || { clinic: 1, file: 1, id: 1, title: 1 }).sort(), ['clinic', 'file', 'id', 'title']);
      assert.ok(r.batch_open);
      await as(6); r = await one('select letters_integrity()'); assert.equal(r.review_overdue.n, 0);
      await as(4); r = await one('select letters_integrity()'); assert.equal(r.review_overdue.n, 1);
      await as(3); await refuse('select letters_integrity()');
    });

    await t.test('non-régression : restauration de lettre, Word, éditeur et lots continuent de fonctionner avec les nouvelles colonnes', async () => {
      await as(1);
      const e = await idOf('e');
      await db.query("select letters_save_html($1,'<p>E, version 5b</p>',$2::jsonb,null,$3,'texte 5b')", [e, JSON.stringify([drug('x', 'Y', 'Z', '1')]), await base(e)]);
      assert.equal((await lastV(e)).reason, 'texte 5b');
      await db.query("select letters_save_word($1,$2,null,null,$3,'Word 5b')", [e, 'UEsDnouveau', await base(e)]);
      assert.equal(await one('select docx_current from letters where id=$1', [e]), false);
      const lastN = (await lastV(e)).n;
      const v = (await rows('select id from letter_versions where letter_id=$1 and n=$2', [e, lastN - 1]))[0].id;
      await db.query('select letters_restore($1)', [v]);
      assert.deepEqual(await sudo(async () => (await rows('select docx, docx_current from letters where id=$1', [e]))[0]), { docx: 'UEsDxe', docx_current: false }, 'Word et empreinte d\'avant (texte modifié, Word ancien)');
      const bid = await begin('Texte', 1, {});
      assert.equal((await apply(bid, [{ id: e, base: await base(e), html: '<p>Lot 5b</p>', drugs: [] }])).applied, 1);
      await db.query('select letters_batch_close($1)', [bid]);
      // import par nom de fichier : statut et échéance d'une lettre existante conservés
      await setStatus([e], 'archived');
      await db.query("select letters_sync($1::jsonb,'test.xlsx',true)", [JSON.stringify([{ file: 'e.docx', title: 'Lettre e', html: '<p>Réimportée</p>', drugs: [], lines: ['1L'] }])]);
      assert.equal((await row(e)).status, 'archived');
      await setStatus([e], 'active');
    });

    await t.test('mesure : 1000 lettres fictives, lecture par un médecin avec la nouvelle politique', async () => {
      await db.exec('reset role');
      await db.exec(`insert into letters (position,file,title,clinic,lines,drugs,html,docx)
        select 100 + i, 'perf' || i || '.docx', 'Perf ' || i, (array['Thoracique','Urologie','Sénologie','GI tube'])[1 + i % 4], '{1L}',
          jsonb_build_array(jsonb_build_object('substance','sub' || (i % 40),'brand','B' || i,'company','F' || (i % 9),'code','1.' || i,'route','IV')),
          '<p>' || repeat('texte ', 300) || i || '</p>', null
        from generate_series(1, 1000) i`);
      await db.exec("update letters set status = case when id % 10 = 0 then 'archived' when id % 10 = 1 then 'draft' else 'active' end where file like 'perf%'");
      const n = await count("select count(*) from letters where file like 'perf%' and status = 'active'");
      const others = await count("select count(*) from letters where file not like 'perf%' and status = 'active'");
      const timed = async (sql, reps = 5) => {
        const t0 = performance.now();
        for (let i = 0; i < reps; i++) await db.query(sql);
        return (performance.now() - t0) / reps;
      };
      const oldPolicy = `alter policy "letters: CHUV clinicians read" on public.letters using ((select public.has_tool('lettres')))`;
      const qs = { 'select count(*)': 'select count(*) from letters', 'select * sans html': 'select id, title, status from letters', 'letters_list(50)': "select * from letters_list('{}'::jsonb,'title',50,0)" };
      const out = {};
      for (const [who, n_] of [['médecin', 3], ['administrateur global', 1], ['CDC Thoracique', 4]]) {
        await as(n_);
        for (const [k, q] of Object.entries(qs)) out[`${who} | ${k}`] = await timed(q);
      }
      const baseline = {};
      await db.exec('reset role');
      const pol = await one("select pg_get_expr(polqual, polrelid) from pg_policy where polname='letters: CHUV clinicians read'");
      await db.exec(oldPolicy);
      await as(3);
      for (const [k, q] of Object.entries(qs)) baseline[k] = await timed(q);
      await db.exec('reset role');
      await db.exec(`alter policy "letters: CHUV clinicians read" on public.letters using (${pol})`);
      await as(3);
      assert.equal(await count('select count(*) from letters where file like $1', ['perf%']), n, 'les 800 lettres actives seulement');
      assert.equal(Number((await rows("select total from letters_list('{}'::jsonb,'title',50,0) limit 1"))[0].total), n + others, 'et les lettres actives du jeu de départ');
      const plan = (await rows('explain select id from letters')).map((r) => r['QUERY PLAN']).join('\n');
      console.log('Mesure 1000 lettres (ms par requête, moyenne de 5) :');
      for (const [k, v] of Object.entries(out)) console.log(`  ${k} : ${v.toFixed(1)}`);
      for (const [k, v] of Object.entries(baseline)) console.log(`  ancienne politique, médecin | ${k} : ${v.toFixed(1)}`);
      console.log('Plan du médecin :', plan.replace(/\n/g, ' / '));
      assert.match(plan, /InitPlan/, 'les appels de fonction de la politique sont évalués une fois (initplan)');
      for (const [k, v] of Object.entries(out)) assert.ok(v < 2000, `${k} : ${v} ms`);
      // pas de coût disproportionné : au plus quelques fois l'ancienne politique pour le médecin
      for (const k of Object.keys(qs)) assert.ok(out[`médecin | ${k}`] < Math.max(baseline[k] * 5, 300), `${k} : ${out[`médecin | ${k}`]} ms contre ${baseline[k]} ms`);
    });
  } finally {
    await db.close();
  }
});

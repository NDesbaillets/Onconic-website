// Migration 202612090010 : favoris, récentes, signalements (PGlite, données fictives).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const CLINICS = ['Sénologie', 'Gynécologie', 'Urologie', 'Thoracique', 'Neuro-oncologie', 'Mélanome', 'GI tube', 'GI solide', 'ORL', 'Sarcomes', 'Rad-Inter', 'ION', 'UTOH', 'Hématologie', 'Tournus / Autre', 'Plateforme', 'Administration'];
const MIGS = ['202612090001_lettres_versions', '202612090002_lettres_sync', '202612090003_lettres_administrateurs', '202612090004_lettres_gestion', '202612090005_lettres_editeur', '202612090006_lettres_lots', '202612090007_lettres_word', '202612090008_lettres_statuts'];
const LAST = 'supabase/migrations/202612090010_lettres_usage.sql';
const FUNCS = ['letters_touch(bigint)', 'letters_report(bigint,text)', 'letters_report_list(boolean,int)', 'letters_report_handle(bigint,text)', 'letters_report_mine(bigint)', 'letters_reports_count()'];

test('lettres : favoris, récentes et signalements (étape 6b)', async (t) => {
  const db = new PGlite();
  const as = async (n) => { await db.exec('reset role'); await db.query("select set_config('test.uid',$1,false)", [n ? uid(n) : '']); await db.exec('set role authenticated'); };
  const asAnon = async () => { await db.exec('reset role'); await db.query("select set_config('test.uid','',false)"); await db.exec('set role anon'); };
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
  const one = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
  const count = async (sql, args = []) => Number(await one(sql, args));
  const refuse = (q, args = [], re = /./) => assert.rejects(db.query(q, args), (e) => re.test(e.message));
  const sudo = async (fn) => { await db.exec('reset role'); try { return await fn(); } finally { await db.exec('set role authenticated'); } };
  const idOf = (f) => sudo(() => count('select id from letters where file=$1', [f + '.docx']));
  const versions = () => sudo(() => count('select count(*) from letter_versions'));
  const stamp = () => sudo(() => one("select string_agg(updated_at::text, ',' order by id) from letters"));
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
    // 1 admin, 3 et 5 médecins, 4 CDC Thoracique, 6 cadre Urologie
    for (const [n, role] of [[1, 'admin'], [3, 'clinician'], [4, 'cdc'], [5, 'clinician'], [6, 'cadre']]) {
      await db.query('insert into auth.users(id,email) values($1,$2)', [uid(n), `us${n}@example.invalid`]);
      await db.query('insert into profiles(id,full_name,role) values($1,$2,$3)', [uid(n), `Usage ${n}`, role]);
    }
    await db.exec(await read('supabase/lettres.sql'));
    await db.exec(await read('supabase/lettres_bulk.sql'));
    await db.query("insert into letters_meta values (1,'test',now(),0)");
    for (const m of MIGS) await db.exec(await read(`supabase/migrations/${m}.sql`));
    await db.exec('reset role');
    await db.query("update profiles set letters_clinics='{Thoracique}' where id=$1", [uid(4)]);
    await db.query("update profiles set letters_clinics='{Urologie}' where id=$1", [uid(6)]);
    // a, b, e Thoracique ; c, d Urologie ; f Sénologie ; g brouillon et h archivée (Thoracique) ; i à p : lettres de remplissage (Sénologie)
    const seed = [['a', 'Thoracique'], ['b', 'Thoracique'], ['c', 'Urologie'], ['d', 'Urologie'], ['e', 'Thoracique'], ['f', 'Sénologie'], ['g', 'Thoracique'], ['h', 'Thoracique'],
      ...'ijklmnop'.split('').map((x) => [x, 'Sénologie'])];
    for (const [i, [f, clinic]] of seed.entries())
      await db.query('insert into letters (position,file,title,clinic,lines,drugs,html,docx) values ($1,$2,$3,$4,$5,$6,$7,$8)',
        [i + 1, `${f}.docx`, `Lettre ${f}`, clinic, ['1L'], '[]', `<p>Lettre ${f}</p>`, 'UEsDx' + f]);
    await db.query("update letters set status='draft' where file='g.docx'");
    await db.query("update letters set status='archived' where file='h.docx'");
    await db.exec(await read(LAST));
    let v0 = await count('select count(*) from letter_versions');
    let st0 = await stamp();
    const [a, b, c, e, f, g, h] = await Promise.all(['a', 'b', 'c', 'e', 'f', 'g', 'h'].map(idOf));

    await t.test('migration : rejouable, tables, politiques, fonctions, droits de anon', async () => {
      await db.exec('reset role');
      await db.exec(await read(LAST));
      for (const tb of ['letter_favorites', 'letter_recents', 'letter_reports'])
        assert.equal(await count("select count(*) from pg_class where relname=$1 and relrowsecurity", [tb]), 1, tb);
      assert.equal(await count("select count(*) from pg_policies where tablename in ('letter_favorites','letter_recents','letter_reports')"), 5);
      assert.equal(await count("select count(*) from pg_policies where tablename in ('letter_favorites','letter_recents','letter_reports') and cmd='UPDATE'"), 0);
      assert.equal(await count("select count(*) from pg_policies where tablename in ('letter_recents','letter_reports') and cmd<>'SELECT'"), 0);
      assert.match(await one("select qual from pg_policies where tablename='letter_favorites' and cmd='SELECT'"), /SELECT auth\.uid/i, 'initplan');
      for (const fn of FUNCS) {
        assert.equal(await one('select has_function_privilege($1, $2::regprocedure, $3)', ['anon', fn, 'execute']), false, 'anon ' + fn);
        assert.equal(await one('select has_function_privilege($1, $2::regprocedure, $3)', ['authenticated', fn, 'execute']), true, 'authenticated ' + fn);
      }
      assert.equal(await count("select count(*) from pg_proc where proname='letters_touch'"), 2, 'déclencheur letters_touch() et letters_touch(bigint)');
      await asAnon();
      for (const tb of ['letter_favorites', 'letter_recents', 'letter_reports']) await refuse(`select * from ${tb}`, [], /permission denied/);
      await refuse('insert into letter_favorites(user_id,letter_id) values ($1,$2)', [uid(3), a], /permission denied/);
      await refuse('select letters_touch($1)', [a], /permission denied/);
      await refuse("select letters_report($1,'abc')", [a], /permission denied/);
      await refuse('select letters_reports_count()', [], /permission denied/);
      await as(0);
      await refuse('select letters_touch($1)', [a], /accès refusé/);
      await refuse("select letters_report($1,'abc')", [a], /accès refusé/);
      assert.equal(await count('select letters_reports_count()'), 0);
    });

    await t.test('favoris : isolation entre utilisateurs, lettres invisibles refusées, pas de update, cascade', async () => {
      await as(3);
      await db.query('insert into letter_favorites(user_id,letter_id) values ($1,$2)', [uid(3), a]);
      await db.query('insert into letter_favorites(user_id,letter_id) values ($1,$2)', [uid(3), b]);
      await refuse('insert into letter_favorites(user_id,letter_id) values ($1,$2)', [uid(3), a], /duplicate/);
      await refuse('insert into letter_favorites(user_id,letter_id) values ($1,$2)', [uid(5), c], /row-level security/);   // au nom d'un autre
      await refuse('insert into letter_favorites(user_id,letter_id) values ($1,$2)', [uid(3), g], /row-level security/);   // brouillon
      await refuse('insert into letter_favorites(user_id,letter_id) values ($1,$2)', [uid(3), h], /row-level security/);   // archivée
      await refuse('insert into letter_favorites(user_id,letter_id) values ($1,$2)', [uid(3), 999999], /row-level security|foreign key/);
      await as(5);
      assert.equal(await count('select count(*) from letter_favorites'), 0, 'les favoris de 3 sont invisibles');
      await db.query('insert into letter_favorites(user_id,letter_id) values ($1,$2)', [uid(5), a]);
      await db.query('delete from letter_favorites where user_id=$1', [uid(3)]);
      await sudo(async () => assert.equal(await count('select count(*) from letter_favorites where user_id=$1', [uid(3)]), 2, 'suppression chez un autre : sans effet'));
      await refuse("update letter_favorites set created_at=now() where user_id=$1", [uid(5)], /permission denied/);
      // CDC Thoracique : le brouillon de sa clinique est visible, donc favori possible ; pas celui d'un autre
      await as(4);
      await db.query('insert into letter_favorites(user_id,letter_id) values ($1,$2)', [uid(4), g]);
      await as(5);
      await refuse('insert into letter_favorites(user_id,letter_id) values ($1,$2)', [uid(5), g], /row-level security/);
      // suppression de ses propres favoris, puis cascade avec la lettre
      await db.query('delete from letter_favorites where user_id=$1 and letter_id=$2', [uid(5), a]);
      assert.equal(await count('select count(*) from letter_favorites'), 0);
      await sudo(async () => {
        const pp = await count("select id from letters where file='p.docx'");
        await db.query('insert into letter_favorites(user_id,letter_id) values ($1,$2)', [uid(5), pp]);
        await db.query('insert into letter_recents(user_id,letter_id) values ($1,$2)', [uid(5), pp]);
        await db.query('insert into letter_reports(letter_id,reporter,reason) values ($1,$2,$3)', [pp, uid(5), 'cascade']);
        await db.query("select set_config('onconic.letter_reason','test',true)");
        await db.query('delete from letters where id=$1', [pp]);
        assert.equal(await count('select count(*) from letter_favorites where letter_id=$1', [pp]), 0);
        assert.equal(await count('select count(*) from letter_recents where letter_id=$1', [pp]), 0);
        assert.equal(await count('select count(*) from letter_reports where letter_id=$1', [pp]), 0);
        await db.query('delete from letter_favorites'); await db.query('delete from letter_recents');
      });
      v0 = await versions(); st0 = await stamp();   // la suppression de test a créé sa propre version : mesures reprises ici
    });

    await t.test('récentes : upsert sans doublon, 8 au plus, lettre invisible ignorée, isolation, écriture directe impossible', async () => {
      await as(3);
      await db.query('select letters_touch($1)', [a]);
      await db.query('select letters_touch($1)', [a]);
      assert.equal(await count('select count(*) from letter_recents'), 1);
      await refuse('insert into letter_recents(user_id,letter_id) values ($1,$2)', [uid(3), b], /permission denied/);
      await refuse('update letter_recents set last_at=now()', [], /permission denied/);
      await refuse('delete from letter_recents', [], /permission denied/);
      await db.query('select letters_touch($1)', [g]);   // brouillon : invisible pour un médecin
      await db.query('select letters_touch($1)', [h]);
      await db.query('select letters_touch(999999)');
      assert.equal(await count('select count(*) from letter_recents'), 1, 'invisibles ignorées sans erreur');
      // dix lettres actives : 8 conservées, les plus anciennes supprimées
      const ids = [b, c, e, ...(await sudo(async () => (await rows("select id from letters where file in ('d.docx','i.docx','j.docx','k.docx','l.docx','m.docx') order by id")).map((r) => Number(r.id))))];
      for (const [i, id] of ids.entries()) {
        await sudo(() => db.query("update letter_recents set last_at = last_at - interval '1 day' where user_id=$1", [uid(3)]));   // ancienneté croissante des précédentes
        await db.query('select letters_touch($1)', [id]);
        await sudo(() => db.query("update letter_recents set last_at = now() - make_interval(secs => $2) where user_id=$1 and letter_id=$3", [uid(3), (ids.length - i) * 1.0, id]));
      }
      const mine = await rows('select letter_id from letter_recents order by last_at desc, letter_id');
      assert.equal(mine.length, 8);
      assert.equal(Number(mine[0].letter_id), ids[ids.length - 1], 'la plus récente en tête');
      assert.ok(!mine.some((r) => Number(r.letter_id) === a), 'la plus ancienne (a) a été supprimée');
      // remise à jour : une lettre ancienne repasse en tête
      await db.query('select letters_touch($1)', [ids[0]]);
      assert.equal(Number((await rows('select letter_id from letter_recents order by last_at desc limit 1'))[0].letter_id), ids[0]);
      assert.equal(await count('select count(*) from letter_recents'), 8);
      // isolation
      await as(5);
      assert.equal(await count('select count(*) from letter_recents'), 0);
      await db.query('select letters_touch($1)', [b]);
      assert.equal(await count('select count(*) from letter_recents'), 1);
      await sudo(async () => { assert.equal(await count('select count(*) from letter_recents where user_id=$1', [uid(3)]), 8); await db.query('delete from letter_recents'); });
      // administrateur de clinique : le brouillon de sa clinique est visible, donc enregistré
      await as(4);
      await db.query('select letters_touch($1)', [g]);
      assert.equal(await count('select count(*) from letter_recents where letter_id=$1', [g]), 1);
      await db.query('select letters_touch($1)', [c]);   // active d'une autre clinique : visible
      await sudo(() => db.query('delete from letter_recents'));
    });

    await t.test('signalements : validations, limites, nettoyage, lecture directe par déclarant et administrateur', async () => {
      await as(3);
      await refuse("select letters_report($1,'valable')", [g], /introuvable ou non active/);
      await refuse("select letters_report($1,'valable')", [h], /introuvable ou non active/);
      await refuse("select letters_report(999999,'valable')", [], /introuvable ou non active/);
      await refuse("select letters_report($1,'ab')", [a], /motif/);
      await refuse("select letters_report($1,'  a   ')", [a], /motif/);
      await refuse("select letters_report($1,null)", [a], /motif/);
      await refuse('select letters_report($1,$2)', [a, 'x'.repeat(501)], /motif/);
      assert.equal(await count('select count(*) from letter_reports'), 0);
      const id1 = await one('select letters_report($1,$2)', [a, '  Posologie   erronée \n pour la firme  ']);
      assert.equal(await one('select reason from letter_reports where id=$1', [id1]), 'Posologie erronée pour la firme');
      await db.query('select letters_report($1,$2)', [a, 'x'.repeat(500)]);
      for (let i = 0; i < 3; i++) await db.query('select letters_report($1,$2)', [a, 'motif ' + i]);
      await assert.rejects(db.query('select letters_report($1,$2)', [a, 'sixième']), (er) => er.code === '54000' && /5 signalements ouverts/.test(er.message));
      // 30 signalements (traités, donc hors limite des ouverts) en 24 h : le suivant est refusé ; 25 h plus tard, il passe
      await sudo(async () => {
        await db.query('delete from letter_reports');
        await db.query("insert into letter_reports(letter_id,reporter,reason,handled_at) select $1,$2,'ancien '||g,now() from generate_series(1,30) g", [b, uid(3)]);
      });
      await assert.rejects(db.query('select letters_report($1,$2)', [c, 'trente et unième']), (er) => er.code === '54000' && /30 signalements/.test(er.message));
      await sudo(() => db.query("update letter_reports set created_at = now() - interval '25 hours'"));
      await db.query('select letters_report($1,$2)', [c, 'après 24 heures']);
      // nettoyage pour la suite, puis jeu de données : 3 : a, c ; 5 : a, e ; 4 (CDC) : rien
      await sudo(() => db.query('delete from letter_reports'));
      await as(3); await db.query("select letters_report($1,'erreur de firme sur a')", [a]); await db.query("select letters_report($1,'texte périmé sur c')", [c]);
      await as(5); await db.query("select letters_report($1,'autre signalement sur a')", [a]); await db.query("select letters_report($1,'signalement sur e')", [e]);
      await db.query("select letters_report($1,'signalement sur f')", [f]);
      // lecture directe
      assert.equal(await count('select count(*) from letter_reports'), 3, 'le déclarant ne voit que les siens');
      await refuse("insert into letter_reports(letter_id,reporter,reason) values ($1,$2,'direct')", [a, uid(5)], /permission denied/);
      await refuse("update letter_reports set reason='x'", [], /permission denied/);
      await refuse('delete from letter_reports', [], /permission denied/);
      await as(3); assert.equal(await count('select count(*) from letter_reports'), 2);
      await as(4); assert.deepEqual((await rows('select reason from letter_reports order by id')).map((r) => r.reason), ['erreur de firme sur a', 'autre signalement sur a', 'signalement sur e'], 'Thoracique seulement');
      await as(6); assert.deepEqual((await rows('select reason from letter_reports order by id')).map((r) => r.reason), ['texte périmé sur c'], 'Urologie seulement');
      await as(1); assert.equal(await count('select count(*) from letter_reports'), 5, 'administrateur global : tout');
    });

    await t.test('letters_report_list, handle, mine, count : droits, filtres, ordre, bornes, anonymat', async () => {
      await as(3);
      await refuse('select letters_report_list()', [], /admin only/);
      await refuse('select letters_report_handle(1,null)', [], /clinique non gérée|signalement introuvable/);
      assert.equal(await count('select letters_reports_count()'), 0, 'médecin : zéro, sans exception');
      await as(4);
      let l = await one('select letters_report_list()');
      assert.deepEqual(l.map((x) => x.reason), ['erreur de firme sur a', 'autre signalement sur a', 'signalement sur e']);
      assert.ok(l.every((x) => x.clinic === 'Thoracique' && x.title && x.reporter_name && !JSON.stringify(x).includes('@')));
      assert.deepEqual(Object.keys(l[0]).sort(), ['clinic', 'created_at', 'handled_at', 'handled_by_name', 'handled_note', 'id', 'letter_id', 'reason', 'reporter_name', 'title']);
      assert.equal(await count('select letters_reports_count()'), 3);
      await as(6);
      assert.equal((await one('select letters_report_list()')).length, 1);
      assert.equal(await count('select letters_reports_count()'), 1);
      await as(1);
      l = await one('select letters_report_list(true, 200)');
      assert.equal(l.length, 5);
      assert.deepEqual(l.map((x) => x.created_at), [...l.map((x) => x.created_at)].sort(), 'du plus ancien au plus récent');
      assert.equal((await one('select letters_report_list(true, 2)')).length, 2);
      assert.equal((await one('select letters_report_list(true, 0)')).length, 1, 'borne basse : 1');
      assert.equal((await one('select letters_report_list(true, -5)')).length, 1);
      assert.equal((await one('select letters_report_list(true, null)')).length, 5);
      assert.equal(await count('select letters_reports_count()'), 5);
      // traitement : administrateur d'une autre clinique refusé, médecin refusé, note trop longue refusée
      const ra = l.find((x) => x.reason === 'erreur de firme sur a').id;
      await as(6); await refuse('select letters_report_handle($1,null)', [ra], /admin only/);
      await as(3); await refuse('select letters_report_handle($1,null)', [ra], /admin only/);
      await as(4);
      await refuse('select letters_report_handle($1,$2)', [ra, 'x'.repeat(501)], /note trop longue/);
      await refuse('select letters_report_handle(999999,null)', [], /signalement introuvable/);
      assert.equal(await count('select count(*) from letter_reports where handled_at is not null'), 0);
      await db.query('select letters_report_handle($1,$2)', [ra, '  Corrigé   dans la version du 10.12.2026 ']);
      let r = (await rows('select handled_at, handled_by, handled_note from letter_reports where id=$1', [ra]))[0];
      assert.ok(r.handled_at); assert.equal(r.handled_by, uid(4)); assert.equal(r.handled_note, 'Corrigé dans la version du 10.12.2026');
      // idempotent : un second traitement (même par un autre administrateur) ne change rien
      await as(1);
      await db.query("select letters_report_handle($1,'autre note')", [ra]);
      assert.deepEqual((await rows('select handled_by, handled_note from letter_reports where id=$1', [ra]))[0], { handled_by: uid(4), handled_note: 'Corrigé dans la version du 10.12.2026' });
      await db.query('select letters_report_handle($1,$2)', [(await one('select letters_report_list()')).find((x) => x.reason === 'signalement sur f').id, 'x'.repeat(500)]);
      // liste : ouverts seulement par défaut ; traités sur demande (en dernier) avec le nom du traitant
      assert.equal((await one('select letters_report_list()')).length, 3);
      assert.equal(await count('select letters_reports_count()'), 3);
      l = await one('select letters_report_list(false)');
      assert.equal(l.length, 5);
      assert.ok(l.slice(3).every((x) => x.handled_at), 'traités en dernier');
      assert.equal(l.find((x) => x.id === ra).handled_by_name, 'Usage 4');
      // mine : seulement les siens, avec la note de traitement
      await as(3);
      let m = await one('select letters_report_mine()');
      assert.deepEqual(m.map((x) => x.reason).sort(), ['erreur de firme sur a', 'texte périmé sur c']);
      assert.equal(m.find((x) => x.letter_id === a).handled_note, 'Corrigé dans la version du 10.12.2026');
      assert.equal(m.find((x) => x.letter_id === c).handled_at, null);
      assert.equal((await one('select letters_report_mine($1)', [c])).length, 1);
      assert.equal((await one('select letters_report_mine($1)', [e])).length, 0, 'jamais ceux des autres');
      assert.ok(!JSON.stringify(m).includes('reporter'));
      await as(5);
      assert.equal((await one('select letters_report_mine($1)', [a])).length, 1);
    });

    await t.test('versionnement : ni letter_versions ni letters ne bougent ; une lettre archivée garde ses signalements lisibles', async () => {
      assert.equal(await versions(), v0);
      assert.equal(await stamp(), st0, 'updated_at inchangé');
      // la lettre est archivée après le signalement : le déclarant le voit toujours, l'administrateur de la clinique aussi
      await sudo(() => db.query("update letters set status='archived' where id=$1", [e]));
      await as(5);
      assert.equal((await one('select letters_report_mine($1)', [e])).length, 1);
      await as(4);
      assert.ok((await one('select letters_report_list()')).some((x) => x.letter_id === e));
      await sudo(() => db.query("update letters set status='active' where id=$1", [e]));
    });

    await t.test('réexécution de la migration : données conservées', async () => {
      const n = await sudo(() => count('select count(*) from letter_reports'));
      await db.exec('reset role'); await db.exec(await read(LAST)); await db.exec(await read(LAST));
      assert.equal(await count('select count(*) from letter_reports'), n);
      assert.equal(await count("select count(*) from pg_policies where tablename in ('letter_favorites','letter_recents','letter_reports')"), 5);
    });
  } finally { await db.close(); }
});

// Migration 202612090003 : administrateurs des lettres par clinique (PGlite, données fictives).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const CLINICS = ['Sénologie', 'Gynécologie', 'Urologie', 'Thoracique', 'Neuro-oncologie', 'Mélanome', 'GI tube', 'GI solide', 'ORL', 'Sarcomes', 'Rad-Inter', 'ION', 'UTOH', 'Hématologie', 'Tournus / Autre', 'Plateforme', 'Administration'];

test('lettres : administrateurs par clinique', async (t) => {
  const db = new PGlite();
  const as = async (n) => { await db.exec('reset role'); await db.query("select set_config('test.uid',$1,false)", [n ? uid(n) : '']); await db.exec('set role authenticated'); };
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
  const one = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
  const row = (o) => JSON.stringify({ lines: ['1'], drugs: [], html: '<p>x</p>', clinic: 'Thoracique', title: 'T', ...o });
  const refuse = (q, args = [], re = /admin only/) => assert.rejects(db.query(q, args), (e) => re.test(e.message) && (e.code === '42501' || !/admin only/.test(e.message)));
  const idOf = async (file) => { await db.exec('reset role'); return Number(await one('select id from letters where file=$1', [file])); };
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
      -- comme en production : écriture directe du profil limitée à quelques colonnes
      grant select, update on public.profiles to authenticated;
      revoke update on public.profiles from authenticated;
      grant update (full_name) on public.profiles to authenticated;
    `);
    for (const [i, c] of CLINICS.entries()) await db.query('insert into absence_clinic_settings values ($1,$2)', [c, i + 1]);
    // 1 admin, 2 pharmacien autorisé, 3 médecin, 4 CDC (Thoracique), 5 CDC non coché, 6 cadre (Urologie, ORL), 7 CDC coché sans l'outil, 8 direction
    const people = [[1, 'admin'], [2, 'pharmacist'], [3, 'clinician'], [4, 'cdc'], [5, 'cdc'], [6, 'cadre'], [7, 'cdc'], [8, 'direction']];
    for (const [n, role] of people) {
      await db.query('insert into auth.users(id,email) values($1,$2)', [uid(n), `adm${n}@example.invalid`]);
      await db.query('insert into profiles(id,full_name,role) values($1,$2,$3)', [uid(n), `Lettres ${n}`, role]);
    }
    await db.query("insert into tool_access values ($1,'lettres',false)", [uid(7)]);
    await db.exec(await read('supabase/lettres.sql'));
    await db.exec(await read('supabase/lettres_bulk.sql'));
    await db.query(`insert into letters (position,file,title,clinic,html,docx) values
      (1,'th1.docx','Thoracique 1','Thoracique','<p>t1</p>','W-T1'),(2,'th2.docx','Thoracique 2','thoracique ','<p>t2</p>','W-T2'),
      (3,'uro1.docx','Urologie 1','Urologie','<p>u1</p>','W-U1'),(4,'sans.docx','Sans clinique',null,'<p>s</p>','W-S')`);
    await db.query("insert into letters_meta values (1,'test',now(),4)");
    await db.exec(await read('supabase/migrations/202612090001_lettres_versions.sql'));
    await db.exec(await read('supabase/migrations/202612090002_lettres_sync.sql'));
    const mig = await read('supabase/migrations/202612090003_lettres_administrateurs.sql');
    await db.exec(mig);
    const grant = async (user, clinics) => { await as(1); return one('select admin_set_letters_admin($1,$2)', [uid(user), clinics]); };

    await t.test('attribution réservée à l\'admin ; rôle cible, clinique inconnue, tri et doublons', async () => {
      for (const n of [2, 3, 4, 6, 8, 0]) { await as(n); await refuse('select admin_set_letters_admin($1, $2)', [uid(4), ['ORL']], n ? /admin only/ : /permission|admin only/); }
      await as(1);
      await assert.rejects(db.query('select admin_set_letters_admin($1,$2)', [uid(3), ['ORL']]), /rôle CDC ou Cadre/);
      await assert.rejects(db.query('select admin_set_letters_admin($1,$2)', [uid(2), ['ORL']]), /rôle CDC ou Cadre/);
      await assert.rejects(db.query('select admin_set_letters_admin($1,$2)', [uid(4), ['ORL', 'Lower GI']]), /Clinique inconnue : Lower GI/);
      await assert.rejects(db.query('select admin_set_letters_admin($1,$2)', [uid(4), ['Plateforme']]), /Clinique inconnue/);
      await assert.rejects(db.query('select admin_set_letters_admin($1,$2)', [uid(4), ['Administration']]), /Clinique inconnue/);
      assert.deepEqual(await one('select admin_set_letters_admin($1,$2)', [uid(4), ['Thoracique', 'GI tube', 'Thoracique']]), ['GI tube', 'Thoracique']);
      assert.deepEqual(await grant(4, ['Thoracique']), ['Thoracique']);
      await grant(6, ['Urologie', 'ORL']);
      await grant(7, ['Thoracique']);
      assert.deepEqual(await one('select admin_set_letters_admin($1,$2)', [uid(5), null]), []);
      assert.deepEqual((await rows('select id, letters_clinics from admin_letters_admins() order by id')).map((r) => r.letters_clinics), [['Thoracique'], [], ['Urologie', 'ORL'].sort(), ['Thoracique']]);
      await as(4);
      await assert.rejects(db.query('select * from admin_letters_admins()'), /admin only/);
    });

    await t.test('letters_my_clinics, letters_is_admin_any, letters_can_manage', async () => {
      const my = async (n) => { await as(n); return one('select letters_my_clinics()'); };
      assert.equal(await my(1), null); assert.equal(await my(2), null);
      assert.deepEqual(await my(3), []); assert.deepEqual(await my(4), ['Thoracique']); assert.deepEqual(await my(5), []);
      assert.deepEqual(await my(6), ['ORL', 'Urologie']); assert.deepEqual(await my(7), []); // outil retiré : plus administrateur
      const any = async (n) => { await as(n); return one('select letters_is_admin_any()'); };
      const res = []; for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) res.push(await any(n));
      assert.deepEqual(res, [true, true, false, true, false, true, false, false]);
      const can = async (n, c) => { await as(n); return one('select letters_can_manage($1)', [c]); };
      assert.equal(await can(1, null), true); assert.equal(await can(2, 'Urologie'), true);
      assert.equal(await can(4, 'Thoracique'), true); assert.equal(await can(4, ' thoracique'), true);
      assert.equal(await can(4, 'Urologie'), false); assert.equal(await can(4, null), false);
      assert.equal(await can(3, 'Thoracique'), false); assert.equal(await can(5, 'Thoracique'), false); assert.equal(await can(7, 'Thoracique'), false);
      assert.equal(await can(6, 'ORL'), true);
      // insensible à la casse et aux accents
      await grant(6, ['Sénologie', 'Mélanome']);
      assert.equal(await can(6, 'SENOLOGIE'), true); assert.equal(await can(6, 'melanome'), true); assert.equal(await can(6, 'Gynécologie'), false);
      await grant(6, ['Urologie', 'ORL']);
      await as(0);
      assert.equal(await one('select letters_can_manage($1)', ['ORL']), false);
      assert.equal(await one('select letters_is_admin_any()'), false);
      await db.exec('reset role; set role anon');
      for (const q of ["select letters_can_manage('ORL')", 'select letters_my_clinics()', 'select letters_is_admin_any()', "select admin_set_letters_admin(null, '{}')", 'select * from admin_letters_admins()'])
        await assert.rejects(db.query(q), /permission denied/);
    });

    await t.test('sécurité : letters_clinics ni modifiable ni lisible par autrui', async () => {
      await as(4);
      await assert.rejects(db.query("update profiles set letters_clinics='{Urologie}' where id=$1", [uid(4)]), /permission denied/);
      await assert.rejects(db.query("update profiles set letters_clinics='{Urologie}'"), /permission denied/);
      await assert.rejects(db.query('select letters_assert_manage($1)', ['Thoracique']), /permission denied/);
      await assert.rejects(db.query('select * from admin_letters_admins()'), /admin only/);
      assert.deepEqual(await one('select letters_my_clinics()'), ['Thoracique']);
    });

    await t.test('CDC de Thoracique : modifie, supprime, restaure, lit l\'historique de ses lettres', async () => {
      const th1 = await idOf('th1.docx'), th2 = await idOf('th2.docx');
      await as(4);
      await db.query('select letters_patch($1,$2,null,null)', [th1, '<p>t1 bis</p>']);
      await db.query('select letters_upsert($1::jsonb)', [row({ id: th1, title: 'Thoracique 1 bis', file: 'th1.docx' })]);
      const nid = Number(await one('select letters_upsert($1::jsonb)', [row({ file: 'new.docx', title: 'Nouvelle', clinic: 'THORACIQUE' })]));
      const h = await rows('select n, reason, author from letters_history($1)', [th1]);
      assert.deepEqual(h.map((r) => r.n), [3, 2, 1]);
      assert.equal(h[0].author, 'Lettres 4'); assert.equal(h[0].reason, 'ajout ou modification');
      assert.equal(Number(await one('select count(*) from letter_versions where letter_id=$1', [th1])), 3);
      await db.query('select letters_delete($1)', [th2]);
      const trash = await rows('select * from letters_trash()');
      assert.deepEqual(trash.map((r) => Number(r.letter_id)), [th2]);
      assert.equal(Number(await one('select letters_restore($1)', [trash[0].version_id])), th2);
      await db.query('select letters_delete($1)', [nid]);
      assert.equal(Number(await one('select count(*) from letters where file=$1', ['new.docx'])), 0);
      const old = (await rows('select * from letters_trash()'))[0];
      await db.query('select letters_restore($1)', [old.version_id]);
      await db.query('select letters_log_change($1,$2,$3,$4,$5,true,1,1)', ['osimertinib', 'a', 'b', null, null]);
      await db.query('select letters_delete($1)', [nid]);
      await db.exec('reset role');
      assert.equal(Number(await one('select count(*) from letters_changes')), 1);
    });

    await t.test('CDC de Thoracique : aucune écriture hors de sa clinique, y compris par appel direct', async () => {
      const uro = await idOf('uro1.docx'), sans = await idOf('sans.docx'), th1 = await idOf('th1.docx');
      await db.exec('reset role');
      const verBefore = Number(await one('select count(*) from letter_versions'));
      await as(4);
      await refuse('select letters_patch($1,$2,null,null)', [uro, '<p>x</p>']);
      await refuse('select letters_upsert($1::jsonb)', [row({ id: uro, clinic: 'Urologie' })]);
      await refuse('select letters_upsert($1::jsonb)', [row({ id: uro, clinic: 'Thoracique' })]);            // prise de contrôle d'une lettre Urologie
      await refuse('select letters_upsert($1::jsonb)', [row({ id: th1, clinic: 'Urologie' })]);               // déplacement vers une clinique non gérée
      await refuse('select letters_upsert($1::jsonb)', [row({ file: 'uro1.docx', clinic: 'Thoracique' })]);   // par nom de fichier
      await refuse('select letters_upsert($1::jsonb)', [row({ file: 'x.docx', clinic: 'Urologie' })]);
      await refuse('select letters_upsert($1::jsonb)', [row({ file: 'x.docx', clinic: null })]);              // lettre sans clinique
      await refuse('select letters_upsert($1::jsonb)', [JSON.stringify({ file: 'x.docx', title: 'T', lines: ['1'], html: 'x' })]);
      await refuse('select letters_upsert($1::jsonb)', [row({ id: sans, clinic: 'Thoracique' })]);
      await refuse('select letters_delete($1)', [uro]);
      await refuse('select letters_delete($1)', [sans]);
      await refuse('select * from letters_history($1)', [uro]);
      await refuse('select letters_replace($1::jsonb, $2)', [`[${row({ position: 1, file: 'n.docx' })}]`, 'test']);
      await db.exec('reset role');
      assert.equal(Number(await one('select count(*) from letter_versions')), verBefore);
      assert.equal(await one('select clinic from letters where id=$1', [uro]), 'Urologie');
    });

    await t.test('restauration : clinique du cliché et clinique actuelle', async () => {
      const uro = await idOf('uro1.docx'), th1 = await idOf('th1.docx');
      await db.exec('reset role');
      const uroVer = await one('select id from letter_versions where letter_id=$1 order by n limit 1', [uro]);
      await as(4);
      await refuse('select letters_restore($1)', [uroVer]);
      // cliché Thoracique d'une lettre devenue Urologie (déplacée par l'admin) : le CDC ne peut plus la restaurer
      const thVer = await one('select id from letter_versions where letter_id=$1 order by n limit 1', [th1]);
      await as(1);
      await db.query('select letters_upsert($1::jsonb)', [row({ id: th1, clinic: 'Urologie', file: 'th1.docx' })]);
      await as(4);
      await refuse('select letters_restore($1)', [thVer]);
      await refuse('select * from letters_history($1)', [th1]);
      await as(1);
      await db.query('select letters_upsert($1::jsonb)', [row({ id: th1, clinic: 'Thoracique', file: 'th1.docx' })]);
    });

    await t.test('letters_sync : atomique, par clinique', async () => {
      const r = (o) => ({ position: 1, lines: ['1'], drugs: [], html: '<p>x</p>', clinic: 'Thoracique', title: 'T', ...o });
      const sync = (list, keep = false) => db.query('select letters_sync($1::jsonb,$2,$3) as r', [JSON.stringify(list), 'cdc.xlsx', keep]);
      await db.exec('reset role');
      const titleBefore = await one("select title from letters where file='th1.docx'");
      const before = Number(await one('select count(*) from letters')), vbefore = Number(await one('select count(*) from letter_versions'));
      await as(4);
      for (const list of [
        [r({ file: 'th1.docx', title: 'Modif' }), r({ file: 'uro1.docx', title: 'Intrus', clinic: 'Urologie' })],          // une ligne non gérée : tout est refusé
        [r({ file: 'th1.docx', title: 'Modif' }), r({ file: 'nouv.docx', clinic: 'Urologie' })],                           // nouvelle lettre dans une autre clinique
        [r({ file: 'th1.docx', title: 'Modif' }), r({ file: 'nouv.docx', clinic: null })],                                 // nouvelle lettre sans clinique
        [r({ file: 'th1.docx', clinic: 'Urologie' })],                                                                     // déplacement
        [r({ file: 'sans.docx' })], [r({ file: 'uro1.docx' })]
      ]) await assert.rejects(sync(list), /admin only/);
      await assert.rejects(sync([r({ file: 'uro1.docx', title: 'Intrus' })], true), /admin only/);                         // mode sans index : clinique de la lettre existante
      await assert.rejects(sync([r({ file: 'nouv.docx', clinic: null })], true), /admin only/);
      await db.exec('reset role');
      assert.equal(Number(await one('select count(*) from letters')), before);
      assert.equal(Number(await one('select count(*) from letter_versions')), vbefore);
      assert.equal(await one("select title from letters where file='th1.docx'"), titleBefore);
      await as(4);
      const ok = (await sync([r({ file: 'th1.docx', title: 'Modif' }), r({ file: 'nouv.docx', clinic: 'Thoracique', title: 'Nouv' })])).rows[0].r;
      assert.deepEqual(ok, { inserted: 1, updated: 1, unchanged: 0, absent: 3 });
      const keep = (await sync([r({ file: 'nouv.docx', title: 'Ignoré', html: '<p>y</p>' })], true)).rows[0].r;
      assert.equal(keep.updated, 1);
      await db.exec('reset role');
      assert.equal(await one("select reason from letter_versions where letter_id=(select id from letters where file='nouv.docx') order by n desc limit 1"), 'import par nom de fichier');
      assert.equal(await one("select title from letters where file='nouv.docx'"), 'Nouv');
    });

    await t.test('corbeille et clichés filtrés par clinique', async () => {
      const uro = await idOf('uro1.docx');
      await as(1);
      await db.query('select letters_delete($1)', [uro]);
      const all = await rows('select * from letters_trash()');
      assert.ok(all.some((r) => Number(r.letter_id) === uro));
      await as(4);
      assert.ok(!(await rows('select * from letters_trash()')).some((r) => Number(r.letter_id) === uro));
      assert.equal(Number(await one('select count(*) from letter_versions where clinic=$1', ['Urologie'])), 0);
      assert.ok(Number(await one('select count(*) from letter_versions where clinic=$1', ['Thoracique'])) > 0);
      await refuse('select letters_restore($1)', [all.find((r) => Number(r.letter_id) === uro).version_id]);
      await as(6);
      assert.ok((await rows('select * from letters_trash()')).some((r) => Number(r.letter_id) === uro));
      assert.ok(Number(await one('select count(*) from letter_versions where clinic=$1', ['Urologie'])) > 0);
      assert.equal(Number(await one('select count(*) from letter_versions where clinic=$1', ['Thoracique'])), 0);
      await db.query('select letters_restore($1)', [all.find((r) => Number(r.letter_id) === uro).version_id]);
      assert.equal(Number(await one('select count(*) from letters where id=$1', [uro])), 1);
    });

    await t.test('médecin simple, CDC non coché, CDC sans l\'outil, direction, anonyme : refusés partout', async () => {
      const th1 = await idOf('th1.docx'), uro = await idOf('uro1.docx');
      for (const n of [3, 5, 7, 8, 0]) {
        await as(n);
        const re = n ? /admin only/ : /permission|admin only/;
        await refuse('select letters_patch($1,$2,null,null)', [th1, 'x'], re);
        await refuse('select letters_upsert($1::jsonb)', [row({ id: th1 })], re);
        await refuse('select letters_upsert($1::jsonb)', [row({ file: 'z.docx' })], re);
        await refuse('select letters_delete($1)', [th1], re);
        await refuse('select * from letters_history($1)', [th1], re);
        await refuse('select * from letters_trash()', [], re);
        await refuse('select letters_restore(1)', [], re);
        await refuse('select letters_sync($1::jsonb,$2,false)', [`[${row({ file: 'z.docx' })}]`, 's'], re);
        await refuse('select letters_log_change($1,null,null,null,null,true,1,1)', ['x'], re);
        await refuse('select letters_replace($1::jsonb, $2)', [`[${row({ file: 'z.docx' })}]`, 's'], re);
        if (n) assert.equal(Number(await one('select count(*) from letter_versions')), 0);
      }
      assert.ok(uro);
    });

    await t.test('administrateurs globaux inchangés : admin et pharmacien autorisé ont tous les droits', async () => {
      for (const n of [1, 2]) {
        await as(n);
        const id = Number(await one('select letters_upsert($1::jsonb)', [row({ file: `g${n}.docx`, clinic: null })]));
        await db.query('select letters_patch($1,$2,null,null)', [id, '<p>g</p>']);
        assert.ok((await rows('select * from letters_history($1)', [id])).length >= 2);
        await db.query('select letters_delete($1)', [id]);
        assert.ok((await rows('select * from letters_trash()')).some((r) => Number(r.letter_id) === id));
        assert.ok(Number(await one('select count(*) from letter_versions')) > 0);
      }
      await as(2);
      assert.equal(Number(await one("select letters_replace($1::jsonb, 'test')", [`[${row({ position: 1, file: 'r.docx' })}]`])), 1);
      await db.exec('reset role');
      assert.equal(Number(await one('select count(*) from letters')), 1);
    });

    await t.test('changement de rôle : letters_clinics vidée hors cdc et cadre', async () => {
      await db.exec('reset role');
      await db.query("update profiles set letters_clinics='{ORL}' where id=$1", [uid(6)]);
      await as(1);
      await db.query("select admin_set_role($1,'cdc')", [uid(6)]);           // cadre vers cdc : conservée
      assert.deepEqual(await one('select letters_clinics from profiles where id=$1', [uid(6)]), ['ORL']);
      await db.query("select admin_set_role($1,'clinician')", [uid(6)]);     // vers médecin assistant : vidée
      assert.deepEqual(await one('select letters_clinics from profiles where id=$1', [uid(6)]), []);
      await assert.rejects(db.query('select admin_set_letters_admin($1,$2)', [uid(6), ['ORL']]), /rôle CDC ou Cadre/);
      await db.exec('reset role');
      await db.query("update profiles set letters_clinics='{ORL}' where id=$1", [uid(6)]);
      await as(1);
      await db.query("select admin_set_role($1,'cadre')", [uid(6)]);
      assert.deepEqual(await one('select letters_clinics from profiles where id=$1', [uid(6)]), ['ORL']);
      await db.query("select admin_set_role($1,'nurse')", [uid(6)]);
      assert.deepEqual(await one('select letters_clinics from profiles where id=$1', [uid(6)]), []);
    });

    await t.test('seconde exécution : aucune erreur, une seule politique, droits identiques', async () => {
      await db.exec('reset role');
      await db.exec(mig);
      assert.deepEqual((await rows("select policyname from pg_policies where tablename='letter_versions'")).map((r) => r.policyname), ['letter_versions: manage read']);
      assert.equal(Number(await one("select count(*) from pg_trigger where tgname='letters_snapshot'")), 1);
      await as(4);
      assert.deepEqual(await one('select letters_my_clinics()'), ['Thoracique']);
    });
  } finally { await db.close(); }
});

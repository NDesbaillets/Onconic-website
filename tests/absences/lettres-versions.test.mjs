// Migration 202612090001 : versionnement des lettres d'assurance (PGlite, données fictives).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

test('lettres : versions, historique, corbeille, restauration, droits', async (t) => {
  const db = new PGlite();
  const as = async (n) => { await db.exec('reset role'); await db.query("select set_config('test.uid',$1,false)", [n ? uid(n) : '']); await db.exec('set role authenticated'); };
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
  const one = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
  const vers = (id) => rows('select n, action, reason, docx_same, docx, created_by from letter_versions where letter_id = $1 order by n', [id]);
  const row = (o) => JSON.stringify({ lines: ['1'], drugs: [], html: '<p>x</p>', clinic: 'ORL', ...o });
  try {
    await db.exec(await read('tests/absences/fixture.sql'));
    // Réduction de has_tool / is_app_admin(text) de supabase/schema.sql : admin, pharmacien autorisé, médecin avec l'outil
    await db.exec(`
      create function public.tool_allowed(p_user uuid, p_tool text) returns boolean language sql stable security definer as $$
        select case when p.role = 'admin' then true
          when exists (select 1 from public.tool_access a where a.user_id = p_user and a.tool = p_tool) then (select a.allowed from public.tool_access a where a.user_id = p_user and a.tool = p_tool)
          else p.role in ('pharmacist', 'clinician') end from public.profiles p where p.id = p_user $$;
      create function public.has_tool(p_tool text) returns boolean language sql stable security definer as $$ select coalesce(public.tool_allowed(auth.uid(), p_tool), false) $$;
      create function public.is_app_admin(p_tool text) returns boolean language sql stable security definer as $$
        select coalesce(public.current_role_name() = 'admin' or (public.current_role_name() = 'pharmacist' and public.tool_allowed(auth.uid(), p_tool)), false) $$;
      grant execute on function public.has_tool(text), public.is_app_admin(text) to authenticated;
    `);
    // 1 admin, 2 pharmacien autorisé, 3 médecin avec l'outil, 4 pharmacien sans l'outil
    for (const [n, role] of [[1, 'admin'], [2, 'pharmacist'], [3, 'clinician'], [4, 'pharmacist']]) {
      await db.query('insert into auth.users(id,email) values($1,$2)', [uid(n), `let${n}@example.invalid`]);
      await db.query('insert into profiles(id,full_name,role) values($1,$2,$3)', [uid(n), `Lettres ${n}`, role]);
    }
    await db.query("insert into tool_access values ($1,'lettres',false)", [uid(4)]);
    await db.exec(await read('supabase/lettres.sql'));
    await db.exec(await read('supabase/lettres_bulk.sql'));
    // Lettres existantes avant la migration
    await db.query("insert into letters (position,file,title,clinic,html,docx) values (1,'a.docx','Lettre A','ORL','<p>a</p>','WORD-A'),(2,'b.docx','Lettre B','ORL','<p>b</p>','WORD-B')");
    await db.query("insert into letters_meta values (1,'test',now(),2)");

    const mig = await read('supabase/migrations/202612090001_lettres_versions.sql');
    await db.exec(mig);

    await t.test('reprise : une version initiale par lettre', async () => {
      const v = await rows('select letter_id, n, action, reason, created_by from letter_versions order by letter_id');
      assert.deepEqual(v.map((r) => [r.n, r.action, r.reason, r.created_by]), [[1, 'insert', 'état initial', null], [1, 'insert', 'état initial', null]]);
    });

    await t.test('chaque fonction crée une version avec son motif', async () => {
      await as(1);
      const idA = Number(await one("select id from letters where file='a.docx'"));
      await db.query('select letters_patch($1, $2, null, null)', [idA, '<p>a2</p>']);
      await db.query('select letters_upsert($1::jsonb)', [row({ id: idA, title: 'Lettre A bis' })]);
      const idC = Number(await one('select letters_upsert($1::jsonb)', [row({ file: 'c.docx', title: 'Lettre C', docx: 'WORD-C' })]));
      await db.query('select letters_delete($1)', [idC]);
      await as(0); await db.exec('reset role');
      const a = await vers(idA);
      assert.deepEqual(a.map((r) => [r.n, r.action, r.reason]), [[1, 'insert', 'état initial'], [2, 'update', 'modification en bloc ou texte'], [3, 'update', 'ajout ou modification']]);
      assert.equal(a[1].created_by, uid(1));
      assert.deepEqual((await vers(idC)).map((r) => [r.n, r.action, r.reason]), [[1, 'insert', 'ajout ou modification'], [2, 'delete', 'suppression']]);
      assert.equal(await one('select title from letter_versions where letter_id=$1 and n=2', [idC]), 'Lettre C');
    });

    await t.test('mise à jour sans changement : aucune version', async () => {
      await as(1);
      const idB = Number(await one("select id from letters where file='b.docx'"));
      const before = Number(await one('select count(*) from letter_versions where letter_id=$1', [idB]));
      await db.query('select letters_patch($1, $2, null, null)', [idB, '<p>b</p>']);
      assert.equal(Number(await one('select count(*) from letter_versions where letter_id=$1', [idB])), before);
    });

    await t.test('docx_same et restauration du bon Word', async () => {
      await as(1);
      const idB = Number(await one("select id from letters where file='b.docx'"));
      await db.query('select letters_patch($1, $2, null, null)', [idB, '<p>b2</p>']);            // n=2, Word inchangé
      await db.query('select letters_patch($1, $2, null, $3)', [idB, '<p>b3</p>', 'WORD-B2']);   // n=3, nouveau Word
      await db.query('select letters_patch($1, $2, null, null)', [idB, '<p>b4</p>']);            // n=4, Word inchangé
      await db.exec('reset role');
      const v = await vers(idB);
      assert.deepEqual(v.map((r) => [r.docx_same, r.docx]), [[false, 'WORD-B'], [true, null], [false, 'WORD-B2'], [true, null]]);
      await as(1);
      const vid = (n) => one('select id from letter_versions where letter_id=$1 and n=$2', [idB, n]);
      assert.equal(Number(await one('select letters_restore($1)', [await vid(2)])), idB);
      assert.deepEqual(await rows('select html, docx from letters where id=$1', [idB]), [{ html: '<p>b2</p>', docx: 'WORD-B' }]);
      await db.query('select letters_restore($1)', [await vid(4)]);
      assert.equal(await one('select docx from letters where id=$1', [idB]), 'WORD-B2');
      const h = await rows('select n, reason, author from letters_history($1)', [idB]);
      assert.deepEqual(h.map((r) => r.n), [6, 5, 4, 3, 2, 1]);
      assert.equal(h[0].reason, 'restauration de la version 4');
      assert.equal(h[0].author, 'Lettres 1');
      assert.equal(h[5].author, null);
    });

    await t.test('restauration d\'une lettre supprimée avec le même id', async () => {
      await as(1);
      const idA = Number(await one("select id from letters where file='a.docx'"));
      await db.query('select letters_delete($1)', [idA]);
      const trash = await rows('select * from letters_trash()');
      assert.ok(trash.some((r) => Number(r.letter_id) === idA && r.title === 'Lettre A bis'));
      const vid = trash.find((r) => Number(r.letter_id) === idA).version_id;
      assert.equal(Number(await one('select letters_restore($1)', [vid])), idA);
      assert.deepEqual(await rows('select title, docx from letters where id=$1', [idA]), [{ title: 'Lettre A bis', docx: 'WORD-A' }]);
      assert.ok(!(await rows('select * from letters_trash()')).some((r) => Number(r.letter_id) === idA));
      assert.equal(Number(await one('select row_count from letters_meta')), Number(await one('select count(*) from letters')));
      await assert.rejects(db.query('select letters_restore(999999)'), /version introuvable/);
      // Garde anti-doublon : lettre supprimée dont le nom de fichier est repris par une autre lettre
      await db.query('select letters_delete($1)', [idA]);
      await db.query('select letters_upsert($1::jsonb)', [row({ file: 'a.docx', title: 'Reprise de A' })]);
      const old = (await rows('select * from letters_trash()')).find((r) => Number(r.letter_id) === idA);
      await assert.rejects(db.query('select letters_restore($1)', [old.version_id]), /même nom de fichier/);
    });

    await t.test('letters_replace : suppressions puis nouvelles lettres', async () => {
      await as(1);
      const n = Number(await one('select letters_replace($1::jsonb, $2)', [`[${row({ position: 1, file: 'n.docx', title: 'Nouvelle' })}]`, 'test']));
      assert.equal(n, 1);
      await db.exec('reset role');
      assert.equal(Number(await one("select count(*) from letter_versions where action='delete' and reason='import complet'")), 2);
      assert.equal(await one("select reason from letter_versions where title='Nouvelle'"), 'import complet');
    });

    await t.test('droits : admin et pharmacien autorisé oui, les autres non', async () => {
      for (const n of [1, 2]) {
        await as(n);
        assert.ok(Number(await one('select count(*) from letter_versions')) > 0);
        await rows('select * from letters_trash()');
      }
      const id = Number(await one('select id from letters limit 1'));
      await as(2);
      const vid = await one('select id from letter_versions order by id limit 1');
      await db.query('select letters_restore($1)', [vid]);
      for (const n of [3, 4, 0]) {
        await as(n);
        if (n) assert.equal(Number(await one('select count(*) from letter_versions')), 0);
        for (const q of ['select * from letters_history(1)', 'select * from letters_trash()', 'select letters_restore(1)'])
          await assert.rejects(db.query(q), n ? /admin only/ : /permission|admin only/);
        await assert.rejects(db.query("insert into letter_versions (letter_id,n,action) values (1,99,'insert')"), /permission denied/);
        await assert.rejects(db.query('update letter_versions set reason=null'), /permission denied/);
        await assert.rejects(db.query('delete from letter_versions'), /permission denied/);
      }
      assert.ok(id);
    });

    await t.test('seconde exécution : pas de doublon, pas d\'erreur', async () => {
      await db.exec('reset role');
      const before = Number(await one('select count(*) from letter_versions'));
      await db.exec(mig);
      assert.equal(Number(await one('select count(*) from letter_versions')), before);
      assert.equal(Number(await one("select count(*) from pg_trigger where tgname='letters_snapshot'")), 1);
      assert.equal(Number(await one("select count(*) from (select letter_id, n from letter_versions group by 1,2 having count(*)>1) x")), 0);
    });
  } finally { await db.close(); }
});

// Migration 202612090002 : letters_sync, mise à jour par nom de fichier (PGlite, données fictives).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

test('lettres_sync : mise à jour par nom de fichier', async (t) => {
  const db = new PGlite();
  const as = async (n) => { await db.exec('reset role'); await db.query("select set_config('test.uid',$1,false)", [n ? uid(n) : '']); await db.exec('set role authenticated'); };
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
  const one = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
  const row = (o) => ({ position: 1, lines: ['1'], drugs: [], html: '<p>x</p>', clinic: 'ORL', title: 'T', ...o });
  const sync = async (list, keep = false) => (await db.query('select letters_sync($1::jsonb, $2, $3) as r', [JSON.stringify(list), 'test.xlsx', keep])).rows[0].r;
  const byFile = async (f) => (await rows('select * from letters where file=$1', [f]))[0];
  const nver = async (id) => Number(await one('select count(*) from letter_versions where letter_id=$1', [id]));
  try {
    await db.exec(await read('tests/absences/fixture.sql'));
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
    for (const [n, role] of [[1, 'admin'], [3, 'clinician']]) {
      await db.query('insert into auth.users(id,email) values($1,$2)', [uid(n), `let${n}@example.invalid`]);
      await db.query('insert into profiles(id,full_name,role) values($1,$2,$3)', [uid(n), `Lettres ${n}`, role]);
    }
    await db.exec(await read('supabase/lettres.sql'));
    await db.exec(await read('supabase/lettres_bulk.sql'));
    await db.exec(await read('supabase/migrations/202612090001_lettres_versions.sql'));
    const mig = await read('supabase/migrations/202612090002_lettres_sync.sql');
    await db.exec(mig);

    await t.test('insertion de nouvelles lettres', async () => {
      await as(1);
      const r = await sync([row({ file: 'a.docx', title: 'A', position: 1, docx: 'WORD-A' }), row({ file: 'b.docx', title: 'B', position: 2 })]);
      assert.deepEqual(r, { inserted: 2, updated: 0, unchanged: 0, absent: 0 });
      assert.equal(Number(await one('select row_count from letters_meta')), 2);
      assert.equal(await one('select source_file from letters_meta'), 'test.xlsx');
    });

    await t.test('mise à jour : id conservé, version avec motif ; identique : aucune version', async () => {
      const a = await byFile('a.docx');
      const before = await nver(a.id);
      const r = await sync([row({ file: 'a.docx', title: 'A2', position: 1, html: '<p>a2</p>' }), row({ file: 'b.docx', title: 'B', position: 2 })]);
      assert.deepEqual(r, { inserted: 0, updated: 1, unchanged: 1, absent: 0 });
      assert.equal((await byFile('a.docx')).id, a.id);
      assert.equal(await nver(a.id), before + 1);
      assert.equal(await one('select reason from letter_versions where letter_id=$1 order by n desc limit 1', [a.id]), 'import par nom de fichier');
      const b = await byFile('b.docx'), bb = await nver(b.id);
      assert.deepEqual(await sync([row({ file: 'b.docx', title: 'B', position: 2 })]), { inserted: 0, updated: 0, unchanged: 1, absent: 1 });
      assert.equal(await nver(b.id), bb);
    });

    await t.test('Word conservé si docx absent de l\'import', async () => {
      assert.equal((await byFile('a.docx')).docx, 'WORD-A');
    });

    await t.test('p_keep_meta : vrai conserve les champs, faux les remplace', async () => {
      const r = await sync([row({ file: 'a.docx', title: 'Autre', clinic: 'GI', lines: ['9'], html: '<p>a3</p>' })], true);
      assert.deepEqual(r, { inserted: 0, updated: 1, unchanged: 0, absent: 1 });
      let a = await byFile('a.docx');
      assert.deepEqual([a.title, a.clinic, a.lines, a.html], ['A2', 'ORL', ['1'], '<p>a3</p>']);
      await sync([row({ file: 'a.docx', title: 'Autre', clinic: 'GI', lines: ['9'], html: '<p>a3</p>' })], false);
      a = await byFile('a.docx');
      assert.deepEqual([a.title, a.clinic, a.lines], ['Autre', 'GI', ['9']]);
    });

    await t.test('nouvelle lettre en mode keep_meta : position après la dernière', async () => {
      const max = Number(await one('select max(position) from letters'));
      const r = await sync([row({ file: 'c.docx', position: 1 }), row({ file: 'd.docx', position: 2 })], true);
      assert.equal(r.inserted, 2);
      assert.equal(Number((await byFile('c.docx')).position), max + 1);
      assert.equal(Number((await byFile('d.docx')).position), max + 2);
    });

    await t.test('absentes conservées et comptées', async () => {
      const r = await sync([row({ file: 'a.docx', title: 'Autre', clinic: 'GI', lines: ['9'], html: '<p>a3</p>' })]);
      assert.equal(r.absent, 3);
      assert.equal(Number(await one('select count(*) from letters')), 4);
    });

    await t.test('doublon ou nom vide : erreur', async () => {
      await assert.rejects(sync([row({ file: 'x.docx' }), row({ file: 'x.docx' })]), /en double dans l'import : x\.docx/);
      await assert.rejects(sync([row({ file: ' ' })]), /vide/);
      assert.equal(Number(await one('select count(*) from letters')), 4);
    });

    await t.test('tableau invalide, nom en NFD, médicaments conservés', async () => {
      await assert.rejects(db.query("select letters_sync('{\"a\":1}'::jsonb, 'x', false)"), /tableau de lettres attendu/);
      const nfc = 'é.docx', nfd = 'e\u0301.docx';
      await sync([row({ file: nfc, title: 'Accent', drugs: [{ substance: 'x' }] })]);
      const n0 = Number(await one('select count(*) from letters'));
      const r = await sync([row({ file: nfd, title: 'Accent', drugs: [] })], true);
      assert.equal(r.inserted, 0);
      assert.equal(Number(await one('select count(*) from letters')), n0);
      assert.equal(Number(await one("select jsonb_array_length(drugs) from letters where file = $1", [nfc])), 1);
    });

    await t.test('droits : médecin et anonyme refusés', async () => {
      await as(3);
      await assert.rejects(sync([row({ file: 'z.docx' })]), (e) => e.code === '42501' || /admin only/.test(e.message));
      await as(0);
      await assert.rejects(sync([row({ file: 'z.docx' })]), /permission|admin only/);
    });

    await t.test('migration réexécutable', async () => {
      await db.exec('reset role');
      await db.exec(mig);
      await db.exec(mig);
    });
  } finally { await db.close(); }
});

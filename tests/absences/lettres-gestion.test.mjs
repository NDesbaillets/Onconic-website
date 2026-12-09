// Migration 202612090004 : page de gestion des lettres (PGlite, données fictives).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const CLINICS = ['Sénologie', 'Gynécologie', 'Urologie', 'Thoracique', 'Neuro-oncologie', 'Mélanome', 'GI tube', 'GI solide', 'ORL', 'Sarcomes', 'Rad-Inter', 'ION', 'UTOH', 'Hématologie', 'Tournus / Autre', 'Plateforme', 'Administration'];
const E1 = '\u00e9', E2 = 'e\u0301';
const drug = (substance, brand, company, code, route = 'IV') => ({ substance, brand, company, code, route, posology: '', offLabel: false });

test('lettres : page de gestion (2b)', async (t) => {
  const db = new PGlite();
  const as = async (n) => { await db.exec('reset role'); await db.query("select set_config('test.uid',$1,false)", [n ? uid(n) : '']); await db.exec('set role authenticated'); };
  const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
  const one = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
  const count = async (sql, args = []) => Number(await one(sql, args));
  const refuse = (q, args = [], re = /admin only/) => assert.rejects(db.query(q, args), (e) => re.test(e.message));
  const list = async (filters = {}, sort = 'title', limit = 50, offset = 0) => rows('select * from letters_list($1::jsonb,$2,$3,$4)', [JSON.stringify(filters), sort, limit, offset]);
  const files = async (filters = {}) => (await list(filters, 'position', 200)).map((r) => r.file.replace(/\.docx$/, '')).sort();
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
    // 1 admin, 2 pharmacien autorisé, 3 médecin, 4 CDC (Thoracique), 5 CDC non coché, 6 cadre (Urologie, ORL), 7 médecin sans l'outil
    const people = [[1, 'admin'], [2, 'pharmacist'], [3, 'clinician'], [4, 'cdc'], [5, 'cdc'], [6, 'cadre'], [7, 'clinician']];
    for (const [n, role] of people) {
      await db.query('insert into auth.users(id,email) values($1,$2)', [uid(n), `ges${n}@example.invalid`]);
      await db.query('insert into profiles(id,full_name,role) values($1,$2,$3)', [uid(n), `Gestion ${n}`, role]);
    }
    await db.query("insert into tool_access values ($1,'lettres',false)", [uid(7)]);
    await db.exec(await read('supabase/lettres.sql'));
    await db.exec(await read('supabase/lettres_bulk.sql'));
    await db.query("insert into letters_meta values (1,'test',now(),0)");
    for (const m of ['202612090001_lettres_versions', '202612090002_lettres_sync', '202612090003_lettres_administrateurs']) await db.exec(await read(`supabase/migrations/${m}.sql`));
    await db.exec('reset role');
    await db.query("update profiles set letters_clinics='{Thoracique}' where id=$1", [uid(4)]);
    await db.query("update profiles set letters_clinics='{Urologie,ORL}' where id=$1", [uid(6)]);

    // Jeu de lettres fictives, avant la migration 0004 (reprise de updated_at et des colonnes dérivées)
    const NFD = 'é.docx';
    const seed = [
      ['a', 1, 'Thoracique', 'Pembrolizumab 1re ligne CBNPC', 'CBNPC', 'PD-L1 ≥ 50 %', ['1L'], [drug('pembrolizumab', 'Keytruda', 'MSD', '21251.01')]],
      ['b', 2, 'Thoracique', 'Pembrolizumab carboplatine', 'CBNPC non épidermoïde', null, ['1L', '2L'],
        [drug('pembrolizumab', 'Keytruda', 'MSD', 'Hors limitation LS – art. 71b OAMal'), drug('carboplatine', 'Carboplatine Teva', 'Teva', 'LS, sans LIM')]],
      ['c', 3, 'Urologie', 'Enzalutamide prostate', 'Prostate', null, ['1L'], [drug('enzalutamide', 'Xtandi', 'Astellas', 'LS, sans code d’indication', 'PO')]],
      ['d', 4, 'Sénologie', 'Trastuzumab sein HER2', 'Sein', 'HER2', ['adj'], [drug('trastuzumab', 'Herceptin', 'Roche', 'art. 71a OAMal', 'SC')]],
      ['e', 5, null, 'Sans clinique', null, null, ['1L'], []],
      ['f', 6, 'Thoracique', 'Osimertinib adjuvant', 'CBNPC', 'EGFR ex19del', ['adj'], [drug('osimertinib', 'Tagrisso', 'AstraZeneca', '12345.01', 'PO')]],
      ['g', 7, 'Urologie', 'Étoposide', null, null, [], [drug('Étoposide', 'Vepesid', 'Fictive SA', '')]],
      [E1, 8, 'Thoracique', 'Doublon', null, null, ['1L'], [drug('gemcitabine', 'Gemzar', 'Lilly', '1111.01')]],
      [NFD.replace(/\.docx$/, ''), 9, 'Thoracique', 'doublon', null, null, ['1L'], [drug('gemcitabine', 'Gemzar', 'Lilly', '1111.01')]],
      ['j', 3, 'Sénologie', 'Position trois', null, null, ['1L'], [drug('trastuzumab', 'Herceptin', 'Roche', 'LS, sans LIM', 'SC')]]
    ];
    for (const [f, position, clinic, title, diagnosis, markers, lines, drugs] of seed)
      await db.query('insert into letters (position,file,title,clinic,diagnosis,markers,lines,drugs,html,docx) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [position, `${f}.docx`, title, clinic, diagnosis, markers, lines, JSON.stringify(drugs), `<p>${title}</p>`, 'W-' + f]);
    await db.query("update letter_versions set created_at = '2026-01-02T10:00:00Z'");
    const versionsBefore = await count('select count(*) from letter_versions');
    assert.equal(versionsBefore, 10);

    const mig = await read('supabase/migrations/202612090004_lettres_gestion.sql');
    await db.exec(mig);

    await t.test('reprise : updated_at depuis la dernière version, aucune version créée, colonnes dérivées remplies', async () => {
      assert.equal(await count('select count(*) from letter_versions'), versionsBefore);
      assert.equal(await count("select count(*) from letters where updated_at = '2026-01-02T10:00:00Z'"), 10);
      const a = (await rows("select coverage, substances, brands, companies, search from letters where file='a.docx'"))[0];
      assert.deepEqual([a.coverage, a.substances, a.brands, a.companies], [['ls_code'], ['pembrolizumab'], ['keytruda'], ['msd']]);
      assert.match(a.search, /pembrolizumab 1re ligne cbnpc/);
      assert.deepEqual(await one("select substances from letters where file='g.docx'"), ['etoposide']);
      assert.match(await one("select search from letters where file='g.docx'"), /etoposide/);
    });

    await t.test('letters_fold et letters_coverage : graphies réelles', async () => {
      assert.equal(await one("select letters_fold('Étoposide ÇA – d’indication')"), "etoposide ca – d'indication");
      const cov = (code) => one('select letters_coverage($1::jsonb)', [JSON.stringify([{ code }])]);
      assert.deepEqual(await cov('Hors limitation LS – art. 71a OAMal'), ['art71a']);
      assert.deepEqual(await cov('Art. 71B'), ['art71b']);
      assert.deepEqual(await cov('art. 71 c OAMal'), ['art71c']);
      assert.deepEqual(await cov('hors LS 71d'), ['art71d']);
      assert.deepEqual(await cov('LS, sans LIM'), ['ls_sans_lim']);
      assert.deepEqual(await cov('LS, sans code d’indication'), ['ls_sans_code']);
      assert.deepEqual(await cov("LS, sans code d'indication"), ['ls_sans_code']);
      assert.deepEqual(await cov('21251.01'), ['ls_code']);
      assert.deepEqual(await cov('1234.56'), ['ls_code']);
      assert.deepEqual(await cov(''), ['autre']);
      assert.deepEqual(await cov('texte libre'), ['autre']);
      assert.deepEqual(await one('select letters_coverage($1::jsonb)', [JSON.stringify([{ code: '21251.01' }, { code: 'LS, sans LIM' }, { code: 'art. 71a' }, { code: '12345.01' }])]), ['art71a', 'ls_code', 'ls_sans_lim']);
      assert.deepEqual(await one('select letters_coverage($1::jsonb)', [JSON.stringify([{ substance: 'x' }])]), ['autre']);
      assert.deepEqual(await one("select letters_coverage('[]'::jsonb)"), []);
      assert.deepEqual(await one('select letters_coverage(null)'), []);
      assert.deepEqual(await one("select letters_coverage('{\"code\":\"x\"}'::jsonb)"), []);
    });

    await t.test('updated_at : ne change que si la ligne change ; aucune version parasite', async () => {
      await as(1);
      const id = await count("select id from letters where file='a.docx'");
      const v0 = await count('select count(*) from letter_versions where letter_id=$1', [id]);
      await db.query('select letters_patch($1,$2,null,null)', [id, '<p>Pembrolizumab 1re ligne CBNPC</p>']); // identique
      await db.exec('reset role');
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1', [id]), v0);
      assert.equal(await count("select count(*) from letters where file='a.docx' and updated_at = '2026-01-02T10:00:00Z'"), 1);
      await db.query("update letters set title = title, drugs = drugs where id = $1", [id]);
      assert.equal(await count("select count(*) from letters where id=$1 and updated_at = '2026-01-02T10:00:00Z'", [id]), 1);
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1', [id]), v0);
      await db.query("update letters set updated_at = now() where id = $1", [id]); // une écriture directe ne déplace pas la date
      assert.equal(await count("select count(*) from letters where id=$1 and updated_at = '2026-01-02T10:00:00Z'", [id]), 1);
      await as(1);
      await db.query('select letters_patch($1,$2,null,null)', [id, '<p>modifiée</p>']);
      await db.exec('reset role');
      assert.equal(await count('select count(*) from letter_versions where letter_id=$1', [id]), v0 + 1);
      assert.equal(await count("select count(*) from letters where id=$1 and updated_at > '2026-01-02T10:00:00Z'", [id]), 1);
      await as(1);
      await db.query('select letters_patch($1,$2,null,null)', [id, '<p>Pembrolizumab 1re ligne CBNPC</p>']);
    });

    await t.test('colonnes générées : après letters_patch, letters_sync et letters_restore', async () => {
      await as(1);
      const id = await count("select id from letters where file='a.docx'");
      const cols = async () => (await rows('select coverage, substances, brands, companies from letters where id=$1', [id]))[0];
      await db.query('select letters_patch($1,$2,$3::jsonb,null)', [id, '<p>x</p>', JSON.stringify([drug('Nivolumab', 'Opdivo', 'BMS', 'art. 71d')])]);
      assert.deepEqual(await cols(), { coverage: ['art71d'], substances: ['nivolumab'], brands: ['opdivo'], companies: ['bms'] });
      const r = (o) => ({ position: 1, file: 'a.docx', title: 'Pembrolizumab 1re ligne CBNPC', clinic: 'Thoracique', lines: ['1L'], html: '<p>y</p>', docx: 'W-a', drugs: [drug('Atezolizumab', 'Tecentriq', 'Roche', 'LS, sans LIM')], ...o });
      const sync = (list, keep = false) => one('select letters_sync($1::jsonb,$2,$3)', [JSON.stringify(list), 'x.xlsx', keep]);
      assert.equal((await sync([r({})])).updated, 1);
      assert.deepEqual(await cols(), { coverage: ['ls_sans_lim'], substances: ['atezolizumab'], brands: ['tecentriq'], companies: ['roche'] });
      await db.exec('reset role');
      const v = await count('select count(*) from letter_versions');
      await as(1);
      assert.equal((await sync([r({})])).unchanged, 1);   // rien ne change : ni mise à jour ni version
      await db.exec('reset role');
      assert.equal(await count('select count(*) from letter_versions'), v);
      const first = await count('select id from letter_versions where letter_id=$1 and n=1', [id]);
      await as(1);
      await db.query('select letters_restore($1)', [first]);
      assert.deepEqual(await cols(), { coverage: ['ls_code'], substances: ['pembrolizumab'], brands: ['keytruda'], companies: ['msd'] });
      await db.exec('reset role');
      assert.equal(await one('select reason from letter_versions where letter_id=$1 order by n desc limit 1', [id]), 'restauration de la version 1');
      // lettre supprimée puis restaurée : colonnes recalculées
      await as(1);
      await db.query('select letters_delete($1)', [id]);
      const trash = (await rows('select * from letters_trash()')).find((x) => Number(x.letter_id) === id);
      await db.query('select letters_restore($1)', [trash.version_id]);
      assert.deepEqual((await cols()).coverage, ['ls_code']);
      const hist = await rows('select n from letters_history($1)', [id]);
      assert.ok(hist.length >= 5);
    });

    await t.test('letters_list : chaque filtre, combinaisons, tri, total, pagination', async () => {
      await as(3); // médecin avec l'outil : lecture seule suffit
      assert.deepEqual(await files({}), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'j', E1, E2].sort());
      assert.deepEqual(await files({ q: 'keytruda' }), ['a', 'b']);
      assert.deepEqual(await files({ q: 'KEYTRUDA carbo' }), ['b']);
      assert.deepEqual(await files({ q: 'etoposide' }), ['g']);
      assert.deepEqual(await files({ q: 'Étoposide' }), ['g']);
      assert.deepEqual(await files({ q: "d'indication" }), ['c']);
      assert.deepEqual(await files({ q: '   ' }), await files({}));
      assert.deepEqual(await files({ q: '100%' }), []);                                   // % neutralisé
      assert.deepEqual(await files({ q: '_' }), []);
      assert.deepEqual(await files({ clinics: ['thoracique'] }), ['a', 'b', 'f', E1, E2].sort());
      assert.deepEqual(await files({ clinics: ['senologie', 'Urologie'] }), ['c', 'd', 'g', 'j']);
      assert.deepEqual(await files({ coverage: ['art71a', 'art71b'] }), ['b', 'd']);
      assert.deepEqual(await files({ coverage: ['ls_sans_lim'] }), ['b', 'j']);
      assert.deepEqual(await files({ coverage: ['autre'] }), ['g']);
      assert.deepEqual(await files({ lines: ['adj'] }), ['d', 'f']);
      assert.deepEqual(await files({ routes: ['PO'] }), ['c', 'f']);
      assert.deepEqual(await files({ routes: ['SC', 'PO'] }), ['c', 'd', 'f', 'j']);
      assert.deepEqual(await files({ substance: 'pembro' }), ['a', 'b']);
      assert.deepEqual(await files({ substance: 'pembrolizumab', co_substance: 'carboplatine' }), ['b']);
      assert.deepEqual(await files({ substance: 'carboplatine', co_substance: 'pembrolizumab' }), ['b']);
      assert.deepEqual(await files({ co_substance: 'pembrolizumab' }), ['b']);            // au moins deux médicaments
      assert.deepEqual(await files({ substance: 'pembrolizumab', co_substance: 'osimertinib' }), []);
      assert.deepEqual(await files({ brand: 'keytruda' }), ['a', 'b']);
      assert.deepEqual(await files({ company: 'ROCHE' }), ['d', 'j']);
      assert.deepEqual(await files({ diagnosis: 'epidermoide' }), ['b']);
      assert.deepEqual(await files({ marker: 'egfr' }), ['f']);
      assert.deepEqual(await files({ marker: 'pd-l1' }), ['a']);
      assert.deepEqual(await files({ coverage: ['art71b'], brand: 'keytruda', clinics: ['Thoracique'] }), ['b']);
      assert.deepEqual(await files({ coverage: ['art71b'], clinics: ['Urologie'] }), []);
      assert.deepEqual(await files({ clinics: [], coverage: [], lines: 'x', unknown: 1 }), await files({}));   // filtres vides ou inconnus ignorés
      assert.deepEqual(await files(null), await files({}));
      // tri
      const titles = async (sort, limit = 200) => (await list({}, sort, limit)).map((r) => r.title);
      const asc = await titles('title');
      assert.equal(asc[0].toLowerCase(), 'doublon'); assert.equal(asc.at(-1), 'Trastuzumab sein HER2');
      assert.deepEqual((await titles('-title')).reverse().map((x) => x.toLowerCase()), asc.map((x) => x.toLowerCase()));
      assert.equal((await titles('position'))[0], 'Pembrolizumab 1re ligne CBNPC');
      assert.equal((await titles('-position'))[0], 'doublon');
      assert.equal((await list({}, 'clinic', 200))[0].clinic, null);
      assert.equal((await list({}, '-clinic', 200))[0].clinic, 'Urologie');
      assert.equal((await list({}, '-updated_at', 3)).length, 3);
      await refuse('select * from letters_list($1::jsonb,$2,10,0)', ['{}', 'html; drop table letters'], /tri inconnu/);
      // total et pagination
      const p1 = await list({}, 'position', 4, 0), p2 = await list({}, 'position', 4, 8), p3 = await list({}, 'position', 4, 40);
      assert.deepEqual([p1.length, Number(p1[0].total), p2.length, Number(p2[0].total), p3.length], [4, 10, 2, 10, 0]);
      assert.deepEqual((await list({ clinics: ['Thoracique'] }, 'position', 2, 2)).map((r) => [r.file, Number(r.total)]), [['f.docx', 5], ['\u00e9.docx', 5]]);
      assert.equal((await list({}, 'title', 0, -5)).length, 1);                           // plancher : 1 ligne, décalage 0
      assert.equal((await list({}, 'title', null, null)).length, 10);                     // défaut 50
      // sans html ni docx, avec la base de prise en charge
      const cols = Object.keys((await list({}, 'title', 1))[0]);
      assert.ok(!cols.includes('html') && !cols.includes('docx') && cols.includes('coverage') && cols.includes('updated_at') && cols.includes('total'));
    });

    await t.test('filtre « managed » : seulement les lettres des cliniques gérées', async () => {
      await as(4);
      assert.deepEqual(await files({ managed: true }), ['a', 'b', 'f', E1, E2].sort());
      assert.equal(await count("select cardinality(letters_ids('{\"managed\":true}'))"), 5);
      assert.equal(await count("select cardinality(letters_ids('{}'))"), 10);
      await as(6);
      assert.deepEqual(await files({ managed: true }), ['c', 'g']);
      assert.deepEqual(await files({ managed: true, clinics: ['Thoracique'] }), []);
      await as(1); assert.equal((await files({ managed: true })).length, 10);
      await as(2); assert.equal((await files({ managed: true })).length, 10);
      await as(3); assert.deepEqual(await files({ managed: true }), []);
      await as(5); assert.deepEqual(await files({ managed: true }), []);
    });

    await t.test('letters_facets : décomptes, groupes calculés sans leur propre filtre', async () => {
      await as(3);
      const fac = async (f = {}) => one('select letters_facets($1::jsonb)', [JSON.stringify(f)]);
      const m = (arr) => Object.fromEntries(arr.map((x) => [x.v, x.n]));
      let f = await fac();
      assert.equal(f.total, 10);
      assert.deepEqual(m(f.clinics), { Thoracique: 5, Urologie: 2, 'Sénologie': 2 });
      assert.deepEqual(m(f.coverage), { ls_code: 4, ls_sans_lim: 2, art71a: 1, art71b: 1, ls_sans_code: 1, autre: 1 });
      assert.deepEqual(m(f.lines), { '1L': 7, '2L': 1, adj: 2 });
      assert.deepEqual(m(f.routes), { IV: 5, PO: 2, SC: 2 });
      assert.equal(m(f.substances).pembrolizumab, 2); assert.equal(m(f.substances).gemcitabine, 2); assert.equal(m(f.substances)['Étoposide'], 1);
      assert.equal(m(f.companies).MSD, 2); assert.equal(m(f.brands).Keytruda, 2);
      assert.equal(f.substances[0].n >= f.substances.at(-1).n, true);
      f = await fac({ coverage: ['art71b'], brand: 'keytruda', clinics: ['Thoracique'] });
      assert.equal(f.total, 1);
      assert.deepEqual(m(f.clinics), { Thoracique: 1 });                                   // clinique : sans le filtre « clinics »
      assert.deepEqual(m(f.coverage), { art71b: 1, ls_sans_lim: 1, ls_code: 1 });           // groupe sans son filtre : bases des lettres Keytruda + Thoracique
      assert.deepEqual(m(f.brands), { Keytruda: 1, 'Carboplatine Teva': 1 });
      f = await fac({ clinics: ['Thoracique'], coverage: ['ls_code'] });
      assert.equal(f.total, 4);
      assert.deepEqual(m(f.clinics), { Thoracique: 4 });
      assert.equal(m(f.coverage).ls_code, 4);
      assert.equal((await fac(null)).total, 10);
      // cohérence avec letters_list et letters_ids
      const flt = { coverage: ['ls_code'], clinics: ['Thoracique'] };
      const ids = await one('select letters_ids($1::jsonb)', [JSON.stringify(flt)]);
      assert.equal(ids.length, (await list(flt))[0].total * 1);
      assert.deepEqual(ids.map(Number).sort(), (await list(flt)).map((r) => Number(r.id)).sort());
    });

    await t.test('filtres exacts : décompte de la facette = résultats du filtre exact (trastuzumab vs trastuzumab deruxtecan)', async () => {
      await db.exec('reset role');
      await db.exec('begin');   // lettres ajoutées puis annulées : le reste du jeu reste à 10 lettres
      try {
        for (const [f, p, drugs] of [['x1', 21, [drug('trastuzumab deruxtecan', 'Enhertu', 'Daiichi', '1.01')]], ['x2', 22, [drug('Trastuzumab', 'Herceptin SC', 'Roche', '2.01')]]])
          await db.query("insert into letters (position,file,title,clinic,lines,drugs,html,docx) values ($1,$2,$2,'Senologie','{1L}',$3,'<p/>','W')", [p, `${f}.docx`, JSON.stringify(drugs)]);
        await as(3);
        const fac = async (f) => one('select letters_facets($1::jsonb)', [JSON.stringify(f)]);
        const n = async (f) => (await list(f, 'position', 200)).length;
        assert.equal(await n({ substance: 'trastuzumab' }), 4);                           // « contient » : d, j, x1, x2
        for (const [k, key, val, expected] of [['substances', 'substance_exact', 'Trastuzumab', 3], ['substances', 'substance_exact', 'trastuzumab deruxtecan', 1],
          ['brands', 'brand_exact', 'Herceptin', 2], ['companies', 'company_exact', 'Roche', 3]]) {
          const hit = (await fac({}))[k].find((x) => x.v.toLowerCase() === val.toLowerCase());
          assert.equal(hit.n, expected, `${k} : ${val}`);
          assert.equal(await n({ [key]: val }), hit.n, `filtre ${key}`);
          assert.equal(await n({ [key]: val.toUpperCase() }), hit.n, 'casse ignorée');
          const withExact = await fac({ [key]: val });
          assert.equal(withExact[k].find((x) => x.v.toLowerCase() === val.toLowerCase()).n, hit.n, 'facette calculée sans son propre filtre exact');
        }
        assert.equal(await n({ substance_exact: 'trastuzumab deruxtecan', brand_exact: 'Herceptin' }), 0);
      } finally { await db.exec('rollback'); }
      assert.equal(await count('select count(*) from letters'), 10);
    });

    await t.test('tri -updated_at : ordre réel', async () => {
      await db.exec('reset role');
      await db.exec('begin');
      try {
        await db.exec('alter table letters disable trigger letters_touch');
        await db.exec("update letters set updated_at = '2026-03-01T00:00:00Z'::timestamptz + (position * 7 % 10) * interval '1 day'");
        await as(3);
        const ids = (sort) => list({}, sort, 200).then((r) => r.map((x) => Number(x.id)));
        const want = async (dir) => (await rows(`select id from letters order by updated_at ${dir}, position, id`)).map((x) => Number(x.id));
        assert.deepEqual(await ids('-updated_at'), await want('desc'));
        assert.deepEqual(await ids('updated_at'), await want('asc'));
        const d = await list({}, '-updated_at', 200);
        assert.ok(d.every((x, i) => i === 0 || d[i - 1].updated_at >= x.updated_at));
        assert.ok(d[0].updated_at > d.at(-1).updated_at);
      } finally { await db.exec('rollback'); }
    });

    await t.test('letters_integrity : global, par clinique, refusé aux autres', async () => {
      await as(1);
      let r = await one('select letters_integrity()');
      const n = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.n]));
      assert.deepEqual(n(r), { no_drugs: 1, no_clinic: 1, no_line: 1, coverage_autre: 1, dup_file: 2, dup_title: 2, dup_position: 2 });
      assert.equal(r.no_clinic.items[0].title, 'Sans clinique');
      assert.equal(r.coverage_autre.items[0].title, 'Étoposide');
      assert.deepEqual(Object.keys(r.dup_file.items[0]).sort(), ['clinic', 'file', 'id', 'title']);
      await as(2); assert.equal((await one('select letters_integrity()')).no_clinic.n, 1);
      await as(4); // CDC de Thoracique : ses cliniques seulement
      r = await one('select letters_integrity()');
      assert.deepEqual(n(r), { no_drugs: 0, no_clinic: 0, no_line: 0, coverage_autre: 0, dup_file: 2, dup_title: 2, dup_position: 0 });
      await as(6); // cadre d'Urologie et ORL
      r = await one('select letters_integrity()');
      assert.deepEqual(n(r), { no_drugs: 0, no_clinic: 0, no_line: 1, coverage_autre: 1, dup_file: 0, dup_title: 0, dup_position: 0 });
      for (const k of [3, 5, 7]) { await as(k); await refuse('select letters_integrity()'); }
      await as(0); await refuse('select letters_integrity()', [], /permission|admin only/);
    });

    await t.test('droits : lecture avec l\'outil seulement, anonyme refusé, aucune écriture', async () => {
      await as(7);
      assert.equal((await list({})).length, 0);                                           // RLS : pas d'outil, pas de lettres
      assert.equal(await count("select letters_facets('{}'::jsonb) -> 'total'"), 0);
      assert.equal(await count("select cardinality(letters_ids('{}'))"), 0);
      await db.exec('reset role; set role anon');
      for (const q of ["select * from letters_list('{}'::jsonb)", "select letters_facets('{}'::jsonb)", "select letters_ids('{}'::jsonb)", 'select letters_integrity()',
        "select * from letters_match('{}'::jsonb)", "select letters_fold('a')", "select letters_coverage('[]'::jsonb)"])
        await assert.rejects(db.query(q), /permission denied/);
      await as(3);
      await assert.rejects(db.query("update letters set title='x'"), /permission denied/);
      await assert.rejects(db.query('select updated_at from letters_touch()'), /permission denied|function/);
    });

    await t.test('seconde exécution : aucune erreur, aucune version, updated_at intact, un seul déclencheur', async () => {
      await db.exec('reset role');
      const v = await count('select count(*) from letter_versions');
      const stamp = await rows('select id, updated_at from letters order by id');
      await db.exec(mig);
      assert.equal(await count('select count(*) from letter_versions'), v);
      assert.deepEqual(await rows('select id, updated_at from letters order by id'), stamp);
      for (const trg of ['letters_snapshot', 'letters_touch']) assert.equal(await count('select count(*) from pg_trigger where tgname=$1 and tgrelid=$2::regclass', [trg, 'public.letters']), 1);
      assert.equal(await count("select count(*) from pg_indexes where tablename='letters' and indexname in ('letters_coverage_gin','letters_substances_gin','letters_companies_gin')"), 3);
      await as(3);
      assert.equal((await list({ coverage: ['art71b'] })).length, 1);
    });

    await t.test('volume : 1500 lettres fictives avec Word court, temps de letters_list', async () => {
      await db.exec('reset role');
      await db.exec("delete from letters where position > 0");
      await db.exec(`insert into letters (position,file,title,clinic,diagnosis,markers,lines,drugs,html,docx)
        select 1000 + g, 'v' || g || '.docx', 'Lettre fictive ' || g, (array['Thoracique','Urologie','Sénologie','GI tube'])[1 + g % 4], 'Dx ' || (g % 20), 'M' || (g % 7), array['1L'],
          jsonb_build_array(jsonb_build_object('substance','subst' || (g % 60),'brand','Marque' || (g % 80),'company','Firme' || (g % 15),
            'code', case g % 4 when 0 then '21251.01' when 1 then 'LS, sans LIM' when 2 then 'art. 71' || (array['a','b','c','d'])[1 + g % 4] else 'LS, sans code d’indication' end, 'route', 'IV'),
            jsonb_build_object('substance','co' || (g % 9),'brand','Autre' || (g % 30),'company','Firme' || (g % 15),'code','12345.01','route','SC')),
          '<p>' || g || '</p>', 'V0Q=' || g from generate_series(1, 1500) g`);
      assert.equal(await count('select count(*) from letters'), 1500);
      await as(3);
      const timed = async (label, fn) => { const t0 = performance.now(); const out = await fn(); const ms = Math.round(performance.now() - t0); console.log(`  mesure ${label} : ${ms} ms`); return [out, ms]; };
      const [p1, ms1] = await timed('letters_list, sans filtre, 50 lignes', () => list({}, 'title', 50, 0));
      assert.equal(p1.length, 50); assert.equal(Number(p1[0].total), 1500);
      const f = { coverage: ['art71c'], q: 'subst2', clinics: ['Sénologie', 'GI tube'] };
      const [p2, ms2] = await timed('letters_list, 3 filtres', () => list(f, 'title', 50, 0));
      assert.ok(p2.length > 0 && p2.every((r) => r.coverage.includes('art71c')));
      const [, ms3] = await timed('letters_list, tri updated_at, page 20', () => list({ coverage: ['ls_code'] }, '-updated_at', 50, 1000));
      const [fc, ms4] = await timed('letters_facets, 3 filtres', () => one('select letters_facets($1::jsonb)', [JSON.stringify(f)]));
      assert.equal(fc.total, Number(p2[0].total));
      assert.ok(fc.substances.length <= 50);
      const [, ms5] = await timed('letters_facets, sans filtre', () => one("select letters_facets('{}'::jsonb)"));
      assert.equal((await list({}, 'title', 1000, 0)).length, 200);                         // plafond de page
      assert.equal(await count("select cardinality(letters_ids('{}'))"), 1500);
      for (const ms of [ms1, ms2, ms3, ms4]) assert.ok(ms < 1000, `réponse en ${ms} ms`);
      assert.ok(ms5 < 3000);
      await db.exec('reset role');
      await db.exec(`insert into letters (position,file,title,clinic,lines,drugs,html)
        select 5000 + g, 'w' || g || '.docx', 'Autre ' || g, 'ORL', array['1L'], '[]', '<p>x</p>' from generate_series(1, 700) g`);
      await as(3);
      assert.equal(await count("select cardinality(letters_ids('{}'))"), 2000);            // plafond des identifiants
      await as(1);
      assert.equal((await one('select letters_integrity()')).no_drugs.items.length, 500);  // plafond du rapport par catégorie
      assert.equal((await one('select letters_integrity()')).no_drugs.n, 700);
    });
  } finally { await db.close(); }
});

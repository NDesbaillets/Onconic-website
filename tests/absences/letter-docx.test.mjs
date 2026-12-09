// letter-docx.js : génération du Word d'une lettre, conservation de l'en-tête, du pied de page et de sectPr d'un Word fictif, aller-retour
// HTML -> Word -> relecture -> texte identique. JSZip réel (NODE_PATH=/opt/node-tools/node_modules) ; mammoth n'étant pas disponible hors réseau,
// la relecture utilise fixtures/mammoth-lite.js (même mapping de styles, de listes et de tableaux). L'ouverture dans Microsoft Word n'est pas
// testable ici : contrôle humain avant tout lot de production (cahier des charges, section 5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
let JSZip = null;
try { JSZip = require('jszip'); } catch { /* JSZip absent : test ignoré */ }
const skip = JSZip ? false : 'JSZip absent (NODE_PATH=/opt/node-tools/node_modules)';
if (!JSZip) console.warn('\n!!! AVERTISSEMENT : JSZip est absent, les tests de génération du Word (letter-docx.test.mjs) sont IGNORÉS. Relancer avec NODE_PATH=/opt/node-tools/node_modules. !!!\n');
const here = (p) => new URL(p, import.meta.url);

const ctx = vm.createContext({ JSZip });
for (const f of ['../../assets/js/letter-diff.js', '../../assets/js/letter-docx.js', './fixtures/mammoth-lite.js']) vm.runInContext(readFileSync(here(f), 'utf8'), ctx);
const { LetterDocx: X, LetterDiff: D, mammoth } = ctx;
const deps = { JSZip, mammoth };
const open = (b64) => JSZip.loadAsync(b64, { base64: true });
const part = async (b64, name) => (await open(b64)).file(name).async('string');

// Word fictif d'origine : en-tête, pied de page, styles « Titre1 » (nom heading 1), numérotation, tableau, sectPr personnalisé
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const SECT = '<w:sectPr><w:headerReference w:type="default" r:id="rId10"/><w:footerReference w:type="default" r:id="rId11"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="2000" w:right="1000" w:bottom="1700" w:left="1300" w:header="500" w:footer="400" w:gutter="0"/></w:sectPr>';
const HEADER = `<w:hdr ${NS}><w:p><w:r><w:t>En-tête fictif du service</w:t></w:r></w:p></w:hdr>`;
const FOOTER = `<w:ftr ${NS}><w:p><w:r><w:t>Pied de page fictif</w:t></w:r></w:p></w:ftr>`;
const STYLES = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Titre1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/></w:style></w:styles>`;
const NUMBERING = '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="7"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
async function origin(o = {}) {
  const z = new JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  z.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  const rels = ['<Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>', '<Relationship Id="rId11" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>', '<Relationship Id="rId12" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'];
  if (o.numbering) rels.push('<Relationship Id="rId13" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>');
  z.file('word/_rels/document.xml.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`);
  z.file('word/header1.xml', HEADER); z.file('word/footer1.xml', FOOTER); z.file('word/styles.xml', STYLES);
  if (o.numbering) z.file('word/numbering.xml', NUMBERING);
  const body = o.body ?? '<w:p><w:r><w:t>Ancien texte à remplacer</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Ancien tableau</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  z.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${NS}><w:body>${body}${o.sect ?? SECT}</w:body></w:document>`);
  return z.generateAsync({ type: 'base64' });
}
const ok = async (html, base64 = null) => {
  const r = await X.regenerate(html, base64, deps);
  assert.equal(r.problems.length, 0, `contrôle : ${r.problems.join(' | ')}`);
  assert.equal(r.ok, true);
  return r;
};

test('paragraphes et styles de texte : aller-retour sans écart', { skip }, async () => {
  const html = '<p>Bonjour <strong>gras</strong> <em>italique</em> <u>souligné</u> m<sup>2</sup> H<sub>2</sub>O</p><p>Deuxième paragraphe</p><h1>Titre 1</h1><h2>Titre 2</h2><h3>T3</h3><h4>T4</h4>';
  const r = await ok(html);
  const doc = await part(r.base64, 'word/document.xml');
  for (const frag of ['<w:b/>', '<w:i/>', '<w:u w:val="single"/>', 'w:val="superscript"', 'w:val="subscript"']) assert.ok(doc.includes(frag), frag);
  assert.match(doc, /<w:pStyle w:val="Heading1"\/>/);
  assert.match(r.preview, /Bonjour gras italique souligné m2 H2O/);
  assert.equal(D.plain(html), 'Bonjour gras italique souligné m2 H2O Deuxième paragraphe Titre 1 Titre 2 T3 T4');
  // styles par défaut ajoutés au paquet minimal et déclarés
  assert.match(await part(r.base64, 'word/styles.xml'), /w:styleId="Heading4"/);
  assert.match(await part(r.base64, '[Content_Types].xml'), /PartName="\/word\/styles.xml"/);
});

test('gras partiel au milieu d\'un mot et espaces significatifs', { skip }, async () => {
  const r = await ok('<p>pembro<strong>lizumab</strong> et <em>nivo </em>lumab, fin </p>');
  const doc = await part(r.base64, 'word/document.xml');
  assert.match(doc, /<w:t xml:space="preserve">pembro<\/w:t>/);
  assert.match(doc, /<w:t xml:space="preserve">nivo <\/w:t>/);
  assert.match(doc, /<w:t xml:space="preserve">lumab, fin<\/w:t>/, 'espace de fin de paragraphe retiré comme à l\'affichage');
});

test('listes à puces, numérotées et imbriquées', { skip }, async () => {
  const html = '<p>Avant</p><ul><li>Puce un<ul><li>Sous-puce</li></ul></li><li>Puce deux</li></ul><ol><li>Un</li><li>Deux<ol><li>Deux a</li></ol></li></ol><ol><li>Autre liste</li></ol><p>Après</p>';
  const r = await ok(html);
  const doc = await part(r.base64, 'word/document.xml'), num = await part(r.base64, 'word/numbering.xml');
  assert.equal((doc.match(/<w:ilvl w:val="1"\/>/g) || []).length, 2);
  assert.equal((num.match(/<w:abstractNum /g) || []).length, 2, 'une définition de puces et une de chiffres, partagées');
  assert.equal((num.match(/<w:startOverride/g) || []).length, 2, 'chaque liste ordonnée repart de 1');
  assert.match(num, /w:numFmt w:val="bullet"/);
  assert.match(await part(r.base64, '[Content_Types].xml'), /PartName="\/word\/numbering.xml"/);
  assert.match(await part(r.base64, 'word/_rels/document.xml.rels'), /Target="numbering.xml"/);
  assert.match(r.preview, /Puce un/);
});

test('tableau : en-tête, cellules multiples, cellule à plusieurs paragraphes, lignes irrégulières', { skip }, async () => {
  const html = '<table><tr><th>Substance</th><th>Nom commercial</th><th>Code</th></tr><tr><td><p>pembrolizumab</p><p>200 mg IV</p></td><td><p>Keytruda</p><p>MSD</p></td><td><p>21251.01</p></td></tr><tr><td>seule</td></tr></table><p>Fin</p>';
  const r = await ok(html);
  const doc = await part(r.base64, 'word/document.xml');
  assert.equal((doc.match(/<w:gridCol /g) || []).length, 3);
  assert.equal((doc.match(/<w:tr>/g) || []).length, 3);
  assert.equal((doc.match(/<w:tc>/g) || []).length, 9, 'lignes complétées par des cellules vides');
  assert.match(doc, /<w:trPr><w:tblHeader\/><\/w:trPr>/);
  assert.match(doc, /<w:tblW w:w="5000" w:type="pct"\/>/);
  assert.match(doc, /<w:top w:val="single" w:sz="4"/);
  // en-tête en gras
  assert.ok(/<w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">Substance/.test(doc));
  // tableau en fin de corps : un paragraphe le suit ; deux tableaux : un paragraphe les sépare
  const two = await part((await ok('<table><tr><td>a</td></tr></table><table><tr><td>b</td></tr></table>')).base64, 'word/document.xml');
  assert.match(two, /<\/w:tbl><w:p\/><w:tbl>/);
  assert.match(two, /<\/w:tbl><w:p\/><w:sectPr>/);
  await ok('<table><thead><tr><th>H</th></tr></thead><tbody><tr><td>c</td></tr></tbody></table>');
  assert.match(r.preview, /Substance/);
});

test('zones à compléter entre crochets conservées telles quelles', { skip }, async () => {
  const html = '<p>Madame, Monsieur, concernant [Nom du patient], né le [JJ.MM.AAAA] : <strong>[à compléter]</strong></p>';
  const r = await ok(html);
  assert.match(await part(r.base64, 'word/document.xml'), /\[Nom du patient\], né le \[JJ\.MM\.AAAA\] : /);
  assert.match(r.preview, /\[à compléter\]/);
});

test('caractères spéciaux : échappement strict, accents, contrôles supprimés', { skip }, async () => {
  const html = '<p>R&amp;D &lt;5 mg &gt; 3 « &quot;cités&quot; » \'apostrophe\' é è à ç œ ≥ 50 % – € </p><p>fin </p>';
  const r = await ok(html);
  const doc = await part(r.base64, 'word/document.xml');
  assert.ok(doc.includes('R&amp;D &lt;5 mg &gt; 3 « &quot;cités&quot; » \'apostrophe\' é è à ç œ ≥ 50 % – €'));
  assert.equal(X.esc('a\u0001b\u0008c\uD800d￾e'), 'abcde');
  assert.equal(X.esc('<&>"'), '&lt;&amp;&gt;&quot;');
  assert.equal(X.esc('😀'), '😀', 'paire de substitution valide conservée');
  assert.ok(X.wellFormed(doc));
  await ok('<p>😀 émoji</p>');
  // contrôle dans le texte source : retiré du Word, donc le contrôle signale l'écart (jamais d'XML invalide)
  const g = await X.generate('<p>a\u0001b</p>', { JSZip });
  assert.ok(!(await part(g.base64, 'word/document.xml')).includes('\u0001'));
});

test('texte vide et texte très long', { skip }, async () => {
  const empty = await ok('');
  assert.match(await part(empty.base64, 'word/document.xml'), /<w:body><w:p\/><w:sectPr>/);
  await ok('<p></p><p>  </p>');
  const words = Array.from({ length: 20000 }, (_, i) => 'mot' + i).join(' ');
  const t0 = Date.now();
  await ok(`<p>${words}</p>`);
  const many = Array.from({ length: 2000 }, (_, i) => `<p>Paragraphe ${i} avec <strong>gras</strong></p>`).join('');
  await ok(many);
  assert.ok(Date.now() - t0 < 15000, `durée ${Date.now() - t0} ms`);
});

test('Word d\'origine : en-tête, pied de page, sectPr, styles et relations conservés, corps remplacé', { skip }, async () => {
  const orig = await origin();
  const html = '<h1>Demande de garantie</h1><p>Texte <strong>neuf</strong>.</p><table><tr><td>cellule</td></tr></table>';
  const r = await ok(html, orig);
  const out = await open(r.base64);
  assert.equal(await out.file('word/header1.xml').async('string'), HEADER);
  assert.equal(await out.file('word/footer1.xml').async('string'), FOOTER);
  const doc = await out.file('word/document.xml').async('string');
  assert.ok(doc.includes(SECT), 'sectPr final intact (marges, références d\'en-tête et de pied de page)');
  assert.ok(doc.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document'));
  assert.ok(!doc.includes('Ancien texte') && !doc.includes('Ancien tableau'));
  assert.match(doc, /<w:pStyle w:val="Titre1"\/>/, 'style du Word d\'origine reconnu par son nom');
  const styles = await out.file('word/styles.xml').async('string');
  assert.ok(styles.includes('w:styleId="Titre1"') && !styles.includes('w:styleId="Heading1"'), 'pas de doublon pour un style existant');
  assert.match(styles, /w:styleId="Heading2"/, 'styles manquants ajoutés');
  assert.equal(await out.file('word/_rels/document.xml.rels').async('string'), await (await open(orig)).file('word/_rels/document.xml.rels').async('string'));
  assert.equal(await out.file('[Content_Types].xml').async('string'), await (await open(orig)).file('[Content_Types].xml').async('string'));
  assert.equal(r.warnings.length, 0);
});

test('Word d\'origine avec numérotation : définitions ajoutées sans toucher aux existantes', { skip }, async () => {
  const orig = await origin({ numbering: true });
  const r = await ok('<ul><li>a</li></ul><ol><li>b</li></ol>', orig);
  const num = await part(r.base64, 'word/numbering.xml');
  assert.ok(num.includes('<w:num w:numId="1">') && num.includes('<w:num w:numId="7">') && num.includes('w:abstractNumId="0"'));
  assert.ok(num.includes('w:abstractNumId="1"') && num.includes('w:abstractNumId="2"'));
  assert.ok(num.includes('<w:num w:numId="8">') && num.includes('<w:num w:numId="9">'));
  assert.ok(num.indexOf('</w:abstractNum><w:abstractNum') >= 0 || num.indexOf('w:abstractNumId="2"') < num.indexOf('<w:num w:numId="1">'), 'définitions avant les num');
  const doc = await part(r.base64, 'word/document.xml');
  assert.match(doc, /<w:numId w:val="8"\/>/);
  assert.match(doc, /<w:numId w:val="9"\/>/);
  assert.ok(X.wellFormed(num));
});

test('Word d\'origine : éléments non reproduits signalés', { skip }, async () => {
  const body = '<w:p><w:r><w:drawing/></w:r></w:p><w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>';
  const r = await ok('<p>Texte</p>', await origin({ body }));
  assert.deepEqual([...r.warnings], ['images, formes ou zones de texte dans le corps', 'champs ou contrôles de contenu']);
});

test('Word d\'origine sans sectPr final (section dans un paragraphe) : accepté, sans sectPr', { skip }, async () => {
  const body = '<w:p><w:pPr><w:sectPr><w:pgSz w:w="1" w:h="1"/></w:sectPr></w:pPr><w:r><w:t>x</w:t></w:r></w:p>';
  const r = await ok('<p>Texte</p>', await origin({ body, sect: '' }));
  assert.ok(!(await part(r.base64, 'word/document.xml')).includes('sectPr'));
  // sectPr vide auto-fermé
  const r2 = await ok('<p>Texte</p>', await origin({ sect: '<w:sectPr w:rsidR="00A"/>' }));
  assert.ok((await part(r2.base64, 'word/document.xml')).includes('<w:sectPr w:rsidR="00A"/>'));
});

test('Word d\'origine illisible : erreur claire, jamais de Word écrit', { skip }, async () => {
  await assert.rejects(X.generate('<p>x</p>', { base64: 'UEsDpasunzip', JSZip }), /Word d'origine illisible/);
  await assert.rejects(X.generate('<p>x</p>', { base64: 'bonjour', JSZip }), /Word d'origine illisible/);
  const z = new JSZip(); z.file('[Content_Types].xml', '<Types/>');
  await assert.rejects(X.generate('<p>x</p>', { base64: await z.generateAsync({ type: 'base64' }), JSZip }), /document\.xml/);
  const noBody = new JSZip(); noBody.file('[Content_Types].xml', '<Types/>'); noBody.file('word/document.xml', '<w:document/>');
  await assert.rejects(X.generate('<p>x</p>', { base64: await noBody.generateAsync({ type: 'base64' }), JSZip }), /corps du document introuvable/);
  const r = await X.regenerate('<p>x</p>', 'pas du base64 !', deps);
  assert.deepEqual([r.ok, r.kind, r.base64], [false, 'illisible', null]);
  assert.match(r.problems[0], /illisible/);
});

test('contrôle : un écart de texte, un paquet incohérent ou une relation cassée bloquent', { skip }, async () => {
  const a = await X.generate('<p>Texte A complet</p>', { JSZip });
  const bad = await X.verify(a.base64, '<p>Texte B différent</p>', deps);
  assert.equal(bad.ok, false);
  assert.match(bad.problems[0], /écart de texte après relecture du Word : 2 mots absents du Word \(« B » « différent »\)/);
  assert.match(bad.problems[0], /en plus/);
  // relation vers une partie absente
  const orig = await origin();
  const z = await open(orig); z.remove('word/footer1.xml');
  const noFooter = await X.verify(await z.generateAsync({ type: 'base64' }), '<p>Ancien texte à remplacer</p>', deps);
  assert.ok(noFooter.problems.some((p) => /relation vers une partie absente : word\/footer1\.xml/.test(p)), noFooter.problems.join('|'));
  // type de contenu manquant
  const z2 = await open(a.base64);
  z2.file('[Content_Types].xml', (await z2.file('[Content_Types].xml').async('string')).replace(/<Override PartName="\/word\/document.xml"[^>]*\/>/, ''));
  assert.ok((await X.verify(await z2.generateAsync({ type: 'base64' }), '<p>Texte A complet</p>', deps)).problems.some((p) => /document principal/.test(p)));
  const z3 = await open(a.base64);
  z3.file('word/media/x.png', 'x');
  assert.ok((await X.verify(await z3.generateAsync({ type: 'base64' }), '<p>Texte A complet</p>', deps)).problems.some((p) => /sans type de contenu : word\/media\/x\.png/.test(p)));
  // XML mal formé
  const z4 = await open(a.base64);
  z4.file('word/document.xml', (await z4.file('word/document.xml').async('string')).replace('</w:body>', ''));
  assert.ok((await X.verify(await z4.generateAsync({ type: 'base64' }), '<p>Texte A complet</p>', deps)).problems.some((p) => /document\.xml mal formé/.test(p)));
  // fichier qui n'est pas un paquet
  assert.equal((await X.verify('AAAA', '<p>x</p>', deps)).ok, false);
});

test('wellFormed', () => {
  assert.equal(X.wellFormed('<?xml version="1.0"?><a><b x="1"/><c>t &amp; u</c></a>'), true);
  assert.equal(X.wellFormed('<a><b></a>'), false);
  assert.equal(X.wellFormed('<a></a><b></b>'), false);
  assert.equal(X.wellFormed('<a>'), false);
  assert.equal(X.wellFormed('<a x=1></a>'), false);
});

test('sectPr de niveau corps : un sectPr imbriqué dans sectPrChange n\'est pas pris', { skip }, async () => {
  const sect = '<w:sectPr><w:headerReference w:type="default" r:id="rId10"/><w:pgSz w:w="11906" w:h="16838"/><w:sectPrChange w:id="1" w:author="x"><w:sectPr><w:pgSz w:w="1" w:h="1"/></w:sectPr></w:sectPrChange></w:sectPr>';
  const r = await ok('<p>Texte</p>', await origin({ sect }));
  const doc = await part(r.base64, 'word/document.xml');
  assert.ok(doc.includes(sect), 'sectPr complet conservé');
  assert.equal(doc.split('<w:sectPr>').length - 1, 2);
  assert.ok(doc.indexOf('<w:p>') < doc.indexOf(sect));
});

test('numbering.xml sans num mais avec numIdMacAtCleanup : abstractNum avant lui ; définitions réutilisées à la régénération suivante', { skip }, async () => {
  const z = await open(await origin());
  z.file('word/numbering.xml', '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:numIdMacAtCleanup w:val="0"/></w:numbering>');
  z.file('word/_rels/document.xml.rels', (await z.file('word/_rels/document.xml.rels').async('string')).replace('</Relationships>', '<Relationship Id="rId13" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>'));
  z.file('[Content_Types].xml', (await z.file('[Content_Types].xml').async('string')).replace('</Types>', '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'));
  const r = await ok('<ul><li>a</li></ul><ol><li>b</li></ol>', await z.generateAsync({ type: 'base64' }));
  const num = await part(r.base64, 'word/numbering.xml');
  assert.ok(num.indexOf('<w:abstractNum ') < num.indexOf('<w:num ') && num.indexOf('<w:num ') < num.indexOf('<w:numIdMacAtCleanup'), 'ordre du schéma');
  assert.ok(X.wellFormed(num));
  // seconde régénération du Word produit : puces et chiffres réutilisent les définitions, seuls des num de liste ordonnée s'ajoutent
  const r2 = await ok('<ul><li>a</li></ul><ol><li>b</li></ol>', r.base64);
  const num2 = await part(r2.base64, 'word/numbering.xml');
  assert.equal((num2.match(/<w:abstractNum /g) || []).length, 2);
  assert.equal((num2.match(/<w:num /g) || []).length, 3, 'puces réutilisées, un num de plus pour la liste ordonnée');
  const r3 = await ok('<ul><li>a</li></ul>', r2.base64);
  assert.equal(((await part(r3.base64, 'word/numbering.xml')).match(/<w:num /g) || []).length, 3, 'rien ajouté pour des puces');
});

test('contrôle : seuls les défauts introduits par la génération bloquent ; cibles de relation décodées', { skip }, async () => {
  // Word d'origine déjà incohérent (relation vers une partie absente) : la régénération n'est pas bloquée par ce défaut
  const z = await open(await origin());
  z.file('word/_rels/document.xml.rels', (await z.file('word/_rels/document.xml.rels').async('string')).replace('</Relationships>', '<Relationship Id="rId99" Type="http://x/y" Target="absent.xml"/></Relationships>'));
  const orig = await z.generateAsync({ type: 'base64' });
  assert.ok((await X.verify(orig, '<p>Ancien texte à remplacer</p>', deps)).problems.some((p) => /partie absente : word\/absent\.xml/.test(p)));
  await ok('<p>Texte neuf</p>', orig);
  // cible avec %20 : le fichier « mon image.png » existe
  const z2 = await open(await origin());
  z2.file('word/media/mon image.png', 'x');
  z2.file('[Content_Types].xml', (await z2.file('[Content_Types].xml').async('string')).replace('<Default Extension="xml"', '<Default Extension="png" ContentType="image/png"/><Default Extension="xml"'));
  z2.file('word/_rels/document.xml.rels', (await z2.file('word/_rels/document.xml.rels').async('string')).replace('</Relationships>', '<Relationship Id="rId98" Type="http://x/image" Target="media/mon%20image.png"/></Relationships>'));
  await ok('<p>Texte</p>', await z2.generateAsync({ type: 'base64' }));
});

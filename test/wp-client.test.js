'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { WpClient, normalizeSiteUrl, asciiFilename } = require('../src/wp-client');
const { createMockWp } = require('./mock-wp');

let server, store, site;
test.before(async () => {
  ({ server, store } = createMockWp());
  await new Promise(r => server.listen(0, r));
  site = 'http://localhost:' + server.address().port;
});
test.after(() => server.close());

const author = () => new WpClient({ siteUrl: site, username: 'autrice', appPassword: 'abcd efgh ijkl mnop qrst uvwx' });

test('adresse du site normalisée et https obligatoire', () => {
  assert.strictEqual(normalizeSiteUrl('pikoupanez.info'), 'https://pikoupanez.info');
  assert.strictEqual(normalizeSiteUrl('https://pikoupanez.info/wp-admin/'), 'https://pikoupanez.info');
  assert.throws(() => normalizeSiteUrl('http://pikoupanez.info'), /https/);
});

test('nom de fichier sans accents', () => {
  assert.strictEqual(asciiFilename('Fête du village été.JPG'), 'Fete-du-village-ete.jpg');
});

test('connexion réussie et droits lus', async () => {
  const c = author();
  const info = await c.login();
  assert.strictEqual(info.user.name, 'Marie Autrice');
  assert.strictEqual(info.user.canUpload, true);
});

test('mauvais mot de passe : message clair', async () => {
  const c = new WpClient({ siteUrl: site, username: 'autrice', appPassword: 'faux' });
  await assert.rejects(c.login(), /incorrect/);
});

test('toutes les catégories, sur plusieurs pages, entités décodées', async () => {
  const c = author();
  await c.login();
  const cats = await c.getCategories();
  assert.strictEqual(cats.length, store.categories.length);
  assert.ok(cats.find(x => x.name === 'Sport & loisirs'));
});

test('image envoyée à la médiathèque', async () => {
  const c = author();
  await c.login();
  const r = await c.uploadMedia({ bytes: new Uint8Array([1, 2, 3]), filename: 'photo marché.jpg', mimeType: 'image/jpeg' });
  assert.ok(r.id);
  assert.match(r.url, /large-photo-marche\.jpg$/);
});

test('contributrice sans droit image : message clair', async () => {
  const c = new WpClient({ siteUrl: site, username: 'contributrice', appPassword: 'zzzz zzzz zzzz zzzz zzzz zzzz' });
  await c.login();
  await assert.rejects(c.uploadMedia({ bytes: new Uint8Array([1]), filename: 'a.png' }), /droit d'envoyer des images/);
});

test('brouillon créé puis mis à jour, jamais publié', async () => {
  const c = author();
  await c.login();
  const r = await c.saveDraft({ title: 'Marché de Noël', content: '<!-- wp:paragraph -->\n<p>Bonjour</p>\n<!-- /wp:paragraph -->', categories: [2, 3] });
  assert.strictEqual(r.status, 'draft');
  assert.deepStrictEqual(store.posts.get(r.id).categories, [2, 3]);
  const r2 = await c.saveDraft({ id: r.id, title: 'Marché de Noël 2026', content: 'x', categories: [2] });
  assert.strictEqual(r2.id, r.id);
  assert.strictEqual(store.posts.get(r.id).title, 'Marché de Noël 2026');
  assert.strictEqual(store.posts.get(r.id).status, 'draft');
  assert.strictEqual(store.posts.get(r.id).featured_media, 0);
  await c.saveDraft({ id: r.id, title: 'Marché de Noël 2026', content: 'x', categories: [2], featuredMedia: 42 });
  assert.strictEqual(store.posts.get(r.id).featured_media, 42);
  assert.match(r2.editUrl, /wp-admin\/post\.php\?post=\d+&action=edit$/);
});

test("un article publié entre-temps n'est pas écrasé", async () => {
  const c = author();
  await c.login();
  const r = await c.saveDraft({ title: 'A', content: 'x', categories: [] });
  store.posts.get(r.id).status = 'publish';
  await assert.rejects(c.saveDraft({ id: r.id, title: 'B', content: 'y' }), /n'est plus un brouillon/);
  assert.strictEqual(store.posts.get(r.id).title, 'A');
});

test('envoi « prêt à être relu » (pending) puis retour en brouillon', async () => {
  const c = author();
  await c.login();
  const r = await c.saveDraft({ title: 'Relecture', content: '<!-- wp:paragraph -->\n<p>x</p>\n<!-- /wp:paragraph -->', forReview: true });
  assert.strictEqual(r.status, 'pending');
  assert.ok(r.previewUrl.endsWith('/?p=' + r.id + '&preview=true'));
  const r2 = await c.saveDraft({ id: r.id, title: 'Relecture', content: 'y' });
  assert.strictEqual(r2.status, 'draft');
});

test('mes brouillons : liste et réouverture', async () => {
  const c = author();
  await c.login();
  const img = await c.uploadMedia({ bytes: Buffer.from('jpeg'), filename: 'une.jpg', mimeType: 'image/jpeg' });
  const a = await c.saveDraft({ title: 'Premier & co', content: 'A', categories: [2, 3], featuredMedia: img.id });
  const b = await c.saveDraft({ title: 'Second', content: 'B', forReview: true });
  const list = await c.listDrafts();
  const ids = list.map(d => d.id);
  assert.ok(ids.includes(a.id) && ids.includes(b.id));
  assert.strictEqual(list.find(d => d.id === b.id).status, 'pending');
  assert.strictEqual(list.find(d => d.id === a.id).title, 'Premier & co');
  const d = await c.getDraft(a.id);
  assert.strictEqual(d.content, 'A');
  assert.deepStrictEqual(d.categories, [2, 3]);
  assert.strictEqual(d.featured.id, img.id);
  assert.ok(d.featured.url.includes('large-une.jpg'));
  // un article publié entre-temps ne se rouvre pas
  store.posts.get(a.id).status = 'publish';
  await assert.rejects(() => c.getDraft(a.id), /n'est plus un brouillon/);
  assert.ok(!(await c.listDrafts()).some(x => x.id === a.id));
});

test('les articles d\'une autre autrice ne sont pas listés', async () => {
  const c = author();
  await c.login();
  store.posts.set(9999, { id: 9999, author: 1234, status: 'draft', title: 'Autre', content: '' });
  assert.ok(!(await c.listDrafts()).some(x => x.id === 9999));
});

test('coupure réseau signalée comme telle', async () => {
  const c = author();
  await c.login();
  store.offline = true;
  try {
    await assert.rejects(() => c.listDrafts(), (e) => e.code === 'network');
    await assert.rejects(() => author().login(), (e) => e.code === 'network');
  } finally { store.offline = false; }
});

test('notes de relecture : fils, réponses, résolution et nombre de notes ouvertes', async () => {
  const c = author();
  await c.login();
  const a = await c.saveDraft({ title: 'Annoté', content: 'A' });
  const b = await c.saveDraft({ title: 'Sans note', content: 'B' });
  assert.strictEqual(a.content, 'A');
  const note = (id, parent, status, content, meta) => store.notes.push({ id, post: a.id, parent, status, content, author_name: 'L&rsquo;équipe &amp; co', date: '2026-12-31T10:40:15', ...(meta ? { meta } : {}) });
  note(1, 0, 'hold', 'Préciser la date');
  note(2, 1, 'hold', 'Réponse');
  note(3, 0, 'approved', 'Résolue');
  note(4, 3, 'approved', '', { _wp_note_status: 'resolved' });
  for (let i = 10; i < 130; i++) note(i, 1, 'hold', 'r' + i); // plus d'une page
  const threads = await c.getNotes(a.id);
  assert.deepStrictEqual(threads.map(t => [t.id, t.resolved, t.replies.length]), [[1, false, 121], [3, true, 1]]);
  assert.strictEqual(threads[1].replies[0].event, 'resolved');
  const list = await c.listDrafts();
  assert.strictEqual(list.find(d => d.id === a.id).openNotes, 1);
  assert.strictEqual(list.find(d => d.id === b.id).openNotes, 0);
  store.notes.length = 0;
});

test('notes refusées par le site : la liste des brouillons reste disponible', async () => {
  const c = author();
  await c.login();
  const listNotes = c.listNotes;
  c.listNotes = async () => { throw new Error('refusé'); };
  assert.ok((await c.listDrafts()).length);
  c.listNotes = listNotes;
});

test('brouillons de toute l\'équipe pour un compte Éditeur, les siens seulement pour un compte Auteur', async () => {
  const a = author();
  await a.login();
  const theirs = await a.saveDraft({ title: 'Article de Marie', content: 'M' });
  const e = new WpClient({ siteUrl: site, username: 'editrice', appPassword: 'eeee eeee eeee eeee eeee eeee' });
  await e.login();
  const own = await e.saveDraft({ title: 'Article de Nina', content: 'N' });
  const list = await e.listDrafts();
  const m = list.find(d => d.id === theirs.id);
  assert.deepStrictEqual([m.mine, m.author], [false, 'Marie Autrice']);
  assert.strictEqual(list.find(d => d.id === own.id).mine, true);
  assert.strictEqual((await e.getDraft(theirs.id)).content, 'M');
  await e.saveDraft({ id: theirs.id, title: 'Article de Marie', content: 'M corrigé' });
  assert.strictEqual(store.posts.get(theirs.id).author, 7, 'l’article reste à son auteur');
  assert.ok(!(await a.listDrafts()).some(d => d.id === own.id));
});

test('ajouter une note, répondre, résoudre et rouvrir', async () => {
  const c = author();
  await c.login();
  const a = await c.saveDraft({ title: 'À commenter', content: 'A', categories: [2], forReview: true });
  const n = await c.addNote({ postId: a.id, text: ' 3 < 4 & <b>gras</b> ' });
  await c.addNote({ postId: a.id, parent: n.id, text: 'Réponse' });
  assert.strictEqual(store.notes.find(x => x.id === n.id).content, '3 &lt; 4 &amp; &lt;b&gt;gras&lt;/b&gt;');
  await assert.rejects(() => c.addNote({ postId: a.id, text: '  ' }), /vide/);
  await c.setNoteResolved({ postId: a.id, id: n.id, resolved: true });
  let [t] = await c.getNotes(a.id);
  assert.deepStrictEqual([t.resolved, t.replies.map(r => r.event)], [true, [null, 'resolved']]);
  await c.setNoteResolved({ postId: a.id, id: n.id, resolved: false });
  [t] = await c.getNotes(a.id);
  assert.deepStrictEqual([t.resolved, t.replies.length], [false, 3]);
  await c.saveContent({ id: a.id, content: 'B' });
  const p = store.posts.get(a.id);
  assert.deepStrictEqual([p.content, p.status, p.title, p.categories], ['B', 'pending', 'À commenter', [2]], 'seul le contenu change');
  p.status = 'publish';
  await assert.rejects(() => c.saveContent({ id: a.id, content: 'C' }), /plus un brouillon/);
  store.notes.length = 0;
});

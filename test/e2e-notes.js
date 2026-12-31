'use strict';
/*
 * Test de bout en bout des notes de relecture contre le faux WordPress : nombre dans « Brouillons »,
 * surlignage, colonne, modification du texte annoté, notes ajoutées pendant la rédaction, conflit de texte.
 *   xvfb-run node test/e2e-notes.js [dossier-captures]
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert');
const { _electron: electron } = require('playwright');
const { createMockWp } = require('./mock-wp');

const p = (html, id) => '<!-- wp:paragraph' + (id ? ' {"metadata":{"noteId":[' + id + ']}}' : '') + ' -->\n<p>' + html + '</p>\n<!-- /wp:paragraph -->';
const mark = (id, html) => '<mark class="wp-note" data-id="' + id + '">' + html + '</mark>';

(async () => {
  const shots = process.argv[2];
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const { server, store } = createMockWp();
  await new Promise(r => server.listen(0, r));
  const site = 'http://localhost:' + server.address().port;
  const ID = 300;
  store.posts.set(ID, { id: ID, author: 7, status: 'pending', title: 'Le marché de Noël', categories: [2], modified: '2026-12-31T10:00:00', content: [
    p('Le marché ouvre samedi matin.', 1),
    '<!-- wp:heading {"level":3,"metadata":{"noteId":[3]}} -->\n<h3 class="wp-block-heading">Un titre déjà revu</h3>\n<!-- /wp:heading -->',
    p('Rendez-vous sur la ' + mark(2, 'grande place') + ' du bourg.', 2),
    p('Fin de l’article.')
  ].join('\n\n') });
  const note = (id, parent, status, content, meta) => store.notes.push({ id, post: ID, parent, status, content, author_name: 'Stéphane', date: '2026-12-31T10:0' + (id % 10) + ':00', ...(meta ? { meta } : {}) });
  note(1, 0, 'hold', 'Préciser la <strong>date</strong><img src=x onerror="window.__xss=1">.');
  note(2, 0, 'hold', 'Dire laquelle.');
  note(3, 0, 'approved', 'Titre à raccourcir.');
  note(4, 1, 'hold', 'C’est le 9 janvier.');
  note(5, 3, 'approved', '', { _wp_note_status: 'resolved' });
  note(6, 0, 'hold', 'Passage disparu.');
  const saved = () => store.posts.get(ID).content;

  const app = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(__dirname, '..'), '--user-data-dir=' + fs.mkdtempSync(path.join(os.tmpdir(), 'pikou-e2e-')), '--no-sandbox', '--password-store=basic'],
    env: { ...process.env, PIKOU_E2E: '1', ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
  });
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => { console.log('pageerror:', e.message); process.exitCode = 1; });
    const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };
    const send = async () => {
      await page.evaluate(() => { window.__pikouTest.state.sentAt = null; });
      await page.click('#save-btn');
      await page.waitForFunction(() => window.__pikouTest.state.sentAt && !window.__pikouTest.state.sending);
    };
    const caretAtEnd = (sel) => page.evaluate((s) => {
      const n = document.querySelector(s), r = document.createRange();
      document.getElementById('content').focus();
      r.selectNodeContents(n); r.collapse(false);
      const g = getSelection(); g.removeAllRanges(); g.addRange(r);
    }, sel);

    await page.waitForSelector('#login-screen:not([hidden])');
    await page.click('details.advanced summary');
    await page.fill('#f-site', site);
    await page.fill('#f-user', 'autrice');
    await page.fill('#f-pass', 'abcd efgh ijkl mnop qrst uvwx');
    await page.click('#login-btn');
    await page.waitForSelector('#editor-screen:not([hidden])');
    assert.ok(await page.isHidden('#notes-card'), 'pas de carte sans note');

    // Brouillons : nombre de notes ouvertes
    await page.click('#drafts-btn');
    await page.waitForSelector('.draft-row');
    assert.strictEqual(await page.textContent('.draft-row .tag.notes'), '3 notes de relecture');
    await shot('notes-brouillons');
    await page.click('.draft-row button');
    await page.waitForSelector('#notes-card:not([hidden])');
    assert.strictEqual(await page.locator('#content .pk-raw').count(), 0, 'les blocs annotés restent modifiables');
    assert.deepStrictEqual(await page.locator('#notes-list .note').evaluateAll(n => n.map(x => x.dataset.note)), ['1', '2', '6'], 'ordre de l’article, sans passage à la fin');
    assert.match(await page.textContent('#notes-list .note >> nth=0'), /Le marché ouvre.*Préciser la date.*C’est le 9 janvier/s);
    assert.match(await page.textContent('#notes-list .note >> nth=1'), /« grande place »/);
    assert.match(await page.textContent('#notes-list .note >> nth=2'), /Passage supprimé/);
    assert.strictEqual(await page.evaluate(() => window.__xss), undefined, 'le HTML des notes n’est jamais exécuté');
    assert.deepStrictEqual(await page.locator('#content [data-note-open]').evaluateAll(n => n.map(x => x.tagName)), ['P', 'MARK'], 'note résolue non surlignée');
    await page.click('#content mark.wp-note');
    assert.strictEqual(await page.locator('#notes-list .note[data-note-flash]').getAttribute('data-note'), '2');
    await page.click('#notes-list .note >> nth=0');
    assert.strictEqual(await page.locator('#content p[data-note-flash]').count(), 1);
    await page.waitForTimeout(400);
    await shot('notes-article');

    // Renvoi sans rien changer : article identique
    const before = saved();
    await send();
    assert.strictEqual(saved(), before, 'renvoyé à l’identique');

    // Texte annoté corrigé, puis Entrée : la note reste sur le premier paragraphe
    await caretAtEnd('#content p');
    await page.keyboard.type(' Précision.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Paragraphe ajouté.');
    // paragraphe annoté transformé en titre : la note suit
    await caretAtEnd('#content p:has(mark)');
    await page.selectOption('#block-type', 'h4');
    await send();
    assert.ok(saved().startsWith(p('Le marché ouvre samedi matin. Précision.', 1) + '\n\n' + p('Paragraphe ajouté.')), saved());
    assert.ok(saved().includes('<!-- wp:heading {"level":4,"metadata":{"noteId":[2]}} -->\n<h4 class="wp-block-heading">Rendez-vous sur la ' + mark(2, 'grande place') + ' du bourg.</h4>'), saved());

    // Note déplacée avec son paragraphe en liste, puis retour
    await caretAtEnd('#content p');
    await page.click('[data-cmd="insertUnorderedList"]');
    assert.ok((await page.evaluate(() => window.__pikouTest.buildGutenberg())).includes('<!-- wp:list-item {"metadata":{"noteId":[1]}} -->'), 'note sur l’élément de liste');
    await page.click('[data-cmd="insertUnorderedList"]');
    assert.ok((await page.evaluate(() => window.__pikouTest.buildGutenberg())).includes(p('Le marché ouvre samedi matin. Précision.', 1)), 'retour en paragraphe');

    // Paragraphe annoté coupé puis collé plus bas : sa note le suit ; une note d'un autre article est retirée
    const paste = (html) => page.evaluate((h) => {
      const d = new DataTransfer(); d.setData('text/html', h);
      document.getElementById('content').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
    }, html);
    const build = () => page.evaluate(() => window.__pikouTest.buildGutenberg());
    const initial = await page.evaluate(() => { const c = document.getElementById('content'), h = c.innerHTML; c.querySelector('p').remove(); return h; });
    await caretAtEnd('#content p:last-child');
    await page.keyboard.press('Enter');
    await paste('<p data-note-id="[1]">Texte déplacé.</p>');
    assert.ok((await build()).endsWith(p('Texte déplacé.', 1)), await build());
    await page.keyboard.press('Enter');
    await paste('<p data-note-id="[99]">Autre ' + mark(99, 'article') + '.</p>');
    assert.ok((await build()).endsWith(p('Autre article.')), await build());
    await page.evaluate((h) => { document.getElementById('content').innerHTML = h; }, initial);

    // Pendant la rédaction, une note est posée sur le site : reprise à l’envoi
    store.posts.get(ID).content = saved().replace(p('Fin de l’article.'), p('Fin de ' + mark(7, 'l’article') + '.', 7));
    note(7, 0, 'hold', 'Ajouter les horaires.');
    await caretAtEnd('#content p:last-child');
    await page.keyboard.type(' À bientôt.');
    await send();
    assert.ok(saved().includes(p('Fin de ' + mark(7, 'l’article') + '. À bientôt.', 7)), saved());
    await page.waitForSelector('#notes-list .note[data-note="7"]');

    // « Actualiser » : note posée puis résolue sur le site
    store.posts.get(ID).content = saved().replace(p('Paragraphe ajouté.'), p('Paragraphe ajouté.', 8));
    note(8, 0, 'hold', 'Utile ?');
    store.notes.find(n => n.id === 1).status = 'approved';
    await page.click('#notes-refresh');
    await page.waitForSelector('#notes-list .note[data-note="8"]');
    assert.strictEqual(await page.locator('#notes-list .note[data-note="1"]').count(), 0);
    assert.strictEqual(await page.textContent('#notes-resolved summary'), '2 notes résolues');
    assert.strictEqual(await page.locator('#content p[data-note-open]').count(), 1);

    // Texte corrigé sur le site : rien n’est écrasé sans accord
    const corrected = saved().replace('Un titre déjà revu', 'Un titre corrigé par la relecture');
    store.posts.get(ID).content = corrected;
    await page.click('#save-btn');
    await page.waitForSelector('#confirm-dialog[open]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#save-error:not([hidden])');
    assert.strictEqual(saved(), corrected, 'version du site intacte');
    await page.click('#save-btn');
    await page.waitForSelector('#confirm-dialog[open]');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => document.getElementById('save-error').hidden && !window.__pikouTest.state.sending);
    assert.ok(saved().includes('Un titre déjà revu'), 'remplacé après accord');

    // Compte Éditeur : les brouillons de l'équipe sont listés avec leur auteur
    await page.click('#logout-btn');
    await page.waitForSelector('#login-screen:not([hidden])');
    await page.fill('#f-user', 'editrice');
    await page.fill('#f-pass', 'eeee eeee eeee eeee eeee eeee');
    await page.click('#login-btn');
    await page.waitForSelector('#editor-screen:not([hidden])');
    store.posts.set(301, { id: 301, author: 9, status: 'draft', title: 'Portrait d’une apicultrice', categories: [2], modified: '2026-12-30T09:00:00', content: p('Texte.') });
    await page.click('#drafts-btn');
    await page.waitForSelector('.draft-row');
    assert.deepStrictEqual(await page.locator('#drafts-list h3').allTextContents(), ['Mes articles', 'Articles de l’équipe']);
    assert.match(await page.textContent('.draft-row:has-text("Le marché")'), /Marie Autrice/);
    await shot('brouillons-equipe');
    await page.click('.draft-row:has-text("Le marché") button');
    await page.waitForSelector('#notes-card:not([hidden])');

    // Nouvel article : plus aucune note
    await page.click('#new-btn');
    assert.ok(await page.isHidden('#notes-card'));
    console.log('Notes de relecture : tout est bon.');
  } finally {
    await app.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });

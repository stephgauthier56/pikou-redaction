/*
 * Conversion du contenu de l'éditeur en blocs Gutenberg.
 *
 * Ce fichier fonctionne à la fois dans l'app (navigateur) et dans Node (tests).
 * Étapes :
 *   1. parseBlocks(noeud) lit le HTML (éditeur ou texte collé depuis Word / Google Docs)
 *      et produit une liste simple de blocs : paragraphe, titre, liste, image.
 *   2. toGutenberg(blocs) produit le balisage que WordPress attend
 *      (commentaires <!-- wp:... --> autour de chaque bloc).
 *   3. toEditorHtml(blocs) produit un HTML propre pour l'éditeur (utilisé au collage).
 *   4. fromGutenberg(balisage, parseHtml) relit un article enregistré sur le site pour le rouvrir.
 *      Un bloc que l'application ne sait pas reproduire à l'identique est gardé tel quel
 *      (type « raw ») : il n'est pas modifiable dans l'app mais n'est jamais perdu.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PikouGutenberg = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ELEMENT = 1;
  const TEXT = 3;
  const BLOCK_TAGS = new Set([
    'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'FIGURE',
    'BLOCKQUOTE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'TABLE', 'PRE', 'HR'
  ]);
  const BLOCK_SELECTOR = 'p,div,h1,h2,h3,h4,h5,h6,ul,ol,li,figure,blockquote,section,article,header,footer,table,pre,hr';
  const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'TITLE', 'HEAD', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'SVG', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT']);

  function escapeText(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function escapeAttr(s) {
    return escapeText(s).replace(/"/g, '&quot;');
  }

  function safeHref(href) {
    if (!href) return null;
    const h = String(href).trim();
    if (/^(https?:|mailto:|tel:)/i.test(h)) return h;
    if (/^www\./i.test(h)) return 'https://' + h;
    return null; // javascript:, ancres internes de Word, etc.
  }

  function styleOf(el) {
    return (el.getAttribute && el.getAttribute('style')) || '';
  }
  function isBoldStyle(style) {
    const m = /font-weight\s*:\s*([a-z0-9]+)/i.exec(style);
    if (!m) return null;
    const v = m[1].toLowerCase();
    if (v === 'bold' || v === 'bolder') return true;
    if (/^\d+$/.test(v)) return parseInt(v, 10) >= 600;
    return false;
  }
  function isItalicStyle(style) {
    const m = /font-style\s*:\s*([a-z]+)/i.exec(style);
    if (!m) return null;
    return m[1].toLowerCase() === 'italic' || m[1].toLowerCase() === 'oblique';
  }

  function hasClass(el, name) {
    return (' ' + ((el.getAttribute && el.getAttribute('class')) || '').replace(/\s+/g, ' ') + ' ').includes(' ' + name + ' ');
  }

  /* ---------- Notes de relecture ----------
   * WordPress relie une note à son bloc par l'attribut metadata.noteId (un nombre dans la 6.9,
   * une liste depuis la 7.2) ; une note posée sur quelques mots les entoure en plus de
   * <mark class="wp-note" data-id="…">. Dans l'éditeur, metadata.noteId est gardé, tel quel,
   * dans l'attribut data-note-id de l'élément. */

  function noteValue(v) {
    const ok = (n) => Number.isInteger(n) && n > 0;
    return ok(v) || (Array.isArray(v) && v.length > 0 && v.every(ok)) ? v : undefined;
  }
  /** { noteId } de l'élément, ou {} : à étaler dans le bloc. */
  function noteOf(el) {
    const s = el && el.getAttribute && el.getAttribute('data-note-id');
    let v;
    if (s) { try { v = noteValue(JSON.parse(s)); } catch { v = undefined; } }
    return v === undefined ? {} : { noteId: v };
  }
  function noteOfAttrs(attrs) {
    const v = noteValue(attrs && attrs.metadata && attrs.metadata.noteId);
    return v === undefined ? {} : { noteId: v };
  }
  function noteAttr(v) { return v === undefined ? '' : ' data-note-id="' + escapeAttr(JSON.stringify(v)) + '"'; }
  /** Attributs JSON du bloc, avec le lien vers ses notes ; chaîne vide s'il n'y en a aucun. */
  function blockAttrs(attrs, noteId) {
    const a = noteId === undefined ? attrs : { ...attrs, metadata: { noteId } };
    return Object.keys(a).length ? ' ' + JSON.stringify(a) : '';
  }
  function noteList(v) { return v === undefined ? [] : [].concat(v); }

  /* ---------- Texte enrichi (gras, italique, liens) ---------- */

  function inlineHtml(nodes) {
    let out = '';
    for (const n of nodes) out += inlineNode(n);
    return out;
  }

  function inlineNode(n) {
    if (n.nodeType === TEXT) return escapeText(n.nodeValue.replace(/ /g, ' ').replace(/[\r\n\t]+/g, ' '));
    if (n.nodeType !== ELEMENT) return '';
    const tag = n.tagName.toUpperCase();
    if (DROP_TAGS.has(tag) || tag === 'IMG' || tag === 'FIGURE') return '';
    if (tag === 'BR') return '<br>';
    const inner = inlineHtml(Array.from(n.childNodes));
    if (tag === 'MARK') { // note de relecture posée sur quelques mots (WordPress 7.2)
      const id = n.getAttribute('data-id') || '';
      return hasClass(n, 'wp-note') && /^[1-9]\d*$/.test(id) && inner.trim() ? '<mark class="wp-note" data-id="' + id + '">' + inner + '</mark>' : inner;
    }
    if (tag === 'A') {
      const href = safeHref(n.getAttribute('href'));
      return href && inner.trim() ? '<a href="' + escapeAttr(href) + '">' + inner + '</a>' : inner;
    }
    const style = styleOf(n);
    let bold = tag === 'STRONG' || (tag === 'B' && isBoldStyle(style) !== false);
    let italic = tag === 'EM' || tag === 'I';
    if (tag === 'SPAN' || tag === 'FONT' || tag === 'B') {
      if (isBoldStyle(style) === true) bold = true;
      if (isItalicStyle(style) === true) italic = true;
    }
    let html = inner;
    if (!html.replace(/<br>/g, '').trim()) return html; // pas de balise vide
    if (italic) html = '<em>' + html + '</em>';
    if (bold) html = '<strong>' + html + '</strong>';
    return html;
  }

  function tidy(html) {
    // Nettoie les <br> et espaces en début / fin de bloc et fusionne les balises adjacentes.
    let h = html;
    let prev;
    do {
      prev = h;
      h = h.replace(/<\/strong><strong>/g, '').replace(/<\/em><em>/g, '');
    } while (h !== prev);
    h = h.replace(/^(\s|<br>)+/, '').replace(/(\s|<br>)+$/, '');
    h = h.replace(/ {2,}/g, ' ');
    return h;
  }

  function isEmptyHtml(html) {
    return !html.replace(/<br>/g, '').replace(/<[^>]+>/g, '').replace(/\s|&nbsp;/g, '');
  }

  /* ---------- Lecture des blocs ---------- */

  function imageFrom(el) {
    const img = el.tagName.toUpperCase() === 'IMG' ? el : el.querySelector('img');
    if (!img) return null;
    let idAttr = (el.getAttribute && el.getAttribute('data-wp-id')) || img.getAttribute('data-wp-id');
    if (!idAttr) { const m = /(?:^|\s)wp-image-(\d+)(?:\s|$)/.exec(img.getAttribute('class') || ''); if (m) idAttr = m[1]; }
    const id = idAttr ? parseInt(idAttr, 10) : null;
    const cap = el.querySelector ? el.querySelector('figcaption') : null;
    const pending = (el.getAttribute && el.getAttribute('data-pending')) || null;
    return {
      type: 'image',
      id: Number.isFinite(id) ? id : null,
      ...(pending ? { pending } : {}),
      ...noteOf(el),
      url: img.getAttribute('src') || '',
      alt: img.getAttribute('alt') || '',
      caption: cap ? tidy(inlineHtml(Array.from(cap.childNodes))) : ''
    };
  }

  /**
   * @param {Node} rootNode  élément conteneur (l'éditeur, ou un fragment collé)
   * @param {{allowImages?: boolean}} opts  allowImages=false ignore les images (collage)
   */
  function parseBlocks(rootNode, opts) {
    const allowImages = !opts || opts.allowImages !== false;
    const blocks = [];
    let pending = []; // noeuds en ligne qui attendent d'être regroupés en paragraphe
    let pendingNote; // notes du paragraphe en attente

    function flushParagraph() {
      if (!pending.length) return;
      // Deux <br> à la suite = nouveau paragraphe
      const html = tidy(inlineHtml(pending));
      const note = pendingNote;
      pending = [];
      pendingNote = undefined;
      let first = true;
      for (const part of html.split(/(?:<br>\s*){2,}/)) {
        const p = tidy(part);
        if (isEmptyHtml(p)) continue;
        blocks.push({ type: 'paragraph', html: p, ...(first && note !== undefined ? { noteId: note } : {}) });
        first = false;
      }
    }

    function walk(parent) {
      for (const n of Array.from(parent.childNodes)) {
        if (n.nodeType === TEXT) { pending.push(n); continue; }
        if (n.nodeType !== ELEMENT) continue;
        const tag = n.tagName.toUpperCase();
        if (DROP_TAGS.has(tag)) continue;
        const cls = (n.getAttribute && n.getAttribute('class')) || '';

        if (tag === 'SECTION' && /(?:^|\s)pk-box(?:\s|$)/.test(cls)) {
          flushParagraph();
          const inner = textBlocksFrom(n);
          if (inner.length) blocks.push({ type: 'cover', blocks: inner, ...noteOf(n) });
          continue;
        }
        if (/(?:^|\s)pk-cols(?:\s|$)/.test(cls)) {
          flushParagraph();
          const fig = n.querySelector('.pk-col-image figure:not(.uploading)');
          const im = fig ? imageFrom(fig) : null;
          const textEl = n.querySelector('.pk-col-text');
          const inner = textEl ? textBlocksFrom(textEl) : [];
          if (allowImages && im && im.url) {
            const image = { id: im.id, url: im.url, alt: im.alt, caption: im.caption, ...(im.pending ? { pending: im.pending } : {}), ...(im.noteId === undefined ? {} : { noteId: im.noteId }) };
            blocks.push({ type: 'columns', image, imageRight: /(?:^|\s)pk-image-right(?:\s|$)/.test(cls), blocks: inner, ...noteOf(n) });
          } else {
            blocks.push(...inner); // sans image : il ne reste que le texte
          }
          continue;
        }
        if (/(?:^|\s)pk-raw(?:\s|$)/.test(cls)) {
          flushParagraph();
          const raw = n.getAttribute('data-raw');
          if (raw) blocks.push({ type: 'raw', raw });
          continue;
        }
        if (tag === 'FIGURE' && /(?:^|\s)pk-embed(?:\s|$)/.test(cls)) {
          flushParagraph();
          const cap = n.querySelector('figcaption');
          const url = n.getAttribute('data-url');
          if (url) blocks.push({ type: 'embed', url, caption: cap ? tidy(inlineHtml(Array.from(cap.childNodes))) : '', ...noteOf(n) });
          continue;
        }
        if (tag === 'FIGURE' && /(?:^|\s)pk-gallery(?:\s|$)/.test(cls)) {
          flushParagraph();
          const images = Array.from(n.querySelectorAll('figure')).map(imageFrom).filter(im => im && im.url)
            .map(im => ({ id: im.id, url: im.url, alt: im.alt, ...(im.pending ? { pending: im.pending } : {}), ...(im.noteId === undefined ? {} : { noteId: im.noteId }) }));
          if (allowImages && images.length) blocks.push({ type: 'gallery', images, ...noteOf(n) });
          continue;
        }

        if (tag === 'IMG' || (tag === 'FIGURE' && n.querySelector('img'))) {
          flushParagraph();
          if (allowImages) { const im = imageFrom(n); if (im && im.url) blocks.push(im); }
          continue;
        }
        if (!BLOCK_TAGS.has(tag)) {
          // élément en ligne : s'il contient une image, on la sort du paragraphe
          if ((allowImages && n.querySelector('img')) || n.querySelector(BLOCK_SELECTOR)) {
            walk(n);
          } else {
            pending.push(n);
          }
          continue;
        }

        flushParagraph();
        if (/^H[1-6]$/.test(tag)) {
          let level = parseInt(tag[1], 10);
          if (level === 1) level = 2; // le H1 est réservé au titre de l'article
          const html = tidy(inlineHtml(Array.from(n.childNodes)));
          if (!isEmptyHtml(html)) blocks.push({ type: 'heading', level, html, ...noteOf(n) });
          if (allowImages) for (const img of Array.from(n.querySelectorAll('img'))) { const im = imageFrom(img); if (im && im.url) blocks.push(im); }
        } else if (tag === 'UL' || tag === 'OL') {
          const items = [], notes = [];
          collectItems(n, items, notes);
          if (items.length) blocks.push({ type: 'list', ordered: tag === 'OL', items, ...noteOf(n), ...innerNotes(notes) });
        } else if (tag === 'HR') {
          blocks.push({ type: 'separator', ...noteOf(n) });
        } else if (tag === 'BLOCKQUOTE') {
          const q = quoteFrom(n, allowImages);
          if (q) blocks.push(q);
          if (allowImages) for (const img of Array.from(n.querySelectorAll('img'))) { const im = imageFrom(img); if (im && im.url) blocks.push(im); }
        } else if (tag === 'P' && !hasBlockChild(n)) {
          pending = Array.from(n.childNodes);
          pendingNote = noteOf(n).noteId;
          if (allowImages && n.querySelector('img')) { pending = []; walk(n); }
          flushParagraph();
          pendingNote = undefined;
        } else {
          walk(n); // DIV, BLOCKQUOTE, TABLE... : on lit l'intérieur
          flushParagraph();
        }
      }
    }

    function collectItems(list, items, notes) {
      for (const li of Array.from(list.children)) {
        const t = li.tagName.toUpperCase();
        if (t === 'LI') {
          const own = Array.from(li.childNodes).filter(c => !(c.nodeType === ELEMENT && /^(UL|OL)$/i.test(c.tagName)));
          const html = tidy(inlineHtml(own));
          if (!isEmptyHtml(html)) { items.push(html); notes.push(noteOf(li).noteId); }
          for (const sub of Array.from(li.children)) if (/^(UL|OL)$/i.test(sub.tagName)) collectItems(sub, items, notes);
        } else if (t === 'UL' || t === 'OL') {
          collectItems(li, items, notes);
        }
      }
    }

    walk(rootNode);
    flushParagraph();
    return blocks;
  }

  /* Citation : ses paragraphes (titres et listes deviennent des paragraphes) et sa source (<cite>). */
  function quoteFrom(el, allowImages) {
    const clone = el.cloneNode(true);
    let cite = '';
    for (const c of Array.from(clone.querySelectorAll('cite'))) {
      if (c.closest('p') && c.closest('p') !== clone) continue; // <cite> au milieu d'une phrase : on le laisse
      cite = cite || tidy(inlineHtml(Array.from(c.childNodes)));
      c.remove();
    }
    const paragraphs = [], notes = [];
    for (const b of parseBlocks(clone, { allowImages: false })) {
      if (b.type === 'paragraph' || b.type === 'heading') { notes[paragraphs.length] = b.noteId; paragraphs.push(b.html); }
      else if (b.type === 'list') paragraphs.push(...b.items);
      else if (b.type === 'quote') paragraphs.push(...b.paragraphs);
    }
    void allowImages;
    if (!paragraphs.length) return null;
    return { type: 'quote', paragraphs, cite, ...noteOf(el), ...innerNotes(notes) };
  }

  /* Notes des éléments d'une liste ou des paragraphes d'une citation (même ordre), s'il y en a. */
  function innerNotes(notes) {
    return notes.some(v => v !== undefined) ? { innerNotes: Array.from(notes) } : {};
  }

  /* Texte d'un encadré ou d'une colonne : paragraphes, titres et listes seulement. */
  function textBlocksFrom(el) {
    const out = [];
    for (const b of parseBlocks(el, { allowImages: false })) {
      if (b.type === 'paragraph' || b.type === 'heading' || b.type === 'list') out.push(b);
      else if (b.type === 'quote') out.push(...b.paragraphs.map(html => ({ type: 'paragraph', html })));
      else if (b.type === 'cover') out.push(...b.blocks);
    }
    return out;
  }

  function hasBlockChild(el) {
    for (const c of Array.from(el.children)) if (BLOCK_TAGS.has(c.tagName.toUpperCase())) return true;
    return false;
  }

  /* ---------- Écriture Gutenberg ---------- */

  function toGutenberg(blocks) {
    return blocks.map(blockToGutenberg).filter(Boolean).join('\n\n');
  }

  function imageToGutenberg(b) {
    const ordered = b.id ? { id: b.id, sizeSlug: 'large', linkDestination: 'none' } : { sizeSlug: 'large', linkDestination: 'none' };
    const noted = blockAttrs(ordered, b.noteId);
    const cls = b.id ? ' class="wp-image-' + b.id + '"' : '';
    const cap = b.caption ? '<figcaption class="wp-element-caption">' + b.caption + '</figcaption>' : '';
    return '<!-- wp:image' + noted + ' -->\n<figure class="wp-block-image size-large"><img src="' + escapeAttr(b.url) + '" alt="' + escapeAttr(b.alt) + '"' + cls + '/>' + cap + '</figure>\n<!-- /wp:image -->';
  }

  /* Couleur des encadrés du site (palette du thème) : fond orange, liens en blanc. */
  const COVER_ATTRS = {
    overlayColor: 'palette-color-1',
    isUserOverlayColor: true,
    style: { elements: { link: { color: { text: 'var:preset|color|palette-color-8' } } } },
    layout: { type: 'constrained' }
  };

  function blockToGutenberg(b) {
    const inNote = (i) => blockAttrs({}, b.innerNotes && b.innerNotes[i]);
    switch (b.type) {
      case 'paragraph':
        return '<!-- wp:paragraph' + blockAttrs({}, b.noteId) + ' -->\n<p>' + b.html + '</p>\n<!-- /wp:paragraph -->';
      case 'heading': {
        const attrs = blockAttrs(b.level === 2 ? {} : { level: b.level }, b.noteId);
        return '<!-- wp:heading' + attrs + ' -->\n<h' + b.level + ' class="wp-block-heading">' + b.html + '</h' + b.level + '>\n<!-- /wp:heading -->';
      }
      case 'list': {
        const tag = b.ordered ? 'ol' : 'ul';
        const attrs = blockAttrs(b.ordered ? { ordered: true } : {}, b.noteId);
        const items = b.items.map((it, i) => '<!-- wp:list-item' + inNote(i) + ' -->\n<li>' + it + '</li>\n<!-- /wp:list-item -->').join('\n\n');
        return '<!-- wp:list' + attrs + ' -->\n<' + tag + ' class="wp-block-list">' + items + '</' + tag + '>\n<!-- /wp:list -->';
      }
      case 'image':
        return imageToGutenberg(b);
      case 'quote': {
        const inner = b.paragraphs.map((p, i) => '<!-- wp:paragraph' + inNote(i) + ' -->\n<p>' + p + '</p>\n<!-- /wp:paragraph -->').join('\n\n');
        const cite = b.cite ? '<cite>' + b.cite + '</cite>' : '';
        return '<!-- wp:quote' + blockAttrs({}, b.noteId) + ' -->\n<blockquote class="wp-block-quote">' + inner + cite + '</blockquote>\n<!-- /wp:quote -->';
      }
      case 'separator':
        return '<!-- wp:separator' + blockAttrs({}, b.noteId) + ' -->\n<hr class="wp-block-separator has-alpha-channel-opacity"/>\n<!-- /wp:separator -->';
      case 'embed': {
        const attrs = { url: b.url, type: 'video', providerNameSlug: 'youtube', responsive: true, className: 'wp-embed-aspect-16-9 wp-has-aspect-ratio' };
        const cap = b.caption ? '<figcaption class="wp-element-caption">' + b.caption + '</figcaption>' : '';
        return '<!-- wp:embed' + blockAttrs(attrs, b.noteId) + ' -->\n<figure class="wp-block-embed is-type-video is-provider-youtube wp-block-embed-youtube wp-embed-aspect-16-9 wp-has-aspect-ratio"><div class="wp-block-embed__wrapper">\n' + escapeText(b.url) + '\n</div>' + cap + '</figure>\n<!-- /wp:embed -->';
      }
      case 'gallery': {
        const inner = b.images.map(im => imageToGutenberg({ ...im, caption: '' })).join('\n\n');
        return '<!-- wp:gallery' + blockAttrs({ linkTo: 'none' }, b.noteId) + ' -->\n<figure class="wp-block-gallery has-nested-images columns-default is-cropped">' + inner + '</figure>\n<!-- /wp:gallery -->';
      }
      case 'cover': {
        const inner = b.blocks.map(blockToGutenberg).filter(Boolean).join('\n\n');
        return '<!-- wp:cover' + blockAttrs(COVER_ATTRS, b.noteId) + ' -->\n<div class="wp-block-cover has-link-color"><span aria-hidden="true" class="wp-block-cover__background has-' + COVER_ATTRS.overlayColor + '-background-color has-background-dim-100 has-background-dim"></span><div class="wp-block-cover__inner-container">' + inner + '</div></div>\n<!-- /wp:cover -->';
      }
      case 'columns': {
        const col = (inner) => '<!-- wp:column -->\n<div class="wp-block-column">' + inner + '</div>\n<!-- /wp:column -->';
        const img = col(imageToGutenberg(b.image));
        const text = col(b.blocks.map(blockToGutenberg).filter(Boolean).join('\n\n'));
        return '<!-- wp:columns' + blockAttrs({}, b.noteId) + ' -->\n<div class="wp-block-columns">' + (b.imageRight ? text + '\n\n' + img : img + '\n\n' + text) + '</div>\n<!-- /wp:columns -->';
      }
      case 'raw':
        return b.raw;
      default:
        return '';
    }
  }

  /* ---------- HTML propre pour l'éditeur (collage, réouverture) ---------- */

  function toEditorHtml(blocks) {
    return blocks.map(b => {
      const note = noteAttr(b.noteId);
      const inNote = (i) => noteAttr(b.innerNotes && b.innerNotes[i]);
      if (b.type === 'paragraph') return '<p' + note + '>' + b.html + '</p>';
      if (b.type === 'heading') return '<h' + b.level + note + '>' + b.html + '</h' + b.level + '>';
      if (b.type === 'list') {
        const t = b.ordered ? 'ol' : 'ul';
        return '<' + t + note + '>' + b.items.map((it, i) => '<li' + inNote(i) + '>' + it + '</li>').join('') + '</' + t + '>';
      }
      if (b.type === 'quote') return '<blockquote' + note + '>' + b.paragraphs.map((p, i) => '<p' + inNote(i) + '>' + p + '</p>').join('') + (b.cite ? '<cite>' + b.cite + '</cite>' : '') + '</blockquote>';
      if (b.type === 'separator') return '<hr' + note + '>';
      if (b.type === 'cover') return '<section class="pk-box"' + note + '>' + toEditorHtml(b.blocks) + '</section>';
      if (b.type === 'columns') return toEditorHtml(b.blocks); // collage : le texte seulement
      return '';
    }).join('');
  }

  /* ---------- Vidéos YouTube ---------- */

  /** Identifiant d'une vidéo YouTube à partir de son adresse, ou null. */
  function youtubeId(url) {
    let u;
    try { u = new URL(String(url || '').trim()); } catch { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    const host = u.hostname.replace(/^(www|m|music)\./, '');
    let id = null;
    if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      if (u.pathname === '/watch') id = u.searchParams.get('v');
      else { const m = /^\/(?:embed|shorts|live|v)\/([^/?#]+)/.exec(u.pathname); if (m) id = m[1]; }
    }
    return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
  }

  /* ---------- Relecture d'un article enregistré (blocs Gutenberg) ---------- */

  const BLOCK_RE = /<!--\s+(\/)?wp:([a-z][a-z0-9_-]*\/)?([a-z][a-z0-9_-]*)\s+(\{[\s\S]*?\}\s+)?(\/)?-->/g;

  /** Découpe le balisage en blocs de premier niveau (et morceaux de HTML libre entre eux). */
  function splitTopLevel(markup) {
    const out = [];
    const src = String(markup || '');
    let depth = 0, start = 0, open = null, last = 0, m;
    BLOCK_RE.lastIndex = 0;
    while ((m = BLOCK_RE.exec(src))) {
      const closing = !!m[1], selfClosing = !!m[5];
      const name = (m[2] || 'core/') + m[3];
      if (depth === 0) {
        if (closing) continue; // fermeture orpheline : ignorée
        if (m.index > last) out.push({ freeform: src.slice(last, m.index) });
        let attrs = {};
        if (m[4]) { try { attrs = JSON.parse(m[4]); } catch { attrs = null; } }
        if (selfClosing) { out.push({ name, attrs, inner: '', raw: m[0] }); last = BLOCK_RE.lastIndex; continue; }
        open = { name, attrs, innerStart: BLOCK_RE.lastIndex };
        start = m.index;
        depth = 1;
      } else if (selfClosing) {
        continue;
      } else if (closing) {
        depth--;
        if (depth === 0) {
          out.push({ name: open.name, attrs: open.attrs, inner: src.slice(open.innerStart, m.index), raw: src.slice(start, BLOCK_RE.lastIndex) });
          last = BLOCK_RE.lastIndex;
        }
      } else {
        depth++;
      }
    }
    if (depth > 0) out.push({ name: open.name, attrs: null, inner: '', raw: src.slice(start) }); // bloc non fermé : gardé tel quel
    else if (last < src.length) out.push({ freeform: src.slice(last) });
    return out;
  }

  function canonicalJson(v) {
    if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(v[k])).join(',') + '}';
    return JSON.stringify(v);
  }

  /** Forme comparable d'un balisage : espaces, attributs JSON triés, entités et attributs sans effet. */
  function normalizeMarkup(s) {
    return String(s)
      .replace(BLOCK_RE, (all, c, ns, name, json, sc) => {
        let j = '';
        if (json) { try { j = canonicalJson(JSON.parse(json)); } catch { j = json.trim(); } }
        return '<!--' + (c ? '/' : '') + (ns || 'core/') + name + (j ? ' ' + j : '') + (sc ? '/' : '') + '-->';
      })
      .replace(/&nbsp;|\u00a0/g, ' ')
      .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
      .replace(/&quot;|&#0*34;/g, '"')
      .replace(/\s+(target|rel)="[^"]*"/g, '')
      .replace(/<br\s*\/?>/g, '<br>')
      .replace(/\s+\/>/g, '/>')
      .replace(/\s+/g, ' ')
      .replace(/>\s+</g, '><')
      .replace(/>\s+/g, '>').replace(/\s+</g, '<')
      .trim();
  }

  function blockFromParsed(name, attrs, inner, parseHtml) {
    const b = readBlock(name, attrs, inner, parseHtml);
    return b && !b.empty ? { ...b, ...noteOfAttrs(attrs) } : b;
  }

  /* Notes portées par les blocs imbriqués (éléments de liste, paragraphes de citation, images de galerie). */
  function childNotes(inner) {
    return splitTopLevel(inner).filter(p => p.freeform === undefined).map(p => noteOfAttrs(p.attrs).noteId);
  }

  function readBlock(name, attrs, inner, parseHtml) {
    const root = parseHtml(inner);
    const parsed = parseBlocks(root);
    switch (name) {
      case 'core/paragraph':
        if (!parsed.length) return { empty: true };
        return parsed.length === 1 && parsed[0].type === 'paragraph' ? parsed[0] : null;
      case 'core/heading': {
        const h = parsed.length === 1 && parsed[0].type === 'heading' ? parsed[0] : null;
        return h ? { ...h, level: Number(attrs.level) || 2 } : null;
      }
      case 'core/list':
        return parsed.length === 1 && parsed[0].type === 'list' ? { ...parsed[0], ...innerNotes(childNotes(inner)) } : null;
      case 'core/image':
        return parsed.length === 1 && parsed[0].type === 'image' ? parsed[0] : null;
      case 'core/quote':
        return parsed.length === 1 && parsed[0].type === 'quote' ? { ...parsed[0], ...innerNotes(childNotes(inner)) } : null;
      case 'core/separator':
        return { type: 'separator' };
      case 'core/embed': {
        if (attrs.providerNameSlug !== 'youtube' || !youtubeId(attrs.url)) return null;
        const cap = root.querySelector && root.querySelector('figcaption');
        return { type: 'embed', url: attrs.url, caption: cap ? tidy(inlineHtml(Array.from(cap.childNodes))) : '' };
      }
      case 'core/cover': {
        const blocks = innerBlocksFrom(inner, parseHtml);
        return blocks && blocks.length ? { type: 'cover', blocks } : null;
      }
      case 'core/columns': {
        const cols = splitTopLevel(inner).filter(p => p.freeform === undefined);
        if (cols.length !== 2 || cols.some(c => c.name !== 'core/column' || !c.attrs)) return null;
        const parts = cols.map(c => splitTopLevel(c.inner).filter(p => p.freeform === undefined));
        const imgIdx = parts.findIndex(p => p.length === 1 && p[0].name === 'core/image');
        if (imgIdx < 0) return null;
        const im = blockFromParsed('core/image', parts[imgIdx][0].attrs || {}, parts[imgIdx][0].inner, parseHtml);
        const text = innerBlocksFrom(cols[1 - imgIdx].inner, parseHtml);
        if (!im || im.type !== 'image' || !text) return null;
        return { type: 'columns', image: { id: im.id, url: im.url, alt: im.alt, caption: im.caption, ...(im.noteId === undefined ? {} : { noteId: im.noteId }) }, imageRight: imgIdx === 1, blocks: text };
      }
      case 'core/gallery': {
        const notes = childNotes(inner);
        const images = Array.from(root.querySelectorAll('figure.wp-block-image')).map(imageFrom).filter(Boolean)
          .map((im, i) => ({ id: im.id, url: im.url, alt: im.alt, ...(notes[i] === undefined ? {} : { noteId: notes[i] }) }));
        return images.length ? { type: 'gallery', images } : null;
      }
      default:
        return null;
    }
  }

  /** Blocs de texte (paragraphe, titre, liste) contenus dans un encadré ou une colonne, ou null. */
  function innerBlocksFrom(inner, parseHtml) {
    const out = [];
    for (const part of splitTopLevel(inner)) {
      if (part.freeform !== undefined) continue; // balises de l'encadré / de la colonne
      if (!part.attrs || !['core/paragraph', 'core/heading', 'core/list'].includes(part.name)) return null;
      const b = blockFromParsed(part.name, part.attrs, part.inner, parseHtml);
      if (!b) return null;
      if (!b.empty) out.push(b);
    }
    return out;
  }

  /**
   * Relit un article enregistré pour l'éditeur.
   * parseHtml(html) doit renvoyer un élément conteneur (template, div…) avec ce HTML.
   * Chaque bloc relu est réécrit puis comparé à l'original : s'il diffère, il est gardé tel quel (type « raw »).
   */
  function fromGutenberg(markup, parseHtml) {
    const blocks = [];
    for (const part of splitTopLevel(markup)) {
      if (part.freeform !== undefined) {
        if (part.freeform.trim()) blocks.push(...parseBlocks(parseHtml(part.freeform))); // ancien article « classique »
        continue;
      }
      let b = null;
      if (part.attrs) {
        try { b = blockFromParsed(part.name, part.attrs, part.inner, parseHtml); } catch { b = null; }
      }
      if (b && b.empty) continue;
      if (b && normalizeMarkup(blockToGutenberg(b)) === normalizeMarkup(part.raw)) blocks.push(b);
      else blocks.push({ type: 'raw', raw: part.raw, name: part.name });
    }
    return blocks;
  }

  /* ---------- Notes de relecture : comparer et recoller ---------- */

  /** Les <mark> de note d'un HTML : [{ id, start, end, inner }] (positions balises comprises). */
  function noteMarks(html) {
    const re = /<mark\b([^>]*)>|<\/mark>/gi;
    const stack = [], out = [];
    let m;
    while ((m = re.exec(html))) {
      if (m[1] === undefined) {
        const open = stack.pop();
        if (open && open.id) out.push({ id: open.id, start: open.start, end: re.lastIndex, inner: html.slice(open.innerStart, m.index), innerEnd: m.index, innerStart: open.innerStart });
      } else {
        const cls = /\bclass="([^"]*)"/i.exec(m[1]), id = /\bdata-id="(\d+)"/i.exec(m[1]);
        const isNote = cls && cls[1].split(/\s+/).includes('wp-note');
        stack.push({ id: isNote && id ? Number(id[1]) : 0, start: m.index, innerStart: re.lastIndex });
      }
    }
    return out;
  }

  /** Le même balisage sans aucun lien vers des notes : sert à savoir si le texte, lui, a changé. */
  function stripNotes(markup) {
    let s = String(markup || '');
    const cuts = noteMarks(s).flatMap(k => [[k.start, k.innerStart], [k.innerEnd, k.end]]).sort((a, b) => b[0] - a[0]);
    for (const [a, b] of cuts) s = s.slice(0, a) + s.slice(b);
    return s.replace(BLOCK_RE, (all, c, ns, name, json, sc) => {
      if (!json || !json.includes('noteId')) return all;
      let a;
      try { a = JSON.parse(json); } catch { return all; }
      if (!a.metadata || a.metadata.noteId === undefined) return all;
      delete a.metadata.noteId;
      if (!Object.keys(a.metadata).length) delete a.metadata;
      return '<!-- wp:' + (ns || '') + name + ' ' + (Object.keys(a).length ? JSON.stringify(a) + ' ' : '') + (sc ? '/' : '') + '-->';
    });
  }

  function sameText(a, b) { return normalizeMarkup(stripNotes(a)) === normalizeMarkup(stripNotes(b)); }

  /** Numéros des notes reliées à un balisage (blocs imbriqués compris). */
  function noteIdsIn(markup) {
    const ids = new Set();
    String(markup || '').replace(BLOCK_RE, (all, c, ns, name, json) => {
      if (json && json.includes('noteId')) { try { noteList(noteOfAttrs(JSON.parse(json)).noteId).forEach(i => ids.add(i)); } catch { /* illisible */ } }
      return all;
    });
    return Array.from(ids);
  }

  /**
   * Reporte dans les blocs de l'éditeur les notes posées entre-temps sur le site.
   * Un bloc au texte identique reprend la version du site ; un bloc retouché dans l'application
   * garde son texte et reçoit les notes du bloc du site qui était à la même place.
   */
  function mergeNotes(mine, theirs) {
    const { mineFor, exact } = pair(mine, theirs);
    const out = mine.slice();
    mineFor.forEach((j, i) => { if (j >= 0) out[j] = exact[i] ? theirs[i] : withNotesOf(mine[j], theirs[i], mergeNotes); });
    return { blocks: out, changed: differ(out, mine) };
  }

  /**
   * Ajoute aux blocs `mine` les notes des blocs `noted`, sans rien changer d'autre : sert à relier une note
   * créée dans l'application à l'article du site, sans envoyer le texte en cours de modification.
   */
  function addNotes(mine, noted) {
    const { mineFor } = pair(mine, noted);
    const out = mine.slice();
    mineFor.forEach((j, i) => { if (j >= 0) out[j] = withNotesOf(mine[j], noted[i], addNotes); });
    return { blocks: out, changed: differ(out, mine) };
  }

  function differ(a, b) {
    return a.some((x, i) => x !== b[i] && normalizeMarkup(blockToGutenberg(x)) !== normalizeMarkup(blockToGutenberg(b[i])));
  }

  /* Retrouve, pour chaque bloc de `theirs`, le bloc de `mine` qui lui correspond (-1 si aucun). */
  function pair(mine, theirs) {
    const sig = (b) => normalizeMarkup(stripNotes(blockToGutenberg(b)));
    const a = mine.map(sig), t = theirs.map(sig);
    const mineFor = new Array(t.length).fill(-1);
    const used = new Set();
    const take = (i, from) => {
      for (let j = from; j < a.length; j++) if (!used.has(j) && a[j] === t[i]) { used.add(j); mineFor[i] = j; return true; }
      return false;
    };
    let last = 0;
    for (let i = 0; i < t.length; i++) if (take(i, last)) last = mineFor[i] + 1;
    for (let i = 0; i < t.length; i++) if (mineFor[i] < 0) take(i, 0); // bloc déplacé
    const exact = mineFor.map(j => j >= 0);
    for (let i = 0; i < t.length; i++) {
      if (mineFor[i] >= 0) continue;
      // bloc retouché dans l'application : celui, du même type, dont les mots se ressemblent le plus
      let j = -1, best = 0.3;
      for (let k = 0; k < mine.length; k++) {
        if (used.has(k) || mine[k].type !== theirs[i].type) continue;
        const score = likeness(a[k], t[i]);
        if (score > best) { best = score; j = k; }
      }
      if (j < 0) continue;
      used.add(j);
      mineFor[i] = j;
    }
    return { mineFor, exact };
  }

  /* Part de mots communs entre deux balisages (0 à 1). */
  function likeness(x, y) {
    const words = (m) => new Set(m.replace(/<!--[\s\S]*?-->/g, ' ').match(/[\p{L}\p{N}]+/gu) || []);
    const a = words(x), b = words(y);
    let common = 0;
    for (const w of a) if (b.has(w)) common++;
    return common / (Math.max(a.size, b.size) || 1);
  }

  function unionNotes(a, b) {
    const ids = Array.from(new Set([...noteList(a), ...noteList(b)]));
    if (!ids.length) return {};
    return { noteId: ids.length === noteList(a).length ? a : ids };
  }

  function withNotesOf(b, site, combine) {
    const out = { ...b, ...unionNotes(b.noteId, site.noteId) };
    if (typeof b.html === 'string') out.html = remark(b.html, site.html);
    if (b.type === 'cover' || b.type === 'columns') out.blocks = combine(b.blocks, site.blocks).blocks;
    if (b.type === 'columns') out.image = { ...b.image, ...unionNotes(b.image.noteId, site.image.noteId) };
    const key = b.type === 'list' ? 'items' : b.type === 'quote' ? 'paragraphs' : null;
    if (key) {
      const asBlocks = (x) => x[key].map((html, i) => ({ type: 'paragraph', html, ...(x.innerNotes && x.innerNotes[i] !== undefined ? { noteId: x.innerNotes[i] } : {}) }));
      const merged = combine(asBlocks(b), asBlocks(site)).blocks;
      out[key] = merged.map(x => x.html);
      delete out.innerNotes;
      Object.assign(out, innerNotes(merged.map(x => x.noteId)));
    }
    return out;
  }

  /* Remet le repère d'une note sur les mêmes mots, s'ils existent encore une seule fois. */
  function remark(html, siteHtml) {
    const have = new Set(noteMarks(html).map(k => k.id));
    for (const k of noteMarks(siteHtml || '')) {
      if (have.has(k.id)) continue;
      const words = stripNotes(k.inner);
      const at = html.indexOf(words);
      if (!words || at < 0 || html.indexOf(words, at + 1) >= 0 || html.lastIndexOf('<', at) > html.lastIndexOf('>', at)) continue;
      html = html.slice(0, at) + '<mark class="wp-note" data-id="' + k.id + '">' + words + '</mark>' + html.slice(at + words.length);
    }
    return html;
  }

  return { stripNotes, sameText, noteIdsIn, mergeNotes, addNotes, noteList, parseBlocks, toGutenberg, toEditorHtml, fromGutenberg, splitTopLevel, normalizeMarkup, youtubeId, safeHref, escapeText, escapeAttr };
});

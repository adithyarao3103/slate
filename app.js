'use strict';
/* Slate: projects, papers and to-dos.
   Everything is a flat list of small records (section, item, group, entry, log), kept in this browser
   and, once connected, in data.json inside your own private GitHub repo. */

// ---------- storage ----------
const LS = { get: k => { try { return JSON.parse(localStorage.getItem('slate.' + k)); } catch { return null; } },
             set: (k, v) => { try { localStorage.setItem('slate.' + k, JSON.stringify(v)); return true; } catch { return false; } },
             del: k => { try { localStorage.removeItem('slate.' + k); } catch {} } };
const DEFAULTS = {
  projects: { t: 'section', name: 'Projects', kind: 'project', chalk: 'yellow', order: 1, m: 0 },
  papers:   { t: 'section', name: 'Papers to read', kind: 'paper', chalk: 'blue', order: 2, m: 0 } };
let R = LS.get('data') || structuredClone(DEFAULTS);
let base = LS.get('base') || {};
let cfg = LS.get('cfg');
let sync = { state: cfg ? 'wait' : 'local', msg: '', at: LS.get('at') };

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const all = (t, f = () => true) => Object.entries(R).filter(([, r]) => r.t === t && !r.del && f(r)).map(([id, r]) => ({ id, ...r }));
const byOrder = (a, b) => (a.order || 0) - (b.order || 0) || (a.id < b.id ? -1 : 1);
const sections = () => all('section').sort(byOrder);
const items = sec => all('item', r => r.sec === sec);
const groups = item => all('group', r => r.item === item).sort(byOrder);
const entries = g => all('entry', r => r.group === g).sort(byOrder);
const alive = id => R[id] && !R[id].del;

function save() {
  if (!LS.set('data', R)) toast('This browser is not saving data. Private browsing or full storage can cause that.');
  if (cfg) { sync.state = 'wait'; schedule(); }
  drawSync();
}
function touchParent(r) {
  const id = r.t === 'item' ? null : r.item || (r.group && R[r.group]?.item);
  if (id && R[id]) Object.assign(R[id], { touched: Date.now(), m: Date.now() });
}
function set(id, patch, touch = true) {
  if (!R[id]) return;
  Object.assign(R[id], patch, { m: Date.now() });
  if (touch) { if (R[id].t === 'item') R[id].touched = Date.now(); else touchParent(R[id]); }
  save();
}
function add(rec) {
  const id = uid();
  R[id] = { order: Date.now(), ...rec, m: Date.now() };
  touchParent(R[id]); save();
  return id;
}
function remove(id, what, then) {
  set(id, { del: true }); then ? go(then) : render();
  toast(what + ' deleted', 'Undo', () => { set(id, { del: false }); render(); });
}
/* ---------- paper details ----------
   arXiv does not let web pages read from it, so the title, authors and abstract come from INSPIRE,
   or from DataCite, where arXiv registers every paper. Only the arXiv number is sent. */
const ARXIV = /(?:\d{4}\.\d{4,5}|(?:hep-th|hep-ph|hep-lat|hep-ex|gr-qc|astro-ph|cond-mat|quant-ph|nucl-th|nucl-ex|math-ph|math|physics|nlin|cs|q-bio|stat|q-alg|alg-geom|dg-ga|solv-int|chao-dyn)(?:\.[A-Z]{2})?\/\d{7})(?!\d)/;
const arxivNo = s => String(s || '').match(ARXIV)?.[0];
const paperNo = id => /arxiv/i.test(R[id].link || '') ? arxivNo(R[id].link) : null;
const unnamed = t => !String(t || '').replace(/https?:\/\/\S+/g, '').replace(ARXIV, '').replace(/\[[\w.-]+\]/g, '').replace(/arxiv|v\d+|untitled|[\s:.[\]()]/gi, '');   // only a number or a link so far
const tidy = s => { s = String(s || ''); if (/<\/?(p|math|mml:|sub|sup|i|em|b|br|inline|jats)[\s:>/]/i.test(s)) s = new DOMParser().parseFromString(s, 'text/html').body.textContent; return s.replace(/\s+/g, ' ').trim(); };
const byline = l => { l = l.map(n => tidy(n).split(/,\s*/).reverse().join(' ')).filter(Boolean); return l.length > 10 ? l.slice(0, 5).join(', ') + ` and ${l.length - 5} others` : l.join(', '); };
async function paperDetails(no) {
  const get = async url => { const r = await fetch(url, { signal: AbortSignal.timeout(10000) }); if (!r.ok && r.status !== 404) throw Error(r.status); return r.ok ? r.json() : null; };
  const fromArxiv = l => (l || []).find(x => /arxiv/i.test(x.source || '')) || l?.[0];
  const inspire = async () => {
    const m = (await get(`https://inspirehep.net/api/literature?q=arxiv:${no}&fields=titles,abstracts,authors.full_name,arxiv_eprints&size=1`))?.hits?.hits?.[0]?.metadata;
    return m?.arxiv_eprints?.some(e => e.value === no) ? { title: tidy(fromArxiv(m.titles)?.title), authors: byline((m.authors || []).map(p => p.full_name)), abstract: tidy(fromArxiv(m.abstracts)?.value) } : null;
  };
  const datacite = async () => {
    const m = (await get('https://api.datacite.org/dois/10.48550/arXiv.' + no))?.data?.attributes;
    return m ? { title: tidy(m.titles?.[0]?.title), authors: byline((m.creators || []).map(p => p.name)), abstract: tidy((m.descriptions || []).find(d => d.descriptionType === 'Abstract')?.description) } : null;
  };
  let failed = false;
  for (const ask of [inspire, datacite]) try { const d = await ask(); if (d?.title && d.abstract) return d; } catch { failed = true; }
  if (failed) throw Error('unreachable');
  return null;
}
const asking = new Set(), asked = new Set(), failedAsk = new Set();   // each paper is asked for once per visit to its page
addEventListener('hashchange', () => { failedAsk.forEach(k => asked.delete(k)); failedAsk.clear(); });
async function fillPaper(id, quiet) {   // fills in only what is still empty
  const no = alive(id) && paperNo(id); if (!no || asking.has(id)) return;
  asking.add(id); asked.add(id + no); let say = '';
  try {
    const d = await paperDetails(no);
    if (!alive(id) || paperNo(id) !== no) return;
    if (!d) say = `No paper found with the number ${no}. A very new one can take a day or two to appear`;
    else {
      const i = R[id], p = {}; if (unnamed(i.title)) p.title = d.title; if (!i.authors) p.authors = d.authors; if (!i.abstract) p.abstract = d.abstract;
      if (Object.keys(p).length) set(id, p, false); say = 'Paper details filled in';
    }
  } catch { say = navigator.onLine ? 'The paper details could not be reached. Open the paper to try again' : 'You are offline. Open the paper later to fill in its details'; failedAsk.add(id + no); }
  finally { asking.delete(id); softRender(); }
  if (say && !quiet) toast(say);
}
function newItem(sec, title) {
  const kind = R[sec].kind, link = title.match(/https?:\/\/\S+/)?.[0], ax = kind === 'paper' ? arxivNo(title) : title.match(/\b\d{4}\.\d{4,5}(v\d+)?\b/)?.[0];
  if (link) title = title.replace(link, '').trim() || link;
  const id = add({ t: 'item', sec, title, link: link || (ax ? 'https://arxiv.org/abs/' + ax : ''), status: kind === 'paper' ? 'toread' : 'active', touched: Date.now(), made: Date.now() });
  const g = { project: [['To do', 'check'], ['Calculations', 'check'], ['Results', 'note']], paper: [['Notes', 'note']], prep: [['To prepare', 'check'], ['Notes', 'note']] }[kind];
  g.forEach(([name, kind], i) => add({ t: 'group', item: id, name, kind, order: i + 1 }));
  if (kind === 'paper') setTimeout(() => fillPaper(id));
  return id;
}

// ---------- small helpers ----------
function h(tag, props, ...kids) {
  const [t, ...c] = tag.split('.'), e = document.createElement(t);
  if (c.length) e.className = c.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') e[k] = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k === 'class') e.className += ' ' + v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(Infinity).filter(k => k != null && k !== false && k !== ''));
  return e;
}
const $ = s => document.querySelector(s);
const ICON = {
  grip: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" stroke-width="2.600"/>', dots: '<path d="M5.500 12h.01M12 12h.01M18.500 12h.01" stroke-width="2.800"/>',
  gear: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.600"/><circle cx="8" cy="17" r="2.600"/>',
  now: '<path d="M4 11 12 4l8 7v8.500a1 1 0 0 1-1 1h-4.500V15h-5v5.500H5a1 1 0 0 1-1-1z"/>', project: '<path d="m12 4 8 4.200-8 4.200-8-4.200z"/><path d="m4.500 12.400 7.500 3.900 7.500-3.900M4.500 16.400 12 20.300l7.500-3.900"/>',
  paper: '<path d="M12 6.500C10 5 7 4.600 4 5v13.500c3-.4 6 0 8 1.500 2-1.500 5-1.900 8-1.500V5c-3-.4-6 0-8 1.500zM12 6.500V20"/>', prep: '<rect x="4" y="5.500" width="16" height="14.500" rx="3"/><path d="M4 10.500h16M8.500 3.500v4M15.500 3.500v4"/>',
  plus: '<path d="M12 5.500v13M5.500 12h13"/>', search: '<circle cx="11" cy="11" r="6.500"/><path d="m16 16 4 4"/>', menu: '<path d="M5 7h14M5 12h14M5 17h14"/>', back: '<path d="m14 6-6 6 6 6"/>', fwd: '<path d="m10 6 6 6-6 6"/>',
  up: '<path d="m6 14.500 6-6 6 6"/>', down: '<path d="m6 9.500 6 6 6-6"/>', close: '<path d="m7 7 10 10M17 7 7 17"/>', theme: '<circle cx="12" cy="12" r="8"/><path d="M12 4v16a8 8 0 0 0 0-16z" fill="currentColor"/>', tick: '<path d="m5.500 12.500 4.500 4.500 9-10"/>',
  week: '<rect x="4" y="5" width="16" height="14" rx="2.500"/><path d="M9.300 5v14M14.700 5v14"/>',
  star: '<path d="m12 4 2.450 5.100 5.550.750-4.050 3.900 1 5.550L12 16.600 7.050 19.300l1-5.550L4 9.850l5.550-.750z" stroke-linejoin="round"/>',
  art: '<path d="M20 12a8 8 0 1 1-2.400-5.700M20 4v4h-4"/>' };
function icon(name, size = 18) { const s = h('span.ic', { 'aria-hidden': 'true' }); s.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON[name]}</svg>`; return s; }

// ---------- photos as covers ----------
/* A photo is cropped to a square and made small, then kept apart from the rest of the data: in this browser's own
   database, and as photos/<name>.jpg in your private repo. The project only remembers the name. */
const PHOTOS = new Map();   // name -> { url, repo } where repo is the one it has been uploaded to
const PIC = 'data:image/jpeg;base64,', picName = n => /^[a-z0-9]{6,40}$/.test(n || '') ? n : null;
const photoOf = id => PHOTOS.get(picName(R[id]?.photo))?.url;
const picDB = new Promise((ok, no) => { try { const q = indexedDB.open('slate', 1); q.onupgradeneeded = () => q.result.createObjectStore('photos'); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); } catch (e) { no(e); } });
const picStore = (mode, run) => picDB.then(db => new Promise((ok, no) => { const t = db.transaction('photos', mode), q = run(t.objectStore('photos')); t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error); }));
function keepPhoto(name, val) { PHOTOS.set(name, val); return picStore('readwrite', s => s.put(val, name)); }
async function loadPhotos() {
  const [names, vals] = await Promise.all([picStore('readonly', s => s.getAllKeys()), picStore('readonly', s => s.getAll())]);
  names.forEach((n, k) => { if (!PHOTOS.has(n)) PHOTOS.set(n, vals[k]); }); if (names.length) softRender();
}
// two colors for the page, a deep one and a light one, taken from the most colorful parts of the picture
function photoTone(ctx, size) {
  const d = ctx.getImageData(0, 0, size, size).data; let x = 0, y = 0, sat = 0, all = 0;
  for (let i = 0; i < d.length; i += 4 * 97) { const [r, g, b] = [d[i], d[i + 1], d[i + 2]].map(v => v / 255), hi = Math.max(r, g, b), c = hi - Math.min(r, g, b); all++; if (c < .06) continue;
    const t = (hi === r ? (g - b) / c : hi === g ? (b - r) / c + 2 : (r - g) / c + 4) * Math.PI / 3; x += c * Math.cos(t); y += c * Math.sin(t); sat += c; }
  const hue = Math.atan2(y, x), s = Math.min(.62, 1.9 * sat / all);
  const hex = l => { const f = n => { const k = (n + hue * 6 / Math.PI + 24) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); }; return '#' + [f(0), f(8), f(4)].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join(''); };
  return hex(.36) + ',' + hex(.76);
}
function pickPhoto(id) {
  const input = h('input', { type: 'file', accept: 'image/*', onchange: async () => {
    const file = input.files[0]; if (!file) return;
    try {
      const img = await createImageBitmap(file, { imageOrientation: 'from-image' }), side = Math.min(img.width, img.height), size = Math.min(640, side), c = h('canvas', { width: size, height: size }), ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size); ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size); img.close();
      const name = uid(), old = { photo: R[id].photo || null, tone: R[id].tone || null };
      keepPhoto(name, { url: c.toDataURL('image/jpeg', .82), repo: null }).catch(() => toast('This browser could not store the photo, so it may be gone after a reload.'));
      set(id, { photo: name, tone: photoTone(ctx, size) }, false); render();
      toast('Photo added', 'Undo', () => { set(id, old, false); render(); });
    } catch { toast('That picture could not be opened. Try a JPG or PNG.'); }
  } });
  input.click();
}
function coverMenu(btn, id) {
  const has = !!R[id].photo, old = { photo: R[id].photo || null, tone: R[id].tone || null };
  menuPop(btn, [[has ? 'Change photo' : 'Use a photo', () => pickPhoto(id)],
    has ? ['Remove the photo', () => { set(id, { photo: null, tone: null }, false); render(); toast('Back to the pattern', 'Undo', () => { set(id, old, false); render(); }); }] : null,
    ['Choose a pattern or color', () => patternDialog(id)]].filter(Boolean));
}
function patternDialog(id) {   // the pattern of the name, variations on it, and the ten fixed drawings
  const keys = ['cover', 'seed', 'hue', 'ink', 'photo', 'tone'], old = Object.fromEntries(keys.map(k => [k, R[id][k] ?? null])), box = h('div'); let from = 0;
  const name = R[id].title || 'Untitled', use = v => { set(id, { photo: null, tone: null, ...v }, false); draw(); render(); };
  const row = h('div.hues', { role: 'group', 'aria-label': 'Color' });
  const pick = (art, label, on, v) => h('button.pat', { type: 'button', title: label, 'aria-label': label, 'aria-pressed': String(on), onclick: () => { use(v); mark(); } }, pane(art, ownInks(id), 'th mid'));
  const draw = () => { const i = R[id], none = !i.photo;
    box.replaceChildren(h('div.pats', {}, pick(grow(name), 'From the name', none && !i.seed && !Number.isInteger(i.cover), { seed: null, cover: null, hue: hueNo(id) }),
        range(11).map(k => { const seed = name + ' ' + (from + k + 2); return pick(grow(seed), 'Variation ' + (from + k + 1), none && i.seed === seed, { seed, cover: null, hue: hueNo(id) }); })),
      h('div.acts', {}, h('button.btn', { type: 'button', onclick: () => { from += 11; draw(); } }, icon('art', 16), 'More'), from ? h('button.btn', { type: 'button', onclick: () => { from -= 11; draw(); } }, 'Back') : null),
      h('h3', {}, 'Fixed drawings'), h('div.pats', {}, DRAW.map((f, k) => pick(f('A', 'B'), 'Drawing ' + (k + 1), none && !i.seed && Number.isInteger(i.cover) && i.cover % 10 === k, { seed: null, cover: k, hue: hueNo(id) })))); };
  const any = h('input.anycolor', { type: 'color', 'aria-label': 'Any color', title: 'Any color', value: R[id].ink || inks(id)[4], oninput: () => { set(id, { photo: null, tone: null, ink: any.value }, false); draw(); mark(); clearTimeout(any.wait); any.wait = setTimeout(() => render(), 120); } });
  const mark = () => { const i = R[id]; [...row.children].forEach((b, k) => b.setAttribute('aria-pressed', String(!i.photo && (b === any.parentNode ? !!i.ink : !i.ink && hueNo(id) === k)))); };
  row.append(...INKS.map((c, k) => h('button', { type: 'button', 'aria-label': 'Color ' + (k + 1), style: `background:linear-gradient(135deg,${c[4]},${c[3]})`, onclick: () => { use({ hue: k, ink: null }); mark(); } })), h('label.any', { title: 'Any color' }, any)); mark();
  draw();
  dialog(h('h2', {}, 'Choose a pattern'), h('p.sub', {}, 'The first one is grown from the name “', rich(name, true), '”. The others are variations on it.'), box, h('h3', {}, 'Color'), row,
    h('div.acts', {}, h('button.btn.main', { type: 'button', onclick: closeDlg }, 'Done'), h('button.btn', { type: 'button', onclick: () => { set(id, old, false); closeDlg(); render(); } }, 'Cancel')));
  $('#dlg').scrollTop = 0;
}
const usedPhotos = () => [...new Set(all('item', i => alive(i.sec) && picName(i.photo)).map(i => i.photo))];
const picURL = n => `/repos/${cfg.repo}/contents/photos/${n}.jpg`, picTries = {};
async function sendPhotos() {   // before the data, so that other devices find the photo when they hear about it
  for (const n of usedPhotos()) {
    const p = PHOTOS.get(n); if (!p || p.repo === cfg.repo) continue;
    const res = await gh(picURL(n), { method: 'PUT', body: JSON.stringify({ message: 'Add a photo from Slate', content: p.url.slice(PIC.length) }) });
    if (res.ok || res.status === 422) await keepPhoto(n, { ...p, repo: cfg.repo }).catch(() => {});   // 422: it is already there
  }
}
async function fetchPhotos() {
  let got = false;
  for (const n of usedPhotos()) {
    if (PHOTOS.has(n) || (picTries[n] = (picTries[n] || 0) + 1) > 5) continue;
    const res = await gh(picURL(n)); if (!res.ok) continue;
    const c = ((await res.json()).content || '').replace(/\s/g, ''); if (!/^[A-Za-z0-9+/=]+$/.test(c)) continue;
    await keepPhoto(n, { url: PIC + c, repo: cfg.repo }).catch(() => {}); got = true;
  }
  if (got) softRender();
}

// ---------- cover art ----------
// Ten drawings and ten colour sets: [background, main, second, glow used for the app background, accent]
const INKS = [['#e4512b', '#ffe9d2', '#1d2350', '#b23a1a', '#ff9670'], ['#143f9e', '#9ad6ff', '#ffffff', '#1c56c8', '#8ccbff'], ['#0f5e4c', '#f5d565', '#e9faf2', '#12806a', '#7fe0c0'], ['#5b2aa3', '#ffa3cf', '#ffffff', '#6f35c4', '#d3a8ff'], ['#d41f5a', '#ffd5e0', '#2c0819', '#b01a4c', '#ff8fb2'],
  ['#f1b52f', '#1d1c28', '#d53f1f', '#a87812', '#ffd06a'], ['#e8e2d6', '#d02f2f', '#1b1b1f', '#7d3a36', '#f0b9b0'], ['#0f2236', '#4fcdc3', '#f3f3f3', '#17606a', '#7fe3da'], ['#c8b7ff', '#2b1b60', '#ff5d3b', '#5c46b8', '#cdbdff'], ['#1a191d', '#ff8d40', '#f7f0e1', '#8a4418', '#ffb078']];
const f1 = n => n.toFixed(1), ring = (n, r, cx = 50, cy = 50, rot = -90) => Array.from({ length: n }, (_, k) => { const t = (rot + 360 * k / n) * Math.PI / 180; return [cx + r * Math.cos(t), cy + r * Math.sin(t)]; });
const pts = l => l.map(p => p.map(f1).join(',')).join(' '), seg = (p, q, c, w) => `<path d="M${pts([p])}L${pts([q])}" stroke="${c}" stroke-width="${w}"/>`, dotAt = (p, r, c) => `<circle cx="${f1(p[0])}" cy="${f1(p[1])}" r="${r}" fill="${c}"/>`;
const range = n => Array.from({ length: n }, (_, k) => k);
/* Every drawing below also takes T, a moment in its movement. At T = 0 it is the still picture, and after a full turn
   (T = 2 pi) it is back there, so pointing at a cover can set it going in the way that suits it. */
const swell = T => (1 - Math.cos(T)) / 2, drift = (T, lag) => Math.sin(T + lag) - Math.sin(lag), flow = (T, times) => T / (2 * Math.PI) * times % 1;
const fade = (k, n, f) => f ? ` stroke-opacity="${(k === n - 1 ? 1 - f : 1).toFixed(2)}"` : '';
const DRAW = [
  // two graphs glued along one line
  (a, b, T = 0) => { const L = 58 - 42 * (1 - .8 * swell(T)), M = 58 + 34 * (1 - .8 * swell(T)); return `<path d="M58 22 ${+L.toFixed(1)} 34v36L58 80z" fill="${a}"/><path d="M58 22 ${+M.toFixed(1)} 51 58 80z" fill="${b}"/>` + seg([58, 12], [58, 90], a, 2.5) + [[L, 34], [L, 70], [M, 51]].map(p => dotAt(p, 4.5, b)).join('') + [[58, 22], [58, 80]].map(p => dotAt(p, 4.5, a)).join(''); },
  // pentagon loop with outer legs
  (a, b, T = 0) => range(7).map(k => `<polygon points="${pts(ring(5, 30 - k * 4, 50, 52, -90 + k * (9 + 8 * Math.sin(T))))}" stroke="${k ? a : b}" stroke-width="${k ? 1.3 : 3}"/>`).join('') + ring(5, 30, 50, 52).map((p, k) => seg(p, ring(5, 47, 50, 52)[k], b, 3) + dotAt(p, 3.6, a)).join(''),
  // a tower of spins
  (a, b, T = 0) => range(8).map(k => `<path d="M${6 + k * 5.500} 86a${44 - k * 5.500} ${(44 - k * 5.500) * (1 + .3 * drift(T, k * .8))} 0 0 1 ${88 - k * 11} 0" stroke="${k % 2 ? b : a}" stroke-width="3.600"/>`).join('') + dotAt([50, 24], 7, b),
  // lines sweeping out a curve
  (a, b, T = 0) => range(21).map(j => { const k = Math.min(20, j + flow(T, 5)); return seg([6 + k * 4.400, 94], [94, 94 - k * 4.400], a, .9); }).join('') + range(21).map(j => { const k = Math.min(20, j + flow(T, 5)); return seg([94 - k * 4.400, 6], [6, 6 + k * 4.400], b, .9); }).join(''),
  // a one-handed spiral
  (a, b, T = 0) => range(150).map(k => { const r = 3.500 * Math.sqrt(k), t = k * (2.39996 + .02 * Math.sin(T)); return dotAt([50 + r * Math.cos(t), 50 + r * Math.sin(t)], f1(.6 + r / 21), k % 3 ? a : b); }).join(''),
  // a curve that closes only after going round twice
  (a, b, T = 0) => [0, .25].map((s, j) => `<polyline points="${pts(range(241).map(k => { const t = k * Math.PI / 120; return [50 + 40 * Math.sin(3 * t + s + T), 50 + 40 * Math.sin(4 * t)]; }))}" stroke="${j ? b : a}" stroke-width="${j ? 1.4 : 3.200}"/>`).join(''),
  // planes through a common line
  (a, b, T = 0) => range(6).map(k => `<path d="M${18 + k * 3} ${14 + k * 9}l54 ${(8 - k * 3) * Math.cos(T)}v28l-54 ${(-8 + k * 3) * Math.cos(T)}z" fill="${k % 2 ? a : b}" opacity="${.35 + k * .1}"/>`).join(''),
  // geodesics in a hyperbolic disk
  (a, b, T = 0) => { const out = []; for (let j = 0; j < 3; j++) for (let k = 0; k < 6 * (j + 1); k++) { const n = 6 * (j + 1), th = 2 * Math.PI * k / n + j * .26 + (j % 2 ? -2 : 2) * T / n, w = 1.25 * Math.PI / n / 1.25, P = [th - w, th + w].map(t => [50 + 42 * Math.cos(t), 50 + 42 * Math.sin(t)]), r = 42 * Math.tan(w); out.push(`<path d="M${pts([P[0]])}A${f1(r)} ${f1(r)} 0 0 0 ${pts([P[1]])}" stroke="${j === 1 ? b : a}" stroke-width="${2.200 - j * .6}"/>`); } return `<circle cx="50" cy="50" r="42" stroke="${b}" stroke-width="2.500"/>` + out.join(''); },
  // waves from four points
  (a, b, T = 0) => [[28, 28], [72, 28], [28, 72], [72, 72]].map((p, j) => range(6).map(k => `<circle cx="${p[0]}" cy="${p[1]}" r="${4 + (k + flow(T, 4)) * 5.4}"${fade(k, 6, flow(T, 4))} stroke="${j % 3 ? a : b}" stroke-width="1.200"/>`).join('') + dotAt(p, 3.400, j % 3 ? a : b)).join(''),
  // a branching network
  (a, b, T = 0) => { let o = ''; const lean = l => l * 2.2 * drift(T, -l * .8); for (let l = 0; l < 5; l++) { const n = 2 ** l, y = 14 + l * 18; for (let k = 0; k < n; k++) { const x = 100 * (k + .5) / n + lean(l); if (l < 4) for (const s of [0, 1]) o += seg([x, y], [100 * (2 * k + s + .5) / (2 * n) + lean(l + 1), y + 18], a, 1.700); o += dotAt([x, y], f1(6 - l), l % 2 ? a : b); } } return o; }];
/* Patterns grown from a name. The letters of the name seed a small random number generator, which picks one of the
   kinds of drawing below and every number in it, so a name always gives the same picture and two names hardly ever do. */
function dice(text) {
  let s = 1779033703 ^ text.length; for (const ch of text) { s = Math.imul(s ^ ch.codePointAt(0), 3432918353); s = s << 13 | s >>> 19; }
  s = Math.imul(s ^ s >>> 16, 2246822507); s = Math.imul(s ^ s >>> 13, 3266489909); s ^= s >>> 16;
  const next = () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  return { next, real: (lo, hi) => lo + (hi - lo) * next(), int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: l => l[Math.floor(next() * l.length)] };
}
const TAU = 2 * Math.PI, polar = (r, t, cx = 50, cy = 50) => [cx + r * Math.cos(t), cy + r * Math.sin(t)];
const curve = (l, c, w, closed) => `<path d="M${l.map(p => p.map(f1).join(' ')).join('L')}${closed ? 'z' : ''}" stroke="${c}" stroke-width="${w}"/>`;
const around = (n, f) => range(n).map(k => f(TAU * k / n, k));
const common = (p, q) => q ? common(q, p % q) : p;
const GROW = [
  // a rose, walked in long strides
  (d, a, b, T = 0) => { const n = d.int(2, 7), step = d.pick([19, 29, 31, 37, 43, 47, 53, 59, 67, 71, 79, 89, 97]), at = deg => polar(43 * Math.sin(n * deg * TAU / 360), deg * TAU / 360); return curve(range(181).map(k => at(k * (step + .9 * swell(T)))), a, .8) + curve(range(361).map(at), b, 2.4); },
  // a curve that swings at two rates
  (d, a, b, T = 0) => { let p, q; do { p = d.int(2, 7); q = d.int(3, 8); } while (p === q || common(p, q) > 1); const s = d.real(.2, 1.3), n = d.int(2, 4), gap = d.real(.05, .12); return range(n).map(j => curve(around(260, t => [50 + 42 * Math.sin(p * t + s + j * gap + T), 50 + 42 * Math.sin(q * t)]), j ? b : a, j ? 1.2 : 3, true)).join(''); },
  // chords from each point to its multiple
  (d, a, b, T = 0) => { const n = d.int(54, 84), m = d.pick([2, 3, 4, 5, 6, 7, 8, 11, 13]), turn = d.real(0, TAU), at = k => polar(43, turn + TAU * k / n); return range(n).map(k => seg(at(k), at(k * (m + swell(T))), k % 3 ? a : b, .9)).join('') + `<circle cx="50" cy="50" r="43" stroke="${b}" stroke-width="2.2"/>`; },
  // a wheel rolling inside a ring
  (d, a, b, T = 0) => { const R = d.int(7, 17); let r; do r = d.int(2, R - 2); while (common(R, r) > 1); const h = d.real(.55, 1.5) * (1 + .55 * Math.sin(T)), size = 43 / (R - r + h * r), f = s => curve(range(r * 60 + 1).map(k => { const t = TAU * k / 60, u = (R - r) / r * t; return [50 + s * size * ((R - r) * Math.cos(t) + h * r * Math.cos(u)), 50 + s * size * ((R - r) * Math.sin(t) - h * r * Math.sin(u))]; }), s === 1 ? a : b, s === 1 ? 1.6 : 1); return f(1) + f(d.real(.45, .7)); },
  // polygons, each turned a little inside the last
  (d, a, b, T = 0) => { const n = d.int(3, 8), m = d.int(9, 16), twist = d.real(4, 17) * d.pick([-1, 1]), shrink = d.real(.82, .91), turn = d.real(-90, 90), every = d.int(2, 4); return range(m).map(k => curve(ring(n, 45 * shrink ** k, 50, 50, turn + k * (twist + 9 * Math.sin(T))), k % every ? a : b, k % every ? 1.2 : 2.6, true)).join(''); },
  // seeds in a flower head
  (d, a, b, T = 0) => { const turn = d.pick([2.39996, 2.39996, 1.7374, 1.3607, 2.6379, 2.2, 1.9]) + d.real(-.004, .004) + .025 * Math.sin(T), n = d.int(110, 170), grow = d.pick([-1, 0, 1]), c = d.int(2, 8), size = 43 / Math.sqrt(n); return range(n).map(k => { const r = size * Math.sqrt(k + .5); return dotAt(polar(r, k * turn), f1(grow > 0 ? .7 + r / 17 : grow < 0 ? 3.3 - r / 18 : 2), k % c ? a : b); }).join(''); },
  // waves meeting
  (d, a, b, T = 0) => { const n = d.int(2, 4), turn = d.real(0, TAU), far = d.real(14, 24), gap = d.real(4.2, 6.4); return range(n).map(j => { const p = polar(far, turn + TAU * j / n + d.real(-.35, .35)), m = Math.floor((45 - far) / gap) + 1; return range(m).map(k => `<circle cx="${f1(p[0])}" cy="${f1(p[1])}" r="${f1(gap * (k + 1 + flow(T, 3)))}"${fade(k, m, flow(T, 3))} stroke="${j % 2 ? b : a}" stroke-width="1.3"/>`).join('') + dotAt(p, 3, j % 2 ? b : a); }).join(''); },
  // a nerve cell
  (d, a, b, T = 0) => { let o = ''; const grow = (p, t, len, w, depth) => { let q = p; const bend = d.real(-.22, .22) + .07 * drift(T, depth * .9 + len), l = [p], lit = Math.max(0, 1 - Math.abs(flow(T, 3) * 8 - 1.5 - depth)); for (let s = 0; s < 4; s++) { t += bend; q = [q[0] + len / 4 * Math.cos(t), q[1] + len / 4 * Math.sin(t)]; l.push(q); } o += curve(l, depth % 2 ? a : b, f1(w * (1 + 1.3 * lit) + 1.6 * lit)); if (depth < 4) for (const s of [-1, 1]) if (depth < 2 || d.next() < .85) grow(q, t + s * d.real(.25, .62), len * d.real(.6, .84), w * .72, depth + 1); else o += dotAt(q, 1.6, b); }; const n = d.int(4, 6), turn = d.real(0, TAU); range(n).forEach(k => grow([50, 50], turn + TAU * k / n + d.real(-.25, .25), d.real(12, 15), 4, 0)); return o + dotAt([50, 50], (d.real(5, 8) * (1 + .35 * Math.max(0, Math.sin(3 * T)) ** 3)).toFixed(1), a); },
  // a doughnut of wire
  (d, a, b, T = 0) => { const tilt = d.real(.45, 1.25) + .3 * Math.sin(T), spin = d.real(0, Math.PI), hole = d.real(.32, .55), n = d.int(18, 30), m = d.int(6, 10), wind = d.pick([0, 0, 1, 2]), R = 43 / (1 + hole), at = (u, v) => { const x = R * (1 + hole * Math.cos(v)) * Math.cos(u), y = R * (1 + hole * Math.cos(v)) * Math.sin(u), z = R * hole * Math.sin(v), Y = y * Math.cos(tilt) - z * Math.sin(tilt); return [50 + x * Math.cos(spin) - Y * Math.sin(spin), 50 + x * Math.sin(spin) + Y * Math.cos(spin)]; }; return range(n).map(k => curve(around(28, v => at((TAU * k + T) / n + (wind ? wind * v / n * 3 : 0), v)), a, .9, !wind)).join('') + range(m).map(k => curve(around(60, u => at(u, (TAU * k + 3 * T) / m)), b, 1.1, true)).join(''); },
  // field lines between charges
  (d, a, b, T = 0) => { const n = d.int(2, 4), turn = d.real(0, TAU), q = range(n).map(j => ({ p: polar(d.real(15, 25) * (1 + .3 * drift(T, j * 2)), turn + TAU * j / n + d.real(-.3, .3) + .55 * Math.sin(T) * (j % 2 ? -1 : 1)), e: j % 2 ? -1 : 1 })), per = d.int(12, 18); let o = ''; for (const s of q) for (let k = 0; k < per; k++) { let p = polar(2.5, TAU * (k + .5) / per, ...s.p); const l = [p]; for (let i = 0; i < 90; i++) { let x = 0, y = 0, hit = false; for (const c of q) { const X = p[0] - c.p[0], Y = p[1] - c.p[1], r2 = X * X + Y * Y; if (i > 2 && c !== s && r2 < 6) hit = true; x += c.e * X / r2 ** 1.5; y += c.e * Y / r2 ** 1.5; } const m = Math.hypot(x, y) || 1; p = [p[0] + s.e * 1.5 * x / m, p[1] + s.e * 1.5 * y / m]; if (hit || Math.hypot(p[0] - 50, p[1] - 50) > 45) break; l.push(p); } if (s.e > 0 || n === 3 || Math.hypot(l[l.length - 1][0] - 50, l[l.length - 1][1] - 50) > 42) o += curve(l, s.e > 0 ? a : b, 1.1); } return o + q.map(c => dotAt(c.p, 4.5, c.e > 0 ? a : b)).join(''); },
  // tiles of quarter circles
  (d, a, b, T = 0) => { const n = d.int(4, 7), s = 84 / n, w = f1(18 / n), lean = d.real(.3, .7), twin = d.next() < .5; let o = ''; for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) { const X = 8 + x * s, Y = 8 + y * s, flip = d.next() < lean, arc = (r, one) => { const c = one === ((x + y) % 2 === 0) ? a : b, p = one ? (flip ? [[X + r, Y], [X, Y + r], 1] : [[X + s - r, Y], [X + s, Y + r], 0]) : (flip ? [[X + s, Y + s - r], [X + s - r, Y + s], 0] : [[X, Y + s - r], [X + r, Y + s], 1]); if (!one && flip) return `<path d="M${pts([p[0]])}A${f1(r)} ${f1(r)} 0 0 0 ${pts([p[1]])}" stroke="${c}" stroke-width="${w}"/>`; return `<path d="M${pts([p[0]])}A${f1(r)} ${f1(r)} 0 0 ${p[2]} ${pts([p[1]])}" stroke="${c}" stroke-width="${w}"/>`; }; const go = Math.min(1, Math.max(0, T / TAU * 2 - (x + y) / (2 * n))); if (T) o += `<g transform="rotate(${f1(360 * go * go * (3 - 2 * go))} ${f1(X + s / 2)} ${f1(Y + s / 2)})">`; for (const r of twin ? [s / 3, 2 * s / 3] : [s / 2]) o += arc(r, true) + arc(r, false); if (T) o += '</g>'; } return o; },
  // two gratings laid over each other
  (d, a, b, T = 0) => { const n = d.int(15, 22), turn = d.real(0, Math.PI), off = d.real(.09, .5), bow = d.real(0, 16) * d.pick([-1, 1]), lines = (t, c, bend) => range(n).map(k => { const y = -42 + 84 * (k + .5) / n, x = Math.sqrt(Math.max(0, 44 * 44 - y * y)), put = (u, v) => [50 + u * Math.cos(t) - v * Math.sin(t), 50 + u * Math.sin(t) + v * Math.cos(t)]; return curve(range(13).map(i => { const u = -x + x * i / 6; return put(u, y + bend * (1 - (u / 44) ** 2) * (1 - (y / 44) ** 2)); }), c, 1.2); }).join(''); return lines(turn, a, 0) + lines(turn + off + .4 * Math.sin(T), b, bow); },
  // a map of hills
  (d, a, b, T = 0) => { const w = range(4).map(k => [k + d.int(1, 3), d.real(.04, .2) / (k * .5 + 1), d.real(0, TAU), d.real(-1.4, 1.4)]), n = d.int(9, 14), every = d.int(3, 5), top = 1 + w.reduce((s, x) => s + x[1], 0); return range(n).map(k => { const f = (k + 1) / n; return curve(around(90, t => polar(44 / top * f * (1 + w.reduce((s, [m, h, p, q]) => s + h * Math.cos(m * t + p + q * (1 - f) * 2 + (m % 2 ? T : -T)), 0)), t)), k % every ? a : b, k % every ? 1.1 : 2.4, true); }).join(''); },
  // points on a circle joined by arcs that meet it squarely
  (d, a, b, T = 0) => { const n = d.int(9, 18), turn = d.real(0, TAU), far = d.int(2, Math.floor(n / 2) - 1), also = d.int(1, 3); let o = `<circle cx="50" cy="50" r="43" stroke="${a}" stroke-width="2.4"/>`; const at = k => TAU * k / n + (T ? 1.6 / n * drift(T, (k % n) * 2.4) : 0), arc = (i, j, c, w) => { const g = T ? (at(j) - at(i)) / 2 : Math.PI * Math.abs(j - i) / n; const P = polar(43, turn + at(i)), Q = polar(43, turn + at(j)); if (Math.abs(g - Math.PI / 2) < .02 || (!T && g >= Math.PI / 2 - .01)) return seg(P, Q, c, w); const r = 43 * Math.abs(Math.tan(g)); return `<path d="M${pts([P])}A${f1(r)} ${f1(r)} 0 0 ${g > Math.PI / 2 ? 1 : 0} ${pts([Q])}" stroke="${c}" stroke-width="${w}"/>`; }; for (let i = 0; i < n; i++) { o += arc(i, i + far, a, 1.3); if (also !== far) o += arc(i, i + also, b, 1.3); } return o + range(n).map(k => dotAt(polar(43, turn + at(k)), 2.4, b)).join(''); },
  // a triangle cut into triangles, with some left out
  (d, a, b, T = 0) => { const up = d.pick([-90, 90, 30, -30]), keep = d.real(.66, 1), u = .5 + .17 * Math.sin(T), mid = (p, q) => T ? [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u] : [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], cut = (t, k) => { if (!k) return curve(t, d.next() < .3 ? b : a, 1.3, true); const [p, q, r] = t, x = mid(p, q), y = mid(q, r), z = mid(r, p); return [[p, x, z], [x, q, y], [z, y, r]].map(u => k < 3 && d.next() > keep ? curve(u, b, 2, true) : cut(u, k - 1)).join(''); }; return cut(ring(3, 47, 50, up === 90 ? 40 : up === -90 ? 60 : 50, up), 4); },
  // circles drawn round a globe
  (d, a, b, T = 0) => { const n = d.int(9, 16), t0 = d.real(0, Math.PI), flat = d.real(.12, .5) * (1 + .8 * Math.sin(T)), mode = d.pick([0, 1]); return range(n).map(k => { const t = mode ? t0 + Math.PI * k / n : t0, y = mode ? 0 : -1 + 2 * (k + .5) / n, w = mode ? 1 : Math.sqrt(1 - y * y), f = mode ? Math.abs(Math.cos(Math.PI * k / n + T)) * .9 + .05 : flat; return curve(around(60, u => { const X = 43 * w * Math.cos(u), Y = 43 * (w * f * Math.sin(u) + y * Math.sqrt(1 - flat * flat)); return [50 + X * Math.cos(t) - Y * Math.sin(t), 50 + X * Math.sin(t) + Y * Math.cos(t)]; }), k % 3 ? a : b, 1.2, true); }).join('') + `<circle cx="50" cy="50" r="43" stroke="${b}" stroke-width="2.4"/>`; },
  // threads stretched between two loops
  (d, a, b, T = 0) => { const n = d.int(60, 96), p = d.int(1, 4), q = d.int(2, 6), s = d.real(0, TAU), in_ = d.real(8, 24), wob = d.real(0, 9), lag = d.pick([0, 1, 2, -1, -2]); return around(n, (t, k) => seg(polar(43 - wob + wob * Math.cos(q * t), t), polar(in_ + wob * .5 * Math.sin(p * t), t * (1 + lag) + s + T), k % 4 ? a : b, .9)).join('') + curve(around(120, t => polar(43 - wob + wob * Math.cos(q * t), t)), b, 2, true); },
  // a net with a weight on it
  (d, a, b, T = 0) => { const n = d.int(9, 13), c = polar(d.real(0, 18), d.real(0, TAU)).map((v, k) => v + (k ? 13 * Math.sin(2 * T) : 17 * Math.sin(T))), pull = d.real(7, 14) * d.pick([-1, 1, 1]), wide = d.real(12, 20), t = d.pick([0, 0, Math.PI / 4]), R = t ? 33 : 42, at = (x, y) => { let X = 50 + x * Math.cos(t) - y * Math.sin(t), Y = 50 + x * Math.sin(t) + y * Math.cos(t); const u = c[0] - X, v = c[1] - Y, r = Math.hypot(u, v) || 1, m = Math.min(pull, r * .85) * Math.exp(-r * r / (2 * wide * wide)) * (r / wide) * 1.6; return [X + u / r * m, Y + v / r * m]; }; return range(n).map(k => { const y = -R + 2 * R * k / (n - 1); return curve(range(41).map(i => at(-R + R * i / 20, y)), a, 1.2) + curve(range(41).map(i => at(y, -R + R * i / 20)), b, 1.2); }).join(''); }];
const grown = new Map(), nameOf = new Map();   // nameOf: from a picture back to the name it grew from, to set it moving
const growAt = (key, T) => { const d = dice(key); return GROW[Math.floor(d.next() * GROW.length)](d, 'A', 'B', T); };
function grow(name) {
  const key = String(name).trim().toLowerCase().replace(/\s+/g, ' '); if (grown.has(key)) return grown.get(key);
  const art = growAt(key, 0); if (grown.size > 400) { grown.clear(); nameOf.clear(); } grown.set(key, art); nameOf.set(art, key); return art;
}
function coverNo(id) {
  const i = R[id]; if (Number.isInteger(i.cover)) return i.cover;
  const l = Object.entries(R).filter(([, r]) => r.t === 'item' && r.sec === i.sec).sort((a, b) => (a[1].order || 0) - (b[1].order || 0) || (a[0] < b[0] ? -1 : 1));
  return l.findIndex(([k]) => k === id) + { project: 0, paper: 23, prep: 46 }[R[i.sec]?.kind || 'project'];
}
const inks = id => { const t = photoOf(id) && /^#[0-9a-f]{6},#[0-9a-f]{6}$/.test(R[id].tone || '') ? R[id].tone.split(',') : null; if (t) return [t[0], '#fff', '#fff', ...t]; return ownInks(id); };
const ownInks = id => /^#[0-9a-f]{6}$/i.test(R[id].ink || '') ? tint(R[id].ink) : INKS[hueNo(id)];
function tint(hex) {   // any color, as the pair the covers need: a deep one to fill with and a light one to draw with
  const [r, g, b] = [1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16) / 255), hi = Math.max(r, g, b), lo = Math.min(r, g, b), L = (hi + lo) / 2, c = hi - lo;
  const s = c ? c / (1 - Math.abs(2 * L - 1)) : 0, H = !c ? 0 : hi === r ? ((g - b) / c + 6) % 6 : hi === g ? (b - r) / c + 2 : (r - g) / c + 4;
  const at = (sat, l) => '#' + [0, 8, 4].map(n => { const k = (n + H * 2) % 12; return Math.round(255 * (l - sat * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); }).join('');
  const deep = at(Math.min(s, .82), Math.min(.44, Math.max(.27, L))), light = at(s, Math.min(.82, Math.max(.72, L)));
  return [hex, '#fff', '#fff', deep, light];
}
function hueNo(id) { if (INKS[R[id].hue]) return R[id].hue; const n = coverNo(id); return (n + 3 * Math.floor(n / 10)) % 10; }
// what to draw: a pattern you picked (seed), one of the ten fixed drawings (cover), or the pattern of its own name
const artOf = i => i.seed ? grow(i.seed) : Number.isInteger(i.cover) ? DRAW[i.cover % 10]('A', 'B') : grow(i.title || 'Untitled');
// Covers are clear panes like the rest of the page: fine lines, and the project's colour only as a faint glow behind them
let glassNo = 0;
// pointing at a cover sets it moving. When the pointer leaves, it runs on to its still picture and stops there
const moving = new Map(); let pointed = null;
function stir(now) {
  for (const [c, m] of moving) {
    const dt = Math.min(.05, Math.max(0, (now - m.last) / 1000)); m.last = now;
    if (!c.isConnected) { moving.delete(c); continue; }
    if (m.on) { m.speed += (.95 - m.speed) * Math.min(1, dt * 3); m.T += dt * m.speed; if (m.T >= TAU) { m.T -= TAU; if (m.once) m.on = false; } }
    if (!m.on) { const end = m.T > Math.PI ? TAU : 0; m.T += (end - m.T) * (1 - Math.exp(-dt * 5)); if (Math.abs(end - m.T) < .006) { c.moveTo(0); moving.delete(c); continue; } }
    c.moveTo(m.T);
  }
  if (moving.size) requestAnimationFrame(stir);
}
function point(c, once) {
  if (c === pointed && !once) return; const was = moving.get(pointed); if (was) was.on = false; pointed = c;
  if (!c?.moveTo || still()) return; const m = moving.get(c);
  if (m) { m.on = true; m.once = once; return; }
  if (!moving.size) requestAnimationFrame(stir);
  moving.set(c, { T: 0, speed: 0, on: true, once, last: performance.now() });
}
const coverUnder = t => t.closest?.('.tile,.job,.row,.album .pict,.pat')?.querySelector('.cover') || null;
document.addEventListener('pointerover', e => { if (e.pointerType === 'mouse' && !dragging) point(coverUnder(e.target)); });
document.documentElement.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') point(null); });
document.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') { const c = coverUnder(e.target); if (c) point(c, true); } });   // by touch: one full turn
function cover(id, cls = '') {
  const pic = photoOf(id);
  if (pic) return h('span.cover.photo', { class: cls, style: `--light:${inks(id)[4]};--deep:${inks(id)[3]}`, 'aria-hidden': 'true' }, h('img', { src: pic, alt: '', draggable: 'false' }));
  return pane(artOf(R[id]), inks(id), cls);
}
function pane(drawing, [, , , deep, light], cls = '') {
  const k = 'g' + ++glassNo, thumb = cls.includes('th'), s = h('span.cover', { class: cls, style: `--light:${light};--deep:${deep}`, 'aria-hidden': 'true' });
  const line = thumb ? 1.15 : .42, dot = thumb ? 1 : .68;   // small covers need heavier lines to stay readable
  const fit = drawn => drawn
    .replace(/stroke-width="([\d.]+)"/g, (_, w) => `stroke-width="${Math.max(thumb ? 1.15 : .55, w * line).toFixed(2)}"`)
    .replace(/(<circle[^>]*? r=")([\d.]+)("[^>]*? fill=)/g, (_, x, r, y) => x + (r * dot).toFixed(2) + y)
    .replace(/fill="([AB])"\/?>/g, (m, c, at, all) => all.lastIndexOf('<path', at) > all.lastIndexOf('<circle', at) ? `style="fill:var(--c${c});fill-opacity:.16;stroke:var(--c${c})" stroke-width="${thumb ? 2 : .8}"/>` : `style="fill:var(--c${c})"/>`)
    .replace(/fill="([AB])" opacity/g, `style="fill:var(--c$1);fill-opacity:.2;stroke:var(--c$1)" stroke-width="${thumb ? 2 : .8}" opacity`)
    .replace(/stroke="([AB])"/g, 'style="stroke:var(--c$1)"');
  s.innerHTML = `<svg viewBox="0 0 100 100" fill="none" stroke-linecap="round" stroke-linejoin="round"><defs><radialGradient id="${k}" gradientUnits="userSpaceOnUse" cx="50" cy="112" r="112"><stop offset="0" stop-color="${light}" stop-opacity=".5"/><stop offset=".45" stop-color="${light}" stop-opacity=".17"/><stop offset="1" stop-color="${light}" stop-opacity="0"/></radialGradient></defs><rect class="tint" width="100" height="100" fill="url(#${k})"/><g transform="translate(50 50) scale(${thumb ? .86 : .78}) translate(-50 -50)"><g class="art">${fit(drawing)}</g></g></svg>`;
  const key = nameOf.get(drawing), fixed = key == null ? DRAW.findIndex(f => f('A', 'B') === drawing) : -1, g = s.querySelector('.art');
  if (key != null || fixed >= 0) s.moveTo = T => { if (!s.classList.contains('drawing')) g.innerHTML = fit(key != null ? growAt(key, T) : DRAW[fixed]('A', 'B', T)); };
  return s;
}
const emblem = id => cover(id, 'th');
const go = hash => { if (location.hash === hash) render(); else location.hash = hash; };
const DAY = 864e5;
const midnight = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
function daysTo(due) { const [y, m, d] = due.split('-').map(Number); return Math.round((new Date(y, m - 1, d) - midnight(new Date())) / DAY); }
function dueText(due) {
  const n = daysTo(due), [y, m, d] = due.split('-').map(Number);
  if (n === 0) return 'Today'; if (n === 1) return 'Tomorrow'; if (n === -1) return 'Yesterday';
  if (n > 1 && n < 7) return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long' });
  return dateText(new Date(y, m - 1, d));
}
const dateText = d => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: new Date(d).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
function ago(ts) {
  const n = Math.round((midnight(new Date()) - midnight(new Date(ts))) / DAY);
  return n <= 0 ? 'today' : n === 1 ? 'yesterday' : n < 14 ? n + ' days ago' : n < 60 ? Math.round(n / 7) + ' weeks ago' : Math.round(n / 30) + ' months ago';
}
const safeLink = u => /^https?:\/\//i.test(u || '') ? u : null;

// Text with $maths$, $$display maths$$ and links
// text with $maths$, web addresses, [names](https://for-links) and arXiv:numbers. flat: no links, for text that is itself inside a link or a button
const MARKS = /(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s)]*[^\s).,;:!?'"]|\barxiv:\s?(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?)/i;
const shortUrl = u => { u = u.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''); return u.length > 44 ? u.slice(0, 42) + '…' : u; };
function rich(text, flat) {
  return String(text).split(MARKS).map(p => {
    if (/^\$[\s\S]+\$$/.test(p) && window.katex) {
      const big = p.startsWith('$$'), s = h('span');
      try { katex.render(p.slice(big ? 2 : 1, big ? -2 : -1), s, { displayMode: big, throwOnError: false, trust: false }); return s; } catch { return p; }
    }
    const named = p.match(/^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/i), ax = p.match(/^arxiv:\s?(\S+)$/i);
    const url = named ? named[2] : ax ? 'https://arxiv.org/abs/' + ax[1] : /^https?:\/\/\S+$/i.test(p) ? p : null;
    if (!url) return p;
    const name = named ? named[1] : ax ? p : shortUrl(p);
    return flat ? name : h('a.out', { href: url, title: url, target: '_blank', rel: 'noopener noreferrer' }, name);
  });
}
const plain = text => String(text).replace(/\[([^\]\n]+)\]\(https?:\/\/[^\s)]+\)/gi, '$1');

// Text that turns into an input when clicked. Saves as you type.
function editable(id, field, o = {}) {
  const box = h('div.ed');
  const show = () => {
    const v = R[id]?.[field] || '';
    box.replaceChildren(h('div.ed-v', { class: v ? '' : 'empty', tabindex: 0, role: 'button', 'aria-label': `Edit ${o.label}${v ? ': ' + v : ''}`,
      onclick: e => { if (!e.target.closest('a') && !String(getSelection())) edit(); },
      onkeydown: e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); edit(); } } },
      v ? (o.plain ? v : rich(v)) : o.empty));
  };
  const edit = () => {
    const before = R[id]?.[field] || '';
    const ta = h('textarea', { rows: 1, 'aria-label': o.label, placeholder: o.empty, value: before,
      oninput: () => { fit(); set(id, { [field]: ta.value }); },
      onblur: () => {
        const v = ta.value.trim();
        if (!v && o.required) set(id, { [field]: before || o.required }); else if (v !== (R[id]?.[field] || '')) set(id, { [field]: v });
        show(); o.after?.(v);
      },
      onpaste: e => {   // pasting an address over selected words turns those words into the link
        const u = e.clipboardData?.getData('text/plain').trim(), s = ta.value.slice(ta.selectionStart, ta.selectionEnd);
        if (!o.plain && s.trim() && !/[[\]\n]|https?:/.test(s) && /^https?:\/\/[^\s)]+$/i.test(u || '')) { e.preventDefault(); ta.setRangeText(`[${s}](${u})`, ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); }
      },
      onkeydown: e => {
        if (e.isComposing) return;
        if (e.key === 'Escape') { ta.value = before; set(id, { [field]: before }); ta.blur(); }
        else if (e.key === 'Enter' && ((!o.multi && !e.shiftKey) || e.metaKey || e.ctrlKey)) { e.preventDefault(); ta.blur(); }
      } });
    const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    box.replaceChildren(ta); fit(); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  };
  show();
  return box;
}
function addLine(key, label, onadd, big) {
  const i = h('input', { type: 'text', placeholder: label, 'aria-label': label, 'data-key': key, enterkeyhint: 'done', autocomplete: 'off' });
  return h('form.addline', { onsubmit: e => { e.preventDefault(); const v = i.value.trim(); if (v) { i.value = ''; onadd(v); } } }, icon('plus'), i);
}
let toastTimer;
function toast(text, action, fn) {
  const t = $('#toast');
  t.replaceChildren(h('span', {}, text), action ? h('button', { onclick: () => { t.classList.remove('on'); fn(); } }, action) : h('span'));
  t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 7000);
}

// ---------- navigation ----------
/* A theme is a style (its own file in styles/: shapes, surfaces, type, layout) plus a set of colors.
   Colors live in app.css under [data-skin=…]; blobs are the two strong colors each set is built on. */
const STYLES = {
  glass:    { name: 'Glass', note: 'See-through panes over moving color', colors: 'aurora' },
  material: { name: 'Material', note: 'Solid tones, big rounded shapes', colors: 'aurora' },
  compact:  { name: 'Compact', note: 'Dense lists, thin lines, no covers', colors: 'graphite' },
  print:    { name: 'Print', note: 'Serif type and rules, like a journal', colors: 'paper' },
  terminal: { name: 'Terminal', note: 'A text interface in frames', colors: 'phosphor' },
  poster:   { name: 'Poster', note: 'Thick outlines, flat bright color', colors: 'candy' },
  swiss:    { name: 'Swiss', note: 'Huge type, one accent, strict grid', colors: 'signal' },
  eink:     { name: 'E-ink', note: 'Large black text, nothing moves', colors: 'page' } };
const THEMES = {
  aurora:   { name: 'Project colors', view: ['#0c0a0e', '#f3f1f6'], show: ['#5c46b8', '#17606a'] },
  ember:    { name: 'Ember', mode: 'dark', blobs: ['#d3122a', '#6a1b9a'], view: ['#120809', '#fbf1f0'] },
  midnight: { name: 'Midnight', mode: 'dark', blobs: ['#1a4acb', '#0c788e'], view: ['#060b18', '#eaf1ff'] },
  dusk:     { name: 'Dusk', mode: 'dark', blobs: ['#d9532c', '#7a2fb8'], view: ['#110a1a', '#fbf0f7'] },
  forest:   { name: 'Forest', mode: 'dark', blobs: ['#1f7a4a', '#8a6a12'], view: ['#07100c', '#eef6ee'] },
  phosphor: { name: 'Phosphor', mode: 'dark', blobs: ['#0b6a2c', '#084a20'], view: ['#030a05', '#b6ffc4'] },
  graphite: { name: 'Graphite', mode: 'dark', blobs: ['#4754c8', '#2e323c'], view: ['#131417', '#e9eaee'] },
  ink:      { name: 'Ink', mode: 'dark', blobs: ['#3c3c3c', '#242424'], view: ['#000000', '#ffffff'] },
  daylight: { name: 'Daylight', mode: 'light', blobs: ['#4a90ff', '#ff8a66'], view: ['#eef3fb', '#122036'] },
  paper:    { name: 'Paper', mode: 'light', blobs: ['#3c4fa8', '#8c96a8'], view: ['#f7f8f6', '#14161a'] },
  candy:    { name: 'Candy', mode: 'light', blobs: ['#ff85bd', '#ffd02e'], view: ['#cfc2ff', '#141217'] },
  signal:   { name: 'Signal', mode: 'light', blobs: ['#e30613', '#141414'], view: ['#ffffff', '#111111'] },
  page:     { name: 'Black on white', mode: 'light', blobs: ['#2a2a2a', '#8a8a8a'], view: ['#ffffff', '#000000'] },
  porcelain:{ name: 'Porcelain', mode: 'light', blobs: ['#4c5fe0', '#e07a9a'], view: ['#e6eaf1', '#232a3b'] } };
const LOOK = { style: 'glass', theme: 'aurora', mode: 'dark', bg: 'cover', color: '#17606a', glow: 100, speed: 100, still: false, count: 6, clock: true, font: 'auto', size: 100, corners: 'auto', covers: 100, button: '', icon: 'pentagon', css: '' };
const ICONS = { pentagon: 'Pentagon', blobs: 'Blobs', tick: 'Tick', tiles: 'Tiles', arcs: 'Arcs', letter: 'Letter', glass: 'Glass' };
/* The look belongs to this device and is not synced. Earlier versions shared it inside the data as a record called "look";
   a device without its own look yet starts from that one, once. */
let myLook = LS.get('look');
function adoptLook() { if (!myLook && R['look']) { const { t, m, ...own } = R['look']; myLook = own; LS.set('look', myLook); } }
adoptLook();
const styleNow = () => STYLES[myLook?.style] ? myLook.style : 'glass';
const themeNow = () => THEMES[myLook?.theme] ? myLook.theme : STYLES[styleNow()].colors;
// each setting: your own choice first, then what the theme sets, then the general default
const look = () => { const T = THEMES[themeNow()], start = { ...LOOK, ...(T.blobs ? { bg: 'theme' } : {}), ...(T.mode === 'light' ? { glow: 170 } : {}) };
  const l = Object.fromEntries(Object.entries(start).map(([k, v]) => [k, myLook?.[k] ?? (k === 'mode' && LS.get('theme') || v)]));
  l.style = styleNow(); l.theme = themeNow(); if (T.mode) l.mode = T.mode; if (l.bg === 'theme' && !T.blobs) l.bg = start.bg; return l; };
// picking a style or a set of colors starts clean: earlier choices that would fight with it are dropped, with undo
function pickLook(patch, drop, name, key) {
  const keys = [...drop, ...Object.keys(patch)], old = Object.fromEntries(keys.map(x => [x, myLook?.[x] ?? null]));
  setLook({ ...Object.fromEntries(drop.map(x => [x, null])), ...patch }); render(key);
  toast(name, 'Undo', () => { setLook(old); render(); });
}
const COLOR_KEYS = ['mode', 'bg', 'color', 'glow', 'button'];
const setStyle = k => pickLook({ style: k }, [...COLOR_KEYS, 'theme', 'font', 'corners', 'still'], STYLES[k].name + ' style', 'style' + k);
const setTheme = k => pickLook({ theme: k }, COLOR_KEYS, THEMES[k].name, 'theme' + k);
const cssFights = css => /--g[12]\s*:|--bg\s*:|#amb\s*\{[^}]*background/.test(css);
const safeMode = new URLSearchParams(location.search).has('safe');   // add ?safe to the address to open the app without your own CSS
const hexOk = c => /^#[0-9a-f]{6}$/i.test(c || '') ? c : null;
const num = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 100));
function setLook(patch) {
  myLook = { ...myLook, ...patch };
  if (!LS.set('look', myLook)) toast('This browser is not saving data. Private browsing or full storage can cause that.');
  applyLook(); drawGlow();
}
const styleTag = id => document.getElementById(id) || document.head.appendChild(h('style', { id }));
// the browser reads these links when it installs Slate, so the chosen icon is the one it uses
function applyIcon(name) {
  const put = (rel, href) => { const l = document.querySelector(`link[rel="${rel}"]`); if (l && l.getAttribute('href') !== href) l.setAttribute('href', href); };
  put('icon', `icons/${name}.svg`); put('apple-touch-icon', `icons/${name}-full.png`);
  put('manifest', name === LOOK.icon ? 'manifest.webmanifest?v=3' : `icons/${name}.webmanifest`);
  const logo = $('.brand img'); if (logo) logo.src = `icons/${name}.svg`;
}
const iconName = () => ICONS[look().icon] ? look().icon : LOOK.icon;
function applyLook() {
  adoptLook();
  applyIcon(iconName());
  const l = look(), dark = l.mode === 'dark' || (l.mode === 'system' && matchMedia('(prefers-color-scheme:dark)').matches), g = num(l.glow, 1, 200) / 100, k = num(l.covers, 70, 160) / 100;
  Object.assign(document.documentElement.dataset, { theme: dark ? 'dark' : 'light', skin: l.theme, style: l.style });
  const css = [`html{font-size:${num(l.size, 80, 130)}%}`, `:root{--glow:${(.54 * g).toFixed(2)}}:root[data-theme=light]{--glow:${(.17 * g).toFixed(2)}}`];
  if (k !== 1) css.push(`.strip{grid-auto-columns:calc(clamp(8.75rem,13.5vw,11.5rem)*${k})}.tiles{grid-template-columns:repeat(auto-fill,minmax(min(100%,min(${(10.5 * k).toFixed(2)}rem,42vw)),1fr))}`);
  const font = { geist: 'Geist,sans-serif', system: 'system-ui,sans-serif', serif: '"Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif', mono: 'ui-monospace,"Cascadia Code",Menlo,Consolas,monospace' }[l.font];
  if (font) css.push(`:root:root body{font-family:${font}}:root:root :is(h1,h2,.next,.big,.brand){font-family:inherit}`);
  if (l.bg === 'plain') css.push('#amb i{display:none}');
  const count = Math.min(9, Math.max(2, Number(l.count) || 6)); document.querySelectorAll('#amb i').forEach((e, k) => { e.hidden = k >= count; });
  blobs.forEach((b, k) => { b.updatePlaybackRate(num(l.speed, 25, 400) / 100); k >= count || l.still || l.bg === 'plain' || l.style !== 'glass' ? b.pause() : b.playState !== 'running' && b.play(); });
  if (l.corners === 'square') css.push('.cover,.cover.th,.panel,.nextup,.hero,.facts,.row,.chip,.btn,.find,nav a,nav button,.field-btn,.pop,.pop button,.seg,.seg button,.donext,.iconpick,.themepick,.themepick .mini-view,.code,kbd,.arrows button,.x,dialog,select,input,.tile.first .pict{border-radius:0!important}');
  if (l.corners === 'round') css.push('.cover{border-radius:20px!important}.cover.th{border-radius:10px!important}.panel,.nextup,.hero,.facts,dialog{border-radius:28px!important}.row{border-radius:16px!important}.chip,.btn,.field-btn,nav a,nav button{border-radius:99px!important}');
  const b = hexOk(l.button);
  if (b) { const [x, y, z] = [1, 3, 5].map(n => parseInt(b.slice(n, n + 2), 16)); css.push(`:root:root:root{--on:${b};--on-ink:${x * .299 + y * .587 + z * .114 > 150 ? '#141217' : '#fff'}}`); }
  const bar = document.querySelector('meta[name=theme-color]'); if (bar) bar.content = l.theme === 'aurora' ? (dark ? '#0c0a0e' : '#f6f4f8') : THEMES[l.theme].view[0];   // title bar of the installed app
  const st = styleTag('look-css'), mine = styleTag('my-css'), text = safeMode ? '' : l.css;
  if (st.textContent !== css.join('\n')) st.textContent = css.join('\n');
  if (mine.textContent !== text) mine.textContent = text;
}
matchMedia('(prefers-color-scheme:dark)').addEventListener('change', applyLook);
function drawNav() {
  const cur = location.hash || '#now', curSec = cur.startsWith('#i/') ? '#s/' + R[cur.slice(3)]?.sec : cur, open = $('#nav').classList.contains('open');
  const link = (href, ic, name, n) => h('a', { href, 'aria-current': curSec === href ? 'page' : null, onclick: () => menu(false) }, icon(ic, 19), h('span.name', {}, name), n ? h('span.n', {}, n) : null);
  const secs = sections(), recent = all('item', i => alive(i.sec) && R[i.sec].kind === 'project' && i.status === 'active').sort((a, b) => (b.touched || 0) - (a.touched || 0)).slice(0, 5);
  $('#nav').replaceChildren(
    h('div.brand', {}, h('img', { src: `icons/${iconName()}.svg`, alt: '', width: 28, height: 28 }), 'Slate'),
    link('#now', 'now', 'Home'), link('#week', 'week', 'Week'), link('#did', 'tick', 'What I did'),
    ...secs.map(s => link('#s/' + s.id, s.kind, s.name, items(s.id).filter(i => !['done', 'paused', 'read'].includes(i.status)).length)),
    h('button', { onclick: () => sectionDialog() }, icon('plus', 19), 'New section'),
    recent.length ? h('div.recent', {}, h('p', {}, 'Recent'), recent.map(i => h('a', { href: '#i/' + i.id, class: 'mini', style: `--light:${inks(i.id)[4]};--deep:${inks(i.id)[3]}`, 'aria-current': cur === '#i/' + i.id ? 'page' : null, onclick: () => menu(false) }, h('span.pip'), h('span.name', {}, i.title)))) : '',
    h('div.low', {}, link('#settings', 'gear', 'Settings'),
      h('button', { id: 'sync', onclick: syncDialog })));
  $('#tabs').replaceChildren(...[['#now', 'now', 'Home'], ...secs.slice(0, 2).map(s => ['#s/' + s.id, s.kind, s.name.length > 10 ? s.name.split(' ')[0] : s.name])].map(([href, ic, name]) =>
      h('a', { href, 'aria-current': curSec === href && !open ? 'page' : null, onclick: () => { menu(false); if (location.hash === href) scrollTo(0, 0); } }, icon(ic, 22), h('span', {}, name))),
    h('button', { onclick: () => { menu(false); palette(); } }, icon('search', 22), h('span', {}, 'Search')),
    h('button', { 'aria-expanded': String(open), onclick: () => menu(!open) }, icon('menu', 22), h('span', {}, 'Menu')));
  drawSync();
}
function menu(on) { if ($('#nav').classList.contains('open') !== on) { $('#nav').classList.toggle('open', on); drawNav(); } }
function drawSync() {
  const b = $('#sync'); if (!b) return;
  b.replaceChildren(h('span.dot', { class: sync.state }), h('span', {}, { local: 'Only on this device. Set up sync', wait: 'Saving…', busy: 'Saving…', offline: 'Offline. Will sync later',
    ok: 'Synced ' + (sync.at ? new Date(sync.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''), error: 'Sync problem. See what to do' }[sync.state]));
}
const topbar = () => h('div.topbar', {}, h('button.round', { 'aria-label': 'Back', onclick: () => history.back() }, icon('back', 20)), h('button.round', { 'aria-label': 'Forward', onclick: () => history.forward() }, icon('fwd', 20)),
  h('button.find', { onclick: palette }, icon('search'), h('span', {}, 'Search, or add something'), h('kbd', {}, /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K')));

// ---------- next steps ----------
/* A project has one next step (its "next" text) and, behind it, a line of steps that follow. Those are ordinary entries
   in a group called "next:<project>", so they sync, reorder and delete like any other line. */
const TIMES = [[30, '30 minutes'], [120, '2 hours'], [480, 'Full day']], ANY = 1e6;
let have = LS.get('time') || 120;
const queue = id => entries('next:' + id);
const lead = id => ({ text: R[id].next || '', time: R[id].time ?? null, due: R[id].nextDue || '' });   // the next step, in the shape of the entries behind it
const setLead = (id, s) => set(id, { next: s?.text || '', time: s?.time ?? null, nextDue: s?.due || '' });
const behind = (item, s, more) => add({ t: 'entry', group: 'next:' + item, item, text: s.text, time: s.time ?? null, due: s.due || '', ...more });
const nearest = i => [i.due, i.next && i.nextDue].filter(Boolean).sort()[0];   // the project's own deadline or that of its next step
/* A project can be kept for certain days of the week: item.days holds their numbers, such as "135" for Monday, Wednesday
   and Friday. With no days set it shows every day. Home leaves the others out, except for anything with a deadline close by. */
const WEEK0 = (() => { try { const l = new Intl.Locale(navigator.language), w = l.getWeekInfo?.() || l.weekInfo; return w ? w.firstDay % 7 : 1; } catch { return 1; } })();
const WEEK = [0, 1, 2, 3, 4, 5, 6].map(k => (WEEK0 + k) % 7), dayName = (d, weekday = 'long') => new Date(2023, 0, 1 + d).toLocaleDateString(undefined, { weekday });
const daysOf = i => WEEK.filter(d => String(i.days || '').includes(d));
const daysText = i => { const l = daysOf(i), s = [...l].sort().join(''); return !l.length ? 'Every day' : s === '12345' ? 'Weekdays' : s === '06' ? 'Weekends' : l.map(d => dayName(d, l.length > 2 ? 'short' : 'long')).join(l.length > 2 ? ', ' : ' and '); };
const pulledIn = () => { const p = LS.get('pulled'); return p?.on === iso(new Date()) ? p.ids : []; };   // projects you chose to see today anyway, on this device
const forToday = i => { const l = daysOf(i); return !l.length || l.includes(new Date().getDay()) || pulledIn().includes(i.id) || !!(i.next && i.nextDue && daysTo(i.nextDue) <= 3); };
const workable = i => i.status === 'active' && alive(i.sec) && R[i.sec].kind !== 'paper' && forToday(i);
function dayPicker(id) {
  return h('div.dayrow', {}, h('div.daypick', { role: 'group', 'aria-label': 'Days to show this on Home' }, WEEK.map(d => { const on = daysOf(R[id]).includes(d); return h('button', { 'data-key': 'day' + d, 'aria-pressed': String(on), 'aria-label': dayName(d), title: dayName(d),
    onclick: () => { const l = daysOf(R[id]), n = (on ? l.filter(x => x !== d) : [...l, d]).sort().join(''); set(id, { days: n.length === 7 ? '' : n }, false); render('day' + d); } }, dayName(d, 'short').slice(0, 2)); })), h('span', {}, daysText(R[id])));
}
function candidates() {
  const list = all('item', workable), urgent = i => nearest(i) && daysTo(nearest(i)) <= 7 ? 0 : 1;
  // what is due soon comes first, then the longest step that fits, then the project left alone the longest
  const fits = list.filter(i => i.next && !i.wait && (i.time || 0) <= have)
    .sort((a, b) => urgent(a) - urgent(b) || (urgent(a) ? 0 : nearest(a) < nearest(b) ? -1 : nearest(a) > nearest(b) ? 1 : 0) || (b.time || 0) - (a.time || 0) || (a.touched || 0) - (b.touched || 0));
  return { list, fits };
}
const current = () => candidates().fits[0]?.id || null;
function addStep(id, text, time = null) {   // the first one becomes the next step, later ones line up behind it
  if (!R[id].next && !queue(id).length) setLead(id, { text, time }); else behind(id, { text, time });
}
function promote(id) {   // the step after this one moves up
  const q = queue(id)[0]; if (!q) return null;
  setLead(id, q); set(q.id, { del: true }); return q;
}
/* On the page all steps are one list. The first is stored on the project itself and the others as entries, so when
   another step takes first place their contents change places. order: the ids from top to bottom, the project's own id
   standing for its next step. Returns where the step called id is now. */
function orderSteps(item, order, id) {
  const k = order.indexOf(item);
  if (k === 0) { if (id !== item) { const n = order.indexOf(id); reorder(id, n > 1 ? order[n - 1] : null, order[n + 1] ?? null); } return id; }
  const top = order[0], q = R[top], a = k > 1 ? R[order[k - 1]].order : null, b = R[order[k + 1]]?.order ?? null;
  const place = a == null && b == null ? q.order : a == null ? b - 1000 : b == null ? a + 1000 : (a + b) / 2;
  const down = behind(item, lead(item), { order: place });
  setLead(item, q); set(top, { del: true });
  return id === item ? down : id === top ? item : id;
}
function dropStep(id) {   // delete the next step: the one behind it moves up
  const old = lead(id); setLead(id, null);
  const q = promote(id); render(); toast('Step deleted', 'Undo', () => { if (q) set(q.id, { del: false }); setLead(id, old); render(); });
}
function firstStep(id) {
  const i = R[id], e = { id, text: i.next || '' };
  const text = h('div.big', {}, editable(id, 'next', { label: 'next step', empty: 'What is the very next step?', after: v => {
    if (v && e.text) return;   // only its words changed
    if (!v && !promote(id)) setLead(id, null);
    setTimeout(() => { const free = document.activeElement === document.body; softRender(); if (v && free) $('[data-key="step"]')?.focus(); }, 150);   // a first step: show Done, its time and its menu, ready for the step after it
  } }));
  const setDue = x => { set(id, { nextDue: x }); render('mo' + id); };
  const more = h('button.x.more', { 'data-key': 'mo' + id, 'aria-label': 'Options for: ' + e.text, 'aria-haspopup': 'menu', onclick: () => menuPop(more, [[i.nextDue ? 'Change the deadline' : 'Set a deadline', () => calendarPop(more, i.nextDue, setDue, true)], ['Add a link', () => linkDialog(id, 'next')], ['Move down', () => nudge(id, 1)], ['Delete', () => dropStep(id)]]) }, icon('dots', 18));
  const row = h('div.ent.one', { 'data-id': id, 'data-step': id }, h('span.no', { 'aria-hidden': 'true' }), i.next && i.nextDue ? h('div.enttext', {}, text, h('div.tags', {}, dueButton(i.nextDue, setDue))) : text,
    i.next ? [h('button.btn.main', { onclick: () => { finish(id); const c = $('.album .cover'); if (c && !still()) redraw(c); } }, icon('tick', 17), 'Done'), timeTag(id),
      h('div.tools', {}, grip(e, () => row), more)] : null);
  return row;
}
function finish(id) {
  if (!id || !R[id].next) return;
  const old = lead(id), log = add({ t: 'log', item: id, text: old.text, time: old.time, due: old.due });
  setLead(id, null); const q = promote(id); render();
  if (!q) {   // ask once the drawing has been seen, unless you have moved on by then
    const page = location.hash, ask = () => { if (location.hash === page && alive(id) && !R[id].next && !$('#dlg').open && !typing()) askNext(id, 'Done. What comes next?', log); };
    return still() ? ask() : void setTimeout(ask, page.startsWith('#i/') ? 900 : isHidden('day') ? 1100 : 2600);
  }
  toast('Done. The next one is up', 'Undo', () => { set(log, { del: true }); set(q.id, { del: false }); setLead(id, old); render(); });
}
function timeTag(id) {   // works for a project's next step and for the steps behind it
  const v = R[id].time, name = TIMES.find(([t]) => t === v)?.[1];
  const b = h('button.timetag', { class: v ? '' : 'unset', 'data-key': 'tt' + id, 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': name ? 'Takes ' + name : 'Set how long it takes',
    onclick: () => menuPop(b, [...TIMES.map(([t, n]) => [n, () => { set(id, { time: t }); render('tt' + id); }, v === t]), ['Not sure', () => { set(id, { time: null }); render('tt' + id); }, !v]]) }, name || 'How long?');
  return b;
}
function undone(id) {   // take back a finished step or to-do. A step becomes the next one again and the others wait behind it
  const x = R[id]; if (!alive(id)) return;
  if (x.t !== 'log') { const at = x.doneAt ?? null; set(id, { done: false, doneAt: null }); render(); return toast('Back in your to-dos', 'Undo', () => { set(id, { done: true, doneAt: at }); render(); }); }
  const item = x.item, old = lead(item); let made = null;
  if (old.text) { made = behind(item, old); const first = queue(item).find(e => e.id !== made); if (first) set(made, { order: first.order - 1000 }); }
  setLead(item, x); set(id, { del: true }); render();
  toast('Back as the next step', 'Undo', () => { if (made) set(made, { del: true }); setLead(item, old); set(id, { del: false }); render(); });
}
const undoneButton = (id, text) => h('button.undone', { 'aria-label': 'Not done: ' + plain(text), title: 'Put it back on the list', onclick: () => undone(id) }, 'Not done');
function askNext(id, title = 'What comes next?', log) {   // log: the step just finished, if that is why we ask
  const i = h('input', { type: 'text', 'aria-label': 'Next step', placeholder: 'One small thing you could start on straight away', autocomplete: 'off' });
  dialog(h('form', { onsubmit: e => { e.preventDefault(); const v = i.value.trim(); if (!v) return i.focus(); addStep(id, v); closeDlg(); render(); } },
    h('div.ask', {}, cover(id, 'th big'), h('div', {}, h('h2', {}, title), h('p.sub', {}, rich(R[id].title)))),
    h('label.field', {}, h('span.vh', {}, 'Next step'), i),
    h('div.acts', {}, h('button.btn.main', {}, 'Save next step'), h('button.btn', { type: 'button', onclick: closeDlg }, 'Decide later'), log ? h('button.btn.quiet', { type: 'button', onclick: () => { closeDlg(); undone(log); } }, 'It’s not done') : null)));
  i.focus();
}
// the same colour with its hue turned by some degrees
function nearby(hex, turn) {
  const [r, g, b] = [1, 3, 5].map(n => parseInt(hex.slice(n, n + 2), 16) / 255), hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo, l = (hi + lo) / 2;
  const hue = !d ? 0 : hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4, sat = !d ? 0 : d / (1 - Math.abs(2 * l - 1));
  return `hsl(${((hue * 60 - turn + 360) % 360).toFixed(0)} ${(sat * 100).toFixed(0)}% ${(l * 80).toFixed(0)}%)`;
}
/* The background follows the clock: warm at dawn, as chosen in the middle of the day, pink towards evening, blue at night. */
const HOURS = [[0, '#16276e', .3], [5, '#16276e', .28], [7, '#ff9560', .3], [10, '#ffc27a', .1], [13, '#ffc27a', 0], [16, '#ff7a5c', .06], [18.5, '#e0457e', .3], [21, '#4a2a9a', .26], [24, '#16276e', .3]];
function byClock(hex, now = new Date()) {
  const rgb = c => [1, 3, 5].map(k => parseInt(c.slice(k, k + 2), 16)), c = rgb(hex); if (Math.max(...c) - Math.min(...c) < 24) return hex;   // greys stay grey
  const t = now.getHours() + now.getMinutes() / 60, k = Math.max(1, HOURS.findIndex(x => x[0] > t)), [t0, c0, s0] = HOURS[k - 1], [t1, c1, s1] = HOURS[k], u = (t - t0) / (t1 - t0), A = rgb(c0), B = rgb(c1), s = s0 + (s1 - s0) * u;
  return '#' + c.map((v, n) => Math.round(v * (1 - s) + (A[n] + (B[n] - A[n]) * u) * s).toString(16).padStart(2, '0')).join('');
}
function drawGlow() {
  const id = current(), root = document.documentElement.style, page = location.hash.startsWith('#i/') && alive(location.hash.slice(3)) ? location.hash.slice(3) : id;
  const l = look(), one = l.bg === 'color' && hexOk(l.color), glow = one ? [one, '', '', one] : page ? inks(page) : INKS[7];
  const own = l.bg === 'theme' && THEMES[l.theme].blobs;
  const clock = l.style === 'glass' && l.clock && !one ? c => byClock(c) : c => c;
  root.setProperty('--g1', clock(own ? own[0] : glow[3])); root.setProperty('--g2', clock(own ? own[1] : nearby(glow[3], one ? 28 : 62)));  root.setProperty('--acc', (id ? inks(id) : INKS[7])[4]);
}

// ---------- small menus and the calendar ----------
function placePop(el, btn) {   // below the button, or above it when there is no room, and never off the screen
  const b = btn.getBoundingClientRect(), p = el.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(b.left, innerWidth - p.width - 8)) + 'px';
  el.style.top = (b.bottom + 6 + p.height > innerHeight - 8 && b.top - 6 - p.height > 8 ? b.top - 6 - p.height : Math.min(b.bottom + 6, Math.max(8, innerHeight - p.height - 8))) + 'px';
}
let openPop = null;
function pop(btn, content, cls = '') {
  if (openPop) { const same = openPop.btn === btn; openPop.el.hidePopover(); if (same) return null; }
  const el = h('div.pop', { popover: 'auto', class: cls }, content), close = () => { if (el.isConnected) el.hidePopover(); };
  (btn.closest('dialog') || document.body).append(el); el.showPopover(); btn.setAttribute('aria-expanded', 'true'); openPop = { el, btn };
  placePop(el, btn);
  document.addEventListener('scroll', close, { capture: true, once: true });
  el.addEventListener('toggle', e => { if (e.newState === 'closed') { btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('scroll', close, { capture: true }); el.remove(); if (openPop?.el === el) openPop = null; } });
  return el;
}
function menuPop(btn, options) {   // options: [label, action, isCurrent]
  const el = pop(btn, options.map(([t, run, on]) => h('button', { role: 'menuitem', class: on ? 'on' : '', onclick: () => { el.hidePopover(); openPop = null; run(); } }, h('span', {}, t), on ? icon('tick', 16) : null)), 'menu');
  if (!el) return; el.setAttribute('role', 'menu');
  const all = [...el.children]; (all.find(x => x.classList.contains('on')) || all[0]).focus();
  el.onkeydown = e => { const k = all.indexOf(document.activeElement), d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); all[(k + d + all.length) % all.length].focus(); } };
}
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function dateField(id, label, o) {   // o: { value, pick } when the date does not belong to a record
  const v = o ? o.value : R[id].due, btn = h('button.field-btn', { 'data-key': 'due' + id, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': label + ': ' + (v ? dueText(v) : 'no date'), class: v ? '' : 'empty',
    onclick: () => calendarPop(btn, v, o ? o.pick : x => { set(id, { due: x }); render('due' + id); }, !o) }, icon('prep', 16), v ? dueText(v) : 'Pick a date');
  return btn;
}
function calendarPop(btn, v, pick, clear) {
    const [y, m, d] = (v || iso(new Date())).split('-').map(Number); let at = new Date(y, m - 1, d);
    const box = h('div'), el = pop(btn, box, 'cal'); if (!el) return; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Pick a date');
    const choose = x => { el.hidePopover(); pick(x); };
    const first = (() => { try { const l = new Intl.Locale(navigator.language), w = l.getWeekInfo?.() || l.weekInfo; return w ? w.firstDay % 7 : 1; } catch { return 1; } })();
    const move = (days, months = 0) => { const n = new Date(at); if (months) { n.setDate(1); n.setMonth(n.getMonth() + months); n.setDate(Math.min(at.getDate(), new Date(n.getFullYear(), n.getMonth() + 1, 0).getDate())); } else n.setDate(n.getDate() + days); at = n; };
    const draw = focus => {
      const Y = at.getFullYear(), M = at.getMonth(), lead = (new Date(Y, M, 1).getDay() - first + 7) % 7, count = new Date(Y, M + 1, 0).getDate(), today = iso(new Date());
      box.replaceChildren(h('div.calh', {}, h('b', { 'aria-live': 'polite' }, at.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })), h('button.round', { 'aria-label': 'Previous month', onclick: () => { move(0, -1); draw(); } }, icon('back', 17)), h('button.round', { 'aria-label': 'Next month', onclick: () => { move(0, 1); draw(); } }, icon('fwd', 17))),
        h('div.days', {}, range(7).map(k => h('span', { 'aria-hidden': 'true' }, new Date(2023, 0, 1 + (first + k) % 7).toLocaleDateString(undefined, { weekday: 'narrow' }))),
          range(count).map(k => { const day = new Date(Y, M, k + 1), s = iso(day); return h('button', { style: k ? null : `grid-column-start:${lead + 1}`, tabindex: k + 1 === at.getDate() ? 0 : -1, 'data-day': s, class: (s === v ? 'on ' : '') + (s === today ? 'today' : ''), 'aria-label': day.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }), onclick: () => choose(s) }, k + 1); })),
        h('div.calf', {}, h('button.btn', { onclick: () => choose(today) }, 'Today'), h('button.btn', { onclick: () => { const n = new Date(); n.setDate(n.getDate() + 7); choose(iso(n)); } }, 'In a week'), v && clear ? h('button.btn.quiet', { onclick: () => choose('') }, 'Clear') : null));
      placePop(el, btn);
      if (focus) box.querySelector('[tabindex="0"]').focus();
    };
    el.onkeydown = e => { if (!e.target.dataset.day) return; const k = { ArrowLeft: [-1], ArrowRight: [1], ArrowUp: [-7], ArrowDown: [7], PageUp: [0, -1], PageDown: [0, 1] }[e.key]; if (k) { e.preventDefault(); move(...k); draw(true); } };
    draw(true);
}

// ---------- repeating reminders ----------
/* Entries in a group called "repeat": text, how often (every), the next date (due) and perhaps a time of day (at).
   "day" remembers the day of the month, so that a reminder on the 31st returns to the 31st after a short month. */
const EVERY = { day: 'Every day', weekday: 'Every weekday', week: 'Every week', week2: 'Every 2 weeks', month: 'Every month', month3: 'Every 3 months', month6: 'Every 6 months', year: 'Every year' };
const MONTHS = { month: 1, month3: 3, month6: 6, year: 12 };
const asDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const repeats = () => all('entry', e => e.group === 'repeat' && EVERY[e.every] && /^\d{4}-\d\d-\d\d$/.test(e.due || '')).sort((x, y) => x.due < y.due ? -1 : x.due > y.due ? 1 : (x.at || '') < (y.at || '') ? -1 : 1);
function following(due, every, day) {   // the first date after this one that is also after today
  let d = asDate(due); const today = midnight(new Date());
  do {
    if (MONTHS[every]) { const f = new Date(d.getFullYear(), d.getMonth() + MONTHS[every], 1); d = new Date(f.getFullYear(), f.getMonth(), Math.min(day || d.getDate(), new Date(f.getFullYear(), f.getMonth() + 1, 0).getDate())); }
    else d.setDate(d.getDate() + ({ week: 7, week2: 14 }[every] || 1));
  } while (d <= today || (every === 'weekday' && [0, 6].includes(d.getDay())));
  return iso(d);
}
function often(e) {
  const d = asDate(e.due), week = d.toLocaleDateString(undefined, { weekday: 'long' });
  const on = { week: ' on ' + week, week2: ' on ' + week, year: ' on ' + d.toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) }[e.every] || (MONTHS[e.every] ? ' on day ' + (e.day || d.getDate()) : '');
  return EVERY[e.every] + on + (e.at ? ' at ' + e.at : '');
}
function tickRepeat(e) {
  const old = { due: e.due }, due = following(e.due, e.every, e.day);
  set(e.id, { due }); render('rep' + e.id);
  toast('Done. Back ' + (daysTo(due) === 1 ? 'tomorrow' : 'on ' + asDate(due).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })), 'Undo', () => { set(e.id, old); render(); });
}
// a real alert has to come from a calendar, because a web page cannot ring while it is closed
function calendarRule(e) {
  const day = e.day || asDate(e.due).getDate(), late = day > 28 ? ';BYMONTHDAY=' + Array.from({ length: day - 27 }, (_, k) => 28 + k).join(',') + ';BYSETPOS=-1' : '';
  return { day: 'FREQ=DAILY', weekday: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', week: 'FREQ=WEEKLY', week2: 'FREQ=WEEKLY;INTERVAL=2', month: 'FREQ=MONTHLY' + late, month3: 'FREQ=MONTHLY;INTERVAL=3' + late, month6: 'FREQ=MONTHLY;INTERVAL=6' + late, year: 'FREQ=YEARLY' }[e.every];
}
function calendarTimes(e) { const [H, M] = (e.at || '09:00').split(':').map(Number), d = asDate(e.due), f = m => iso(new Date(d.getFullYear(), d.getMonth(), d.getDate(), H, M + m)).replace(/-/g, '') + 'T' + [new Date(2020, 0, 1, H, M + m)].map(x => String(x.getHours()).padStart(2, '0') + String(x.getMinutes()).padStart(2, '0') + '00')[0]; return [f(0), f(30)]; }
function googleLink(e) { return 'https://calendar.google.com/calendar/render?' + new URLSearchParams({ action: 'TEMPLATE', text: e.text, dates: calendarTimes(e).join('/'), recur: 'RRULE:' + calendarRule(e) }); }
function calendarFile(e) {
  const esc = s => s.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n'), [from, to] = calendarTimes(e), stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const fold = l => { let out = '', n = 0; for (const c of l) { const b = new TextEncoder().encode(c).length; if (n + b > 73) { out += '\r\n '; n = 1; } out += c; n += b; } return out; };
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Slate//Reminders//EN', 'BEGIN:VEVENT', `UID:${e.id}@slate`, 'DTSTAMP:' + stamp, 'DTSTART:' + from, 'DTEND:' + to, 'RRULE:' + calendarRule(e), 'SUMMARY:' + esc(e.text),
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(e.text), 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', ''].map(fold).join('\r\n');
}
function saveCalendar(e) { const a = h('a', { href: URL.createObjectURL(new Blob([calendarFile(e)], { type: 'text/calendar' })), download: 'reminder.ics' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
function repeatDialog(id, start = {}) {
  const f = { text: '', every: 'week', due: iso(new Date()), at: '', ...start, ...(id ? R[id] : {}) };
  const text = h('input', { type: 'text', value: f.text, placeholder: 'Check arXiv, group meeting, back up notebooks', maxlength: 200, autocomplete: 'off' });
  const at = h('input', { type: 'time', value: f.at || '', onchange: () => { f.at = at.value; } }), often = h('div.chips', { role: 'group', 'aria-label': 'How often' }), when = h('div');
  const draw = () => {
    often.replaceChildren(...Object.entries(EVERY).map(([k, n]) => h('button.chip', { type: 'button', 'aria-pressed': String(f.every === k), onclick: () => { f.every = k; draw(); } }, n)));
    const b = dateField(null, 'Next on', { value: f.due, pick: x => { f.due = x; draw(); } }); b.type = 'button'; when.replaceChildren(b);
  };
  draw();
  dialog(h('form', { onsubmit: ev => { ev.preventDefault(); const t = text.value.trim(); if (!t) return text.focus();
      if (f.every === 'weekday' && [0, 6].includes(asDate(f.due).getDay())) { const d = asDate(f.due); while ([0, 6].includes(d.getDay())) d.setDate(d.getDate() + 1); f.due = iso(d); }
      const v = { text: t, every: f.every, due: f.due, at: at.value || '', day: asDate(f.due).getDate() };
      if (id && R[id].due === f.due && R[id].every === f.every) v.day = R[id].day || v.day;
      if (id) set(id, v); else add({ t: 'entry', group: 'repeat', ...v }); closeDlg(); render(); } },
    h('h2', {}, id ? 'Edit reminder' : 'New reminder'), h('label.field', {}, h('span', {}, 'What'), text),
    h('div.field', {}, h('span', {}, 'How often'), often), h('div.pairs', {}, h('div.field', {}, h('span', {}, 'Next on'), when), h('label.field', {}, h('span', {}, 'Time (optional)'), at)),
    h('div.acts', {}, h('button.btn.main', {}, id ? 'Save' : 'Add reminder'), h('button.btn', { type: 'button', onclick: closeDlg }, 'Cancel'))));
  if (!f.text) text.focus();
}
function repeatRow(e) {
  const n = daysTo(e.due), tick = h('input', { type: 'checkbox', 'data-key': 'rep' + e.id, 'aria-label': 'Done for now: ' + e.text, onchange: () => tickRepeat(e) });
  const more = h('button.x.always', { 'aria-label': 'Options for: ' + e.text, 'aria-haspopup': 'menu', onclick: () => menuPop(more, [['Edit', () => repeatDialog(e.id)],
    ['Add to Google Calendar', () => { const w = window.open(googleLink(e), '_blank', 'noopener'); }], ['Download for another calendar', () => saveCalendar(e)], ['Delete', () => remove(e.id, 'Reminder')]]) }, icon('dots', 18));
  return h('div.ent.rep', { class: n <= 0 ? 'now' : '' }, tick, h('button.reptext', { 'aria-label': 'Edit reminder: ' + e.text, onclick: () => repeatDialog(e.id) }, h('span', {}, rich(e.text, true)), h('small', {}, often(e))),
    h('span.repdue', { class: n < 0 ? 'soon' : '' }, n < 0 ? 'Since ' + (n === -1 ? 'yesterday' : dateText(asDate(e.due))) : dueText(e.due)), more);
}
function repeatPanel() {
  const l = repeats(), soon = l.filter(e => daysTo(e.due) <= 7), later = l.filter(e => daysTo(e.due) > 7), now = l.filter(e => daysTo(e.due) <= 0).length;
  const ideas = [['Check arXiv', 'weekday'], ['Group meeting', 'week'], ['Back up my notebooks', 'month']];
  return h('section.panel.todos.repeats', { class: isFolded('rem') ? 'shut' : '' }, h('div.gh', {}, h('h2', {}, 'Reminders'), now ? h('span.n', {}, now + ' due') : null, foldButton('rem', 'Reminders')),
    isFolded('rem') ? null : [!l.length ? [h('p.sub', { style: 'margin-bottom:.625rem' }, 'For things that come back, such as:'), h('div.chips', {}, ideas.map(([t, every]) => h('button.chip', { onclick: () => repeatDialog(null, { text: t, every }) }, t)))] : null,
    soon.map(repeatRow), later.length ? h('details', { open: !soon.length }, h('summary', {}, `${later.length} later`), later.map(repeatRow)) : null,
    h('button.addrep', { 'data-key': 'addrep', onclick: () => repeatDialog() }, icon('plus'), 'Add a reminder')]);
}
// the installed app shows how many are due on its icon, where the system supports it
function badge() { const n = repeats().filter(e => daysTo(e.due) <= 0).length; try { (n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.())?.catch(() => {}); } catch {} }

// ---------- pieces used on several pages ----------
const dueTag = i => h('span', { class: daysTo(i.due) <= 3 ? 'soon' : '' }, dueText(i.due));
const showDue = i => i.due && !['done', 'read'].includes(i.status);
const about = i => i.wait ? 'Waiting on ' + i.wait : i.next || i.authors || i.stands || 'No next step yet';
function row(i, sub, side) {
  sub ??= about(i);
  side ??= showDue(i) ? dueTag(i) : ago(i.touched || i.m);
  return h('li.row', { class: Array.isArray(side) ? 'act' : '' }, h('span.pict', {}, emblem(i.id)), h('div.t', {}, h('a', { href: '#i/' + i.id }, rich(i.title, true)), sub ? h('p', {}, rich(sub)) : null), side ? h('div.side', {}, side) : null);
}
function tile(i) {
  return h('article.tile', {}, h('div.pict', {}, cover(i.id)), h('a', { href: '#i/' + i.id }, rich(i.title, true)), h('p', {}, showDue(i) ? dueTag(i) : i.wait ? 'Waiting on ' + i.wait : i.next ? rich(i.next) : i.authors || 'Last touched ' + ago(i.touched || i.m)));
}
const scrolls = {};
function shelf(title, list, extra, href, fold) {
  const strip = h('div.strip', { onscroll: () => { scrolls[title] = strip.scrollLeft; } }, extra, list.map(tile)), move = d => strip.scrollBy({ left: d * strip.clientWidth * .85, behavior: 'smooth' });
  requestAnimationFrame(() => { strip.scrollLeft = scrolls[title] || 0; arrows.hidden = strip.scrollWidth <= strip.clientWidth + 4; });
  const arrows = h('div.arrows', {}, h('button.round', { 'aria-label': 'Scroll back: ' + title, onclick: () => move(-1) }, icon('back', 18)), h('button.round', { 'aria-label': 'Scroll on: ' + title, onclick: () => move(1) }, icon('fwd', 18)));
  return h('section.shelf', {}, h('div.bh', {}, h('h2', {}, href ? h('a', { href }, title) : title), arrows, fold), strip);
}
/* The parts of Home can be folded or, in Settings, hidden. Like the look, this is kept per device. Project covers start
   folded, since the list of steps already shows the projects. */
const homeParts = () => [['day', 'Today’s drawing'], ['todo', 'To-dos'], ['rem', 'Reminders'], ...sections().map(s => ['s' + s.id, s.name, s.kind === 'project']), ['due', 'Coming up'], ['wait', 'Waiting on others'], ['quiet', 'Gone quiet']];
const homeSet = (kind, key, v) => { const o = LS.get('home') || {}; LS.set('home', { ...o, [kind]: { ...o[kind], [key]: v } }); };
const isHidden = key => !!LS.get('home')?.hide?.[key], isFolded = key => LS.get('home')?.fold?.[key] ?? !!homeParts().find(p => p[0] === key)?.[2];
const foldButton = (key, name) => h('button.x.foldbtn', { 'data-key': 'fold' + key, 'aria-expanded': String(!isFolded(key)), 'aria-label': (isFolded(key) ? 'Unfold ' : 'Fold ') + name, title: isFolded(key) ? 'Unfold' : 'Fold', onclick: () => { homeSet('fold', key, !isFolded(key)); render('fold' + key); } }, icon(isFolded(key) ? 'down' : 'up', 17));
function part(key, name, n, href, build) {   // one part of Home: hidden, folded to its heading, or in full
  if (isHidden(key)) return null;
  const b = foldButton(key, name);
  return isFolded(key) ? h('section.shelf.shut', {}, h('div.bh', {}, h('h2', {}, href ? h('a', { href }, name) : name), h('span', {}, n), b)) : build(b);
}
const isFoldBtn = k => k?.classList?.contains('foldbtn');
const block = (title, sub, ...kids) => h('section.shelf', {}, h('div.bh', {}, h('h2', {}, title), sub ? h('span', {}, sub) : null, kids.filter(isFoldBtn)), kids.filter(k => !isFoldBtn(k)));

// ---------- what I did ----------
const weekOf = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (d.getDay() - WEEK0 + 7) % 7); return d.getTime(); };
let weeksShown = 4;
const doneLines = () => [...all('log', l => alive(l.item)).map(l => ({ id: l.id, item: l.item, text: l.text, at: l.order })),
  ...all('entry', e => e.done && e.doneAt).map(e => ({ id: e.id, item: alive(e.group) ? R[e.group].item : null, own: e.group === 'inbox', text: e.text, at: e.doneAt })).filter(x => x.own || (x.item && alive(x.item)))].sort((a, b) => a.at - b.at);

/* Each day has its own drawing, grown from its date. It starts faint, and every step or to-do finished that day inks in
   the next piece of it in the color of its project. All of these are 120 high and as wide as asked, and give a list of
   strokes, in the order they get drawn. */
const wave = (d, mid, amp) => { const w = range(3).map(k => [d.real(.006, .02) * (k + 1), d.real(0, TAU), amp / (k + 1.4)]); return x => mid + w.reduce((s, [f, p, h]) => s + h * Math.sin(f * x + p), 0); };
const path = l => 'M' + l.map(p => p.map(f1).join(' ')).join('L'), ringAt = (x, y, q) => `M${f1(x - q)} ${f1(y)}a${f1(q)} ${f1(q)} 0 1 0 ${f1(2 * q)} 0a${f1(q)} ${f1(q)} 0 1 0 ${f1(-2 * q)} 0`;
const BANDS = [
  // threads between two waves
  (d, W) => { const up = wave(d, 34, 17), low = wave(d, 86, 17), lag = d.real(20, 55) * d.pick([-1, 1]), f = d.real(.008, .02); return range(W / 5).map(k => { const x = 5 * k + 2.5; return path([[x, up(x)], [Math.max(0, Math.min(W, x + lag * Math.sin(f * x))), low(x)]]); }); },
  // rings carried by a wave
  (d, W) => { const y = wave(d, 60, 11), f = d.real(.012, .03), p = d.real(0, 6), step = d.real(8, 12); return range(W / step).map(k => { const x = step * (k + .5), q = 7 + 34 * Math.abs(Math.sin(f * x + p)) ** 1.4; return ringAt(x, y(x), Math.min(q, x, W - x, 58)); }); },
  // a twisted ladder
  (d, W) => { const f = d.real(.018, .034), n = d.int(2, 3), step = 6, y = (x, j) => 60 + 48 * Math.sin(f * x + j * TAU / n) * (.75 + .25 * Math.sin(f * x * .31)); return range(W / step).flatMap(k => { const x = k * step, x2 = Math.min(W, x + step); return [...range(n).map(j => path([[x, y(x, j)], [(x + x2) / 2, y((x + x2) / 2, j)], [x2, y(x2, j)]])), k % 2 ? path([[x, y(x, 0)], [x, y(x, 1)]]) : null].filter(Boolean); }); },
  // a wood
  (d, W) => { const out = []; for (let x = d.real(10, 26); x < W - 8; x += d.real(24, 52)) { const branch = (p, t, len, k) => { const q = [p[0] + len * Math.cos(t), p[1] + len * Math.sin(t)]; out.push(path([p, q])); if (k) for (const s of [-1, 1]) branch(q, t + s * d.real(.22, .5), len * d.real(.66, .82), k - 1); }; branch([x, 118], -Math.PI / 2 + d.real(-.08, .08), d.real(17, 33), d.int(3, 4)); } return out; },
  // quarter circles on a grid
  (d, W) => { const n = d.pick([4, 5, 6]), s = 120 / n, lean = d.real(.3, .7); return range(Math.floor(W / s)).flatMap(x => range(n).flatMap(y => { const X = x * s, Y = y * s, m = f1(s / 2); return d.next() < lean ? [`M${f1(X + s / 2)} ${f1(Y)}A${m} ${m} 0 0 1 ${f1(X)} ${f1(Y + s / 2)}`, `M${f1(X + s)} ${f1(Y + s / 2)}A${m} ${m} 0 0 0 ${f1(X + s / 2)} ${f1(Y + s)}`] : [`M${f1(X + s / 2)} ${f1(Y)}A${m} ${m} 0 0 0 ${f1(X + s)} ${f1(Y + s / 2)}`, `M${f1(X)} ${f1(Y + s / 2)}A${m} ${m} 0 0 1 ${f1(X + s / 2)} ${f1(Y + s)}`]; })); },
  // arcs from point to point
  (d, W) => { const step = d.real(11, 16), n = Math.floor(W / step), out = []; for (let i = 0; i < n; i++) for (const up of [0, 1]) { const far = d.int(1, 9); if (i + far > n) continue; const q = far * step / 2, x = i * step; out.push(`M${f1(x)} 60A${f1(q)} ${f1(Math.min(q, 57))} 0 0 ${up} ${f1(x + 2 * q)} 60`); } return out; },
  // ranges of hills
  (d, W) => { const h = [wave(d, 34, 20), wave(d, 62, 15), wave(d, 92, 11)], slant = d.real(-9, 9); return range(W / 4).flatMap(k => h.map((f, j) => { const x = 4 * k + j * 1.3, y = f(x), end = j < 2 ? h[j + 1](x) : 119; return end - y > 5 ? path([[x, y], [Math.max(0, Math.min(W, x + slant)), y + (end - y) * .82]]) : null; }).filter(Boolean)); },
  // a row of wheels
  (d, W) => { const n = Math.max(2, Math.round(W / 112)), gap = W / n; return range(n).flatMap(j => { const P = d.int(5, 13); let q; do q = d.int(2, P - 1); while (common(P, q) > 1); const c = d.real(.5, 1.4), size = 56 / (P - q + c * q), l = range(q * 44 + 1).map(k => { const t = TAU * k / 44, u = (P - q) / q * t; return [gap * (j + .5) + size * ((P - q) * Math.cos(t) + c * q * Math.cos(u)), 60 + size * ((P - q) * Math.sin(t) - c * q * Math.sin(u))]; }); return range(Math.ceil((l.length - 1) / 11)).map(k => path(l.slice(k * 11, k * 11 + 12))); }); }];
function dayArt(day, lines, W, fresh) {   // fresh: { from, ago }, the strokes that are being drawn right now
  const d = dice('day ' + day), strokes = BANDS[Math.floor(d.next() * BANDS.length)](d, W), reach = k => k >= 9 ? strokes.length : Math.round(strokes.length * (1 - .7 ** k));
  const from = fresh ? reach(fresh.from) : 0, count = fresh ? Math.max(1, reach(lines.length) - from) : 1; let k = 0;
  const s = h('span.dayart', { 'aria-hidden': 'true' });
  s.innerHTML = `<svg viewBox="-2 -2 ${W + 4} 124" fill="none" stroke-linecap="round" stroke-linejoin="round">` + strokes.map((p, n) => {
    while (k < lines.length && n >= reach(k + 1)) k++;
    if (k >= lines.length) return `<path d="${p}"/>`;
    const c = lines[k].item ? inks(lines[k].item) : null, now = fresh && n >= from;
    return (now ? `<path d="${p}"/>` : '') + `<path class="on${now ? ' now' : ''}" pathLength="1" d="${p}" style="${c ? `--l:${c[4]};--d:${c[3]};` : ''}${now ? `animation-delay:${Math.round((n - from) / count * 1300 + 450 - fresh.ago)}ms` : ''}"/>`; }).join('') + '</svg>';
  return s;
}
let drawnDay = { day: '', n: 0, from: 0, at: 0 };
function dayBanner() {
  const day = iso(new Date()), start = midnight(new Date()).getTime(), l = doneLines().filter(x => x.at >= start), n = l.length;
  if (drawnDay.day !== day || n < drawnDay.n) drawnDay = { day, n, from: n, at: 0 }; else if (n > drawnDay.n) drawnDay = { day, n, from: Date.now() - drawnDay.at < 2300 ? drawnDay.from : drawnDay.n, at: Date.now() };
  const ago = Date.now() - drawnDay.at;
  return h('figure.day', {}, dayArt(day, l, innerWidth < 840 ? 460 : 1000, ago < 2300 ? { from: drawnDay.from, ago } : null),
    h('figcaption', {}, n ? h('a', { href: '#did' }, n === 1 ? '1 thing finished today' : n + ' things finished today') : 'Today’s drawing. Everything you finish inks in a piece of it.'));
}
/* A finished step: its cover draws itself once more, then goes up into the drawing of the day. */
const still = () => matchMedia('(prefers-reduced-motion:reduce)').matches || styleNow() === 'eink';
const redraw = el => { el.querySelectorAll('svg :is(path,circle,polygon,polyline)').forEach(p => p.setAttribute('pathLength', '1')); el.classList.add('drawing'); setTimeout(() => el.classList.remove('drawing'), 1100); };
function flyUp(el) {   // el: the cover, before the page changes
  if (!el || still()) return; const b = el.getBoundingClientRect(); if (!b.width) return;
  const c = el.cloneNode(true); c.classList.add('flying'); Object.assign(c.style, { left: b.left + 'px', top: b.top + 'px', width: b.width + 'px', height: b.height + 'px' }); redraw(c); document.body.append(c);
  setTimeout(() => { const t = $('.day .dayart')?.getBoundingClientRect(), seen = t && t.bottom > 0, x = seen ? t.left + t.width * (1 - .7 ** drawnDay.n) - b.left - b.width / 2 : 0, y = seen ? t.top + t.height / 2 - b.top - b.height / 2 : -24;
    c.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${x * .55}px,${y * .75}px) scale(1.25)`, opacity: 1, offset: .55 }, { transform: `translate(${x}px,${y}px) scale(.2)`, opacity: 0 }], { duration: 750, easing: 'ease-in-out' }).onfinish = () => c.remove(); }, 520);
  setTimeout(() => c.remove(), 2500);
}
function didWeeks() {   // [{ start, groups: [[title, id, [{ text, at }]]] }], the newest week first
  const lines = doneLines();
  const weeks = new Map();
  for (const x of lines) { const w = weekOf(x.at), k = x.item || ''; if (!weeks.has(w)) weeks.set(w, new Map()); const g = weeks.get(w); if (!g.has(k)) g.set(k, []); g.get(k).push(x); }
  return [...weeks].sort((a, b) => b[0] - a[0]).map(([start, g]) => ({ start, groups: [...g].sort((a, b) => !a[0] - !b[0] || b[1].length - a[1].length).map(([id, l]) => [id ? R[id].title : 'Other to-dos', id, l]) }));
}
function weekName(start) {
  const end = new Date(start); end.setDate(end.getDate() + 6); const day = d => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), last = new Date(weekOf(Date.now())); last.setDate(last.getDate() - 7);
  const range = day(start) + ' to ' + day(end), name = start === weekOf(Date.now()) ? 'This week' : start === last.getTime() ? 'Last week' : null;
  return [name || range, name ? range : ''];
}
const didText = l => l.map(w => { const [n, r] = weekName(w.start); return n + (r ? ` (${r})` : '') + '\n' + w.groups.map(([t, , x]) => '\n' + plain(t) + '\n' + x.map(y => '- ' + plain(y.text).replace(/\s*\n\s*/g, ' ')).join('\n')).join('\n'); }).join('\n\n');
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch { const t = h('textarea', { value: text, style: 'position:fixed;opacity:0' }); document.body.append(t); t.select(); const ok = document.execCommand('copy'); t.remove(); if (!ok) return toast('This browser did not allow copying'); }
  toast('Copied');
}
function didView() {
  const weeks = didWeeks(), shown = weeks.slice(0, weeksShown);
  return [h('div.head', {}, h('h1', {}, 'What I did'), shown.length > 1 ? h('button.btn', { onclick: () => copyText(didText(shown)) }, `Copy all ${shown.length} weeks`) : null),
    !weeks.length ? h('p.empty-note', {}, 'Finished steps and to-dos are listed here week by week, ready to copy for a meeting or a report. Tick something off and it shows up.') : null,
    shown.map(w => { const [name, range] = weekName(w.start); return h('section.shelf.did', {}, h('div.bh', {}, h('h2', {}, name), range ? h('span', {}, range) : null, h('button.btn', { 'aria-label': 'Copy ' + name, onclick: () => copyText(didText([w])) }, 'Copy')),
      h('div.dayrow7', {}, [...new Set(w.groups.flatMap(g => g[2]).map(x => iso(new Date(x.at))))].sort().map(d => { const l = w.groups.flatMap(g => g[2]).filter(x => iso(new Date(x.at)) === d).sort((a, b) => a.at - b.at); return h('figure.day.mini7', {}, dayArt(d, l, 300), h('figcaption', {}, asDate(d).toLocaleDateString(undefined, { weekday: 'long' }))); })),
      h('div.didlist', {}, w.groups.map(([title, id, l]) => h('div.didone', {}, h('h3', {}, id ? h('a', { href: '#i/' + id }, rich(title, true)) : title),
        h('ul', {}, l.map(x => h('li', {}, h('span', {}, rich(x.text)), undoneButton(x.id, x.text), h('time', {}, new Date(x.at).toLocaleDateString(undefined, { weekday: 'short' }))))))))); }),
    weeks.length > shown.length ? h('button.btn.older', { 'data-key': 'older', onclick: () => { weeksShown += 8; render('older'); } }, 'Show earlier weeks') : null];
}

// ---------- the week ----------
function planDays(id, l) {
  const old = R[id].days || '', n = [...new Set(l)].sort().join(''); if (n === [...old].sort().join('')) return render();
  set(id, { days: n.length === 7 ? '' : n }, false); render();
  toast(plain(R[id].title) + ': ' + daysText(R[id]).replace(/^(Every|Weekdays|Weekends)/, s => s.toLowerCase()), 'Undo', () => { set(id, { days: old }, false); render(); });
}
function weekCard(i, day) {   // day: the column it is in, or null in the row of all projects
  const l = daysOf(i), without = l.filter(d => d !== day);
  const name = h('button.wname', { 'data-key': `w${day ?? 'all'}${i.id}`, 'aria-haspopup': 'menu', 'aria-label': `${i.title}: ${daysText(i)}. Choose days`, onclick: () => { if (card.dataset.moved) return; menuPop(name, [...WEEK.map(d => [dayName(d), () => planDays(i.id, l.includes(d) ? l.filter(x => x !== d) : [...l, d]), l.includes(d)]), ['Every day', () => planDays(i.id, []), !l.length], ['Open the project', () => go('#i/' + i.id)]]); } },
    h('span', {}, rich(i.title, true)), day == null ? h('small', {}, daysText(i)) : null);
  const card = h('div.wcard', { style: `--light:${inks(i.id)[4]};--deep:${inks(i.id)[3]}`, onpointerdown: e => { if (e.button || e.target.closest('.del') || (e.pointerType !== 'mouse' && !e.target.closest('.grip'))) return; carry(e, card, i, day); } },
    h('span.pip'), name, day == null ? null : h('button.x.del', { 'aria-label': `Take ${i.title} off ${dayName(day)}`, title: 'Remove from this day', onclick: () => planDays(i.id, without) }, icon('close', 15)), h('span.x.grip', { 'aria-hidden': 'true' }, icon('grip', 15)));
  return card;
}
function carry(e, card, i, day) {   // drag a project onto a day
  const x0 = e.clientX, y0 = e.clientY, b = card.getBoundingClientRect(); let ghost = null, over = null, at = null, timer = 0;
  if (e.pointerType !== 'mouse') e.preventDefault();
  const mark = el => { if (el === over) return; over?.classList.remove('over'); over = el; over?.classList.add('over'); };
  const look = () => mark(document.elementFromPoint(at.clientX, at.clientY)?.closest('[data-drop]') || null);
  const move = m => {
    if (!ghost) { if (Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return; dragging = true; ghost = card.cloneNode(true); ghost.classList.add('ghost'); ghost.style.width = b.width + 'px'; $('#main').append(ghost); card.classList.add('held'); card.dataset.moved = '1';
      timer = setInterval(() => { const s = at.clientY < 70 ? -9 : at.clientY > innerHeight - 90 ? 9 : 0; if (s) { scrollBy(0, s); look(); } }, 16); }
    at = m; ghost.style.left = b.left + m.clientX - x0 + 'px'; ghost.style.top = b.top + m.clientY - y0 + 'px'; look();
  };
  const stop = ev => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', stop); removeEventListener('pointercancel', stop); clearInterval(timer);
    if (!ghost) return;
    dragging = false; ghost.remove(); card.classList.remove('held'); setTimeout(() => { delete card.dataset.moved; });
    const to = ev.type === 'pointerup' ? over?.dataset.drop : null; mark(null); if (to == null) return pending ? render() : null;
    const l = daysOf(R[i.id]).filter(d => d !== day); planDays(i.id, to === 'all' ? l : [...l, Number(to)]);
  };
  addEventListener('pointermove', move); addEventListener('pointerup', stop); addEventListener('pointercancel', stop);
}
function weekView() {
  const l = all('item', i => i.status === 'active' && alive(i.sec) && R[i.sec].kind !== 'paper').sort((a, b) => (b.touched || 0) - (a.touched || 0)), today = new Date().getDay();
  return [h('div.head', {}, h('h1', {}, 'Week')),
    !l.length ? h('p.empty-note', {}, 'Add a project first. Then you can choose here which days Home shows it.') : [
      h('section.wtray', { 'data-drop': 'all' }, h('p.sub', {}, 'Drag a project onto each day you want to work on it, or press it to choose. Projects with no days show every day.'), h('div.wcards', {}, l.map(i => weekCard(i, null)))),
      h('div.week', {}, WEEK.map(d => { const on = l.filter(i => daysOf(i).includes(d)); return h('section.wday', { 'data-drop': d, class: d === today ? 'today' : '' }, h('h2', {}, dayName(d), d === today ? h('small', {}, 'Today') : null), h('div.wcards', {}, on.map(i => weekCard(i, d)))); }))]];
}

// ---------- home ----------
function nowView() {
  const { list, fits } = candidates(), open = i => !['done', 'paused', 'read'].includes(i.status);
  const inbox = all('entry', e => e.group === 'inbox').sort(byOrder).sort((a, b) => !!a.done - !!b.done), hot = urgent();
  const rank = e => e.done ? 9e3 : e.due && daysTo(e.due) <= 3 ? daysTo(e.due) - 1e5 : e.star ? 0 : 1;   // due soon, then priorities, then the rest in your own order
  const jobs = [...hot, ...inbox.map(e => ({ e }))].sort((a, b) => rank(a.e) - rank(b.e));
  const suits = e => e.done || !e.time || e.time <= have, tooLong = jobs.filter(x => !suits(x.e)).length;
  const near = d => d && daysTo(d) <= 30, live = id => alive(id) && alive(R[id].sec) && open(R[id]);
  const due = [...all('item', i => near(i.due)).filter(i => live(i.id)).map(i => ({ d: i.due, i, text: i.title, sub: i.authors || i.next || '' })),
    ...all('item', i => i.next && near(i.nextDue)).filter(i => live(i.id)).map(i => ({ d: i.nextDue, i, text: i.next, sub: i.title })),
    ...all('entry', e => !e.done && near(e.due)).map(e => ({ e, id: /^next:/.test(e.group) ? e.item : alive(e.group) ? R[e.group].item : null })).filter(x => x.id && live(x.id)).map(({ e, id }) => ({ d: e.due, i: { id, ...R[id] }, text: e.text, sub: R[id].title }))]
    .sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : 0);
  const waiting = list.filter(i => i.wait), stale = list.filter(i => !i.wait && Date.now() - (i.touched || 0) > 21 * DAY).sort((a, b) => a.touched - b.touched);
  const time = h('div.seg', { role: 'group', 'aria-label': 'How long do you have?' }, [[30, '30 min'], [120, '2 hours'], [480, 'Full day'], [ANY, 'Any time']].map(([v, name]) => h('button', { 'aria-pressed': String(have === v), 'data-key': 't' + v, onclick: () => { have = v; LS.set('time', v); render('t' + v); } }, name)));
  const ready = list.filter(i => i.next && !i.wait), none = list.filter(i => !i.next && !i.wait).sort((a, b) => (b.touched || 0) - (a.touched || 0));
  const line = i => { const after = queue(i.id).length, tick = h('input', { type: 'checkbox', 'data-key': 'fin' + i.id, 'aria-label': 'Done: ' + plain(i.next), onchange: () => { flyUp(tick.closest('.job').querySelector('.cover')); finish(i.id); } });
    return h('li.job', { style: `--light:${inks(i.id)[4]};--deep:${inks(i.id)[3]}` }, tick, h('a.jobpic', { href: '#i/' + i.id, tabindex: -1, 'aria-hidden': 'true' }, cover(i.id, 'th')),
      h('div.jobtext', {}, h('div.what', {}, rich(i.next).filter(Boolean).map(p => p.nodeName === 'A' ? p : h('a', { href: '#i/' + i.id }, p))), h('p.from', {}, h('a', { href: '#i/' + i.id }, rich(i.title, true)), after ? h('span.more-steps', {}, after === 1 ? '1 step after this' : after + ' steps after this') : null)),
      h('div.jobside', {}, i.nextDue && nearest(i) === i.nextDue ? h('span', { class: daysTo(i.nextDue) <= 3 ? 'soon' : '' }, dueWords(i.nextDue)) : showDue(i) ? dueTag(i) : null, timeTag(i.id))); };
  const away = all('item', i => i.status === 'active' && alive(i.sec) && R[i.sec].kind !== 'paper' && !forToday(i)).sort(byOrder);
  const longer = ready.length - fits.length;
  const hero = fits.length ? h('section.hero.jobs', {}, h('div.gh', {}, h('h2', {}, have === ANY ? 'Everything you can do' : 'What fits'), h('span.n', {}, fits.length === 1 ? '1 step' : fits.length + ' steps')), h('ul', {}, fits.map(line)),
      longer ? h('button.longer', { onclick: () => { have = ANY; LS.set('time', ANY); render('t' + ANY); } }, longer === 1 ? '1 more needs longer' : longer + ' more need longer') : null)
    : h('section.hero.blank', {}, h('div.herotext', {}, h('p.next', {}, !list.length ? away.length ? 'Nothing planned for ' + dayName(new Date().getDay()) : 'Start with a project' : ready.length ? 'Nothing fits that time' : 'Write down a next step'),
        h('p.sub', {}, !list.length ? away.length ? 'Your projects are kept for other days. You can still bring one in for today, below.' : 'Add one, then write the first small thing to do. It will be waiting for you here.' : ready.length ? 'Pick a longer stretch, or break a next step into something smaller.' : 'Give a project its first small thing to do. It will be waiting for you here.'),
        h('div.acts', {}, h('a.btn.main', { href: '#s/' + (sections().find(s => s.kind === 'project')?.id || '') }, 'Go to projects'))));
  const left = inbox.filter(e => !e.done).length + hot.length;
  const quiet = l => h('ul.rows', {}, l.map(i => row(i, 'Last touched ' + ago(i.touched), [
    h('button.btn', { 'aria-label': 'Continue ' + i.title, onclick: () => { set(i.id, {}); render(); } }, 'Continue'),
    h('button.btn', { 'aria-label': 'Set aside ' + i.title, onclick: () => { set(i.id, { status: 'paused' }, false); render(); toast('Set aside', 'Undo', () => { set(i.id, { status: 'active' }, false); render(); }); } }, 'Set aside')])));
  return [isHidden('day') ? null : dayBanner(), h('div.head.home', {}, h('h1', {}, new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })), h('span.sub', {}, 'I have'), time),
    h('div.first', { class: isHidden('todo') && isHidden('rem') ? 'solo' : '' }, hero, h('div.sidecol', {}, isHidden('todo') ? null : h('section.panel.todos', { class: isFolded('todo') ? 'shut' : '' }, h('div.gh', {}, h('h2', {}, 'To-dos'), left ? h('span.n', {}, left + ' left') : null, foldButton('todo', 'To-dos')), isFolded('todo') ? null : [h('div.scroll', {}, jobs.filter(x => !x.e.done && suits(x.e)).map(({ e, i }) => entryRow(e, 'check', null, i))),
      tooLong ? h('button.longer', { onclick: () => { have = ANY; LS.set('time', ANY); render('t' + ANY); } }, tooLong === 1 ? '1 more needs longer' : tooLong + ' more need longer') : null,
      addLine('inbox', 'Add a to-do', v => { add({ t: 'entry', group: 'inbox', text: v }); render('inbox'); }), finished('inbox', inbox.filter(e => e.done))]), isHidden('rem') ? null : repeatPanel())),
    none.length ? h('details.none', { open: !ready.length }, h('summary', {}, none.length === 1 ? '1 project has no next step' : none.length + ' projects have no next step'), h('ul.rows', {}, none.map(i => row(i, i.stands || 'Last touched ' + ago(i.touched || i.m), [h('button.btn', { 'aria-label': 'Add a step to ' + i.title, onclick: () => askNext(i.id) }, 'Add a step')])))) : null,
    away.length ? h('details.none.away', { open: !list.length }, h('summary', {}, away.length === 1 ? '1 project is for other days' : away.length + ' projects are for other days'), h('ul.rows', {}, away.map(i => row(i, daysText(i), [showDue(i) ? dueTag(i) : null,
      h('button.btn', { 'aria-label': 'Show ' + i.title + ' today', onclick: () => { LS.set('pulled', { on: iso(new Date()), ids: [...pulledIn(), i.id] }); render(); } }, 'Show today')])))) : null,
    ...sections().map(s => { const all = items(s.id).filter(open), l = all.filter(i => s.kind === 'paper' || forToday(i)).sort((a, b) => (b.touched || 0) - (a.touched || 0)); if (!all.length) return s.kind === 'project' && !isHidden('s' + s.id) ? shelf(s.name, [], h('a.tile.first', { href: '#s/' + s.id }, h('div.pict', {}, icon('plus', 30)), h('span', {}, 'Add a project')), '#s/' + s.id) : null;
      return l.length ? part('s' + s.id, s.name, l.length, '#s/' + s.id, b => shelf(s.name, l, null, '#s/' + s.id, b)) : null; }),
    h('div.pair', {},
      due.length ? part('due', 'Coming up', due.length, null, b => block('Coming up', null, b, h('ul.rows', {}, due.map(x => h('li.row', {}, h('span.pict', {}, emblem(x.i.id)), h('div.t', {}, h('a', { href: '#i/' + x.i.id }, rich(x.text, true)), x.sub ? h('p', {}, rich(x.sub, true)) : null), h('div.side', {}, dueTag({ due: x.d }))))))) : null,
      waiting.length ? part('wait', 'Waiting on others', waiting.length, null, b => block('Waiting on others', null, b, h('ul.rows', {}, waiting.map(i => row(i, i.wait, ''))))) : null),
    stale.length ? part('quiet', 'Gone quiet', stale.length, null, b => block('Gone quiet', 'Untouched for over three weeks', b, quiet(stale.slice(0, 3)), stale.length > 3 ? h('details', {}, h('summary', {}, `${stale.length - 3} more`), quiet(stale.slice(3))) : null)) : null];
}

// ---------- sections ----------
const LISTS = {
  project: { one: 'project', shown: [['active', '']], hidden: [['paused', 'Set aside'], ['done', 'Finished']], empty: 'No projects here yet. Type a name to add one. It starts with places for to-dos, calculations and results.' },
  paper:   { one: 'paper', shown: [['reading', 'Reading now'], ['toread', 'To read']], hidden: [['read', 'Read']], empty: 'No papers here yet. Type a title above, or just an arXiv number or link, and the title, authors and abstract are filled in for you.' },
  prep:    { one: 'entry', shown: [['active', '']], hidden: [['paused', 'Set aside'], ['done', 'Finished']], empty: 'Type a name to add one, then give it a date and a list of things to prepare.' } };
const STATUS = { project: [['active', 'Active'], ['paused', 'Set aside'], ['done', 'Finished']], paper: [['toread', 'To read'], ['reading', 'Reading'], ['read', 'Read']] };
STATUS.prep = STATUS.project;
const statusName = id => STATUS[R[R[id].sec].kind].find(([v]) => v === R[id].status)?.[1] || 'Status';
function setStatus(id, status) {
  const old = R[id].status; if (old === status) return;
  set(id, { status }); render('st' + id);
  toast((R[R[id].sec].kind === 'paper' ? 'Marked as ' : 'Status: ') + statusName(id).toLowerCase(), 'Undo', () => { set(id, { status: old }); render(); });
}
function statusSelect(id) {
  const b = h('button.field-btn', { 'data-key': 'st' + id, 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `Status of ${R[id].title}: ${statusName(id)}`,
    onclick: () => menuPop(b, STATUS[R[R[id].sec].kind].map(([v, n]) => [n, () => setStatus(id, v), R[id].status === v])) }, statusName(id), icon('down', 15));
  return b;
}
function sectionView(id) {
  if (!alive(id)) return missing();
  const s = R[id], L = LISTS[s.kind], list = items(id).sort((a, b) => (a.due || '9') < (b.due || '9') ? -1 : (a.due || '9') > (b.due || '9') ? 1 : (b.touched || 0) - (a.touched || 0));
  const rows = l => h('ul.rows', {}, l.map(i => s.kind === 'paper' ? row(i, undefined, [statusSelect(i.id)]) : row(i)));
  const adder = h('div.panel.adder', {}, addLine('new', `Add ${L.one === 'entry' ? 'to ' + s.name : 'a ' + L.one}`, v => { const n = newItem(id, v); s.kind === 'paper' ? render('new') : go('#i/' + n); }));
  const live = list.filter(i => i.status === 'active');
  return [h('div.head', {}, h('h1', {}, s.name), h('button.btn', { onclick: () => sectionDialog(id) }, 'Edit section')), adder,
    !list.length ? h('p.empty-note', {}, L.empty) : null,
    s.kind === 'paper' ? L.shown.map(([st, name]) => { const l = list.filter(i => i.status === st); return l.length ? block(name, null, rows(l)) : null; }) : h('div.tiles', {}, live.map(tile)),
    L.hidden.map(([st, name]) => { const l = list.filter(i => i.status === st); return l.length ? h('details', {}, h('summary', {}, `${name} (${l.length})`), rows(l)) : null; })];
}
const missing = () => [h('h1', {}, 'This is no longer here'), h('p.empty-note', {}, 'It was deleted, perhaps on another device.'), h('a.btn', { href: '#now' }, 'Go to Home')];

// ---------- one item ----------
function toStep(item, id, now) {   // turn a to-do into a step: right now (the current one waits behind it), or after all the others
  const old = lead(item), it = R[id]; let made = null;
  if (now || !old.text) {
    if (old.text) { made = behind(item, old); const first = queue(item).find(e => e.id !== made); if (first) set(made, { order: first.order - 1000 }); }
    setLead(item, it);
  } else made = behind(item, it);
  set(id, { del: true }); render();
  toast(now || !old.text ? 'This is now the next step' : 'Added as the last step', 'Undo', () => { if (made) set(made, { del: true }); setLead(item, old); set(id, { del: false }); render(); });
}
function stepMenu(btn, item, id) { R[item].next ? menuPop(btn, [['Do it now', () => toStep(item, id, true)], ['Do it after the other steps', () => toStep(item, id, false)]]) : toStep(item, id, true); }
function reorder(id, before, after) {   // place an entry between two others
  const a = R[before]?.order, b = R[after]?.order, now = R[id].order, made = R[id].made ?? now;
  if (a == null && b == null) return;
  const order = a == null ? b - 1000 : b == null ? a + 1000 : (a + b) / 2;
  if (a != null && b != null && b - a < .01) { const l = entries(R[id].group).filter(e => e.id !== id), k = l.findIndex(e => e.id === after); l.splice(k, 0, { id }); const from = Math.min(...l.map(e => R[e.id].order)); l.forEach((e, n) => set(e.id, { made: R[e.id].made ?? R[e.id].order, order: from + n * 10 })); }
  else set(id, { order, made });
}
let dragging = false;
function nudge(id, d) {
  const item = R[id].t === 'item' ? id : /^next:/.test(R[id].group) ? R[id].item : null;
  if (item) {
    const l = [item, ...queue(item).map(e => e.id)], k = l.indexOf(id), to = k + d; if (to < 0 || to >= l.length) return;
    l.splice(k, 1); l.splice(to, 0, id); return render('mv' + orderSteps(item, l, id));
  }
  const l = entries(R[id].group).filter(e => !!e.done === !!R[id].done).map(e => e.id), k = l.indexOf(id), to = k + d;
  if (to < 0 || to >= l.length) return;
  d < 0 ? reorder(id, l[to - 1], l[to]) : reorder(id, l[to], l[to + 1]); render('mv' + id);
}
function grip(e, rowEl) {
  return h('button.x.grip', { 'data-key': 'mv' + e.id, 'aria-label': `Move: ${e.text}. Drag, or use the up and down arrow keys`, title: 'Drag to reorder',
    onkeydown: ev => { const d = { ArrowUp: -1, ArrowDown: 1 }[ev.key]; if (d) { ev.preventDefault(); nudge(e.id, d); } },
    onpointerdown: ev => {
      if (ev.button) return; ev.preventDefault(); const row = rowEl(), g = ev.currentTarget, near = o => row.parentElement.contains(o) && o.classList?.contains('ent') && (row.dataset.step ? o.dataset.step === row.dataset.step : R[o.dataset.id]?.group === R[e.id].group) && o.classList.contains('done') === row.classList.contains('done');
      g.setPointerCapture(ev.pointerId); dragging = true; row.classList.add('drag'); let moved = false, dy = 0;
      // the held line follows the pointer. In the page itself its neighbours move around it, because moving the line would end the drag.
      const top = o => o.offsetTop, zero = () => row.getBoundingClientRect().top - dy - top(row), from = ev.clientY - row.getBoundingClientRect().top;
      const calm = matchMedia('(prefers-reduced-motion:reduce)').matches || styleNow() === 'eink';
      const slide = (o, was) => calm || o.animate([{ transform: `translateY(${was - top(o)}px)` }, { transform: 'none' }], { duration: 160, easing: 'ease-out' });
      const swap = (o, put) => { const was = top(o); put(); slide(o, was); moved = true; };
      const onMove = m => {
        const z = zero(), l = [...row.parentElement.children].filter(o => o === row || near(o)), end = l[l.length - 1];
        const at = Math.max(top(l[0]) - 8, Math.min(m.clientY - from - z, top(end) + end.offsetHeight - row.offsetHeight + 8)), foot = at + row.offsetHeight;   // a neighbour gives way once the edge coming towards it passes its middle
        for (let o; (o = row.nextElementSibling) && near(o) && foot > top(o) + o.offsetHeight / 2;) swap(o, () => row.before(o));
        for (let o; (o = row.previousElementSibling) && near(o) && at < top(o) + o.offsetHeight / 2;) swap(o, () => row.after(o));
        dy = at - top(row); row.style.setProperty('--dy', dy + 'px');
      };
      const end = () => { g.removeEventListener('pointermove', onMove); g.removeEventListener('pointerup', end); g.removeEventListener('pointercancel', end); dragging = false; row.classList.remove('drag');
        const p = row.previousElementSibling, n = row.nextElementSibling; let id = e.id;
        if (moved && row.dataset.step) id = orderSteps(row.dataset.step, [...row.parentElement.children].map(o => o.dataset.id), id); else if (moved) reorder(e.id, near(p || document.body) ? p.dataset.id : null, near(n || document.body) ? n.dataset.id : null); if (moved || pending) render();
        const now = document.querySelector(`.ent[data-id="${id}"]`); if (now && dy && !calm) now.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 160, easing: 'ease-out' }); };
      g.addEventListener('pointermove', onMove); g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
    } }, icon('grip', 16));
}
const dueWords = d => (daysTo(d) < 0 ? 'Was due ' : 'Due ') + dueText(d).replace(/^(Today|Tomorrow|Yesterday)$/, s => s.toLowerCase());
const dueButton = (d, pick) => { const b = h('button', { class: daysTo(d) <= 3 ? 'soon' : '', 'aria-label': 'Deadline: ' + dueText(d), onclick: () => calendarPop(b, d, pick, true) }, dueWords(d)); return b; };
const timeName = v => TIMES.find(([t]) => t === v)?.[1];
function entryRow(e, kind, item, home) {   // home: the project it belongs to, when a project's to-do is shown on the front page
  const check = kind === 'check', open = check && !e.done;
  const done = h('input', { type: 'checkbox', checked: !!e.done, 'data-key': 'c' + e.id, 'aria-label': 'Done: ' + e.text, onchange: () => { set(e.id, { done: done.checked, doneAt: done.checked ? Date.now() : null }); render('c' + e.id);
    if (done.checked) toast(home ? 'Done, in ' + plain(home.title) : 'Done', 'Undo', () => { set(e.id, { done: false, doneAt: null }); render(); }); } });
  const can = item && open, del = () => remove(e.id, 'Entry');
  const star = () => { set(e.id, { star: !R[e.id].star }); render('st' + e.id); };
  const setDue = btn => calendarPop(btn, e.due, x => { set(e.id, { due: x }); render('mo' + e.id); }, true);
  const setTime = btn => menuPop(btn, [...TIMES, [null, 'Not sure']].map(([t, n]) => [n, () => { set(e.id, { time: t }); render('mo' + e.id); }, (e.time ?? null) === t]));
  const more = h('button.x.more', { 'data-key': 'mo' + e.id, 'aria-label': 'Options for: ' + e.text, 'aria-haspopup': 'menu', onclick: () => menuPop(more, [
    ...(open ? [[e.star ? 'Remove priority' : 'Make it a priority', star], [e.due ? 'Change the deadline' : 'Set a deadline', () => setDue(more)], ['How long it takes', () => setTime(more)]] : kind === 'step' ? [[e.due ? 'Change the deadline' : 'Set a deadline', () => setDue(more)]] : []),
    ...(can ? R[item].next ? [['Do it now', () => toStep(item, e.id, true)], ['Do it after the other steps', () => toStep(item, e.id, false)]] : [['Do this next', () => toStep(item, e.id, true)]] : []),
    ...(kind === 'note' ? [] : [['Add a link', () => linkDialog(e.id, 'text')]]),
    ...(home ? [['Open the project', () => go('#i/' + home.id)]] : [['Move up', () => nudge(e.id, -1)], ['Move down', () => nudge(e.id, 1)]]), ['Delete', del]]) }, icon('dots', 18));
  const tags = (open && (home || e.due || e.time)) || (kind === 'step' && e.due) ? h('div.tags', {}, home ? h('a.proj', { href: '#i/' + home.id }, rich(home.title, true)) : null,
    e.due ? dueButton(e.due, x => { set(e.id, { due: x }); render('mo' + e.id); }) : null,
    check && timeName(e.time) ? h('button', { 'aria-label': 'Takes ' + timeName(e.time), onclick: ev => setTime(ev.currentTarget) }, timeName(e.time)) : null) : null;
  const text = editable(e.id, 'text', { label: 'text', multi: true, empty: 'Empty', required: 'Empty' });
  const row = h('div.ent', { class: kind === 'note' ? 'note' : check ? 'todo' + (e.done ? ' done' : '') : '', 'data-id': e.id, 'data-step': kind === 'step' ? e.item : null }, check ? done : kind === 'step' ? h('span.no', { 'aria-hidden': 'true' }) : null,
    tags ? h('div.enttext', {}, text, tags) : text,
    kind === 'note' ? h('span.when', {}, dateText(e.made ?? e.order)) : kind === 'step' ? timeTag(e.id) : null,
    h('div.tools', {}, can ? h('button.donext', { title: 'Make this a next step', 'aria-haspopup': 'menu', onclick: ev => stepMenu(ev.currentTarget, item, e.id) }, 'Do next') : null,
      home ? null : grip(e, () => row), open ? h('button.x.star', { 'data-key': 'st' + e.id, class: e.star ? 'on' : '', 'aria-pressed': String(!!e.star), title: e.star ? 'Remove priority' : 'Make it a priority', 'aria-label': 'Priority: ' + e.text, onclick: star }, icon('star', 17)) : null,
      kind !== 'note' ? null : h('button.x.del', { 'aria-label': 'Delete: ' + e.text, onclick: del }, icon('close', 16)), more));
  return row;
}
const finished = (key, l, item) => l.length ? h('details', { class: 'fin fin-' + key }, h('summary', {}, l.length + ' finished'), [...l].sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)).map(e => entryRow(e, 'check', item))) : null;
function urgent() {   // to-dos inside open projects that are a priority, or due within three days
  return all('entry', e => !e.done && (e.star || (e.due && daysTo(e.due) <= 3)) && alive(e.group) && R[e.group].t === 'group' && R[e.group].kind === 'check').map(e => ({ e, i: { id: R[e.group].item, ...R[R[e.group].item] } }))
    .filter(({ e, i }) => alive(i.id) && alive(i.sec) && !['done', 'paused', 'read'].includes(i.status) && (forToday(i) || (e.due && daysTo(e.due) <= 3))).sort((a, b) => (a.e.due || '9') < (b.e.due || '9') ? -1 : (a.e.due || '9') > (b.e.due || '9') ? 1 : byOrder(a.e, b.e));
}
function itemView(id) {
  if (!alive(id) || !alive(R[id].sec)) return missing();
  const i = R[id], sec = R[i.sec], paper = sec.kind === 'paper', link = safeLink(i.link);
  const fact = (k, el) => h('div', {}, h('span.k', {}, k), el), no = paper && paperNo(id);
  if (no && !i.abstract && !asked.has(id + no)) setTimeout(() => fillPaper(id, true));   // papers added earlier, or while offline
  const dueName = paper ? 'Read by' : sec.kind === 'prep' ? 'Happens on' : 'Due', done = i.status === (paper ? 'read' : 'done');
  const log = all('log', l => l.item === id).sort((a, b) => b.order - a.order);
  const group = g => { const l = entries(g.id), check = g.kind === 'check'; return h('section.grp', {},
    h('div.gh', {}, h('h2', {}, editable(g.id, 'name', { label: 'group name', required: 'Untitled', empty: 'Untitled', plain: true })), check && l.length ? h('span.n', {}, `${l.filter(e => e.done).length} of ${l.length}`) : null,
      h('button.x', { 'aria-label': 'Delete group ' + g.name, onclick: () => remove(g.id, 'Group') }, icon('close', 16))),
    h('div.panel', {}, l.filter(e => !check || !e.done).map(e => entryRow(e, g.kind, paper ? null : id)),
      addLine('g' + g.id, check ? 'Add one' : 'Add a note, $maths$ works', v => { add({ t: 'entry', group: g.id, text: v }); render('g' + g.id); }), check ? finished(g.id, l.filter(e => e.done), paper ? null : id) : null)); };
  return [h('header.album', {}, h('div.pict', {}, cover(id), h('button.round.swap', { 'aria-label': 'Change cover', title: 'Change cover', 'data-key': 'art', 'aria-haspopup': 'menu', onclick: e => coverMenu(e.currentTarget, id) }, icon('art', 17))),
      h('div.meta', {}, h('a.in', { href: '#s/' + i.sec }, sec.name), h('h1', {}, editable(id, 'title', { label: 'title', required: 'Untitled', empty: 'Untitled' })),
        h('div.stands', {}, editable(id, 'stands', { label: paper ? 'reason' : 'where it stands', multi: true, empty: paper ? 'Why do you want to read this?' : 'Where does it stand? One line for future you' })),
        h('div.acts', {}, link ? h('a.btn', { href: link, target: '_blank', rel: 'noopener noreferrer', class: paper ? 'main' : '' }, paper ? 'Open paper' : 'Open link') : null,
          h('button.btn', { onclick: () => setStatus(id, done ? (paper ? 'toread' : 'active') : paper ? 'read' : 'done') }, done ? null : icon('tick', 17), done ? (paper ? 'Back to reading list' : 'Make active again') : paper ? 'Mark as read' : 'Mark as finished'), statusSelect(id),
          no && !i.abstract ? h('button.btn', { disabled: asking.has(id), onclick: () => { fillPaper(id); render(); } }, asking.has(id) ? 'Getting details…' : 'Get title and abstract') : null))),
    paper ? null : h('section.nextup', {}, h('span.k', {}, queue(id).length ? 'Next steps' : 'Next step'), h('div.steps', {}, firstStep(id), queue(id).map(e => entryRow(e, 'step'))),
      i.next || queue(id).length ? addLine('step', queue(id).length ? 'Add another step' : 'Add the step after this one', v => { addStep(id, v); render('step'); }) : null,
      log.length ? h('details.fin.steplog', {}, h('summary', {}, `Finished steps (${log.length})`), h('ul.log', {}, log.map(l => h('li', {}, h('time', {}, dateText(l.order)), h('span', {}, rich(l.text)), undoneButton(l.id, l.text))))) : null),
    h('div.facts', {}, fact(dueName, dateField(id, dueName)),
      paper ? fact('Authors', editable(id, 'authors', { label: 'authors', empty: 'Add authors' })) : fact('Waiting on', editable(id, 'wait', { label: 'waiting on', empty: 'Nobody' })),
      fact('Link', editable(id, 'link', { label: 'link', empty: 'Paste a link', after: () => { if (paper) fillPaper(id); setTimeout(softRender, 150); } })),
      paper ? null : h('div.wide', {}, h('span.k', {}, 'Show on Home'), dayPicker(id))),
    paper && i.abstract ? h('section.grp.abs', {}, h('div.gh', {}, h('h2', {}, 'Abstract')), h('div.panel', {}, editable(id, 'abstract', { label: 'abstract', multi: true, empty: 'Paste the abstract' }))) : null,
    h('div.lists', {}, groups(id).map(group)),
    h('div.acts.foot', {}, h('button.btn', { onclick: () => groupDialog(id) }, icon('plus', 17), 'Add a list'), h('button.btn.quiet', { onclick: () => remove(id, 'Entry', '#s/' + i.sec) }, 'Delete ' + (paper ? 'paper' : sec.kind === 'project' ? 'project' : 'this')))];
}

// ---------- settings ----------
const HELP = `:root            --g1, --g2 background colors, --ink text, --soft and --faint
                 quieter text, --bg base, --on main button
nav              sidebar            .topbar   back, forward and search
.shelf           a titled block     .strip    a sideways row of covers
.tile            one cover card     .cover    the cover itself
.row             one list row       .panel    box around a list
.album           top of a project   .nextup   next step box
.btn, .btn.main  buttons            .chip     small choice buttons
#amb             colored background .pop      small menus and the calendar`;
const EXAMPLE = `/* Example: change anything here */
.tile .cover { border-radius: 50%; }
h2 { letter-spacing: 0; }
.panel { border: 1px solid rgba(var(--g), .15); }
`;
function settingsView() {
  const l = look();
  const line = (name, note, ...el) => h('div.set', {}, h('div', {}, h('b', {}, name), note ? h('p', {}, note) : null), h('div.val', {}, el));
  const choose = (key, name, opts) => h('div.chips', { role: 'group', 'aria-label': name }, opts.map(([v, t]) => h('button.chip', { 'aria-pressed': String(l[key] === v), 'data-key': key + v, onclick: () => { setLook({ [key]: v }); render(key + v); } }, t)));
  const slide = (key, name, min, max) => { const out = h('output', {}, l[key] + '%'), i = h('input', { type: 'range', min, max, step: 5, 'aria-label': name, oninput: () => { out.textContent = i.value + '%'; setLook({ [key]: Number(i.value) }); } }); i.value = l[key]; return [i, out]; };
  const flip = (key, name, invert) => { const i = h('input.switch', { type: 'checkbox', role: 'switch', checked: invert ? !l[key] : !!l[key], 'aria-label': name, onchange: () => setLook({ [key]: invert ? !i.checked : i.checked }) }); return i; };
  const color = (key, name, start) => { const i = h('input', { type: 'color', value: hexOk(l[key]) || start, 'aria-label': name, oninput: () => setLook({ [key]: i.value }) }); return i; };
  const note = h('p.hint', { role: 'status' });
  const say = () => { const t = ta.value.replace(/\/\*[\s\S]*?\*\//g, ''), d = t.split('{').length - t.split('}').length; note.textContent = safeMode ? 'Safe mode: your CSS is switched off while ?safe is in the address.' : d > 0 ? 'A closing } is missing, so some rules may not apply.' : d < 0 ? 'There is one } too many, so some rules may not apply.' : ''; };
  const ta = h('textarea.code', { spellcheck: 'false', autocapitalize: 'none', rows: 14, 'aria-label': 'Your CSS', placeholder: '.tile .cover { border-radius: 50%; }', oninput: () => { setLook({ css: ta.value }); say(); } });
  ta.value = l.css; say();
  const full = h('pre.code', {}, 'Loading…');
  const reset = () => { const old = myLook && { ...myLook }; if (!old) return toast('Everything is already at its default.'); LS.del('theme'); setLook(Object.fromEntries(Object.keys(LOOK).map(k => [k, null]))); render(); toast('Look reset', 'Undo', () => { setLook(old); render(); }); };
  return [h('div.head', {}, h('h1', {}, 'Settings'), h('button.btn', { onclick: reset }, 'Reset the look')),
    block('Style', 'Everything on this page except your data is for this device only', h('div.themes', { role: 'group', 'aria-label': 'Style' }, Object.entries(STYLES).map(([k, s]) =>
      h('button.themepick', { 'aria-pressed': String(l.style === k), 'data-key': 'style' + k, onclick: () => setStyle(k) },
        h('span.pv', { class: 'pv-' + k, 'aria-hidden': 'true' }, h('i.pn', {}, h('i'), h('i')), h('i.pc'), h('b', {}, 'Aa'), h('i.pt'), h('i.pb')), h('span.tn', {}, s.name), h('span.ts', {}, s.note))))),
    block('Colors', 'Work with every style', h('div.swatches', { role: 'group', 'aria-label': 'Colors' }, Object.entries(THEMES).map(([k, t]) => { const [p, q] = t.show || t.blobs;
        return h('button.swatch', { 'aria-pressed': String(l.theme === k), 'data-key': 'theme' + k, onclick: () => setTheme(k) }, h('span.sw', { 'aria-hidden': 'true', style: `background:linear-gradient(135deg,${p} 0 34%,${q} 34% 58%,${t.view[0]} 58%)` }), h('span', {}, t.name)); })),
      cssFights(l.css) && !safeMode ? h('div.fight', {}, h('p', {}, 'Your own CSS below also sets the background color, so it hides the colors you pick here.'), h('button.btn', { onclick: () => {
        const old = l.css, css = old.replace(/[ \t]*--(g[12]|bg)\s*:[^;}]*;?[ \t]*(\/\*[^*]*\*\/)?[ \t]*\n?/g, '').replace(/#amb\s*\{[^}]*\}[ \t]*\n?/g, '').replace(/:root\s*\{\s*\}\s*/g, '').trim();
        setLook({ css }); render(); toast('Removed those lines from your CSS', 'Undo', () => { setLook({ css: old }); render(); }); } }, 'Remove those lines')) : null),
    block('Adjust', 'Picking another style or color set clears most of these', h('div.panel.sets', {},
      THEMES[l.theme].mode ? null : line('Mode', '', choose('mode', 'Mode', [['dark', 'Dark'], ['light', 'Light'], ['system', 'Match device']])),
      line(l.style === 'glass' ? 'Background' : 'Main color', 'Where it comes from', choose('bg', 'Background', [...(THEMES[l.theme].blobs ? [['theme', 'Color set']] : []), ['cover', 'Project cover'], ['color', 'One color'], ['plain', 'None']]), l.bg === 'color' ? color('color', 'Background color', LOOK.color) : null),
      l.bg === 'plain' || l.style !== 'glass' ? null : line('Background strength', '', slide('glow', 'Background strength', 10, 200)),
      l.bg === 'plain' || l.style !== 'glass' ? null : line('Moving background', '', flip('still', 'Moving background', true)),
      l.bg === 'plain' || l.bg === 'color' || l.style !== 'glass' ? null : line('Follow the time of day', 'Warm in the morning, blue at night', flip('clock', 'Follow the time of day')),
      l.bg === 'plain' || l.style !== 'glass' ? null : line('How many blobs', '', choose('count', 'How many blobs', [[2, '2'], [4, '4'], [6, '6'], [9, '9']])),
      l.bg === 'plain' || l.style !== 'glass' ? null : line('Speed', '', slide('speed', 'Background speed', 25, 400)),
      line('Main buttons', 'Color of buttons like Done', l.button ? [color('button', 'Main button color', '#f6f4f8'), h('button.chip', { onclick: () => { setLook({ button: null }); render(); } }, 'Use default')] : h('button.chip', { onclick: () => { setLook({ button: '#7fe3da' }); render(); } }, 'Pick a color')),
      line('Font', '', choose('font', 'Font', [['auto', 'From style'], ['geist', 'Geist'], ['system', 'Device'], ['serif', 'Serif'], ['mono', 'Mono']])),
      line('Text size', '', slide('size', 'Text size', 80, 130)),
      line('Cover size', '', slide('covers', 'Cover size', 70, 160)),
      line('Corners', '', choose('corners', 'Corners', [['auto', 'From style'], ['square', 'Square'], ['round', 'Round']])))),
    block('Home', 'Parts to show. You can also fold any of them on Home itself', h('div.panel.sets', {}, homeParts().map(([key, name]) => line(name, '', h('input.switch', { type: 'checkbox', role: 'switch', checked: !isHidden(key), 'aria-label': 'Show ' + name + ' on Home', onchange: e => homeSet('hide', key, !e.target.checked) }))))),
    block('App icon', 'For the taskbar, dock and home screen', h('div.panel.icons', {},
      h('div.iconrow', { role: 'group', 'aria-label': 'App icon' }, Object.entries(ICONS).map(([k, name]) => h('button.iconpick', { 'aria-pressed': String(iconName() === k), 'data-key': 'icon' + k, onclick: () => { setLook({ icon: k }); render('icon' + k); } }, h('img', { src: `icons/${k}.svg`, alt: '', width: 40, height: 40 }), h('span', {}, name)))),
      h('p.hint', {}, 'The logo and browser tab change right away. The icon on your taskbar or home screen is only read when Slate is installed. On a computer: choose an icon, uninstall Slate without deleting its data, then install it again. On an iPad or iPhone: open Slate in Safari, choose the icon there, and add it to the home screen from there. Removing the old one also removes its data on that device, so you will need your access token to set up sync again.'))),
    block('Your own CSS', 'Added on top of the app’s style sheet, live as you type', ta, note,
      h('div.acts', { style: 'margin-top:.75rem' }, h('button.btn', { onclick: () => { ta.value += (ta.value.trim() ? '\n\n' : '') + EXAMPLE; ta.dispatchEvent(new Event('input')); ta.focus(); } }, 'Insert an example'),
        h('button.btn', { onclick: () => { const old = ta.value; if (!old) return; ta.value = ''; setLook({ css: '' }); say(); toast('CSS cleared', 'Undo', () => { setLook({ css: old }); render(); }); } }, 'Clear')),
      h('details', {}, h('summary', {}, 'Names you can use'), h('pre.code', {}, HELP)),
      h('details', { ontoggle: async e => { if (e.target.open && full.textContent === 'Loading…') try { full.textContent = await (await fetch('app.css')).text(); } catch { full.textContent = 'This shows once the app is opened from its web address.'; } } }, h('summary', {}, 'The app’s full style sheet'), full),
      h('p.hint', {}, 'If your CSS ever makes the app unusable, open it with ?safe at the end of the address, before any #. Your CSS is then switched off so you can fix it here.')),
    block('Data', null, h('div.panel.sets', {}, line('Sync and backup', cfg ? 'Saving to ' + cfg.repo : 'Only saved on this device', h('button.btn', { onclick: syncDialog }, 'Open'))))];
}

// ---------- command bar: search everything, or add something ----------
function palette() {
  let sel = 0, opts = [];
  const ul = h('ul', { role: 'listbox', id: 'cmdlist', 'aria-label': 'Results' });
  const i = h('input', { type: 'text', placeholder: 'Search, or type something to add', 'aria-label': 'Search or add', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'cmdlist', autocomplete: 'off', 'data-key': 'q',
    oninput: () => { sel = 0; run(); },
    onkeydown: e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length; mark(); }
      else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); opts[sel]?.run(); } } });
  const mark = () => [...ul.children].forEach((li, k) => { li.setAttribute('aria-selected', String(k === sel)); if (k === sel) { li.scrollIntoView({ block: 'nearest' }); i.setAttribute('aria-activedescendant', li.id); } });
  function run() {
    const q = i.value.trim(), ql = q.toLowerCase(), hits = new Map(), hit = (r, f) => String(r[f] || '').toLowerCase().includes(ql);
    const its = all('item', x => alive(x.sec)).sort((a, b) => (b.touched || 0) - (a.touched || 0));
    if (!q) its.slice(0, 6).forEach(x => hits.set(x.id, x.next || x.stands));
    else {
      its.forEach(x => { if (hit(x, 'title')) hits.set(x.id, x.next || x.stands); });
      its.forEach(x => { const f = ['authors', 'stands', 'next', 'wait'].find(f => hit(x, f)); if (f && !hits.has(x.id)) hits.set(x.id, x[f]); });
      all('entry', e => hit(e, 'text')).forEach(e => { const it = R[e.group]?.item || e.item; if (it && (e.item || alive(e.group)) && alive(it) && alive(R[it].sec) && !hits.has(it)) hits.set(it, e.text); });
    }
    const reps = q ? repeats().filter(e => hit(e, 'text')).slice(0, 4) : [];
    opts = [...hits].slice(0, 12).map(([id, sub]) => ({ mark: emblem(id), text: rich(R[id].title, true), sub, run: () => { closeDlg(); go('#i/' + id); } }));
    reps.forEach(e => opts.push({ mark: h('span.plus', {}, icon('art')), text: rich(e.text, true), sub: often(e) + '. Next: ' + dueText(e.due), run: () => { closeDlg(); repeatDialog(e.id); } }));
    const plus = (text, sub, run) => ({ mark: h('span.plus', {}, icon('plus')), text, sub, run });
    if (q) opts.push(plus(`Add to-do “${q}”`, 'To-dos', () => { add({ t: 'entry', group: 'inbox', text: q }); closeDlg(); render(); toast('Added to your to-dos'); }),
      ...sections().map(s => plus(`Add “${q}”`, s.name, () => { const n = newItem(s.id, q); closeDlg(); go('#i/' + n); })));
    sel = Math.min(sel, Math.max(0, opts.length - 1));
    ul.replaceChildren(...(opts.length ? opts.map((o, k) => h('li', { role: 'option', id: 'opt' + k, onclick: o.run, onpointermove: () => { if (sel !== k) { sel = k; mark(); } } }, o.mark, h('div', {}, o.text, o.sub ? h('p', {}, rich(o.sub, true)) : null))) : [h('p.empty-note', { style: 'padding:1rem' }, 'Start typing to add your first project, paper or to-do.')]));
    mark();
  }
  run(); dialog(i, ul); $('#dlg').classList.add('cmd'); i.focus();
}

// ---------- dialogs ----------
function dialog(...kids) { const d = $('#dlg'); d.classList.remove('cmd'); d.replaceChildren(...kids.flat().filter(Boolean)); if (!d.open) d.showModal(); }
const closeDlg = () => $('#dlg').close();
$('#dlg').addEventListener('click', e => { if (e.target === e.currentTarget && e.currentTarget.classList.contains('cmd')) closeDlg(); });
const radio = (name, value, checked, label, small) => h('label.pick', {}, h('input', { type: 'radio', name, value, checked }), h('span', {}, label, small ? h('small', {}, small) : null));
function sectionDialog(id) {
  const s = id ? R[id] : {}, name = h('input', { type: 'text', value: s.name || '', placeholder: 'Journal club', required: true, maxlength: 60 });
  const used = sections().map(x => x.chalk), chalks = ['yellow', 'blue', 'pink', 'mint', 'orange', 'lilac'], pick = s.chalk || chalks.find(c => !used.includes(c)) || 'pink';
  const move = d => { const l = sections(), a = l.findIndex(x => x.id === id), b = a + d; if (!l[b]) return; [l[a], l[b]] = [l[b], l[a]]; l.forEach((x, k) => { if (R[x.id].order !== k + 1) set(x.id, { order: k + 1 }); }); drawNav(); };
  dialog(h('form', { onsubmit: e => { e.preventDefault(); const f = new FormData(e.target), v = { name: name.value.trim() || 'Untitled', chalk: pick };
      closeDlg(); if (id) { set(id, v); render(); } else go('#s/' + add({ t: 'section', kind: f.get('kind'), ...v })); } },
    h('h2', {}, id ? 'Edit section' : 'New section'),
    h('label.field', {}, h('span', {}, 'Name'), name),
    id ? null : h('fieldset.field', {}, h('legend', {}, 'What goes in it?'),
      radio('kind', 'prep', true, 'Things to prepare for', 'Journal club, presentations, teaching. Each has a date and a checklist.'),
      radio('kind', 'project', false, 'Projects', 'Long-running work with to-dos, calculations and results.'),
      radio('kind', 'paper', false, 'Reading', 'Papers or books, marked to read, reading or read.')),
    id ? h('div.acts', {}, h('button.btn', { type: 'button', onclick: () => move(-1) }, 'Move up'), h('button.btn', { type: 'button', onclick: () => move(1) }, 'Move down'),
      h('button.btn.danger', { type: 'button', onclick: () => { closeDlg(); remove(id, s.name, '#now'); } }, 'Delete section')) : null,
    h('div.acts', {}, h('button.btn.main', {}, id ? 'Save' : 'Create section'), h('button.btn', { type: 'button', onclick: closeDlg }, 'Cancel'))));
  name.focus();
}
function linkDialog(id, field) {   // adds a link to the end of a step or a to-do
  const url = h('input', { type: 'url', required: true, placeholder: 'https://', pattern: '[Hh][Tt][Tt][Pp][Ss]?://[^\\s\\)]+', title: 'An address that starts with https://' }), name = h('input', { type: 'text', maxlength: 80, placeholder: 'Overleaf draft' });
  dialog(h('form', { onsubmit: e => { e.preventDefault(); const u = url.value.trim(), n = name.value.trim().replace(/[[\]]/g, ''); closeDlg(); set(id, { [field]: `${R[id][field] || ''} ${n ? `[${n}](${u})` : u}`.trim() }); render(); } },
    h('h2', {}, 'Add a link'), h('label.field', {}, h('span', {}, 'Address'), url), h('label.field', {}, h('span', {}, 'Name to show, if you like'), name),
    h('div.acts', {}, h('button.btn.main', {}, 'Add link'), h('button.btn', { type: 'button', onclick: closeDlg }, 'Cancel'))));
  url.focus();
}
function groupDialog(item) {
  const name = h('input', { type: 'text', placeholder: 'Questions for my advisor', required: true, maxlength: 60 });
  dialog(h('form', { onsubmit: e => { e.preventDefault(); const kind = new FormData(e.target).get('kind'); add({ t: 'group', item, name: name.value.trim() || 'Untitled', kind }); closeDlg(); render(); } },
    h('h2', {}, 'Add a group'), h('label.field', {}, h('span', {}, 'Name'), name),
    h('fieldset.field', {}, h('legend', {}, 'What is it?'), radio('kind', 'check', true, 'A checklist', 'Things you tick off.'), radio('kind', 'note', false, 'Notes', 'Dated notes, formulas and results.')),
    h('div.acts', {}, h('button.btn.main', {}, 'Add group'), h('button.btn', { type: 'button', onclick: closeDlg }, 'Cancel'))));
  name.focus();
}
function syncDialog() {
  const err = h('p.err', { role: 'alert' }, sync.state === 'error' ? sync.msg : '');
  const ext = (href, t) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, t);
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async () => {
    try { const d = JSON.parse(await file.files[0].text()), r = check(d.records); const n = Object.keys(r).length; for (const [k, u] of Object.entries(d.photos || {})) if (picName(k) && typeof u === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(u) && !PHOTOS.has(k)) keepPhoto(k, { url: u, repo: null }).catch(() => {});
      R = merge({}, R, r); save(); closeDlg(); render(); toast(`Imported ${n} records`); }
    catch { err.textContent = 'That file is not a Slate backup. Choose a .json file downloaded from here.'; } } });
  const backup = h('div.acts', {}, h('button.btn', { type: 'button', onclick: download }, 'Download a backup'), h('button.btn', { type: 'button', onclick: () => file.click() }, 'Import a file'), file, h('button.btn', { type: 'button', onclick: closeDlg }, 'Close'));
  if (cfg) return dialog(h('h2', {}, 'Sync'), h('p', {}, 'This device saves to data.json in ', ext('https://github.com/' + cfg.repo, cfg.repo), '.'), err,
    h('div.acts', {}, h('button.btn.main', { onclick: () => { closeDlg(); syncNow(); } }, 'Sync now'),
      h('button.btn', { onclick: () => { cfg = null; base = {}; LS.del('cfg'); LS.del('base'); sync = { state: 'local', msg: '' }; drawSync(); syncDialog(); } }, 'Disconnect this device')), backup);
  const repo = h('input', { type: 'text', placeholder: 'your-username/slate-data', autocapitalize: 'none', spellcheck: 'false', autocomplete: 'off', required: true });
  const token = h('input', { type: 'password', placeholder: 'github_pat_…', autocomplete: 'off', required: true });
  const btn = h('button.btn.main', {}, 'Connect');
  dialog(h('form', { onsubmit: async e => { e.preventDefault(); btn.disabled = true; btn.textContent = 'Connecting…'; err.textContent = '';
      try { await connect(repo.value, token.value.trim()); closeDlg(); toast('Connected. Your data now syncs.'); } catch (x) { err.textContent = x.message; }
      btn.disabled = false; btn.textContent = 'Connect'; } },
    h('h2', {}, 'Sync your devices'), h('p.sub', {}, 'Your data is kept in a private GitHub repo that only you can open.'),
    h('ol', {}, h('li', {}, ext('https://github.com/new', 'Create a repo'), ' called slate-data. Choose Private and tick “Add a README”.'),
      h('li', {}, ext('https://github.com/settings/personal-access-tokens/new', 'Create an access token'), '. Under repository access, choose only slate-data. Under permissions, set Contents to “Read and write”.'),
      h('li', {}, 'Paste both here. Do the same on each device.')),
    h('label.field', {}, h('span', {}, 'Private repo'), repo), h('label.field', {}, h('span', {}, 'Access token'), token), err, h('div.acts', {}, btn)), backup);
}
function download() {
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify({ ...JSON.parse(pack(R)), photos: Object.fromEntries(usedPhotos().filter(n => PHOTOS.has(n)).map(n => [n, PHOTOS.get(n).url])) })], { type: 'application/json' })), download: 'slate-backup-' + new Date().toISOString().slice(0, 10) + '.json' });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- sync ----------
const stable = o => JSON.stringify(o, (k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(x => [x, v[x]])) : v);
const pack = r => JSON.stringify({ app: 'slate', version: 1, records: JSON.parse(stable(r)) }, null, 1);
function check(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw Error('bad data');
  for (const x of Object.values(r)) if (!x || !['section', 'item', 'group', 'entry', 'log', 'pref'].includes(x.t)) throw Error('bad data');
  return r;
}
/* Three-way merge, field by field. A field changed on only one side keeps that change.
   If both sides changed the same field, the newer edit wins. */
function merge(b, l, r) {
  const out = {};
  for (const id of new Set([...Object.keys(l), ...Object.keys(r)])) {
    if (!l[id] || !r[id]) { out[id] = { ...(l[id] || r[id]) }; continue; }
    const B = b[id] || {}, L = l[id], Q = r[id], o = out[id] = {};
    for (const f of new Set([...Object.keys(L), ...Object.keys(Q)])) {
      const same = (x, y) => (x ?? null) === (y ?? null);
      const v = same(L[f], B[f]) ? Q[f] : same(Q[f], B[f]) ? L[f] : (L.m || 0) > (Q.m || 0) ? L[f] : Q[f];
      if (v !== undefined) o[f] = v;
    }
    o.m = Math.max(L.m || 0, Q.m || 0);
  }
  return out;
}
async function gh(path, opt = {}, c = cfg) {
  let res;
  try { res = await fetch('https://api.github.com' + path, { ...opt, cache: 'no-store', headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + c.token } }); }
  catch { throw Object.assign(Error('Could not reach GitHub. Check your connection.'), { offline: true }); }
  if (res.status === 401) throw Error('GitHub did not accept the access token. It may have expired. Disconnect, then connect with a new one.');
  if (res.status === 403 || res.status === 429) throw Error(res.headers.get('x-ratelimit-remaining') === '0' ? 'GitHub’s hourly limit is used up. Syncing will resume within the hour.' : 'The access token may not write to this repo. Set its Contents permission to “Read and write”.');
  return res;
}
const from64 = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));
const to64 = s => { const b = new TextEncoder().encode(s); let o = ''; for (let i = 0; i < b.length; i += 8192) o += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(o); };
async function connect(repo, token) {
  repo = repo.trim().replace(/^https?:\/\/github\.com\//, '').replace(/(\.git)?\/*$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw Error('Write the repo as your-username/slate-data.');
  const c = { repo, token }, res = await gh('/repos/' + repo, {}, c);
  if (!res.ok) throw Error('Could not find that repo. Check the spelling, and that the token has access to it.');
  if ((await res.json()).private !== true) throw Error('That repo is public, so anyone could read your data. Make it private in its GitHub settings, then connect.');
  cfg = c; base = {};
  await syncNow();
  if (sync.state === 'error' || sync.state === 'offline') { const m = sync.msg; cfg = null; sync = { state: 'local', msg: '' }; drawSync(); throw Error(m); }
  LS.set('cfg', cfg);
}
let timer, busy = false, again = false;
function schedule(ms = 4000) { clearTimeout(timer); timer = setTimeout(syncNow, ms); }
async function syncNow() {
  if (!cfg) return;
  if (busy) { again = true; return; }
  busy = true; clearTimeout(timer); sync.state = 'busy'; drawSync();
  try {
    await sendPhotos();
    const url = `/repos/${cfg.repo}/contents/data.json`;
    for (let n = 0; ; n++) {
      const got = await gh(url); let remote = {}, sha;
      if (got.ok) {
        const f = await got.json(); sha = f.sha;
        const raw = f.content || (f.size ? (await (await gh(`/repos/${cfg.repo}/git/blobs/${sha}`)).json()).content : '');
        try { remote = check(JSON.parse(from64(raw)).records); } catch { throw Error('data.json in your repo cannot be read, so nothing was overwritten. Restore an earlier version from its history on GitHub.'); }
      } else if (got.status !== 404) throw Error(`GitHub answered with error ${got.status}. It will be tried again.`);
      const before = stable(R); R = merge(base, R, remote); const now = stable(R); LS.set('data', R);
      if (before !== now) softRender();
      if (now !== stable(remote)) {
        const put = await gh(url, { method: 'PUT', body: JSON.stringify({ message: 'Update from Slate', content: to64(pack(JSON.parse(now))), sha }) });
        if ((put.status === 409 || put.status === 422) && n < 4) { await new Promise(r => setTimeout(r, 400 * (n + 1))); continue; }
        if (put.status === 404) throw Error('The access token may not write to this repo. Set its Contents permission to “Read and write”.');
        if (!put.ok) throw Error(`GitHub answered with error ${put.status}. It will be tried again.`);
      }
      base = JSON.parse(now); LS.set('base', base); break;
    }
    await fetchPhotos();
    sync = { state: 'ok', msg: '', at: Date.now() }; LS.set('at', sync.at);
  } catch (e) { sync = { ...sync, state: e.offline ? 'offline' : 'error', msg: e.message }; }
  busy = false; 
  if (cfg && (again || (sync.state === 'ok' && stable(R) !== stable(base)))) { again = false; schedule(1500); }
  drawSync();
}
const idle = () => { if (!document.hidden && drawnOn !== iso(new Date())) softRender();   // a new day: refresh the dates
  if (cfg && !busy && !document.hidden) syncNow(); };
setInterval(idle, 60000);
addEventListener('online', idle);
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (sync.state === 'wait') syncNow(); } else idle(); });
addEventListener('storage', e => { // another tab in this browser changed something
  if (e.key === 'slate.data') { R = LS.get('data') || R; softRender(); }
  if (e.key === 'slate.look') { myLook = LS.get('look'); applyLook(); softRender(); }
  if (e.key === 'slate.base') base = LS.get('base') || {};
  if (e.key === 'slate.cfg') { cfg = LS.get('cfg'); sync.state = cfg ? 'wait' : 'local'; drawSync(); }
});

// ---------- drawing ----------
let pending = false, drawnOn = '';
const typing = () => { if (dragging || openPop) return true; const a = document.activeElement; return $('#main').contains(a) && /TEXTAREA|INPUT|SELECT/.test(a.tagName) && a.type !== 'checkbox'; };
function softRender() { if (typing()) pending = true; else render(); }
document.addEventListener('focusout', () => setTimeout(() => { if (pending && !typing()) render(); }, 250));
function render(focus) {
  pending = false;
  const [v, id] = (location.hash || '#now').slice(1).split('/');
  const fold = d => d.className || d.querySelector('summary').textContent.replace(/\d+/g, ''), open = Object.fromEntries([...document.querySelectorAll('main details')].map(d => [fold(d), d.open]));
  $('#main').replaceChildren(topbar(), ...(v === 's' ? sectionView(id) : v === 'i' ? itemView(id) : v === 'settings' ? settingsView() : v === 'week' ? weekView() : v === 'did' ? didView() : nowView()).flat(Infinity).filter(Boolean));
  if (v + id === render.last) document.querySelectorAll('main details').forEach(d => { d.open = open[fold(d)] ?? d.open; });
  render.last = v + id;
  applyLook(); drawNav(); drawGlow(); badge(); drawnOn = iso(new Date());
  document.title = (v === 's' ? R[id]?.name : v === 'i' ? R[id]?.title : v === 'settings' ? 'Settings' : v === 'week' ? 'Week' : v === 'did' ? 'What I did' : 'Home') + ' | Slate';
  if (typeof focus === 'string') document.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus();
}
addEventListener('hashchange', () => { render(); scrollTo(0, 0); $('#main').scrollTop = 0; $('#main').focus({ preventScroll: true }); });
addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!$('#dlg').open) palette(); return; }
  if (e.key === '/' && !/TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName) && !$('#dlg').open) { e.preventDefault(); palette(); } });
/* Background: two large blobs on random paths, new on every visit. The first heads for random points around the screen, sometimes
   turning back or cutting through the middle; the second stays roughly on the other side. Paths that come too close are thrown away. */
function blobPaths() {
  const rnd = (lo, hi) => lo + Math.random() * (hi - lo), N = 14, STEPS = 18;
  const curve = p => { const out = []; for (let k = 0; k < N; k++) for (let s = 0; s < STEPS; s++) { const t = s / STEPS, [a, b, c, d] = [-1, 0, 1, 2].map(o => p[(k + o + N) % N]);
    out.push([0, 1].map(x => .5 * (2 * b[x] + (c[x] - a[x]) * t + (2 * a[x] - 5 * b[x] + 4 * c[x] - d[x]) * t * t + (3 * b[x] - a[x] - 3 * c[x] + d[x]) * t * t * t))); } out.push(out[0]); return out; };
  let best, far = -1;
  for (let n = 0; n < 200 && far < 34; n++) {   // 34 is about a third of the screen
    let th = rnd(0, 6.28); const one = [], two = [];
    for (let k = 0; k < N; k++) {
      th += rnd(.5, 1.5) * (Math.random() < .62 ? 1 : -1);
      const near = rnd(.1, 1.1), wide = rnd(Math.max(.7, 1.35 - near), 1.15), [r, q] = Math.random() < .5 ? [near, wide] : [wide, near], off = th + Math.PI + rnd(-.6, .6);
      one.push([39 * r * Math.cos(th), 36 * r * Math.sin(th)]); two.push([39 * q * Math.cos(off), 36 * q * Math.sin(off)]);
    }
    const A = curve(one), B = curve(two), gap = Math.min(...A.map((p, k) => Math.hypot(p[0] - B[k][0], p[1] - B[k][1])));
    if (gap > far) { far = gap; best = [A, B]; }
  }
  return best;
}
/* Up to seven smaller ones wander on paths of their own. Each grows, shrinks, stretches and turns as it goes, and takes a
   different time to come round, so the whole picture does not repeat. */
function wanderer() {
  const rnd = (lo, hi) => lo + Math.random() * (hi - lo), N = 11, STEPS = 12, stops = [];
  for (let k = 0; k < N; k++) { let p, tries = 0; do p = [rnd(-48, 48), rnd(-46, 46)]; while (k && Math.hypot(p[0] - stops[k - 1][0], p[1] - stops[k - 1][1]) < 38 && ++tries < 30); stops.push([...p, rnd(.7, 1.45), rnd(.7, 1.45), rnd(-70, 70)]); }
  const out = []; for (let k = 0; k < N; k++) for (let s = 0; s < STEPS; s++) { const t = s / STEPS, [a, b, c, d] = [-1, 0, 1, 2].map(o => stops[(k + o + N) % N]);
    out.push(b.map((_, x) => .5 * (2 * b[x] + (c[x] - a[x]) * t + (2 * a[x] - 5 * b[x] + 4 * c[x] - d[x]) * t * t + (3 * b[x] - a[x] - 3 * c[x] + d[x]) * t * t * t))); }
  out.push(out[0]); return out;
}
$('#amb').replaceChildren(...range(9).map(() => h('i')));
const blobs = matchMedia('(prefers-reduced-motion:reduce)').matches ? [] : [...blobPaths(), ...range(7).map(wanderer)].map((path, k) =>
  document.querySelectorAll('#amb i')[k].animate(path.map(([x, y, sx = 1, sy = 1, turn = 0]) => ({ transform: `translate(${x.toFixed(2)}vw,${y.toFixed(2)}vh) rotate(${turn.toFixed(1)}deg) scale(${sx.toFixed(3)},${sy.toFixed(3)})` })), { duration: k < 2 ? 84000 : 61000 + k * 7300, iterations: Infinity }));

/* Android's share menu opens Slate with ?title=…&text=…&url=…. Turn that into a paper. */
(function takeShared() {
  const q = new URLSearchParams(location.search); if (!['title', 'text', 'url'].some(k => q.get(k))) return;
  history.replaceState(null, '', location.pathname + '#now');
  const raw = ['url', 'text', 'title'].map(k => q.get(k) || '').join(' '), link = (raw.match(/https?:\/\/\S+/) || [''])[0], no = s => (s.match(/\d{4}\.\d{4,5}/) || [])[0];
  const clean = s => s.replace(/https?:\/\/\S+/g, '').replace(/^\s*\[?\d{4}\.\d{4,5}(v\d+)?\]?\s*/, '').replace(/\s*[-|]\s*arXiv(\.org)?\s*$/i, '').trim();
  const title = (clean(q.get('title') || '') || clean(q.get('text') || '') || link).slice(0, 300);
  const sec = sections().find(s => s.kind === 'paper')?.id || add({ t: 'section', kind: 'paper', name: 'Papers to read', chalk: 'blue' });
  const have = all('item', i => alive(i.sec) && link && i.link && (i.link === link || (no(link) && no(i.link) === no(link))))[0];
  const id = have?.id || newItem(sec, title); if (!have) set(id, { link: link || R[id].link });
  history.replaceState(null, '', location.pathname + '#i/' + id);
  setTimeout(() => have ? toast('This one is already in your list') : toast('Added to ' + R[sec].name, 'Undo', () => { set(id, { del: true }); go('#s/' + sec); }));
})();
if (navigator.standalone) document.documentElement.classList.add('ios-app');   // installed on an iPad or iPhone
loadPhotos().catch(() => {});
applyLook();
render();
$('#main').focus({ preventScroll: true });   // so arrow keys and space scroll the page straight away
idle();
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
setInterval(() => { if (!document.hidden) drawGlow(); }, 600000);   // the background follows the clock

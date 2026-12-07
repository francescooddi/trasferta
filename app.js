'use strict';
/* Nova Trasferta — tutto nel telefono: foto, collage e archivio restano in IndexedDB.
   OneDrive è opzionale (accesso Microsoft con PKCE, nessun server). */

const PER = 3, MAXH = 2000, PAD = 24;

// ---------- archivio locale (IndexedDB) ----------
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('nova-trasferta', 1);
  r.onupgradeneeded = () => {
    const d = r.result;
    d.createObjectStore('kv'); d.createObjectStore('blobs'); d.createObjectStore('trips', { keyPath: 'id' });
  };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
function tx(store, mode, fn) {
  return dbp.then(db => new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req ? req.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  }));
}
const kvGet = k => tx('kv', 'readonly', s => s.get(k));
const kvSet = (k, v) => tx('kv', 'readwrite', s => s.put(v, k));
const bGet = k => tx('blobs', 'readonly', s => s.get(k));
const bPut = (k, v) => tx('blobs', 'readwrite', s => s.put(v, k));
const bDel = k => tx('blobs', 'readwrite', s => s.delete(k));
const tGet = id => tx('trips', 'readonly', s => s.get(id));
const tAll = () => tx('trips', 'readonly', s => s.getAll());
const tPut = t => tx('trips', 'readwrite', s => s.put(t));
const tDel = id => tx('trips', 'readwrite', s => s.delete(id));
// aggiorna sempre partendo dalla versione salvata (evita sovrascritture tra sync e interfaccia)
async function mutate(id, fn) {
  const t = await tGet(id);
  if (!t) return null;
  fn(t); await tPut(t); return t;
}

// ---------- utilità ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = n => (n || '').replace(/[^\p{L}\p{N}_\- ]/gu, '').trim().slice(0, 60);
const pad2 = n => String(n).padStart(2, '0');
function tempName() {
  const d = new Date();
  return `Provvisoria_${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}
const isTemp = t => t.name.startsWith('Provvisoria_');
const busy = on => { $('#busy').hidden = !on; };

// ---------- ritaglio automatico dello scontrino ----------
// Cerca la zona chiara più grande (la carta) e restituisce il rettangolo che la contiene.
// Se non trova un contrasto netto, restituisce null e la foto resta intera.
function findPaperBox(bm) {
  const S = 320, sc = Math.min(1, S / Math.max(bm.width, bm.height));
  const w = Math.max(2, Math.round(bm.width * sc)), h = Math.max(2, Math.round(bm.height * sc));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bm, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, n = w * h;
  const L = new Uint8Array(n), hist = new Float64Array(256);
  for (let i = 0; i < n; i++) { const v = (d[4 * i] * 77 + d[4 * i + 1] * 150 + d[4 * i + 2] * 29) >> 8; L[i] = v; hist[v]++; }
  // soglia di Otsu
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let wB = 0, sB = 0, best = -1, t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = n - wB; if (!wF) break;
    sB += i * hist[i];
    const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; t = i; }
  }
  let sB2 = 0, nB = 0, sF2 = 0, nF = 0;
  for (let i = 0; i < n; i++) { if (L[i] > t) { sF2 += L[i]; nF++; } else { sB2 += L[i]; nB++; } }
  if (!nB || !nF || sF2 / nF - sB2 / nB < 45) return null;           // contrasto troppo basso
  // componente chiara più grande (riempimento a pila)
  const lab = new Int32Array(n), stack = new Int32Array(n);
  let bestSize = 0, bestId = 0, id = 0;
  for (let s0 = 0; s0 < n; s0++) {
    if (L[s0] <= t || lab[s0]) continue;
    id++; let sp = 0, size = 0;
    stack[sp++] = s0; lab[s0] = id;
    while (sp) {
      const p = stack[--sp], x = p % w, y = (p / w) | 0; size++;
      if (x > 0 && L[p - 1] > t && !lab[p - 1]) { lab[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && L[p + 1] > t && !lab[p + 1]) { lab[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && L[p - w] > t && !lab[p - w]) { lab[p - w] = id; stack[sp++] = p - w; }
      if (y < h - 1 && L[p + w] > t && !lab[p + w]) { lab[p + w] = id; stack[sp++] = p + w; }
    }
    if (size > bestSize) { bestSize = size; bestId = id; }
  }
  if (bestSize < n * 0.06) return null;                              // niente di abbastanza grande
  // punti di contorno della carta
  const pts = [];
  for (let p = 0; p < n; p++) {
    if (lab[p] !== bestId) continue;
    const x = p % w, y = (p / w) | 0;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || lab[p - 1] !== bestId || lab[p + 1] !== bestId || lab[p - w] !== bestId || lab[p + w] !== bestId) pts.push(x, y);
  }
  // rettangolo di area minima (anche inclinato): prova gli angoli da -45° a +45°
  const fit = ang => {
    const co = Math.cos(ang), si = Math.sin(ang);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (let i = 0; i < pts.length; i += 2) {
      const u = pts[i] * co + pts[i + 1] * si, v = -pts[i] * si + pts[i + 1] * co;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    return { ang, u0, u1, v0, v1, area: (u1 - u0) * (v1 - v0) };
  };
  let r = null;
  for (let deg = -45; deg <= 45; deg++) { const f = fit(deg * Math.PI / 180); if (!r || f.area < r.area) r = f; }
  const c0 = r.ang;
  for (let d = -1; d <= 1.001; d += 0.2) { const f = fit(c0 + d * Math.PI / 180); if (f.area < r.area) r = f; }
  if (Math.abs(r.ang) < 0.7 * Math.PI / 180) r = fit(0);            // praticamente dritto: niente rotazione
  const inset = Math.max(1.5, 0.005 * Math.max(w, h));              // taglia il bordo sfumato
  const u0 = r.u0 + inset, u1 = r.u1 - inset, v0 = r.v0 + inset, v1 = r.v1 - inset;
  const rw = u1 - u0 + 1, rh = v1 - v0 + 1;
  if (rw < 8 || rh < 8) return null;
  if (r.ang === 0 && rw > w * 0.95 && rh > h * 0.95) return null;  // già a tutto schermo
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2, co = Math.cos(r.ang), si = Math.sin(r.ang);
  return { cx: (cu * co - cv * si) / sc, cy: (cu * si + cv * co) / sc,
           w: Math.round(rw / sc), h: Math.round(rh / sc), ang: r.ang };
}

// ritaglia (e raddrizza) la carta in un canvas a parte
function cropToCanvas(bm, box) {
  const c = document.createElement('canvas'); c.width = box.w; c.height = box.h;
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
  g.translate(box.w / 2, box.h / 2); g.rotate(-box.ang); g.drawImage(bm, -box.cx, -box.cy);
  return c;
}

// ---------- collage ----------
async function makeCollageBlob(blobs, crop) {
  const parts = [];
  for (const b of blobs) {
    const bm = await createImageBitmap(b, { imageOrientation: 'from-image' });
    const box = crop ? findPaperBox(bm) : null;
    if (box) { const cv = cropToCanvas(bm, box); bm.close(); parts.push({ bm: cv, sx: 0, sy: 0, sw: cv.width, sh: cv.height }); }
    else parts.push({ bm, sx: 0, sy: 0, sw: bm.width, sh: bm.height });
  }
  const h = Math.min(Math.max(...parts.map(p => p.sh)), MAXH);
  const ws = parts.map(p => Math.round(p.sw * h / p.sh));
  const W = ws.reduce((a, b) => a + b, 0) + PAD * (parts.length + 1);
  const c = document.createElement('canvas');
  c.width = W; c.height = h + 2 * PAD;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  let x = PAD;
  parts.forEach((p, i) => { g.drawImage(p.bm, p.sx, p.sy, p.sw, p.sh, x, PAD, ws[i], h); x += ws[i] + PAD; if (p.bm.close) p.bm.close(); else p.bm.width = p.bm.height = 0; });
  const out = await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Collage non riuscito')), 'image/jpeg', 0.92));
  c.width = c.height = 0;
  return out;
}

async function flush(id) {
  const t = await tGet(id);
  if (!t || !t.pending.length) return false;
  const blobs = [];
  for (const k of t.pending) blobs.push(await bGet(k));
  const crop = (await kvGet('crop')) !== false;
  const out = await makeCollageBlob(blobs, crop);
  const n = t.nCollage + 1, key = `${t.id}/c${n}`, keys = [...t.pending];
  await bPut(key, out);
  await mutate(id, x => {
    x.nCollage = n; x.pending = [];
    x.collages.push({ key, name: `scontrini_${pad2(n)}.jpg`, up: false, keys, crop });
  });
  return true;
}

async function addPhotos(files) {
  const id = await kvGet('cur');
  if (!id || !files.length) return;
  busy(true);
  try {
    for (const f of files) {
      const t = await tGet(id);
      const n = t.nPhoto + 1, key = `${id}/p${n}`;
      await bPut(key, f);
      await mutate(id, x => { x.nPhoto = n; x.photos.push(key); x.pending.push(key); });
      if (t.pending.length + 1 >= PER) await flush(id);
    }
  } catch (e) { ui.msg = 'Errore: ' + (e.message || e); }
  busy(false);
  await render(); sync();
}

// ---------- salva / condividi ----------
async function saveFiles(t, items) {
  const files = [];
  for (const c of items) files.push(new File([await bGet(c.key)], `${t.name}_${c.name}`, { type: 'image/jpeg' }));
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files, title: t.name }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
    await new Promise(r => setTimeout(r, 400));
  }
}

// ---------- OneDrive (opzionale) ----------
const OD = {
  auth: 'https://login.microsoftonline.com/common/oauth2/v2.0',
  graph: 'https://graph.microsoft.com/v1.0',
  scope: 'Files.ReadWrite offline_access',
  redirect: location.origin + location.pathname,
  async clientId() { return (await kvGet('od_cid')) || ''; },
  async connected() { return !!(await kvGet('od_tok')); },
  b64(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  async login() {
    const cid = await this.clientId();
    const ver = this.b64(crypto.getRandomValues(new Uint8Array(48)));
    const chal = this.b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ver)));
    localStorage.setItem('od_ver', ver);
    location.href = this.auth + '/authorize?' + new URLSearchParams({
      client_id: cid, response_type: 'code', redirect_uri: this.redirect, response_mode: 'query',
      scope: this.scope, code_challenge: chal, code_challenge_method: 'S256', state: 'nova'
    });
  },
  async tokenCall(params) {
    const r = await fetch(this.auth + '/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: await this.clientId(), scope: this.scope, ...params })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error_description || ('Errore ' + r.status)); e.code = j.error; throw e; }
    const old = await kvGet('od_tok');
    await kvSet('od_tok', { access: j.access_token, refresh: j.refresh_token || (old && old.refresh) || '', exp: Date.now() + j.expires_in * 1000 });
    return j.access_token;
  },
  async handleRedirect() {
    const p = new URLSearchParams(location.search);
    if (p.get('state') !== 'nova' || !(p.get('code') || p.get('error'))) return;
    history.replaceState(null, '', location.pathname);
    if (p.get('error')) { ui.msg = 'OneDrive: ' + (p.get('error_description') || p.get('error')); ui.view = 'od'; return; }
    try {
      await this.tokenCall({ grant_type: 'authorization_code', code: p.get('code'), redirect_uri: this.redirect, code_verifier: localStorage.getItem('od_ver') || '' });
      ui.msg = 'OneDrive collegato.';
    } catch (e) { ui.msg = 'OneDrive: ' + e.message; }
    ui.view = 'od';
  },
  async token() {
    const t = await kvGet('od_tok');
    if (!t) throw new Error('LOGIN');
    if (t.exp > Date.now() + 60000) return t.access;
    try { return await this.tokenCall({ grant_type: 'refresh_token', refresh_token: t.refresh }); }
    catch (e) {
      if (e.code) { await kvSet('od_tok', null); throw new Error('LOGIN'); }   // rifiutato dal server
      throw e;                                                                  // rete assente
    }
  },
  async req(path, opt = {}) {
    const url = path.startsWith('http') ? path : this.graph + path;
    const r = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: 'Bearer ' + await this.token() } });
    if (r.status === 401) { await kvSet('od_tok', null); throw new Error('LOGIN'); }
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error((j.error && j.error.message) || ('Errore ' + r.status)); }
    return r;
  },
  base: id => id ? `/me/drive/items/${id}` : '/me/drive/root',
  async folders(id) {
    let url = this.base(id) + '/children?$select=id,name,folder,webUrl&$top=200', out = [];
    while (url) {
      const j = await (await this.req(url)).json();
      out.push(...j.value.filter(i => i.folder).map(i => ({ id: i.id, name: i.name, url: i.webUrl || '' })));
      url = j['@odata.nextLink'];
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  },
  async ensureFolder(pid, name) {
    const f = (await this.folders(pid)).find(x => x.name.toLowerCase() === name.toLowerCase());
    if (f) return f;
    const j = await (await this.req(this.base(pid) + '/children', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' })
    })).json();
    return { id: j.id, name: j.name, url: j.webUrl || '' };
  },
  async rename(id, name) {
    const j = await (await this.req(this.base(id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) })).json();
    return j.webUrl || '';
  },
  async upload(pid, name, blob) {
    const p = `${this.base(pid)}:/${encodeURIComponent(name)}:`;
    if (blob.size <= 3.5e6) {
      await this.req(p + '/content?@microsoft.graph.conflictBehavior=replace', { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: blob });
      return;
    }
    const s = await (await this.req(p + '/createUploadSession', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace' } }) })).json();
    const CH = 3276800;   // multiplo di 320 KiB
    for (let pos = 0; pos < blob.size; pos += CH) {
      const end = Math.min(pos + CH, blob.size);
      const r = await fetch(s.uploadUrl, { method: 'PUT', headers: { 'Content-Range': `bytes ${pos}-${end - 1}/${blob.size}` }, body: blob.slice(pos, end) });
      if (!r.ok) throw new Error('Caricamento fallito (' + r.status + ')');
    }
  }
};

let syncing = false;
async function sync() {
  SRV.sync();
  if (syncing || !navigator.onLine) return;
  const dest = await kvGet('od_dest');
  if (!dest || !(await OD.connected())) return;
  syncing = true;
  try {
    for (const t0 of await tAll()) {
      if (t0.rep && !t0.rep.up) {
        let t = await tGet(t0.id);
        if (!t.od) { const f = await OD.ensureFolder(dest.id, t.name); t = await mutate(t.id, x => { x.od = f; }); }
        const pdf = await bGet(t.rep.key);
        if (pdf) { await OD.upload(t.od.id, t.rep.name, pdf); await mutate(t.id, x => { if (x.rep && x.rep.key === t0.rep.key) x.rep.up = true; }); }
      }
      for (const c0 of t0.collages.filter(c => !c.up)) {
        let t = await tGet(t0.id);
        if (!t.od) {
          const f = await OD.ensureFolder(dest.id, t.name);
          t = await mutate(t.id, x => { x.od = f; });
        }
        await OD.upload(t.od.id, c0.name, await bGet(c0.key));
        await mutate(t.id, x => { const c = x.collages.find(k => k.key === c0.key); if (c) c.up = true; });
      }
    }
    await kvSet('od_err', '');
  } catch (e) {
    await kvSet('od_err', e.message === 'LOGIN' ? 'Accesso scaduto: ricollega OneDrive.' : (e.message === 'Failed to fetch' ? 'Senza rete: resta in coda.' : e.message));
  }
  syncing = false;
  if (ui.view !== 'od-pick') render();
}
window.addEventListener('online', sync);

// ---------- interfaccia ----------
const ui = { view: 'home', tid: null, msg: '', odst: [], odnames: [] };
let urls = [];
const hero = '<div class="hero"><img src="sfondo.jpg" alt="Nova Automation"></div>';
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (ui.view === 'home') render(); });

async function odLabel() {
  const cid = await OD.clientId();
  if (!cid) return 'da configurare';
  if (!(await OD.connected())) return 'non collegato';
  const d = await kvGet('od_dest');
  const q = (await tAll()).reduce((n, t) => n + t.collages.filter(c => !c.up).length + (t.rep && !t.rep.up ? 1 : 0), 0);
  return (d ? d.path : 'scegli la cartella') + (q ? ` · in coda ${q}` : '');
}

function thumb(blob) { const u = URL.createObjectURL(blob); urls.push(u); return u; }

async function render() {
  urls.forEach(URL.revokeObjectURL); urls = [];
  const cur = await kvGet('cur');
  if (ui.view === 'home' && cur) { const t = await tGet(cur); if (t && t.status === 'open') { ui.view = 'trip'; } else await kvSet('cur', null); }
  if (ui.view === 'trip' && !cur) ui.view = 'home';
  const msg = ui.msg ? `<div class="msg">${esc(ui.msg)}</div>` : '';
  ui.msg = '';
  let h = '';
  if (ui.view === 'trip') h = await viewTrip(cur);
  else if (ui.view === 'detail') h = await viewDetail();
  else if (ui.view === 'od') h = await viewOd();
  else if (ui.view === 'srv') h = await SRV.view();
  else if (ui.view === 'ore') h = await ORE.view();
  else h = await viewHome();
  $('#app').innerHTML = hero + msg + h;
}

async function viewHome() {
  const all = (await tAll()).filter(t => t.status === 'closed').sort((a, b) => b.created - a.created);
  const list = all.length ? `<div class="box"><small>Trasferte chiuse</small>${all.map(t =>
    `<a class="fld" data-act="detail" data-id="${t.id}">📁 ${esc(t.name)} <small>· ${t.collages.length} collage</small></a>`).join('')}</div>` : '';
  return `<h1>Nuova trasferta</h1>
  <input type="text" id="nome" placeholder="Nome della trasferta (vuoto = provvisoria)">
  <button data-act="start">Avvia</button>
  ${list}
  <button class="sec" data-act="od" style="margin-top:14px">☁️ OneDrive: ${esc(await odLabel())}</button>
  <button class="sec" data-act="srvopen">💻 Server personale: ${esc(await SRV.label())}</button>
  ${installEvt ? '<button class="sec" data-act="install">📲 Installa l\'app</button>' : ''}`;
}

const cropBtn = on => `<button class="sec small" data-act="togglecrop">✂️ Ritaglio automatico: ${on ? 'SÌ' : 'NO'}</button>`;

async function viewTrip(id) {
  const t = await tGet(id);
  const cropOn = (await kvGet('crop')) !== false;
  const last = t.collages[t.collages.length - 1];
  const img = last ? `<div class="box"><small>Ultimo collage</small><br><img src="${thumb(await bGet(last.key))}" alt=""></div>` : '';
  return `<h1>${esc(t.name)}</h1>
  <small>Collage: ${t.collages.length} · foto in attesa: ${t.pending.length}/${PER}</small>
  ${isTemp(t) ? '<div class="msg">Cartella provvisoria: dai il nome definitivo qui sotto.</div>' : ''}
  <button data-act="cam">📷 Scatta foto</button>
  <button class="sec" data-act="gal">🖼️ Dalla galleria</button>
  <button class="sec" data-act="collage">Crea collage ora (1–2 foto)</button>
  <button class="sec" data-act="ore" data-id="${t.id}">⏱ Ore di lavoro</button>
  ${cropBtn(cropOn)}
  ${img}
  ${t.collages.length ? '<button class="sec" data-act="detail" data-id="' + t.id + '">Tutti i collage · salva / condividi</button>' : ''}
  <div class="box"><input type="text" id="rin" placeholder="Nuovo nome cartella"><button class="sec" data-act="rename">Rinomina</button></div>
  <button class="red" data-act="close">Chiudi trasferta</button>
  <button class="sec" data-act="od" style="margin-top:14px">☁️ OneDrive: ${esc(await odLabel())}</button>
  <button class="sec" data-act="srvopen">💻 Server personale: ${esc(await SRV.label())}</button>`;
}

async function viewDetail() {
  const t = await tGet(ui.tid);
  if (!t) { ui.view = 'home'; return viewHome(); }
  const dest = await OD.connected();
  const items = [];
  for (const c of t.collages) {
    items.push(`<div class="box"><img src="${thumb(await bGet(c.key))}" alt="">
      <div class="row"><small>${esc(c.name)}${dest ? (c.up ? ' · ☁️ caricato' : ' · in coda') : ''}</small></div>
      <div class="row"><button class="sec small" data-act="save" data-key="${c.key}">Salva / condividi</button>
      ${t.status === 'open' && c.keys ? `<button class="sec small" data-act="redo" data-key="${c.key}">${c.crop === false ? '✂️ Ritaglia' : 'Senza ritaglio'}</button>` : ''}</div></div>`);
  }
  return `<h1>${esc(t.name)}</h1>
  <small>${t.status === 'closed' ? 'Chiusa' : 'In corso'} · ${t.collages.length} collage</small>
  ${t.collages.length ? '<button data-act="saveall" data-id="' + t.id + '">Salva / condividi tutti</button>' : ''}
  <button class="sec" data-act="ore" data-id="${t.id}">⏱ Ore di lavoro${t.ore && t.ore.firma ? ' · firmato' : ''}</button>
  ${t.rep ? `<div class="box"><small>Foglio ore</small><br>📄 ${esc(t.rep.name)}${dest ? (t.rep.up ? ' · ☁️ caricato' : ' · in coda') : ''}
    <button class="sec small" data-act="repsave" data-id="${t.id}">Salva / condividi PDF</button></div>` : ''}
  ${t.od && t.od.url ? `<a class="btn sec" href="${esc(t.od.url)}">Apri la cartella su OneDrive</a>` : ''}
  ${items.join('')}
  <button class="sec" data-act="back" style="margin-top:14px">← Indietro</button>
  ${t.status === 'closed' ? `<button class="red" data-act="del" data-id="${t.id}">Elimina dall'app</button>` : ''}`;
}

async function viewOd() {
  const cid = await OD.clientId();
  const back = '<button class="sec" data-act="back">← Indietro</button>';
  const setup = `<div class="box"><small>ID client dell'app Azure</small>
    <input type="text" id="cid" value="${esc(cid)}" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx">
    <button class="sec" data-act="savecid">Salva ID</button>
    <small>URI di reindirizzamento da registrare su Azure (tipo «Applicazione a pagina singola»):<br><code>${esc(OD.redirect)}</code></small></div>`;
  if (!cid) return `<h1>☁️ OneDrive</h1>${setup}${back}`;
  if (!(await OD.connected())) return `<h1>☁️ OneDrive</h1><button data-act="odlogin">Collega OneDrive</button>${setup}${back}`;
  const dest = await kvGet('od_dest'), err = await kvGet('od_err');
  const q = (await tAll()).reduce((n, t) => n + t.collages.filter(c => !c.up).length + (t.rep && !t.rep.up ? 1 : 0), 0);
  const st = ui.odst, names = ui.odnames, path = '/' + names.join('/');
  let list = '', off = '';
  try {
    const fs = await OD.folders(st[st.length - 1] || null);
    list = fs.map(f => `<a class="fld" data-act="odopen" data-id="${f.id}" data-name="${esc(f.name)}">📁 ${esc(f.name)}</a>`).join('');
  } catch (e) {
    off = e.message === 'LOGIN' ? '<small>Accesso scaduto: tocca «Ricollega».</small>' : '<small>Senza rete non posso sfogliare OneDrive.</small>';
  }
  return `<h1>☁️ OneDrive</h1>
  <div class="box"><small>Cartella di destinazione</small><br><b>${esc(dest ? dest.path : '— non scelta —')}</b><br>
   <small>In coda: ${q}${err ? ' · ' + esc(err) : ''}</small></div>
  <button class="sec" data-act="odsync">Sincronizza ora</button>
  <div class="box"><small>Sfoglia: ${esc(path)}</small>
   ${st.length ? '<a class="fld" data-act="odup">⬆️ Livello superiore</a>' : ''}${list}${off}
   <button data-act="odpick">Scegli questa cartella</button>
   <input type="text" id="newf" placeholder="Nuova cartella qui dentro">
   <button class="sec" data-act="odnew">Crea e apri</button></div>
  <button class="sec" data-act="odlogin">Ricollega</button>
  <button class="sec" data-act="odlogout">Scollega</button>
  ${setup}${back}`;
}

// ---------- azioni ----------
const actions = {
  ...ORE.actions,
  ...SRV.actions,
  async start() {
    const raw = clean($('#nome').value);
    const t = { id: 't' + Date.now(), name: raw || tempName(), status: 'open', created: Date.now(),
      nPhoto: 0, nCollage: 0, photos: [], pending: [], collages: [], od: null };
    await tPut(t); await kvSet('cur', t.id); ui.view = 'trip';
  },
  cam() { $('#cam').click(); return false; },
  gal() { $('#gal').click(); return false; },
  async collage() {
    const id = await kvGet('cur');
    busy(true);
    try { if (!(await flush(id))) ui.msg = 'Nessuna foto in attesa.'; } catch (e) { ui.msg = 'Errore: ' + e.message; }
    busy(false); sync();
  },
  async togglecrop() { await kvSet('crop', (await kvGet('crop')) === false); },
  async redo(el) {
    const id = await kvGet('cur') || ui.tid;
    const t = await tGet(id), c = t.collages.find(k => k.key === el.dataset.key);
    if (!c || !c.keys) return;
    busy(true);
    try {
      const crop = c.crop === false;                                  // inverte
      const blobs = [];
      for (const k of c.keys) { const b = await bGet(k); if (!b) throw new Error('Foto originali non più disponibili'); blobs.push(b); }
      await bPut(c.key, await makeCollageBlob(blobs, crop));
      await mutate(id, x => { const y = x.collages.find(k => k.key === c.key); y.crop = crop; y.up = false; y.sv = false; });
    } catch (e) { ui.msg = 'Errore: ' + e.message; }
    busy(false); sync();
  },
  async rename() {
    const nn = clean($('#rin').value); if (!nn) return;
    const id = await kvGet('cur');
    if ((await tAll()).some(t => t.id !== id && t.name.toLowerCase() === nn.toLowerCase())) { ui.msg = `Esiste già una trasferta «${nn}».`; return; }
    const t = await mutate(id, x => { x.name = nn; });
    if (t.od && navigator.onLine && await OD.connected()) {
      try { const u = await OD.rename(t.od.id, nn); await mutate(id, x => { x.od.name = nn; if (u) x.od.url = u; }); } catch (e) { /* offline: resta il vecchio nome remoto */ }
    }
  },
  async close() {
    if (!confirm('Chiudere la trasferta? Le foto originali verranno cancellate (restano i collage).')) return false;
    const id = await kvGet('cur');
    busy(true);
    try {
      await flush(id);
      const t = await tGet(id);
      for (const k of t.photos) await bDel(k);
      await mutate(id, x => { x.photos = []; x.pending = []; x.status = 'closed'; });
      await kvSet('cur', null);
      ui.view = 'detail'; ui.tid = id; ui.msg = 'Trasferta chiusa. Originali cancellati.';
    } catch (e) { ui.msg = 'Errore: ' + e.message; }
    busy(false); sync();
  },
  detail(el) { ui.tid = el.dataset.id; ui.view = 'detail'; },
  async back() { ui.view = 'home'; },
  async save(el) {
    const t = await tGet(ui.tid);
    await saveFiles(t, t.collages.filter(c => c.key === el.dataset.key)); return false;
  },
  async saveall(el) { const t = await tGet(el.dataset.id); await saveFiles(t, t.collages); return false; },
  async del(el) {
    const t = await tGet(el.dataset.id);
    const nonUp = t.collages.some(c => !c.up) && await OD.connected();
    if (!confirm(`Eliminare «${t.name}» dall'app? ${nonUp ? 'Alcuni collage non sono ancora su OneDrive. ' : ''}Non si può annullare.`)) return false;
    for (const c of t.collages) await bDel(c.key);
    if (t.rep) await bDel(t.rep.key);
    if (t.ore && t.ore.firma) await bDel(t.ore.firma);
    await tDel(t.id); ui.view = 'home';
  },
  install() { if (installEvt) { installEvt.prompt(); installEvt = null; } return false; },
  // OneDrive
  od() { ui.view = 'od'; ui.odst = []; ui.odnames = []; },
  async savecid() { await kvSet('od_cid', $('#cid').value.trim()); ui.msg = 'ID salvato.'; },
  async odlogin() { await OD.login(); return false; },
  async odlogout() { await kvSet('od_tok', null); ui.msg = 'OneDrive scollegato.'; },
  odopen(el) { ui.odst.push(el.dataset.id); ui.odnames.push(el.dataset.name); },
  odup() { ui.odst.pop(); ui.odnames.pop(); },
  async odpick() {
    await kvSet('od_dest', { id: ui.odst[ui.odst.length - 1] || null, path: '/' + ui.odnames.join('/') });
    for (const t of await tAll()) if (t.collages.some(c => !c.up) || (t.rep && !t.rep.up)) await mutate(t.id, x => { x.od = null; });
    ui.msg = 'Cartella di destinazione scelta.'; sync();
  },
  async odnew() {
    const n = clean($('#newf').value); if (!n) return;
    try { const f = await OD.ensureFolder(ui.odst[ui.odst.length - 1] || null, n); ui.odst.push(f.id); ui.odnames.push(f.name); }
    catch (e) { ui.msg = 'OneDrive: ' + e.message; }
  },
  async odsync() {
    if (!(await kvGet('od_dest'))) ui.msg = 'Scegli prima la cartella di destinazione.';
    else { await sync(); }
  }
};

document.addEventListener('click', async ev => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  ev.preventDefault();
  const f = actions[el.dataset.act];
  if (!f) return;
  try { if ((await f(el)) === false) return; } catch (e) { ui.msg = 'Errore: ' + (e.message || e); }
  render();
});
for (const id of ['#cam', '#gal']) {
  $(id).addEventListener('change', e => { const fs = [...e.target.files]; e.target.value = ''; addPhotos(fs); });
}

// ---------- avvio ----------
(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  SRV.sub = 'Trasferte'; SRV.cart = 'scontrini';
  if (SRV.fromHash()) ui.msg = 'Server collegato.';
  await OD.handleRedirect();
  await render();
  sync();
})();

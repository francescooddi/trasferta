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

// ---------- collage ----------
async function makeCollageBlob(blobs) {
  const bms = [];
  for (const b of blobs) bms.push(await createImageBitmap(b, { imageOrientation: 'from-image' }));
  const h = Math.min(Math.max(...bms.map(b => b.height)), MAXH);
  const ws = bms.map(b => Math.round(b.width * h / b.height));
  const W = ws.reduce((a, b) => a + b, 0) + PAD * (bms.length + 1);
  const c = document.createElement('canvas');
  c.width = W; c.height = h + 2 * PAD;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  let x = PAD;
  bms.forEach((b, i) => { g.drawImage(b, x, PAD, ws[i], h); x += ws[i] + PAD; b.close(); });
  const out = await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Collage non riuscito')), 'image/jpeg', 0.92));
  c.width = c.height = 0;
  return out;
}

async function flush(id) {
  const t = await tGet(id);
  if (!t || !t.pending.length) return false;
  const blobs = [];
  for (const k of t.pending) blobs.push(await bGet(k));
  const out = await makeCollageBlob(blobs);
  const n = t.nCollage + 1, key = `${t.id}/c${n}`;
  await bPut(key, out);
  await mutate(id, x => {
    x.nCollage = n; x.pending = [];
    x.collages.push({ key, name: `collage_${pad2(n)}.jpg`, up: false });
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
  if (syncing || !navigator.onLine) return;
  const dest = await kvGet('od_dest');
  if (!dest || !(await OD.connected())) return;
  syncing = true;
  try {
    for (const t0 of await tAll()) {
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
  const q = (await tAll()).reduce((n, t) => n + t.collages.filter(c => !c.up).length, 0);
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
  ${installEvt ? '<button class="sec" data-act="install">📲 Installa l\'app</button>' : ''}`;
}

async function viewTrip(id) {
  const t = await tGet(id);
  const last = t.collages[t.collages.length - 1];
  const img = last ? `<div class="box"><small>Ultimo collage</small><br><img src="${thumb(await bGet(last.key))}" alt=""></div>` : '';
  return `<h1>${esc(t.name)}</h1>
  <small>Collage: ${t.collages.length} · foto in attesa: ${t.pending.length}/${PER}</small>
  ${isTemp(t) ? '<div class="msg">Cartella provvisoria: dai il nome definitivo qui sotto.</div>' : ''}
  <button data-act="cam">📷 Scatta foto</button>
  <button class="sec" data-act="gal">🖼️ Dalla galleria</button>
  <button class="sec" data-act="collage">Crea collage ora (1–2 foto)</button>
  ${img}
  ${t.collages.length ? '<button class="sec" data-act="detail" data-id="' + t.id + '">Tutti i collage · salva / condividi</button>' : ''}
  <div class="box"><input type="text" id="rin" placeholder="Nuovo nome cartella"><button class="sec" data-act="rename">Rinomina</button></div>
  <button class="red" data-act="close">Chiudi trasferta</button>
  <button class="sec" data-act="od" style="margin-top:14px">☁️ OneDrive: ${esc(await odLabel())}</button>`;
}

async function viewDetail() {
  const t = await tGet(ui.tid);
  if (!t) { ui.view = 'home'; return viewHome(); }
  const dest = await OD.connected();
  const items = [];
  for (const c of t.collages) {
    items.push(`<div class="box"><img src="${thumb(await bGet(c.key))}" alt="">
      <div class="row"><small>${esc(c.name)}${dest ? (c.up ? ' · ☁️ caricato' : ' · in coda') : ''}</small></div>
      <button class="sec small" data-act="save" data-key="${c.key}">Salva / condividi</button></div>`);
  }
  return `<h1>${esc(t.name)}</h1>
  <small>${t.status === 'closed' ? 'Chiusa' : 'In corso'} · ${t.collages.length} collage</small>
  ${t.collages.length ? '<button data-act="saveall" data-id="' + t.id + '">Salva / condividi tutti</button>' : ''}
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
  const q = (await tAll()).reduce((n, t) => n + t.collages.filter(c => !c.up).length, 0);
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
    for (const t of await tAll()) if (t.collages.some(c => !c.up)) await mutate(t.id, x => { x.od = null; });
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
  await OD.handleRedirect();
  await render();
  sync();
})();

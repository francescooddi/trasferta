'use strict';
/* Collegamento al server personale Nova (il laptop Linux, raggiunto con Tailscale).
   - Salva indirizzo e chiave nel telefono (localStorage), si imposta aprendo un link con #srv=...&key=...
   - Invia in coda i PDF (e i collage) nella cartella giusta del server; se non c'è rete restano nel telefono e partono dopo.
   Usa le funzioni dell'app che lo include: tAll, mutate, bGet, clean, ui, $, esc, render. */
const SRV = (() => {
  const g = k => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
  const s = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} };
  const norm = u => { u = (u || '').trim().replace(/\/+$/, ''); if (u && !/^https?:\/\//i.test(u)) u = 'https://' + u; return u; };
  const on = () => !!(g('srv_url') && g('srv_key'));

  // link di collegamento: https://…/#srv=INDIRIZZO&key=CHIAVE
  function fromHash() {
    const m = location.hash.match(/srv=([^&]+)&key=([^&]+)/);
    if (!m) return false;
    s('srv_url', norm(decodeURIComponent(m[1]))); s('srv_key', decodeURIComponent(m[2]).trim()); s('srv_err', '');
    try { history.replaceState(null, '', location.pathname + location.search); } catch {}
    return true;
  }

  async function call(path, opt = {}) {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), opt.timeout || 20000);
    try {
      const r = await fetch(g('srv_url') + path, { method: opt.method || 'GET', body: opt.body, signal: ctl.signal,
        headers: { Authorization: 'Bearer ' + g('srv_key'), ...(opt.headers || {}) } });
      if (!r.ok) {
        let m = ''; try { m = (await r.json()).error; } catch {}
        const e = new Error(r.status === 401 ? 'Chiave non valida' : (m || 'Errore ' + r.status)); e.status = r.status; throw e;
      }
      return r;
    } catch (e) {
      if (e.name === 'AbortError' || /Failed to fetch|Load failed|NetworkError/i.test(e.message)) throw new Error('Server non raggiungibile (Tailscale attivo?)');
      throw e;
    } finally { clearTimeout(to); }
  }
  const put = (dir, name, blob) => call('/api/upload?path=' + encodeURIComponent(dir) + '&name=' + encodeURIComponent(name),
    { method: 'POST', body: blob, headers: { 'Content-Type': 'application/octet-stream' }, timeout: 120000 });
  const ping = async () => { const r = await call('/api/list?path=', { timeout: 8000 }); return r.json(); };

  let busy = false, again = false;
  // invia tutto ciò che non è ancora sul server
  async function sync() {
    if (!on() || !navigator.onLine) return;
    if (busy) { again = true; return; }
    busy = true; let n = 0, err = '';
    try {
      do {
        again = false;
        for (const t0 of await tAll()) {
          const dir = SRV.sub + '/' + (clean(t0.name) || 'senza nome'), cart = SRV.cart ? dir + '/' + SRV.cart : dir;
          if (t0.svd !== dir) {                                    // cartella nuova, oppure la trasferta è stata rinominata
            if (t0.svd) { try { await call('/api/rename?path=' + encodeURIComponent(t0.svd) + '&to=' + encodeURIComponent(dir), { method: 'POST' }); } catch {} }
            await call('/api/mkdir?path=' + encodeURIComponent(cart), { method: 'POST' });
            await mutate(t0.id, x => { x.svd = dir; });
          }
          if (t0.rep && !t0.rep.sv) {
            const b = await bGet(t0.rep.key);
            if (b) { await put(dir, t0.rep.name, b); n++; await mutate(t0.id, x => { if (x.rep && x.rep.key === t0.rep.key && x.rep.name === t0.rep.name) x.rep.sv = true; }); }
          }
          for (const c0 of (t0.collages || []).filter(c => !c.sv)) {
            const b = await bGet(c0.key);
            if (b) { await put(cart, c0.name.replace(/^collage_/, 'scontrini_'), b); n++; await mutate(t0.id, x => { const c = x.collages.find(k => k.key === c0.key); if (c) c.sv = true; }); }
          }
        }
      } while (again);
    } catch (e) { err = e.message; }
    busy = false;
    const old = g('srv_err'); s('srv_err', err);
    if ((n || err !== old) && typeof render === 'function' && ui.view !== 'srv') render();
  }

  async function inCoda() {
    let q = 0;
    for (const t of await tAll()) q += (t.rep && !t.rep.sv ? 1 : 0) + (t.collages || []).filter(c => !c.sv).length;
    return q;
  }
  async function label() {
    if (!on()) return 'non collegato';
    const q = await inCoda(), e = g('srv_err');
    return (e ? 'problema' : 'collegato') + (q ? ` · in coda ${q}` : '');
  }
  async function view() {
    const q = await inCoda(), e = g('srv_err');
    return `<h1>💻 Server personale</h1>
    <div class="box"><small>Stato: ${on() ? esc(g('srv_url')) : 'non collegato'}</small>
      ${on() ? `<small>${q ? 'In coda da inviare: ' + q : 'Tutto inviato.'}${e ? '<br>⚠️ ' + esc(e) : ''}</small>` : ''}
      <input type="text" id="srvurl" placeholder="Indirizzo del server" value="${esc(g('srv_url'))}" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false">
      <input type="text" id="srvkey" placeholder="Chiave" value="${esc(g('srv_key'))}" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false">
      <button data-act="srvsave">Salva e prova</button>
      ${on() ? '<button class="sec" data-act="srvsync">Invia adesso</button><button class="sec" data-act="srvoff">Scollega</button>' : ''}
    </div>
    <small>Serve l'app Tailscale accesa sul telefono. Senza collegamento i file restano nel telefono e partono appena torna.</small>
    <button class="sec" data-act="srvback" style="margin-top:14px">← Indietro</button>`;
  }
  const actions = {
    srvopen() { ui.view = 'srv'; },
    srvback() { ui.view = 'home'; },
    async srvsave() {
      s('srv_url', norm($('#srvurl').value)); s('srv_key', ($('#srvkey').value || '').trim());
      if (!on()) { ui.msg = 'Inserisci indirizzo e chiave.'; return; }
      try { const j = await ping(); s('srv_err', ''); ui.msg = 'Server collegato (' + Math.round(j.free / 1e9) + ' GB liberi).'; sync(); }
      catch (e) { s('srv_err', e.message); ui.msg = 'Server: ' + e.message; }
    },
    async srvsync() { await sync(); ui.msg = g('srv_err') ? 'Server: ' + g('srv_err') : 'Invio completato.'; },
    srvoff() { s('srv_url', ''); s('srv_key', ''); s('srv_err', ''); ui.msg = 'Server scollegato.'; }
  };
  window.addEventListener('online', () => sync());
  return { sub: 'Commesse', cart: '', on, fromHash, sync, label, view, actions, ping, err: () => g('srv_err') };
})();
const srvKick = () => SRV.sync();

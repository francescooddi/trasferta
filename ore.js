'use strict';
/* Nova Trasferta — foglio ore (Technical Intervention Report).
   Dati nella trasferta (t.ore), firma del cliente a schermo, PDF compilato sul modello Fosber (modello.pdf).
   Usa le funzioni di app.js (tGet, tPut, mutate, bGet, bPut, ui, esc, pad2, ...) solo al momento dell'uso. */

const ORE = (() => {
  const TECNICO = 'Francesco Oddi';
  const NOTE = ['Travel', 'Installation', 'Supervision', 'Other'];
  const PER_PAGINA = 10;

  // ---------- date e orari ----------
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDay = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
  const fmtData = s => { const [y, m, d] = s.split('-').map(Number); return `${d}/${m}/${y}`; };
  const GG = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
  const etichetta = s => `${GG[parse(s).getDay()]} ${fmtData(s)}`;
  const tm = s => s ? (+s.slice(0, 2)) * 60 + (+s.slice(3)) : null;
  const fmtOra = s => s ? (s === '00:00' ? '00:00' : `${+s.slice(0, 2)}:${s.slice(3)}`) : '';
  // orari più usati: partono già impostati nei giorni nuovi
  const TIPICO = { a1: '08:00', b1: '12:30', a2: '13:30', b2: '17:30' };
  const ORARI = (() => { const o = []; for (let h = 0; h < 24; h++) for (const m of ['00', '30']) o.push(`${String(h).padStart(2, '0')}:${m}`); return o; })();

  function minuti(g) {
    let tot = 0;
    // giornata continua: solo "Da" iniziale e "A" finale (senza pausa) = un unico intervallo
    const coppie = (!g.b1 && !g.a2 && g.a1 && g.b2) ? [[g.a1, g.b2]] : [[g.a1, g.b1], [g.a2, g.b2]];
    for (const [a, b] of coppie) {
      const x = tm(a), y = tm(b);
      if (x == null || y == null || x === y) continue;
      tot += y > x ? y - x : y + 1440 - x;          // fine alle 00:00 = mezzanotte
    }
    return tot;
  }
  const fmtOre = m => m ? String(Math.round(m / 60 * 100) / 100) : '';

  // ---------- dati ----------
  // giorno nuovo: feriale con gli orari tipici; sabato e domenica vuoti (se non lo aggiungi tu a mano)
  const nuovoGiorno = (d, forza) => { const w = parse(d).getDay(); return { d, ...((forza || (w !== 0 && w !== 6)) ? TIPICO : { a1: '', b1: '', a2: '', b2: '' }), n: '', x: '' }; };

  // Crea (se manca) la sezione ore e aggiunge tutti i giorni dall'avvio della trasferta a oggi.
  function ensure(t) {
    let ch = false;
    if (!t.ore) {
      t.ore = { bes: '', contatto: '', extra: [], macchine: '', garanzia: '', safety: '', giorni: [], skip: [], firma: null, dataFirma: '' };
      ch = true;
    }
    const o = t.ore, start = iso(new Date(t.created)), oggi = iso(new Date());
    const have = new Set(o.giorni.map(g => g.d)), skip = new Set(o.skip);
    let d = start, n = 0;
    while (d <= oggi && n++ < 500) {
      if (!have.has(d) && !skip.has(d)) { o.giorni.push(nuovoGiorno(d)); ch = true; }
      d = addDay(d, 1);
    }
    o.giorni.sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : 0);
    return ch;
  }
  let coda = Promise.resolve();
  const upd = fn => {
    const id = ui.oid;
    coda = coda.then(() => mutate(id, t => { ensure(t); fn(t.ore, t); })).catch(() => {});
    return coda;
  };

  // ---------- schermata ----------
  const opzioni = sel => `<option value="">—</option>` + ORARI.map(o => `<option value="${o}"${o === sel ? ' selected' : ''}>${fmtOra(o)}</option>`).join('');
  const seg = (k, v, tx, cur) => `<button class="sec small seg${cur === v ? ' on' : ''}" data-act="oreset" data-k="${k}" data-v="${v}">${tx}</button>`;

  function cardGiorno(g) {
    const m = minuti(g), isOther = g.n === 'Other';
    return `<div class="box day" id="dc-${g.d}">
      <div class="dayh"><b>${etichetta(g.d)}</b><span>Ore: <b id="h-${g.d}">${fmtOre(m) || '—'}</b></span>
        <a class="x" data-act="oredel" data-d="${g.d}" title="Togli il giorno">✕</a></div>
      <div class="tgrid">
        <label>Da<select data-d="${g.d}" data-k="a1">${opzioni(g.a1)}</select></label>
        <label>A<select data-d="${g.d}" data-k="b1">${opzioni(g.b1)}</select></label>
        <label>Da<select data-d="${g.d}" data-k="a2">${opzioni(g.a2)}</select></label>
        <label>A<select data-d="${g.d}" data-k="b2">${opzioni(g.b2)}</select></label>
      </div>
      <button class="sec small" data-act="oretipo" data-d="${g.d}">⏱ Orario standard 8:00–12:30 · 13:30–17:30</button>
      <label>Notes<select data-d="${g.d}" data-k="n"><option value="">—</option>${NOTE.map(n => `<option${n === g.n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
      <input type="text" data-d="${g.d}" data-k="x" id="x-${g.d}" placeholder="Scrivi la nota" value="${esc(g.x)}"${isOther ? '' : ' hidden'}>
    </div>`;
  }

  async function view() {
    const id = ui.oid;
    let t = await tGet(id);
    if (!t) { ui.view = 'home'; return viewHome(); }
    if (ensure(t)) await tPut(t);
    const o = t.ore, firmata = !!o.firma;
    return `<h1>⏱ Ore di lavoro</h1>
    <small>${esc(t.name)} · dal ${fmtData(iso(new Date(t.created)))}</small>
    <div class="box">
      <label>Customer<input type="text" value="${esc(t.name)}" disabled></label>
      <label>N. BES (facoltativo)<input type="text" data-f="bes" value="${esc(o.bes)}" placeholder="es. BES 26 38355"></label>
      <label>Contact<input type="text" data-f="contatto" value="${esc(o.contatto)}" placeholder="Nome del referente"></label>
      <label>Names of technicians</label>
      <div class="chips"><span class="chip">${TECNICO}</span>${o.extra.map((n, i) => `<span class="chip">${esc(n)} <a data-act="oretecdel" data-i="${i}">✕</a></span>`).join('')}</div>
      <div class="row"><input type="text" id="tecnew" placeholder="Altro tecnico"><button class="sec small" data-act="oretecadd" style="flex:0 0 38%">Aggiungi</button></div>
      <label>Machines<input type="text" data-f="macchine" value="${esc(o.macchine)}" placeholder="es. TW4"></label>
      <label>Warranty</label>
      <div class="row">${seg('garanzia', 'si', 'Yes', o.garanzia)}${seg('garanzia', 'no', 'No', o.garanzia)}</div>
      <label>Safety inspection</label>
      <div class="row">${seg('safety', 'ok', 'OK', o.safety)}${seg('safety', 'notok', 'NOT OK', o.safety)}</div>
    </div>
    ${o.giorni.map(cardGiorno).join('')}
    ${ui.oadd ? `<div class="box"><small>Giorno da aggiungere</small>
      <input type="date" id="newday" value="${addDay(o.giorni.length ? o.giorni[o.giorni.length - 1].d : iso(new Date()), 1)}">
      <small>Di solito è il giorno dopo l'ultimo: puoi cambiarlo (anche un giorno tolto per sbaglio). I giorni restano in ordine di data.</small>
      <div class="row"><button data-act="oredayok">Aggiungi</button><button class="sec" data-act="oredayno">Annulla</button></div></div>`
      : '<button class="sec" data-act="oreday">+ Aggiungi giorno</button>'}
    <div class="box">
      <small>Firma del cliente</small>
      ${firmata ? `<div class="sigprev"><img src="${await sigUrl(o.firma)}" alt="Firma"></div><small>Data firma: ${fmtData(o.dataFirma)}</small>` : '<small>Non ancora firmato.</small>'}
      <button data-act="orefirma">✍️ ${firmata ? 'Rifai la firma del cliente' : 'Firma del cliente'}</button>
    </div>
    <button class="sec" data-act="orepdf">📄 ${firmata ? 'Esporta di nuovo il PDF' : 'Esporta PDF (senza firma cliente)'}</button>
    <button class="sec" data-act="oreback" style="margin-top:14px">← Indietro</button>`;
  }
  async function sigUrl(key) { const b = await bGet(key); return b ? thumb(b) : ''; }

  // ---------- modifiche dal modulo ----------
  document.addEventListener('input', e => {
    const el = e.target;
    if (ui.view !== 'ore') return;
    if (el.dataset.f) { const k = el.dataset.f, v = el.value; upd(o => { o[k] = v; }); }
    else if (el.dataset.k === 'x') { const d = el.dataset.d, v = el.value; upd(o => { const g = o.giorni.find(x => x.d === d); if (g) g.x = v; }); }
  });
  document.addEventListener('change', e => {
    const el = e.target;
    if (ui.view !== 'ore' || !el.dataset.k || el.tagName !== 'SELECT') return;
    const d = el.dataset.d, k = el.dataset.k, v = el.value;
    upd(o => {
      const g = o.giorni.find(x => x.d === d); if (!g) return;
      g[k] = v;
      const h = document.getElementById('h-' + d); if (h) h.textContent = fmtOre(minuti(g)) || '—';
    });
    if (k === 'n') { const x = document.getElementById('x-' + d); if (x) { x.hidden = v !== 'Other'; if (v === 'Other') x.focus(); } }
  });

  // ---------- firma a schermo ----------
  function chiediFirma() {
    return new Promise(resolve => {
      const ov = document.createElement('div');
      ov.id = 'firmaov';
      ov.innerHTML = `<div class="fbox"><h1>Firma del cliente</h1><small>Firma nel riquadro con il dito.</small>
        <canvas id="sigc"></canvas>
        <div class="row"><button class="sec" id="sgClr">Cancella</button><button class="sec" id="sgNo">Annulla</button></div>
        <button id="sgOk">Conferma firma</button></div>`;
      document.body.appendChild(ov);
      const cv = ov.querySelector('#sigc'), dpr = Math.max(1, window.devicePixelRatio || 1);
      const r = cv.getBoundingClientRect();
      cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
      const g = cv.getContext('2d');
      g.scale(dpr, dpr); g.lineWidth = 2.6; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#0a0a23';
      let down = false, lx = 0, ly = 0, box = null;
      const pos = ev => { const b = cv.getBoundingClientRect(); return [ev.clientX - b.left, ev.clientY - b.top]; };
      const grow = (x, y) => { box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)] : [x, y, x, y]; };
      cv.addEventListener('pointerdown', ev => { ev.preventDefault(); cv.setPointerCapture(ev.pointerId); down = true; [lx, ly] = pos(ev); grow(lx, ly); g.beginPath(); g.arc(lx, ly, 1.1, 0, 7); g.fill(); });
      cv.addEventListener('pointermove', ev => {
        if (!down) return; ev.preventDefault();
        const [x, y] = pos(ev);
        g.beginPath(); g.moveTo(lx, ly); g.lineTo(x, y); g.stroke(); grow(x, y); lx = x; ly = y;
      });
      const up = () => { down = false; };
      cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
      const chiudi = v => { ov.remove(); resolve(v); };
      ov.querySelector('#sgClr').onclick = () => { g.clearRect(0, 0, cv.width, cv.height); box = null; };
      ov.querySelector('#sgNo').onclick = () => chiudi(null);
      ov.querySelector('#sgOk').onclick = () => {
        if (!box || box[2] - box[0] < 8 && box[3] - box[1] < 8) return;
        const p = 6, x0 = Math.max(0, (box[0] - p) * dpr), y0 = Math.max(0, (box[1] - p) * dpr);
        const x1 = Math.min(cv.width, (box[2] + p) * dpr), y1 = Math.min(cv.height, (box[3] + p) * dpr);
        const out = document.createElement('canvas'); out.width = Math.max(1, Math.round(x1 - x0)); out.height = Math.max(1, Math.round(y1 - y0));
        out.getContext('2d').drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
        out.toBlob(b => chiudi(b), 'image/png');
      };
    });
  }

  // ---------- PDF ----------
  const pulisci = s => String(s ?? '').replace(/[^\x20-\x7E -ÿ–—‘’“”€•…]/g, '?').replace(/\s+/g, ' ').trim();
  const H = 841.89;

  async function buildPdf(t) {
    const { PDFDocument, StandardFonts, rgb } = PDFLib;
    const o = t.ore;
    const tmpl = await PDFDocument.load(await (await fetch('modello.pdf')).arrayBuffer());
    const out = await PDFDocument.create();
    const fB = await out.embedFont(StandardFonts.HelveticaBold);
    const fBI = await out.embedFont(StandardFonts.HelveticaBoldOblique);
    const fR = await out.embedFont(StandardFonts.Helvetica);
    const sig = o.firma ? await out.embedPng(await (await bGet(o.firma)).arrayBuffer()) : null;
    const nero = rgb(0, 0, 0);
    const giorni = o.giorni, pagine = Math.max(1, Math.ceil(giorni.length / PER_PAGINA));
    const tecnici = [TECNICO, ...o.extra].join(', ');

    for (let p = 0; p < pagine; p++) {
      const [pg] = await out.copyPages(tmpl, [0]);
      out.addPage(pg);
      // testo con base a "alto" (coordinate dall'alto della pagina, in punti)
      const tx = (s, x, base, font, size, maxW) => {
        s = pulisci(s); if (!s) return;
        let sz = size;
        if (maxW) while (sz > 6 && font.widthOfTextAtSize(s, sz) > maxW) sz -= 0.25;
        pg.drawText(s, { x, y: H - base, size: sz, font, color: nero });
      };
      // intestazione (testo ridisegnato: stessa posizione dell'originale)
      const head = 'CUSTOMER CARE DEPARTMENT', hs = 167.9 / fB.widthOfTextAtSize(head, 1);
      pg.drawText(head, { x: 313.95, y: H - (27.38 + 0.905 * hs), size: hs, font: fB, color: nero });

      tx(t.name, 115.3, 134.5, fBI, 10, 330);
      tx(o.bes, 455.85, 134.5, fBI, 10, 104);
      tx(o.contatto, 105.87, 146.5, fBI, 10, 340);
      tx(tecnici, 174.22, 158.5, fBI, 10, 275);
      tx(o.macchine, 125.52, 170.5, fB, 10, 320);
      if (o.garanzia === 'si') tx('X', 519.5, 182.5, fB, 10);
      if (o.garanzia === 'no') tx('X', 548.3, 182.5, fB, 10);

      const righe = giorni.slice(p * PER_PAGINA, (p + 1) * PER_PAGINA);
      righe.forEach((g, r) => {
        const base = 206.5 + 13.95 * r;
        tx(fmtData(g.d), 62.55, base, fR, 10.5);
        [[g.a1, 122.75], [g.b1, 165.25], [g.a2, 207.75], [g.b2, 250.35]].forEach(([v, x]) => tx(fmtOra(v), x, base, fB, 10));
        tx(g.n === 'Other' ? g.x : g.n, 292.85, base + 1.9, fB, 10, 212);
        tx(fmtOre(minuti(g)), 512.55, base, fB, 10);
      });

      // safety: casella con segno di spunta
      const box = (x, on) => {
        pg.drawRectangle({ x, y: H - 356.8, width: 7, height: 7, borderColor: nero, borderWidth: 0.8 });
        if (on) {
          pg.drawLine({ start: { x: x + 1.3, y: H - 353.2 }, end: { x: x + 3, y: H - 355.3 }, thickness: 1, color: nero });
          pg.drawLine({ start: { x: x + 3, y: H - 355.3 }, end: { x: x + 6.2, y: H - 350.6 }, thickness: 1, color: nero });
        }
      };
      box(413, o.safety === 'ok'); box(530.5, o.safety === 'notok');

      // data e firma del cliente
      if (o.dataFirma) {
        const d = fmtData(o.dataFirma), w = fB.widthOfTextAtSize(d, 10);
        tx(d, 312.2 - w / 2, 461.6, fB, 10);
      }
      if (sig) {
        const maxW = 126, maxH = 27, k = Math.min(maxW / sig.width, maxH / sig.height);
        const w = sig.width * k, h = sig.height * k;
        pg.drawImage(sig, { x: 471.3 - w / 2, y: H - 464.5 + (maxH - h) / 2, width: w, height: h });
      }
      // numero di pagina
      if (pagine > 1) {
        pg.drawRectangle({ x: 532, y: H - 807, width: 26, height: 13, color: rgb(1, 1, 1) });
        const s = `${p + 1} / ${pagine}`;
        pg.drawText(s, { x: 553 - fR.widthOfTextAtSize(s, 9), y: H - 803.4, size: 9, font: fR, color: nero });
      }
    }
    out.setTitle(`Technical Intervention Report - ${pulisci(t.name)}`);
    return new Blob([await out.save()], { type: 'application/pdf' });
  }

  async function esporta(id) {
    const t = await tGet(id);
    if (!window.PDFLib) throw new Error('Libreria PDF non caricata: riapri l\'app con la rete attiva una volta.');
    const blob = await buildPdf(t);
    const nome = [clean(t.name) || 'trasferta', clean(t.ore.contatto), 'ore'].filter(Boolean).join('_') + '.pdf', key = `${id}/ore.pdf`;
    await bPut(key, blob);
    await mutate(id, x => { x.rep = { key, name: nome, up: false, sv: false }; });
    srvKick();
    await consegna(blob, nome);
  }
  async function consegna(blob, nome) {
    const f = new File([blob], nome, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      try { await navigator.share({ files: [f], title: nome }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = nome;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
  }

  // ---------- azioni ----------
  const actions = {
    async repsave(el) { const t = await tGet(el.dataset.id); if (t && t.rep) await consegna(await bGet(t.rep.key), t.rep.name); return false; },
    ore(el) { ui.oid = el.dataset.id; ui.ofrom = ui.view; ui.view = 'ore'; ui.oadd = false; },
    async oreback() { ui.oadd = false; ui.view = ui.ofrom === 'detail' ? 'detail' : 'home'; if (ui.view === 'detail') ui.tid = ui.oid; },
    async oreset(el) {
      const k = el.dataset.k, v = el.dataset.v;
      await upd(o => { o[k] = o[k] === v ? '' : v; });
    },
    async oretecadd() {
      const n = clean($('#tecnew').value); if (!n) return;
      await upd(o => { if (!o.extra.includes(n) && n !== TECNICO) o.extra.push(n); });
    },
    async oretecdel(el) { const i = +el.dataset.i; await upd(o => { o.extra.splice(i, 1); }); },
    oreday() { ui.oadd = true; },
    oredayno() { ui.oadd = false; },
    async oredayok() {
      const d = ($('#newday') || {}).value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) { ui.msg = 'Scegli una data.'; return; }
      const t = await tGet(ui.oid);
      if (t && t.ore && t.ore.giorni.some(x => x.d === d)) { ui.msg = `Il giorno ${fmtData(d)} c'è già.`; return; }
      await upd(o => {
        o.skip = o.skip.filter(s => s !== d);
        o.giorni.push(nuovoGiorno(d, true));
        o.giorni.sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : 0);
      });
      ui.oadd = false; ui.msg = `Giorno ${fmtData(d)} aggiunto.`;
    },
    async oretipo(el) {
      const d = el.dataset.d;
      await upd(o => { const g = o.giorni.find(x => x.d === d); if (g) Object.assign(g, TIPICO); });
    },
    async oredel(el) {
      const d = el.dataset.d;
      const t = await tGet(ui.oid), g = t.ore && t.ore.giorni.find(x => x.d === d);
      if (g && (g.a1 || g.b1 || g.a2 || g.b2 || g.n) && !confirm(`Togliere il giorno ${fmtData(d)} con le ore già inserite?`)) return false;
      await upd(o => { o.giorni = o.giorni.filter(x => x.d !== d); if (!o.skip.includes(d)) o.skip.push(d); });
    },
    async orefirma() {
      const oggi = iso(new Date());                    // la data è quella del momento in cui si preme il tasto
      const png = await chiediFirma();
      if (!png) return false;
      const id = ui.oid, key = `${id}/firma`;
      await bPut(key, png);
      await upd(o => { o.firma = key; o.dataFirma = oggi; });
      busy(true);
      try { await esporta(id); } catch (e) { ui.msg = 'Errore PDF: ' + (e.message || e); }
      busy(false); sync();
    },
    async orepdf() {
      busy(true);
      try { await esporta(ui.oid); } catch (e) { ui.msg = 'Errore PDF: ' + (e.message || e); }
      busy(false); sync(); return true;
    }
  };

  return { view, actions, ensure };
})();

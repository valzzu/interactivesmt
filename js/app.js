/* InteractiveSMT - UI / state. */
(function () {
  'use strict';
  const SMT = window.SMT;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const BG = '#0b0f14';
  const STYLE = {
    copper: { color: '#d8ab3c', alpha: 1, z: 1 },
    mask: { color: '#19a974', alpha: 0.35, z: 2 },
    paste: { color: '#b8c0cc', alpha: 0.75, z: 3 },
    silk: { color: '#f4f4ee', alpha: 0.95, z: 4 },
    outline: { color: '#ffe14a', alpha: 1, z: 5 },
    drill: { color: BG, alpha: 1, z: 6 },
    other: { color: '#7aa2d6', alpha: 0.8, z: 0 },
  };
  const TYPE_OPTIONS = [
    ['copper:top', 'Copper top'], ['copper:bottom', 'Copper bottom'], ['copper:inner', 'Copper inner'],
    ['silk:top', 'Silk top'], ['silk:bottom', 'Silk bottom'],
    ['mask:top', 'Mask top'], ['mask:bottom', 'Mask bottom'],
    ['paste:top', 'Paste top'], ['paste:bottom', 'Paste bottom'],
    ['outline:', 'Outline'], ['drill:', 'Drill'], ['other:', 'Other'],
  ];

  const S = {
    layers: [],
    parts: [],
    groups: [],
    groupMap: new Map(),
    pnpName: '',
    sig: '',
    side: 'top',
    view: { cx: 0, cy: 0, scale: 5 },
    off: { x: 0, y: 0, flipY: false },
    sel: null,
    selGroup: null,
    follow: true,
    order: 'ref',
    filter: '',
    hideDone: false,
    history: [],
    alignScore: null,
    bom: null,
  };

  const stage = $('stage'), cv = $('cv'), ov = $('ov');
  let W = 0, H = 0, dpr = 1;

  /* ---------------- helpers ---------------- */
  const mir = () => (S.side === 'bottom' ? -1 : 1);
  function w2s(x, y) { const v = S.view; return [W / 2 + mir() * v.scale * (x - v.cx), H / 2 - v.scale * (y - v.cy)]; }
  function s2w(px, py) { const v = S.view; return [v.cx + (px - W / 2) / (mir() * v.scale), v.cy - (py - H / 2) / v.scale]; }
  function partPos(p) { return [p.x + S.off.x, (S.off.flipY ? -p.y : p.y) + S.off.y]; }

  let toastTimer = 0;
  function toast(msg, ms) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms || 3500);
  }

  /* ---------------- rendering ---------------- */
  let raf = 0, dirtyLayers = true;
  function schedule(layers) {
    if (layers) dirtyLayers = true;
    if (!raf) raf = requestAnimationFrame(tick);
  }
  function tick(t) {
    raf = 0;
    if (dirtyLayers) { drawLayers(); dirtyLayers = false; }
    drawOverlay(t);
    if (S.sel != null && !document.hidden) schedule(false);
  }

  function resize() {
    dpr = window.devicePixelRatio || 1;
    W = stage.clientWidth; H = stage.clientHeight;
    for (const c of [cv, ov]) { c.width = Math.max(1, Math.round(W * dpr)); c.height = Math.max(1, Math.round(H * dpr)); }
    schedule(true);
  }

  function visibleLayers() {
    return S.layers
      .filter((l) => l.visible && (l.side == null || l.side === 'inner' || l.side === S.side))
      .sort((a, b) => STYLE[a.kind].z - STYLE[b.kind].z);
  }

  function renderLayer(l) {
    if (!l.cv) l.cv = document.createElement('canvas');
    l.cv.width = cv.width; l.cv.height = cv.height;
    const c = l.cv.getContext('2d');
    const v = S.view, k = v.scale * dpr, m = mir();
    c.setTransform(m * k, 0, 0, -k, W * dpr / 2 - m * k * v.cx, H * dpr / 2 + k * v.cy);
    const minW = 0.8 / k;
    for (const it of l.items) {
      c.globalCompositeOperation = it.pol === 'D' ? 'source-over' : 'destination-out';
      if (it.kind === 'fill') {
        c.fillStyle = l.color;
        c.fill(it.path, it.eo ? 'evenodd' : 'nonzero');
      } else {
        c.strokeStyle = l.color;
        c.lineWidth = Math.max(it.w, minW);
        c.lineCap = 'round'; c.lineJoin = 'round';
        c.stroke(it.path);
      }
    }
    c.globalCompositeOperation = 'source-over';
  }

  function drawLayers() {
    const ctx = cv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, cv.width, cv.height);
    const v = S.view;
    const key = [cv.width, cv.height, v.cx, v.cy, v.scale, S.side].join('|');
    for (const l of visibleLayers()) {
      if (l.cacheKey !== key) { renderLayer(l); l.cacheKey = key; }
      ctx.globalAlpha = l.alpha;
      ctx.drawImage(l.cv, 0, 0);
    }
    ctx.globalAlpha = 1;
  }

  function drawOverlay(t) {
    const ctx = ov.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.lineJoin = 'round';
    const showLabels = S.view.scale >= 4;
    let labels = 0;
    const sel = S.sel != null ? S.parts[S.sel] : null;

    for (let i = 0; i < S.parts.length; i++) {
      const p = S.parts[i];
      if (p.side !== S.side || p === sel) continue;
      const [wx, wy] = partPos(p);
      const [x, y] = w2s(wx, wy);
      if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
      const inGroup = p.gk === S.selGroup;
      if (p.placed) {
        // green disc with a check mark; shrinks a little when zoomed far out so dense boards stay readable
        const r = Math.min(11, Math.max(5, S.view.scale * 0.9));
        ctx.fillStyle = 'rgba(16, 185, 129, 0.88)';
        ctx.strokeStyle = '#ecfdf5'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill(); ctx.stroke();
        if (r >= 7) {
          ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(1.8, r * 0.22); ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(x - r * 0.45, y + r * 0.02); ctx.lineTo(x - r * 0.1, y + r * 0.38); ctx.lineTo(x + r * 0.5, y - r * 0.34); ctx.stroke();
          ctx.lineCap = 'butt';
        }
      } else if (inGroup) {
        ctx.fillStyle = 'rgba(251, 191, 36, 0.28)';
        ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, 8, 0, 6.2832); ctx.fill(); ctx.stroke();
        if (showLabels && labels++ < 200) label(ctx, p.ref, x + 10, y - 10, '#fde68a', 11);
      } else {
        ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(x, y, 4, 0, 6.2832); ctx.stroke();
      }
    }

    if (sel && sel.side === S.side) {
      const [wx, wy] = partPos(sel);
      const [x, y] = w2s(wx, wy);
      const pulse = 1 + 0.18 * Math.sin((t || 0) / 180);
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.35)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(x, y, 17 * pulse, 0, 6.2832); ctx.stroke();
      ctx.fillStyle = '#22d3ee';
      ctx.beginPath(); ctx.arc(x, y, 2.5, 0, 6.2832); ctx.fill();
      const r = sel.rot * Math.PI / 180, m = mir();
      const ax = (len, a) => [x + m * Math.cos(a) * len, y - Math.sin(a) * len];
      let e = ax(30, r);
      ctx.strokeStyle = '#f87171'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(e[0], e[1]); ctx.stroke();
      e = ax(20, r + Math.PI / 2);
      ctx.strokeStyle = '#4ade80';
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(e[0], e[1]); ctx.stroke();
      label(ctx, sel.ref, x + 22, y - 22, '#ffffff', 14, true);
      if (sel.val) label(ctx, sel.val, x + 22, y - 6, '#67e8f9', 15, true);
      if (sel.spn) label(ctx, sel.spn, x + 22, y + 10, '#fde68a', 13, true);
    }
  }

  function copyText(t) {
    const done = () => toast('Copied ' + t, 1500);
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, () => toast('Could not copy ' + t));
    else toast(t);
  }

  function renderDataInfo() {
    const el = $('dataInfo');
    const rows = [];
    if (S.parts.length) rows.push('Placement: ' + esc(S.pnpName) + ' (' + S.parts.length + ' parts)');
    if (S.bom) {
      const n = S.parts.filter((p) => p.spn).length;
      rows.push('BOM: ' + esc(S.bom.name) + (S.parts.length ? ' (' + n + ' matched)' : ' (' + S.bom.refs + ' refs, waiting for placement file)'));
    }
    el.innerHTML = rows.join('<br>') || 'No placement file or BOM loaded.';
  }

  const TYPES = {
    R: 'Resistor', RN: 'Resistor array', RV: 'Potentiometer', C: 'Capacitor', L: 'Inductor', FB: 'Ferrite bead',
    D: 'Diode', LED: 'LED', Q: 'Transistor', U: 'IC', IC: 'IC', J: 'Connector', P: 'Connector', X: 'Crystal',
    Y: 'Crystal', F: 'Fuse', SW: 'Switch', S: 'Switch', K: 'Relay', T: 'Transformer', TP: 'Test point',
    BZ: 'Buzzer', BT: 'Battery', ANT: 'Antenna',
  };
  function partType(ref) {
    const m = /^[A-Za-z]+/.exec(ref || '');
    return m ? TYPES[m[0].toUpperCase()] || '' : '';
  }

  function label(ctx, text, x, y, color, size, bold) {
    ctx.font = (bold ? '700 ' : '600 ') + size + 'px ui-sans-serif, system-ui, sans-serif';
    ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(11,15,20,0.9)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  /* ---------------- bounds / view ---------------- */
  function boardBounds() {
    const u = SMT.newBounds();
    const merge = (b) => { u.minx = Math.min(u.minx, b.minx); u.miny = Math.min(u.miny, b.miny); u.maxx = Math.max(u.maxx, b.maxx); u.maxy = Math.max(u.maxy, b.maxy); };
    const outlines = S.layers.filter((l) => l.kind === 'outline' && SMT.hasBounds(l.bbox));
    if (outlines.length) outlines.forEach((l) => merge(l.bbox));
    else S.layers.filter((l) => l.kind !== 'drill' && SMT.hasBounds(l.bbox)).forEach((l) => merge(l.bbox));
    if (!SMT.hasBounds(u)) {
      S.parts.forEach((p) => { const [x, y] = partPos(p); merge({ minx: x - 2, miny: y - 2, maxx: x + 2, maxy: y + 2 }); });
    }
    return SMT.hasBounds(u) ? u : null;
  }

  function fit() {
    const b = boardBounds();
    if (!b || !W || !H) return;
    const bw = Math.max(b.maxx - b.minx, 1), bh = Math.max(b.maxy - b.miny, 1);
    S.view.scale = Math.min((W - 60) / bw, (H - 60) / bh);
    S.view.cx = (b.minx + b.maxx) / 2;
    S.view.cy = (b.miny + b.maxy) / 2;
    schedule(true);
  }

  function focusPart(p, force) {
    const [wx, wy] = partPos(p);
    const [sx, sy] = w2s(wx, wy);
    const outside = sx < W * 0.25 || sx > W * 0.75 || sy < H * 0.25 || sy > H * 0.75;
    if (S.view.scale < 8 || outside || force) {
      if (S.view.scale < 8) S.view.scale = 8;
      S.view.cx = wx; S.view.cy = wy;
      schedule(true);
    }
  }

  function setSide(side) {
    if (S.side === side) return;
    S.side = side;
    document.querySelectorAll('#sideSeg button').forEach((b) => b.classList.toggle('on', b.dataset.side === side));
    renderLayerList();
    schedule(true);
  }

  /* ---------------- loading ---------------- */
  const SKIP_EXT = /\.(gbrjob|json|pdf|png|jpe?g|gif|svg|html?|md|rpt|log|step|stp|kicad_\w+|sch|brd|zip)$/i;

  async function loadFiles(fileList) {
    const files = Array.from(fileList);
    const texts = [];
    for (const f of files) {
      try {
        if (/\.xlsx$/i.test(f.name)) {
          texts.push({ name: f.name, text: SMT.xlsxToCSV(await SMT.readZip(await f.arrayBuffer())) });
        } else if (/\.zip$/i.test(f.name)) {
          const entries = await SMT.readZip(await f.arrayBuffer());
          for (const e of entries) {
            if (/\.xlsx$/i.test(e.name)) {
              try { texts.push({ name: e.name, text: SMT.xlsxToCSV(await SMT.readZip(e.data.buffer.slice(e.data.byteOffset, e.data.byteOffset + e.data.byteLength))) }); } catch (err) { /* not a usable sheet */ }
              continue;
            }
            if (SKIP_EXT.test(e.name)) continue;
            texts.push({ name: e.name, text: new TextDecoder().decode(e.data) });
          }
        } else if (!SKIP_EXT.test(f.name)) {
          texts.push({ name: f.name, text: await f.text() });
        }
      } catch (err) {
        toast('Could not read ' + f.name + ': ' + err.message, 6000);
      }
    }
    ingestAll(texts);
  }

  function ingestAll(texts) {
    const firstLoad = !S.layers.length && !S.parts.length;
    let nLayers = 0, nParts = 0, gotBom = false;
    const notes = [];
    for (const t of texts) {
      try {
        const kind = SMT.sniff(t.text);
        if (kind === 'gerber') { addLayer(t.name, SMT.parseGerber(t.text)); nLayers++; }
        else if (kind === 'drill') { addLayer(t.name, SMT.parseExcellon(t.text)); nLayers++; }
        else if (SMT.parseBOM(t.text)) {
          S.bom = Object.assign(SMT.parseBOM(t.text), { name: t.name });
          gotBom = true;
        } else {
          const r = SMT.parsePnP(t.text);
          if (r.parts.length) { setParts(t.name, r.parts); nParts = r.parts.length; r.warnings.forEach((w) => notes.push(w)); }
          else notes.push('Ignored ' + t.name + ' (not a Gerber, drill or placement file)');
        }
      } catch (err) {
        console.error(err);
        notes.push('Failed to parse ' + t.name + ': ' + err.message);
      }
    }
    if (S.bom && S.parts.length && (gotBom || nParts)) applyBOM(notes);
    S.layers.forEach((l) => { if (l.warnings && l.warnings.length) notes.push(l.name + ': ' + l.warnings[0]); });
    renderDataInfo();
    renderLayerList();
    renderAll();
    if (firstLoad || nLayers) fit();
    maybeAutoAlign();
    updateEmpty();
    schedule(true);
    const msg = [nLayers ? nLayers + ' layer' + (nLayers > 1 ? 's' : '') : '', nParts ? nParts + ' parts' : '', gotBom ? 'BOM' : ''].filter(Boolean).join(' + ');
    toast((msg ? 'Loaded ' + msg + '. ' : '') + notes.slice(0, 2).join(' | '), notes.length ? 7000 : 3000);
  }

  function addLayer(name, parsed) {
    const cls = SMT.classify(name, parsed);
    const l = {
      id: name, name, kind: cls.kind, side: cls.side,
      items: parsed.items, bbox: parsed.bbox, flashes: parsed.flashes || [], warnings: parsed.warnings || [],
      visible: true, color: '', alpha: 1, cv: null, cacheKey: '',
    };
    applyStyle(l);
    l.visible = !(l.kind === 'mask' || l.kind === 'paste' || l.side === 'inner' || l.kind === 'other');
    const at = S.layers.findIndex((x) => x.name === name);
    if (at >= 0) S.layers[at] = l; else S.layers.push(l);
  }

  function applyStyle(l) {
    const st = STYLE[l.kind] || STYLE.other;
    l.color = st.color; l.alpha = st.alpha;
    if (l.kind === 'copper' && l.side === 'inner') { l.color = '#8f7a3a'; l.alpha = 0.7; }
    l.cacheKey = '';
  }

  function natCmp(a, b) { return a.localeCompare(b, undefined, { numeric: true }); }

  // Parts with the same supplier part number share a reel, so group by that when a BOM is loaded.
  function buildGroups() {
    S.groupMap = new Map();
    for (const p of S.parts) {
      p.gk = p.spn ? 'spn' + p.spn : (p.val || '?') + '' + (p.pkg || '?');
      let g = S.groupMap.get(p.gk);
      if (!g) { g = { key: p.gk, val: p.val || '(no value)', pkg: p.pkg || '', spn: p.spn, parts: [], path: null }; S.groupMap.set(p.gk, g); }
      g.parts.push(p);
    }
    S.groups = Array.from(S.groupMap.values());
    S.groups.forEach((g) => {
      g.parts.sort((a, b) => (a.side === b.side ? natCmp(a.ref, b.ref) : a.side === 'top' ? -1 : 1));
    });
    S.groups.sort((a, b) => natCmp(a.pkg, b.pkg) || natCmp(a.val, b.val) || natCmp(a.spn, b.spn));
  }

  function applyBOM(notes) {
    let hit = 0, noSpn = 0;
    const seen = new Set();
    for (const p of S.parts) {
      const e = S.bom.map.get(p.ref.toUpperCase());
      if (!e) { p.spn = ''; p.supplier = ''; continue; }
      seen.add(p.ref.toUpperCase());
      p.spn = e.spn; p.supplier = e.supplier;
      if (!p.val && e.val) p.val = e.val;
      if (!p.mpn && e.mpn) p.mpn = e.mpn;
      if (!p.pkg && e.pkg) p.pkg = e.pkg;
      if (e.spn) hit++; else noSpn++;
    }
    const missing = S.parts.filter((p) => !S.bom.map.has(p.ref.toUpperCase())).length;
    const unused = Array.from(S.bom.map.keys()).filter((k) => !seen.has(k)).length;
    if (!hit) notes.push('BOM ' + S.bom.name + ': no supplier part numbers matched the placement file (refs differ?)');
    else {
      if (missing) notes.push(missing + ' placed part' + (missing > 1 ? 's' : '') + ' not in BOM');
      if (noSpn) notes.push(noSpn + ' BOM row' + (noSpn > 1 ? 's' : '') + ' without supplier part');
      if (unused) notes.push(unused + ' BOM ref' + (unused > 1 ? 's' : '') + ' not in placement file');
    }
    const keepSel = S.sel != null ? S.parts[S.sel] : null;
    buildGroups();
    S.selGroup = keepSel ? keepSel.gk : null;
  }

  function setParts(name, raw) {
    S.pnpName = name;
    S.parts = raw.map((p, i) => Object.assign({}, p, { i, placed: false, spn: '', supplier: '' }));
    buildGroups();
    S.sel = null; S.selGroup = null; S.history = [];
    S.sig = signature(S.parts);
    S.off = { x: 0, y: 0, flipY: false };
    const saved = loadSaved();
    S.savedOffsets = false;
    if (saved) {
      const set = new Set(saved.placed || []);
      S.parts.forEach((p) => { p.placed = set.has(p.ref + '|' + p.side); });
      if (saved.off) { S.off = { x: +saved.off.x || 0, y: +saved.off.y || 0, flipY: !!saved.off.flipY }; S.savedOffsets = true; }
    }
  }

  function signature(parts) {
    let h = 5381;
    const s = parts.map((p) => p.ref + '@' + p.side).join(',');
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return 'ismt:v1:' + (h >>> 0).toString(36) + ':' + parts.length;
  }
  function loadSaved() {
    try { const s = localStorage.getItem(S.sig); return s ? JSON.parse(s) : null; } catch (e) { return null; }
  }
  function save() {
    try {
      localStorage.setItem(S.sig, JSON.stringify({
        placed: S.parts.filter((p) => p.placed).map((p) => p.ref + '|' + p.side),
        off: S.off,
      }));
    } catch (e) { /* storage unavailable */ }
  }

  /* ---------------- alignment ---------------- */
  function flashesBySide() {
    const out = { top: [], bottom: [] };
    for (const l of S.layers) {
      if (!l.flashes.length) continue;
      if ((l.kind === 'copper' || l.kind === 'paste') && (l.side === 'top' || l.side === 'bottom')) {
        for (let i = 0; i < l.flashes.length; i++) out[l.side].push(l.flashes[i]);
      }
    }
    return out;
  }

  let alignIdx = null;
  function getAlignIndex() {
    if (!alignIdx) alignIdx = SMT.makeAlignIndex(flashesBySide());
    return alignIdx;
  }

  function hasPads() {
    return S.layers.some((l) => l.flashes.length && (l.kind === 'copper' || l.kind === 'paste') && (l.side === 'top' || l.side === 'bottom'));
  }

  function maybeAutoAlign() {
    if (!S.parts.length || S.savedOffsets || !hasPads()) { refreshAlignInfo(); return; }
    runAlign(true);
  }

  function runAlign(silent) {
    if (!S.parts.length || !hasPads()) { if (!silent) toast('Need copper or paste layers and a placement file to auto-align'); return; }
    const r = SMT.autoAlign(S.parts, getAlignIndex());
    if (!r) { if (!silent) toast('Could not find a matching offset'); return; }
    // compare against what is applied right now (not against raw coordinates)
    const cur = SMT.alignScore(S.parts, getAlignIndex(), S.off.flipY, S.off.x, S.off.y);
    const better = silent ? r.matched > cur + 0.1 : r.matched >= cur;
    if (better) {
      S.off = { x: r.ox, y: r.oy, flipY: r.flipY };
      save();
      if (silent) toast('Auto-aligned parts to pads (offset ' + r.ox.toFixed(2) + ', ' + r.oy.toFixed(2) + (r.flipY ? ', Y flipped' : '') + ')');
      else toast('Aligned: ' + Math.round(r.matched * 100) + '% of parts sit on pad centres');
    } else if (!silent) {
      toast('Current offsets already fit better than anything found; adjust manually if it still looks off');
    }
    syncAlignInputs();
    refreshAlignInfo();
    schedule(true);
  }

  function refreshAlignInfo() {
    const el = $('alignInfo');
    if (!S.parts.length || !hasPads()) { el.textContent = 'Load a placement file and copper layers to check alignment.'; el.className = 'info'; return; }
    const m = SMT.alignScore(S.parts, getAlignIndex(), S.off.flipY, S.off.x, S.off.y);
    S.alignScore = m;
    const pct = Math.round(m * 100);
    if (m >= 0.3) { el.textContent = 'Aligned: ' + pct + '% of parts sit on pad centres.'; el.className = 'info good'; }
    else if (m >= 0.12) { el.textContent = 'Probably aligned (' + pct + '% of parts sit on pad centres). Check a few parts visually.'; el.className = 'info'; }
    else { el.textContent = 'Parts may not line up with pads. Try Auto-align, or set offsets / Flip Y.'; el.className = 'info bad'; }
  }

  function syncAlignInputs() {
    $('offX').value = S.off.x; $('offY').value = S.off.y; $('flipY').checked = S.off.flipY;
  }

  /* ---------------- selection / workflow ---------------- */
  function groupOrder(g) {
    if (S.order === 'ref') return g.parts;
    if (g.path) return g.path;
    const path = [];
    for (const side of ['top', 'bottom']) {
      const left = g.parts.filter((p) => p.side === side);
      if (!left.length) continue;
      let cur = left.reduce((a, b) => (b.y > a.y || (b.y === a.y && b.x < a.x) ? b : a));
      while (left.length) {
        left.splice(left.indexOf(cur), 1);
        path.push(cur);
        if (!left.length) break;
        let best = left[0], bd = Infinity;
        for (const q of left) { const d = Math.hypot(q.x - cur.x, q.y - cur.y); if (d < bd) { bd = d; best = q; } }
        cur = best;
      }
    }
    g.path = path;
    return path;
  }

  function selectPart(i, opts) {
    const p = S.parts[i];
    if (!p) return;
    S.sel = i; S.selGroup = p.gk;
    if (p.side !== S.side) setSide(p.side);
    if (S.follow && !(opts && opts.noFocus)) focusPart(p);
    renderAll();
    schedule(false);
  }

  function selectGroup(gi) {
    const g = S.groups[gi];
    if (!g) return;
    S.selGroup = g.key;
    const order = groupOrder(g);
    const first = order.find((p) => !p.placed) || order[0];
    selectPart(first.i);
  }

  function nextInGroup(dir, onlyUnplaced) {
    const g = S.groupMap.get(S.selGroup);
    if (!g) return;
    const order = groupOrder(g), n = order.length;
    const at = S.sel != null ? order.indexOf(S.parts[S.sel]) : -1;
    for (let k = 1; k <= n; k++) {
      const q = order[(((at + dir * k) % n) + n) % n];
      if (!onlyUnplaced || !q.placed) { selectPart(q.i); return; }
    }
  }

  /* ---------------- sound (synthesised, no audio files) ---------------- */
  const sound = (function () {
    let ctx = null;
    let on = true;
    try { on = localStorage.getItem('ismt-pref:sound') !== '0'; } catch (e) { /* storage unavailable */ }

    function tone(freq, start, dur, vol, type) {
      const o = ctx.createOscillator(), g = ctx.createGain(), t0 = ctx.currentTime + start;
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g); g.connect(ctx.destination);
      o.start(t0); o.stop(t0 + dur + 0.02);
    }
    function play(notes) {
      if (!on) return;
      try {
        if (!ctx) { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; ctx = new AC(); }
        if (ctx.state === 'suspended') ctx.resume();
        notes.forEach((n) => tone(n[0], n[1], n[2], n[3] || 0.18, n[4]));
      } catch (e) { /* audio blocked or unavailable */ }
    }
    return {
      get on() { return on; },
      set(v) { on = !!v; try { localStorage.setItem('ismt-pref:sound', on ? '1' : '0'); } catch (e) { /* ignore */ } if (on) this.place(); },
      place() { play([[1046, 0, 0.07, 0.2], [1568, 0.045, 0.11, 0.16]]); },                                   // quick "tick-ting"
      group() { play([[784, 0, 0.12], [988, 0.1, 0.12], [1175, 0.2, 0.2]]); },                                 // rising triad
      done() { play([[523, 0, 0.14], [659, 0.12, 0.14], [784, 0.24, 0.14], [1047, 0.36, 0.38, 0.2]]); },     // fanfare
    };
  })();

  function placeAndNext() {
    if (S.sel == null) { if (S.groups.length) selectGroup(0); return; }
    const p = S.parts[S.sel];
    const newly = !p.placed;
    if (newly) { p.placed = true; S.history.push(p.i); save(); }
    const g = S.groupMap.get(p.gk);
    const order = groupOrder(g), n = order.length, at = order.indexOf(p);
    for (let k = 1; k < n; k++) {
      const q = order[(at + k) % n];
      if (!q.placed) { if (newly) sound.place(); selectPart(q.i); return; }
    }
    // group finished: jump to the next group with work left
    const gi = S.groups.indexOf(g);
    for (let k = 1; k <= S.groups.length; k++) {
      const ng = S.groups[(gi + k) % S.groups.length];
      const q = groupOrder(ng).find((x) => !x.placed);
      if (q) { if (newly) sound.group(); toast('Group "' + g.val + ' ' + g.pkg + '" done. Next: ' + ng.val + ' ' + ng.pkg); selectPart(q.i); return; }
    }
    if (newly) sound.done();
    toast('All parts placed!', 5000);
    renderAll();
    schedule(false);
  }

  function togglePlaced(i) {
    const p = S.parts[i];
    p.placed = !p.placed;
    if (p.placed) { S.history.push(i); sound.place(); } else S.history = S.history.filter((x) => x !== i);
    save();
    renderAll();
    schedule(false);
  }

  function undo() {
    const i = S.history.pop();
    if (i == null) { toast('Nothing to undo'); return; }
    S.parts[i].placed = false;
    save();
    selectPart(i);
  }

  /* ---------------- DOM rendering ---------------- */
  function renderAll() {
    renderProgress(); renderCard(); renderGroups(true); renderParts();
  }

  function renderProgress() {
    const total = S.parts.length, done = S.parts.filter((p) => p.placed).length;
    $('progFill').style.width = total ? (100 * done / total) + '%' : '0%';
    $('progText').textContent = total ? done + ' / ' + total + ' placed' : 'no parts loaded';
  }

  function renderCard() {
    const el = $('card');
    const p = S.sel != null ? S.parts[S.sel] : null;
    if (!p) {
      el.innerHTML = '<div class="card-empty">' + (S.parts.length ? 'Pick a group below, or click a part on the board.' : 'Load a pick-and-place file to start.') + '</div>';
      return;
    }
    const g = S.groupMap.get(p.gk);
    const left = g.parts.filter((q) => !q.placed).length;
    const [wx, wy] = partPos(p);
    el.innerHTML =
      '<div class="card-head"><span class="ref">' + esc(p.ref) + '</span>' +
      '<span class="badge ' + p.side + '">' + p.side + '</span>' +
      (p.placed ? '<span class="badge ok">placed</span>' : '') + '</div>' +
      (partType(p.ref) ? '<div class="ptype">' + esc(partType(p.ref)) + '</div>' : '') +
      '<div class="val">' + esc(p.val || '(no value)') + '</div>' +
      '<div class="pkg">' + esc(p.pkg || '(no package)') + '</div>' +
      (p.spn ? '<button class="spn" id="btnSpn" data-copy="' + esc(p.spn) + '" title="Click to copy">' + esc(p.supplier || 'Supplier') + ' <b>' + esc(p.spn) + '</b><span>copy</span></button>' :
        S.bom ? '<div class="mpn">No supplier part in BOM</div>' : '') +
      (p.mpn && p.mpn !== p.val ? '<div class="mpn" title="Manufacturer part number">' + esc(p.mpn) + '</div>' : '') +
      '<dl><dt>X</dt><dd>' + wx.toFixed(3) + ' mm</dd><dt>Y</dt><dd>' + wy.toFixed(3) + ' mm</dd><dt>Rot</dt><dd>' + p.rot.toFixed(1) + '&deg;</dd></dl>' +
      '<div class="actions"><button class="btn" id="btnPrev" title="Left arrow">&larr;</button>' +
      '<button class="btn primary big" id="btnPlace" title="Space / Enter">' + (p.placed ? 'Next' : 'Placed &amp; next') + '</button>' +
      '<button class="btn" id="btnNext" title="Right arrow">&rarr;</button></div>' +
      '<div class="hint">' + left + ' of ' + g.parts.length + ' left in this group. <kbd>Space</kbd> place &amp; next, <kbd>U</kbd> undo.</div>';
  }

  // scroll only `box` (never the page or sidebar) so `item` sits in the middle of it when it is out of view
  function keepVisible(box, item) {
    if (!box || !item) return;
    const b = box.getBoundingClientRect(), r = item.getBoundingClientRect();
    if (r.top >= b.top + 4 && r.bottom <= b.bottom - 4) return;
    box.scrollTop += (r.top - b.top) - (b.height - r.height) / 2;
  }

  function renderGroups(follow) {
    const f = S.filter.trim().toLowerCase();
    const html = [];
    S.groups.forEach((g, gi) => {
      const done = g.parts.filter((p) => p.placed).length;
      if (S.hideDone && done === g.parts.length && g.key !== S.selGroup) return;
      if (f && !(g.val + ' ' + g.pkg + ' ' + (g.spn || '')).toLowerCase().includes(f) && !g.parts.some((p) => p.ref.toLowerCase().includes(f))) return;
      const pct = 100 * done / g.parts.length;
      html.push('<li class="grp' + (g.key === S.selGroup ? ' active' : '') + (done === g.parts.length ? ' done' : '') + '" data-gi="' + gi + '">' +
        '<div class="gline"><span class="gname">' + esc(g.val) + '</span><span class="gcount">' + done + '/' + g.parts.length + '</span></div>' +
        '<div class="gpkg">' + esc(g.pkg) + (g.spn ? ' &middot; <span class="gspn">' + esc(g.spn) + '</span>' : '') + '</div><div class="gbar"><i style="width:' + pct + '%"></i></div></li>');
    });
    const box = $('groupList'), top = box.scrollTop;
    box.innerHTML = html.join('') || '<li class="muted">' + (S.parts.length ? 'No matching groups' : 'No parts loaded') + '</li>';
    box.scrollTop = top;
    if (follow) keepVisible(box, box.querySelector('.active'));
  }

  function renderParts() {
    const g = S.groupMap.get(S.selGroup);
    const el = $('partList');
    if (!g) { el.innerHTML = ''; return; }
    const top = el.scrollTop, sameGroup = el.dataset.g === g.key;
    el.dataset.g = g.key;
    el.innerHTML = groupOrder(g).map((p) =>
      '<li class="part' + (p.placed ? ' done' : '') + (p.i === S.sel ? ' sel' : '') + '" data-i="' + p.i + '">' +
      '<input type="checkbox" data-chk="' + p.i + '"' + (p.placed ? ' checked' : '') + ' title="Mark placed">' +
      '<span class="pref">' + esc(p.ref) + '</span>' +
      (p.side === 'bottom' ? '<span class="badge bottom">B</span>' : '') +
      '<span class="ppos">' + p.x.toFixed(1) + ', ' + p.y.toFixed(1) + '</span></li>').join('');
    el.scrollTop = sameGroup ? top : 0;
    keepVisible(el, el.querySelector('.sel'));
  }

  function renderLayerList() {
    const ul = $('layerList');
    if (!S.layers.length) { ul.innerHTML = '<li class="muted">No layers loaded</li>'; return; }
    const order = S.layers.slice().sort((a, b) => STYLE[b.kind].z - STYLE[a.kind].z);
    ul.innerHTML = order.map((l) => {
      const idx = S.layers.indexOf(l);
      const cur = l.kind + ':' + (l.side && l.side !== 'inner' ? l.side : l.side === 'inner' ? 'inner' : '');
      const dim = l.side && l.side !== 'inner' && l.side !== S.side ? ' dim' : '';
      return '<li class="layer' + dim + '"><input type="checkbox" data-li="' + idx + '"' + (l.visible ? ' checked' : '') + '>' +
        '<span class="sw" style="background:' + (l.kind === 'drill' ? '#444' : l.color) + '"></span>' +
        '<span class="lname" title="' + esc(l.name + (l.warnings.length ? '\n' + l.warnings.join('\n') : '')) + '">' + (l.warnings.length ? '&#9888; ' : '') + esc(l.name) + '</span>' +
        '<select data-ls="' + idx + '">' + TYPE_OPTIONS.map((o) => '<option value="' + o[0] + '"' + (o[0] === cur ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></li>';
    }).join('');
  }

  function updateEmpty() {
    $('empty').style.display = S.layers.length || S.parts.length ? 'none' : 'flex';
  }

  /* ---------------- events ---------------- */
  function bind() {
    $('btnOpen').onclick = () => $('fileInput').click();
    $('fileInput').onchange = (e) => { loadFiles(e.target.files); e.target.value = ''; };
    $('btnOpen2').onclick = () => $('fileInput').click();
    $('btnFit').onclick = fit;
    $('btnReset').onclick = () => {
      const n = S.parts.filter((p) => p.placed).length;
      if (!n) { toast('Nothing to reset'); return; }
      if (!window.confirm('Mark all ' + n + ' placed parts as not placed? This cannot be undone.')) return;
      S.parts.forEach((p) => { p.placed = false; });
      S.history = [];
      S.groups.forEach((g) => { g.path = null; });
      save();
      const first = S.selGroup != null ? S.groupMap.get(S.selGroup) : null;
      if (first) selectPart(groupOrder(first)[0].i); else { renderAll(); schedule(false); }
      toast('Progress reset');
    };
    $('btnClear').onclick = () => {
      S.bom = null; S.layers = []; S.parts = []; S.groups = []; S.groupMap = new Map(); S.sel = null; S.selGroup = null; S.history = [];
      renderDataInfo(); renderLayerList(); renderAll(); updateEmpty(); refreshAlignInfo(); schedule(true);
    };
    $('btnHelp').onclick = () => $('help').showModal();
    $('help').addEventListener('click', (e) => { if (e.target === $('help')) $('help').close(); });
    document.querySelectorAll('#sideSeg button').forEach((b) => { b.onclick = () => setSide(b.dataset.side); });
    $('chkFollow').onchange = (e) => { S.follow = e.target.checked; };
    $('chkSound').checked = sound.on;
    $('chkSound').onchange = (e) => sound.set(e.target.checked);
    $('chkHide').onchange = (e) => { S.hideDone = e.target.checked; renderGroups(); };
    $('orderSel').onchange = (e) => { S.order = e.target.value; renderParts(); };
    $('filter').oninput = (e) => { S.filter = e.target.value; renderGroups(); };

    $('layerList').addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.li !== undefined) { S.layers[+t.dataset.li].visible = t.checked; schedule(true); }
      else if (t.dataset.ls !== undefined) {
        const l = S.layers[+t.dataset.ls];
        const [kind, side] = t.value.split(':');
        l.kind = kind; l.side = side || null;
        applyStyle(l);
        renderLayerList(); refreshAlignInfo(); schedule(true);
      }
    });

    $('groupList').addEventListener('click', (e) => {
      const li = e.target.closest('li.grp');
      if (li) selectGroup(+li.dataset.gi);
    });
    $('partList').addEventListener('click', (e) => {
      if (e.target.dataset.chk !== undefined) { togglePlaced(+e.target.dataset.chk); return; }
      const li = e.target.closest('li.part');
      if (li) selectPart(+li.dataset.i, { noFocus: false });
    });
    $('card').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'btnSpn') copyText(b.dataset.copy);
      else if (b.id === 'btnPlace') placeAndNext();
      else if (b.id === 'btnPrev') nextInGroup(-1, false);
      else if (b.id === 'btnNext') nextInGroup(1, false);
    });
    document.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) b.blur(); });

    const onOff = () => {
      S.off.x = parseFloat($('offX').value) || 0;
      S.off.y = parseFloat($('offY').value) || 0;
      S.off.flipY = $('flipY').checked;
      save(); refreshAlignInfo(); renderCard(); schedule(false);
    };
    ['offX', 'offY', 'flipY'].forEach((id) => { $(id).oninput = onOff; $(id).onchange = onOff; });
    $('btnAlign').onclick = () => runAlign(false);
    $('btnOffReset').onclick = () => { S.off = { x: 0, y: 0, flipY: false }; syncAlignInputs(); save(); refreshAlignInfo(); renderCard(); schedule(false); };

    // canvas interaction
    let drag = null;
    ov.addEventListener('pointerdown', (e) => {
      ov.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false };
    });
    ov.addEventListener('pointermove', (e) => {
      const r = ov.getBoundingClientRect();
      const [wx, wy] = s2w(e.clientX - r.left, e.clientY - r.top);
      $('coord').textContent = 'X ' + wx.toFixed(2) + '  Y ' + wy.toFixed(2) + ' mm';
      if (!drag) return;
      if (Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 4) drag.moved = true;
      if (drag.moved) {
        S.view.cx -= (e.clientX - drag.x) / (mir() * S.view.scale);
        S.view.cy += (e.clientY - drag.y) / S.view.scale;
        schedule(true);
      }
      drag.x = e.clientX; drag.y = e.clientY;
    });
    ov.addEventListener('pointerup', (e) => {
      if (drag && !drag.moved) pick(e);
      drag = null;
    });
    ov.addEventListener('pointercancel', () => { drag = null; });
    ov.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = ov.getBoundingClientRect();
      const px = e.clientX - r.left, py = e.clientY - r.top;
      const [wx, wy] = s2w(px, py);
      S.view.scale = Math.min(400, Math.max(0.3, S.view.scale * Math.exp(-e.deltaY * 0.0015)));
      S.view.cx = wx - (px - W / 2) / (mir() * S.view.scale);
      S.view.cy = wy + (py - H / 2) / S.view.scale;
      schedule(true);
    }, { passive: false });
    ov.addEventListener('dblclick', () => { if (S.sel != null) focusPart(S.parts[S.sel], true); });

    // drag & drop
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('drop').classList.add('show'); });
    window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').classList.remove('show'); } });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault(); dragDepth = 0; $('drop').classList.remove('show');
      if (e.dataTransfer && e.dataTransfer.files.length) loadFiles(e.dataTransfer.files);
    });

    document.addEventListener('keydown', onKey);
    new ResizeObserver(resize).observe(stage);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(false); });
  }

  function pick(e) {
    const r = ov.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    let best = null, bd = 16;
    for (const p of S.parts) {
      if (p.side !== S.side) continue;
      const [wx, wy] = partPos(p);
      const [x, y] = w2s(wx, wy);
      const d = Math.hypot(x - px, y - py);
      if (d < bd) { bd = d; best = p; }
    }
    if (best) selectPart(best.i, { noFocus: true });
  }

  function onKey(e) {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' && e.target.type !== 'checkbox') return;
    if (tag === 'select' || tag === 'textarea') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === ' ' || k === 'Enter') { e.preventDefault(); placeAndNext(); }
    else if (k === 'ArrowRight' || k === 'n') { e.preventDefault(); nextInGroup(1, false); }
    else if (k === 'ArrowLeft' || k === 'p') { e.preventDefault(); nextInGroup(-1, false); }
    else if (k === 'ArrowDown' || k === 'ArrowUp') {
      e.preventDefault();
      const gi = S.groups.findIndex((g) => g.key === S.selGroup);
      const n = S.groups.length;
      if (n) selectGroup((((gi < 0 ? -1 : gi) + (k === 'ArrowDown' ? 1 : -1)) % n + n) % n);
    }
    else if (k === 'u' || k === 'Backspace') { e.preventDefault(); undo(); }
    else if (k === 'f') fit();
    else if (k === 'z' && S.sel != null) focusPart(S.parts[S.sel], true);
    else if (k === 's') setSide(S.side === 'top' ? 'bottom' : 'top');
    else if (k === '?' || k === 'h') $('help').showModal();
  }

  /* ---------------- init ---------------- */
  bind();
  resize();
  renderLayerList();
  renderAll();
  renderDataInfo();
  updateEmpty();
  refreshAlignInfo();

  window.SMT_APP = { S, loadFiles, ingestAll, selectGroup, placeAndNext, undo, fit, setSide, runAlign };
})();

/* BOM parser. Maps reference designators to supplier / manufacturer part numbers.
 * Handles grouped designator cells ("C4,C5", "R1 R2", "R1-R5") and EasyEDA/JLCPCB, KiCad, Altium style headers.
 * Output: { map: Map(ref -> {spn, supplier, mpn, val, pkg}), rows, refs, warnings } or null if the text is not a BOM.
 */
(function (root) {
  'use strict';
  const SMT = root.SMT = root.SMT || {};

  const norm = (h) => String(h || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');
  const XY = new Set(['posx', 'posy', 'x', 'y', 'midx', 'midy', 'centerx', 'centery', 'refx', 'refy']);

  const REF = ['designator', 'designators', 'referencedesignator', 'referencedesignators', 'reference', 'references', 'refdes', 'ref', 'refs', 'partreferences'];
  const VAL = ['comment', 'value', 'val', 'name'];
  const PKG = ['footprint', 'package', 'pattern'];

  // supplier part number: header mentions a supplier and a part/number word, e.g. "Supplier Part", "LCSC Part #", "Mouser Part Number"
  function spnScore(h) {
    const s = String(h || '').toLowerCase();
    if (/manufactur|mfr|mpn/.test(s)) return 0;
    const sup = /lcsc|jlc|supplier|vendor|spn|mouser|digi-?key|farnell|element14|arrow|\bsku\b|order ?code|stock ?code/.test(s);
    if (!sup) return 0;
    if (/part|p\/n|\bpn\b|#|number|\bno\b|code|sku/.test(s)) return 3;
    if (/^\s*(lcsc|jlcpcb|jlc|spn|sku)\s*$/.test(s)) return 2;
    return 0; // a bare "Supplier" column holds the supplier name
  }
  function mpnScore(h) {
    const s = String(h || '').toLowerCase();
    if (/manufactur.*(part|p\/n|\bpn\b|number)|mfr.*(part|pn|number)|^\s*mpn\s*$/.test(s)) return 3;
    if (/^\s*(part ?number|pn|device)\s*$/.test(s)) return 1;
    return 0;
  }

  function findHeader(cells) {
    const names = cells.map(norm);
    if (names.some((n) => XY.has(n))) return null; // placement file, not a BOM
    const refs = names.findIndex((n) => REF.indexOf(n) >= 0);
    if (refs < 0) return null;
    const used = new Set([refs]);
    const best = (score) => {
      let bi = -1, bs = 0;
      cells.forEach((c, i) => { if (used.has(i)) return; const s = score(c); if (s > bs) { bs = s; bi = i; } });
      if (bi >= 0) used.add(bi);
      return bi;
    };
    const h = { refs, spn: best(spnScore), mpn: best(mpnScore) };
    h.vals = [];
    for (const syn of VAL) { const i = names.findIndex((n, k) => n === syn && !used.has(k)); if (i >= 0) { h.vals.push(i); used.add(i); } }
    for (const syn of PKG) { const i = names.findIndex((n, k) => n === syn && !used.has(k)); if (i >= 0) { h.pkg = i; used.add(i); break; } }
    h.supplier = names.findIndex((n, k) => n === 'supplier' && !used.has(k));
    if (h.spn < 0 && h.mpn < 0) return null;
    return h;
  }

  function expandRefs(cell) {
    const out = [];
    for (const tok of String(cell || '').split(/[\s,;]+/)) {
      if (!tok) continue;
      const m = /^([A-Za-z]+)(\d+)\s*[-–~]\s*([A-Za-z]*)(\d+)$/.exec(tok);
      if (m && (!m[3] || m[3].toUpperCase() === m[1].toUpperCase())) {
        const a = +m[2], b = +m[4];
        if (b >= a && b - a < 500) { for (let k = a; k <= b; k++) out.push(m[1] + k); continue; }
      }
      out.push(tok);
    }
    return out;
  }

  function parseBOM(text) {
    const lines = text.replace(/^﻿/, '').split(/\r?\n/);
    const split = SMT._splitCSV;
    if (!split) return null;
    let h = null, d = null, start = 0;
    for (let i = 0; i < lines.length && i < 40 && !h; i++) {
      if (!lines[i].trim()) continue;
      for (const delim of [',', ';', '\t']) {
        const cells = split(lines[i], delim);
        if (cells.length < 2) continue;
        const f = findHeader(cells);
        if (f) { h = f; d = delim; start = i + 1; break; }
      }
    }
    if (!h) return null;

    const res = { map: new Map(), rows: 0, refs: 0, warnings: [] };
    const cell = (cells, i) => (i >= 0 && i < cells.length ? cells[i].trim() : '');
    for (let i = start; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      const cells = split(lines[i], d);
      const refs = expandRefs(cells[h.refs]);
      if (!refs.length) continue;
      res.rows++;
      const entry = {
        spn: cell(cells, h.spn),
        supplier: cell(cells, h.supplier),
        mpn: cell(cells, h.mpn),
        val: h.vals.map((k) => cell(cells, k)).find(Boolean) || '',
        pkg: cell(cells, h.pkg),
      };
      for (const r of refs) { res.map.set(r.toUpperCase(), entry); res.refs++; }
    }
    if (!res.refs) return null;
    return res;
  }

  SMT.parseBOM = parseBOM;
  if (typeof module !== 'undefined' && module.exports) module.exports = SMT;
})(typeof window !== 'undefined' ? window : globalThis);

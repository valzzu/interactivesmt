/* Pick-and-place / centroid file parser.
 * Handles KiCad .pos (ascii + csv), JLCPCB CPL, Altium, Eagle-ish and generic CSV/TSV/whitespace tables.
 * Output: { parts:[{ref,val,pkg,x,y,rot,side}], unit, warnings }  (x,y in mm)
 */
(function (root) {
  'use strict';
  const SMT = root.SMT = root.SMT || {};

  const SYN = {
    // synonyms are in priority order: the best-named column wins, regardless of column position
    ref: ['designator', 'refdes', 'reference', 'ref', 'refdesignator', 'partref', 'part', 'name'],
    val: ['value', 'val', 'partvalue', 'comment', 'device'],
    pkg: ['package', 'footprint', 'pattern', 'case', 'packagename'],
    x: ['posx', 'x', 'midx', 'centerx', 'refx', 'locx', 'xpos'],
    y: ['posy', 'y', 'midy', 'centery', 'refy', 'locy', 'ypos'],
    rot: ['rot', 'rotation', 'angle', 'orientation', 'rotate'],
    side: ['side', 'layer', 'tb', 'topbottom', 'placement', 'mountside'],
    mpn: ['mpn', 'manufacturerpartnumber', 'mfrpartnumber', 'partnumber', 'lcscpart', 'lcsc', 'device'],
  };

  const norm = (h) => h.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');

  function mapHeader(cells) {
    const names = cells.map(norm);
    const used = new Set();
    const map = {};
    for (const k in SYN) {
      for (const syn of SYN[k]) {
        const i = names.findIndex((n, idx) => n === syn && !used.has(idx));
        if (i >= 0) { map[k] = i; used.add(i); break; }
      }
    }
    return map;
  }

  function unitOfHeader(cell) {
    if (/mil/i.test(cell)) return 'mil';
    if (/\b(in|inch)\b/i.test(cell)) return 'in';
    if (/\bmm\b/i.test(cell)) return 'mm';
    return null;
  }

  const UNIT_MM = { mm: 1, mil: 0.0254, mils: 0.0254, in: 25.4, inch: 25.4, '"': 25.4, um: 0.001 };

  function parseNum(s, defUnit) {
    const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(mm|mils?|inch|in|"|um)?\s*$/i.exec(s || '');
    if (!m) return NaN;
    const u = m[2] ? m[2].toLowerCase() : defUnit;
    return parseFloat(m[1]) * (UNIT_MM[u] || 1);
  }

  function splitCSV(line, d) {
    const out = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === d) { out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  }

  function splitWS(line) {
    const out = [];
    const re = /"([^"]*)"|(\S+)/g;
    let m;
    while ((m = re.exec(line))) out.push(m[1] !== undefined ? m[1] : m[2]);
    return out;
  }

  function pickDelim(line) {
    for (const d of ['\t', ';', ',']) if (splitCSV(line, d).length >= 4) return d;
    return null; // whitespace
  }

  function parseSide(s) {
    return /^(b|bot|bottom|back|2)|bottom|botlayer/i.test((s || '').trim()) ? 'bottom' : 'top';
  }

  function parsePnP(text) {
    const res = { parts: [], unit: 'mm', warnings: [] };
    let defUnit = 'mm';
    const lines = text.replace(/^﻿/, '').split(/\r?\n/);

    let map = null, delim, headerCells = null, ncols = 0, start = 0;
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      if (!raw.trim()) continue;
      const stripped = raw.replace(/^\s*(#+|\/\/|;)\s*/, '');
      const um = /unit\s*[=:]\s*(mm|inch|in|mil)/i.exec(raw);
      if (um && /^\s*(#|\/\/|;)/.test(raw)) { defUnit = um[1].toLowerCase() === 'inch' ? 'in' : um[1].toLowerCase(); }
      const d = pickDelim(stripped);
      const cells = d ? splitCSV(stripped, d) : splitWS(stripped);
      const m = mapHeader(cells);
      if ('ref' in m && 'x' in m && 'y' in m) {
        map = m; delim = d; headerCells = cells; ncols = cells.length; start = i + 1;
        break;
      }
    }
    if (!map) {
      // headerless: assume KiCad column order  Ref Val Package X Y Rot Side
      map = { ref: 0, val: 1, pkg: 2, x: 3, y: 4, rot: 5, side: 6 };
      const first = lines.find(l => l.trim() && !/^\s*(#|\/\/)/.test(l)) || '';
      delim = pickDelim(first);
      ncols = 7;
      start = 0;
      res.warnings.push('No header row found; assuming columns Ref, Val, Package, X, Y, Rot, Side');
    }

    // per-column units (e.g. "Center-X(mil)")
    const colUnit = {};
    if (headerCells) {
      for (const k of ['x', 'y']) { const u = unitOfHeader(headerCells[map[k]] || ''); if (u) colUnit[k] = u; }
    }
    const xUnit = colUnit.x || defUnit, yUnit = colUnit.y || defUnit;
    res.unit = xUnit;

    for (let i = start; i < lines.length; i++) {
      const raw = lines[i];
      if (!raw.trim() || /^\s*(#|\/\/)/.test(raw)) continue;
      let cells = delim ? splitCSV(raw, delim) : splitWS(raw);
      if (!delim && cells.length > ncols) {
        // whitespace table: fields with spaces in the middle; anchor numeric columns from the end
        const extra = cells.length - ncols;
        const merged = cells[1] !== undefined ? cells.slice(1, 2 + extra).join(' ') : '';
        cells = [cells[0], merged].concat(cells.slice(2 + extra));
      }
      const get = (k) => (k in map ? cells[map[k]] : undefined);
      const x = parseNum(get('x'), xUnit), y = parseNum(get('y'), yUnit);
      if (!isFinite(x) || !isFinite(y)) continue;
      const rot = parseFloat(get('rot'));
      const ref = (get('ref') || '').trim();
      if (!ref) continue;
      res.parts.push({
        ref,
        val: (get('val') || '').trim(),
        mpn: (get('mpn') || '').trim(),
        pkg: (get('pkg') || '').trim(),
        x, y,
        rot: isFinite(rot) ? rot : 0,
        side: parseSide(get('side')),
      });
    }
    if (!res.parts.length) res.warnings.push('No components found in file');
    return res;
  }

  SMT.parsePnP = parsePnP;
  SMT._splitCSV = splitCSV;
  if (typeof module !== 'undefined' && module.exports) module.exports = SMT;
})(typeof window !== 'undefined' ? window : globalThis);

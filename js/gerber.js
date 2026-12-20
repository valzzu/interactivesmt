/* RS-274X (Gerber) + Excellon parser.
 * Output: layer = { items, bbox, flashes, attrs, warnings }
 *   items: [{ pol:'D'|'C', kind:'fill'|'stroke', w, eo, path:Path2D }]  (world coords, mm, y-up)
 *   flashes: flat [x,y,x,y...] of dark flash centres (used for auto-align)
 */
(function (root) {
  'use strict';

  const TAU = Math.PI * 2;
  const D2R = Math.PI / 180;

  const SMT = root.SMT = root.SMT || {};

  function newBounds() { return { minx: Infinity, miny: Infinity, maxx: -Infinity, maxy: -Infinity }; }
  function grow(b, x, y, r) {
    r = r || 0;
    if (x - r < b.minx) b.minx = x - r;
    if (y - r < b.miny) b.miny = y - r;
    if (x + r > b.maxx) b.maxx = x + r;
    if (y + r > b.maxy) b.maxy = y + r;
  }
  function hasBounds(b) { return b.minx <= b.maxx && b.miny <= b.maxy; }

  /* ---------- macro expression evaluator ---------- */
  function evalExpr(src, vars) {
    const s = String(src).replace(/\s+/g, '');
    let i = 0;
    function expr() {
      let v = term();
      while (s[i] === '+' || s[i] === '-') {
        const op = s[i++];
        const r = term();
        v = op === '+' ? v + r : v - r;
      }
      return v;
    }
    function term() {
      let v = factor();
      while (s[i] === 'x' || s[i] === 'X' || s[i] === '/') {
        const op = s[i++];
        const r = factor();
        v = op === '/' ? (r === 0 ? 0 : v / r) : v * r;
      }
      return v;
    }
    function factor() {
      const c = s[i];
      if (c === '+') { i++; return factor(); }
      if (c === '-') { i++; return -factor(); }
      if (c === '(') { i++; const v = expr(); if (s[i] === ')') i++; return v; }
      if (c === '$') {
        i++;
        const j = i;
        while (i < s.length && s[i] >= '0' && s[i] <= '9') i++;
        const v = Number(vars[s.slice(j, i)]);
        return isFinite(v) ? v : 0;
      }
      const j = i;
      while (i < s.length && ((s[i] >= '0' && s[i] <= '9') || s[i] === '.')) i++;
      if (i === j) { i++; return 0; } // unknown char: skip so we always advance
      const v = parseFloat(s.slice(j, i));
      return isFinite(v) ? v : 0;
    }
    return expr();
  }

  /* ---------- shape helpers (local aperture coordinates, file units) ---------- */
  function rotPt(x, y, deg) {
    if (!deg) return [x, y];
    const a = deg * D2R, c = Math.cos(a), s = Math.sin(a);
    return [x * c - y * s, x * s + y * c];
  }
  function rotPts(pts, deg) { return deg ? pts.map(p => rotPt(p[0], p[1], deg)) : pts; }

  function circleShape(cx, cy, d, exposure, holeD) {
    const p = new Path2D(), r = d / 2;
    p.moveTo(cx + r, cy); p.arc(cx, cy, r, 0, TAU); p.closePath();
    let eo = false;
    if (holeD > 0) {
      const h = holeD / 2;
      p.moveTo(cx + h, cy); p.arc(cx, cy, h, 0, TAU); p.closePath();
      eo = true;
    }
    return { path: p, eo, exposure, bb: [cx - r, cy - r, cx + r, cy + r] };
  }

  function polyShape(pts, exposure, holeD) {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const q = pts[(i + 1) % pts.length];
      a += pts[i][0] * q[1] - q[0] * pts[i][1];
    }
    if (a < 0) pts = pts.slice().reverse(); // keep every filled shape CCW so merged paths never cancel
    const p = new Path2D();
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    pts.forEach((q, i) => {
      if (i === 0) p.moveTo(q[0], q[1]); else p.lineTo(q[0], q[1]);
      if (q[0] < minx) minx = q[0]; if (q[0] > maxx) maxx = q[0];
      if (q[1] < miny) miny = q[1]; if (q[1] > maxy) maxy = q[1];
    });
    p.closePath();
    let eo = false;
    if (holeD > 0) {
      const h = holeD / 2;
      p.moveTo(h, 0); p.arc(0, 0, h, 0, TAU); p.closePath();
      eo = true;
    }
    return { path: p, eo, exposure, bb: [minx, miny, maxx, maxy] };
  }

  function obroundShape(w, h, holeD) {
    const p = new Path2D();
    if (w >= h) {
      const r = h / 2, dx = w / 2 - r;
      p.moveTo(-dx, -r); p.lineTo(dx, -r);
      p.arc(dx, 0, r, -Math.PI / 2, Math.PI / 2, false);
      p.lineTo(-dx, r);
      p.arc(-dx, 0, r, Math.PI / 2, Math.PI * 1.5, false);
    } else {
      const r = w / 2, dy = h / 2 - r;
      p.moveTo(r, -dy); p.lineTo(r, dy);
      p.arc(0, dy, r, 0, Math.PI, false);
      p.lineTo(-r, -dy);
      p.arc(0, -dy, r, Math.PI, TAU, false);
    }
    p.closePath();
    let eo = false;
    if (holeD > 0) {
      const hr = holeD / 2;
      p.moveTo(hr, 0); p.arc(0, 0, hr, 0, TAU); p.closePath();
      eo = true;
    }
    return { path: p, eo, exposure: 1, bb: [-w / 2, -h / 2, w / 2, h / 2] };
  }

  function regularPoly(n, d, rotDeg, cx, cy) {
    const pts = [];
    for (let k = 0; k < n; k++) {
      const a = (rotDeg + k * 360 / n) * D2R;
      pts.push([cx + d / 2 * Math.cos(a), cy + d / 2 * Math.sin(a)]);
    }
    return pts;
  }

  function rectPts(cx, cy, w, h) {
    return [[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]];
  }

  /* ---------- aperture macros ---------- */
  function buildMacro(lines, params) {
    const vars = {};
    params.forEach((v, i) => { vars[i + 1] = v; });
    const out = [];
    for (let line of lines) {
      line = line.trim();
      if (!line) continue;
      if (line[0] === '$') {
        const m = /^\$(\d+)\s*=(.*)$/.exec(line);
        if (m) vars[m[1]] = evalExpr(m[2], vars);
        continue;
      }
      const parts = line.split(',');
      const code = parseInt(parts[0], 10);
      if (!(code > 0)) continue; // 0 = comment
      const a = parts.slice(1).map(s => evalExpr(s, vars));
      const ex = a[0] ? 1 : 0;
      switch (code) {
        case 1: { // circle: exp, dia, cx, cy, [rot]
          const c = rotPt(a[2] || 0, a[3] || 0, a[4] || 0);
          out.push(circleShape(c[0], c[1], a[1] || 0, ex));
          break;
        }
        case 20: { // vector line: exp, w, x1,y1,x2,y2, rot
          const w = a[1], x1 = a[2], y1 = a[3], x2 = a[4], y2 = a[5];
          const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
          const nx = -dy / L * w / 2, ny = dx / L * w / 2;
          const pts = [[x1 + nx, y1 + ny], [x2 + nx, y2 + ny], [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]];
          out.push(polyShape(rotPts(pts, a[6] || 0), ex));
          break;
        }
        case 21: // centre line: exp, w, h, cx, cy, rot
          out.push(polyShape(rotPts(rectPts(a[3] || 0, a[4] || 0, a[1], a[2]), a[5] || 0), ex));
          break;
        case 22: { // lower-left line: exp, w, h, x, y, rot
          const x = a[3] || 0, y = a[4] || 0, w = a[1], h = a[2];
          out.push(polyShape(rotPts([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], a[5] || 0), ex));
          break;
        }
        case 4: { // outline: exp, n, x0,y0 ... xn,yn, rot
          const n = a[1] | 0, pts = [];
          for (let k = 0; k <= n; k++) pts.push([a[2 + 2 * k] || 0, a[3 + 2 * k] || 0]);
          out.push(polyShape(rotPts(pts, a[2 + 2 * (n + 1)] || 0), ex));
          break;
        }
        case 5: { // polygon: exp, n, cx, cy, dia, rot
          const n = Math.max(3, a[1] | 0);
          const pts = regularPoly(n, a[4], 0, a[2] || 0, a[3] || 0);
          out.push(polyShape(rotPts(pts, a[5] || 0), ex));
          break;
        }
        case 7: { // thermal: cx, cy, od, id, gap, rot  (no exposure param)
          const rot = a[5] || 0;
          const cx = a[0] || 0, cy = a[1] || 0, od = a[2], id = a[3], gap = a[4];
          const c = rotPt(cx, cy, rot);
          out.push(circleShape(c[0], c[1], od, 1, id));
          out.push(polyShape(rotPts(rectPts(cx, cy, od + 0.001, gap), rot), 0));
          out.push(polyShape(rotPts(rectPts(cx, cy, gap, od + 0.001), rot), 0));
          break;
        }
        case 6: { // moire: cx, cy, od, thick, gap, maxrings, crossThick, crossLen, rot
          const rot = a[8] || 0;
          const c = rotPt(a[0] || 0, a[1] || 0, rot);
          let od = a[2];
          const thick = a[3], gap = a[4], maxr = a[5] | 0;
          for (let k = 0; k < maxr && od > 0; k++) {
            const idm = Math.max(0, od - 2 * thick);
            out.push(circleShape(c[0], c[1], od, 1, idm));
            od = idm - 2 * gap;
          }
          out.push(polyShape(rotPts(rectPts(a[0] || 0, a[1] || 0, a[7], a[6]), rot), 1));
          out.push(polyShape(rotPts(rectPts(a[0] || 0, a[1] || 0, a[6], a[7]), rot), 1));
          break;
        }
        default: break;
      }
    }
    return out;
  }

  function buildAperture(type, params, macros, u) {
    let shapes, w = 0.01, rw = 0, rh = 0;
    switch (type) {
      case 'C':
        shapes = [circleShape(0, 0, params[0] || 0, 1, params[1])];
        w = (params[0] || 0) * u;
        break;
      case 'R': {
        const ww = params[0] || 0, hh = params[1] || 0;
        shapes = [polyShape(rectPts(0, 0, ww, hh), 1, params[2])];
        rw = ww * u; rh = hh * u; w = Math.min(rw, rh);
        break;
      }
      case 'O': {
        const ww = params[0] || 0, hh = params[1] || 0;
        shapes = [obroundShape(ww, hh, params[2])];
        rw = ww * u; rh = hh * u; w = Math.min(rw, rh);
        break;
      }
      case 'P': {
        const n = Math.max(3, (params[1] | 0) || 3);
        shapes = [polyShape(regularPoly(n, params[0] || 0, params[2] || 0, 0, 0), 1, params[3])];
        w = (params[0] || 0) * u;
        break;
      }
      default: {
        const lines = macros[type];
        shapes = lines ? buildMacro(lines, params) : [];
      }
    }
    let r = 0;
    for (const s of shapes) {
      const x = Math.max(Math.abs(s.bb[0]), Math.abs(s.bb[2]));
      const y = Math.max(Math.abs(s.bb[1]), Math.abs(s.bb[3]));
      r = Math.max(r, Math.hypot(x, y));
    }
    return { type, params, shapes, u, w, rw, rh, r: r * u };
  }

  /* ---------- geometry ---------- */
  function convexHull(pts) {
    pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (pts.length < 3) return pts;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [];
    for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    const up = [];
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    lo.pop(); up.pop();
    return lo.concat(up);
  }

  function arcGeom(x0, y0, x1, y1, i, j, cw, multi) {
    let cx, cy;
    if (multi) {
      cx = x0 + i; cy = y0 + j;
    } else { // single quadrant: unsigned offsets, pick the centre giving an arc <= 90deg
      let best = null, bestErr = Infinity;
      for (const sx of [1, -1]) for (const sy of [1, -1]) {
        const ccx = x0 + sx * Math.abs(i), ccy = y0 + sy * Math.abs(j);
        let sw = cw ? Math.atan2(y0 - ccy, x0 - ccx) - Math.atan2(y1 - ccy, x1 - ccx)
          : Math.atan2(y1 - ccy, x1 - ccx) - Math.atan2(y0 - ccy, x0 - ccx);
        while (sw < 0) sw += TAU;
        if (sw > Math.PI / 2 + 1e-6) continue;
        const err = Math.abs(Math.hypot(x0 - ccx, y0 - ccy) - Math.hypot(x1 - ccx, y1 - ccy));
        if (err < bestErr) { bestErr = err; best = [ccx, ccy]; }
      }
      if (!best) best = [x0 + i, y0 + j];
      cx = best[0]; cy = best[1];
    }
    const r = Math.hypot(x0 - cx, y0 - cy);
    const a0 = Math.atan2(y0 - cy, x0 - cx);
    let a1 = Math.atan2(y1 - cy, x1 - cx);
    let sweep = cw ? a0 - a1 : a1 - a0;
    while (sweep < 0) sweep += TAU;
    if (multi && Math.abs(x1 - x0) < 1e-9 && Math.abs(y1 - y0) < 1e-9) {
      sweep = TAU;
      a1 = cw ? a0 - TAU : a0 + TAU;
    }
    return { cx, cy, r, a0, a1, cw, sweep };
  }

  function growArc(b, g, pad) {
    const pt = (a) => grow(b, g.cx + g.r * Math.cos(a), g.cy + g.r * Math.sin(a), pad);
    pt(g.a0); pt(g.a1);
    for (let k = 0; k < 4; k++) {
      const th = k * Math.PI / 2;
      let d = g.cw ? g.a0 - th : th - g.a0;
      d = ((d % TAU) + TAU) % TAU;
      if (d <= g.sweep) pt(th);
    }
  }

  function parseCoord(str, int, dec, zero) {
    if (str.indexOf('.') >= 0) return parseFloat(str);
    let sign = 1;
    if (str[0] === '-') { sign = -1; str = str.slice(1); } else if (str[0] === '+') str = str.slice(1);
    if (zero === 'T') str = str.padEnd(int + dec, '0');
    return sign * parseInt(str || '0', 10) / Math.pow(10, dec);
  }

  /* ---------- Gerber ---------- */
  function parseGerber(text) {
    const layer = { kind: 'gerber', items: [], bbox: newBounds(), flashes: [], attrs: {}, warnings: [] };
    const items = layer.items, bbox = layer.bbox;
    const st = {
      xi: 2, xd: 4, yi: 2, yd: 4, zero: 'L', incr: false, u: 1,
      aps: {}, macros: {}, cur: null, x: 0, y: 0, mode: 1, multi: true,
      region: null, pol: 'D', lastD: 2,
    };
    const warned = {};
    const warn = (m) => { if (!warned[m]) { warned[m] = 1; layer.warnings.push(m); } };

    // Merge same-style geometry within a run of identical polarity (order is irrelevant there).
    let runPol = null, runMap = new Map();
    function cur(pol, kind, w, eo, solo) {
      if (pol !== runPol) { runPol = pol; runMap = new Map(); }
      const key = kind + '|' + w + '|' + eo;
      if (!solo) { const hit = runMap.get(key); if (hit) return hit.path; }
      const it = { pol, kind, w, eo, path: new Path2D() };
      items.push(it);
      if (!solo) runMap.set(key, it);
      return it.path;
    }

    function flash(x, y) {
      const ap = st.aps[st.cur];
      if (!ap) { warn('Flash with undefined aperture D' + st.cur); return; }
      for (const sh of ap.shapes) {
        const pol = sh.exposure ? st.pol : (st.pol === 'D' ? 'C' : 'D');
        cur(pol, 'fill', 0, sh.eo, sh.eo).addPath(sh.path, { a: ap.u, b: 0, c: 0, d: ap.u, e: x, f: y });
      }
      grow(bbox, x, y, ap.r);
      if (st.pol === 'D') layer.flashes.push(x, y);
    }

    function strokeWidth() {
      const ap = st.aps[st.cur];
      return ap ? Math.max(ap.w, 0.001) : 0.05;
    }

    function line(x0, y0, x1, y1) {
      const ap = st.aps[st.cur];
      if (st.region) {
        const rp = st.region.path;
        if (!st.region.started) { rp.moveTo(x0, y0); st.region.started = true; }
        rp.lineTo(x1, y1);
        grow(bbox, x0, y0); grow(bbox, x1, y1);
        return;
      }
      if (ap && ap.rw > 0) { // rectangular / obround tool: sweep the rectangle
        const hw = ap.rw / 2, hh = ap.rh / 2, pts = [];
        for (const [x, y] of [[x0, y0], [x1, y1]]) pts.push([x - hw, y - hh], [x + hw, y - hh], [x + hw, y + hh], [x - hw, y + hh]);
        const hull = convexHull(pts);
        const p = cur(st.pol, 'fill', 0, false, false);
        hull.forEach((q, k) => k ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1]));
        p.closePath();
        grow(bbox, x0, y0, Math.max(hw, hh)); grow(bbox, x1, y1, Math.max(hw, hh));
        return;
      }
      const w = strokeWidth();
      const p = cur(st.pol, 'stroke', w, false, false);
      p.moveTo(x0, y0); p.lineTo(x1, y1);
      grow(bbox, x0, y0, w / 2); grow(bbox, x1, y1, w / 2);
    }

    function arc(x0, y0, x1, y1, i, j) {
      const g = arcGeom(x0, y0, x1, y1, i, j, st.mode === 2, st.multi);
      if (st.region) {
        const rp = st.region.path;
        if (!st.region.started) { rp.moveTo(x0, y0); st.region.started = true; }
        rp.arc(g.cx, g.cy, g.r, g.a0, g.a1, g.cw);
        growArc(bbox, g, 0);
        return;
      }
      const ap = st.aps[st.cur];
      const w = ap && ap.rw > 0 ? Math.min(ap.rw, ap.rh) : strokeWidth();
      const p = cur(st.pol, 'stroke', w, false, false);
      p.moveTo(x0, y0);
      p.arc(g.cx, g.cy, g.r, g.a0, g.a1, g.cw);
      growArc(bbox, g, w / 2);
    }

    function coord(s, axis) {
      const v = parseCoord(s, axis === 'x' ? st.xi : st.yi, axis === 'x' ? st.xd : st.yd, st.zero);
      return v * st.u;
    }

    const RE = /([GDMXYIJ])\s*([+-]?[\d.]+)/g;
    function dataBlock(s) {
      if (!s) return;
      if (s.startsWith('G04')) {
        const m = /#@!\s*TF\.([A-Za-z]+),(.*)$/.exec(s);
        if (m) layer.attrs[m[1]] = m[2].split(',').map(t => t.trim());
        return;
      }
      let d = null;
      const gs = [], co = {};
      RE.lastIndex = 0;
      let m;
      while ((m = RE.exec(s))) {
        const l = m[1];
        if (l === 'G') gs.push(parseInt(m[2], 10));
        else if (l === 'D') d = parseInt(m[2], 10);
        else if (l === 'M') { /* M02 end of file */ }
        else co[l] = m[2];
      }
      for (const g of gs) {
        switch (g) {
          case 1: st.mode = 1; break;
          case 2: st.mode = 2; break;
          case 3: st.mode = 3; break;
          case 36:
            st.region = { path: cur(st.pol, 'fill', 0, false, true), started: false };
            break;
          case 37:
            if (st.region) { if (st.region.started) st.region.path.closePath(); st.region = null; }
            break;
          case 70: st.u = 25.4; break;
          case 71: st.u = 1; break;
          case 74: st.multi = false; break;
          case 75: st.multi = true; break;
          case 91: st.incr = true; break;
          case 90: st.incr = false; break;
          default: break;
        }
      }
      const hasCo = ('X' in co) || ('Y' in co) || ('I' in co) || ('J' in co);
      if (d !== null && d >= 10) { st.cur = d; return; }
      let op = d;
      if (op === null && hasCo) op = st.lastD;
      if (op === null || op < 1 || op > 3) return;
      st.lastD = op;

      let nx = st.x, ny = st.y;
      if ('X' in co) { const v = coord(co.X, 'x'); nx = st.incr ? st.x + v : v; }
      if ('Y' in co) { const v = coord(co.Y, 'y'); ny = st.incr ? st.y + v : v; }
      const ci = 'I' in co ? coord(co.I, 'x') : 0;
      const cj = 'J' in co ? coord(co.J, 'y') : 0;

      if (op === 2) {
        if (st.region) {
          if (st.region.started) st.region.path.closePath();
          st.region.path.moveTo(nx, ny);
          st.region.started = true;
        }
      } else if (op === 3) {
        if (!st.region) flash(nx, ny);
      } else if (st.mode === 1) {
        line(st.x, st.y, nx, ny);
      } else {
        arc(st.x, st.y, nx, ny, ci, cj);
      }
      st.x = nx; st.y = ny;
    }

    function extBlock(cmds) {
      if (!cmds.length) return;
      if (cmds[0].startsWith('AM')) {
        st.macros[cmds[0].slice(2)] = cmds.slice(1);
        return;
      }
      for (const c of cmds) {
        if (c.startsWith('FS')) {
          const m = /FS([LTD]?)([AI]?)X(\d)(\d)Y(\d)(\d)/.exec(c);
          if (m) {
            st.zero = m[1] === 'T' ? 'T' : 'L';
            st.incr = m[2] === 'I';
            st.xi = +m[3]; st.xd = +m[4]; st.yi = +m[5]; st.yd = +m[6];
          }
        } else if (c.startsWith('MO')) {
          st.u = c.slice(2, 4) === 'IN' ? 25.4 : 1;
        } else if (c.startsWith('AD')) {
          const m = /^ADD(\d+)([A-Za-z_.$][\w.$]*)(?:,(.*))?$/.exec(c);
          if (m) {
            const params = m[3] ? m[3].split(/[Xx]/).map(parseFloat) : [];
            st.aps[parseInt(m[1], 10)] = buildAperture(m[2], params, st.macros, st.u);
          }
        } else if (c.startsWith('LP')) {
          st.pol = c[2] === 'C' ? 'C' : 'D';
        } else if (c.startsWith('TF.')) {
          const parts = c.slice(3).split(',').map(t => t.trim());
          layer.attrs[parts[0]] = parts.slice(1);
        } else if (c.startsWith('SR')) {
          if (/X(\d+)Y(\d+)/.test(c) && !/X1Y1/.test(c)) warn('Step-and-repeat (SR) not supported; panelised copies are missing');
        } else if (c.startsWith('AB')) {
          warn('Aperture blocks (AB) not supported');
        } else if (c.startsWith('LM') || c.startsWith('LR') || c.startsWith('LS')) {
          if (!/^L[MRS](N|1(\.0*)?)?$/.test(c)) warn('Aperture transforms (LM/LR/LS) not supported');
        }
      }
    }

    const segs = text.split('%');
    for (let k = 0; k < segs.length; k++) {
      const body = segs[k].replace(/[\r\n]/g, '');
      if (k % 2 === 1) {
        extBlock(body.split('*').map(s => s.trim()).filter(Boolean));
      } else {
        const blocks = body.split('*');
        for (const b of blocks) dataBlock(b.trim());
      }
    }
    if (st.region && st.region.started) st.region.path.closePath();
    return layer;
  }

  /* ---------- Excellon ---------- */
  function parseExcellon(text) {
    const layer = { kind: 'drill', items: [], bbox: newBounds(), flashes: [], attrs: {}, warnings: [], holes: [] };
    const holesPath = new Path2D();
    const slotItems = new Map();
    let unit = 1, zeroMode = 'TZ', int = 3, dec = 3, fmtSet = false;
    const tools = {};
    let tool = null, header = true, slotStart = null;
    const lines = text.split(/\r?\n/);

    function num(s) {
      if (s.indexOf('.') >= 0) return parseFloat(s) * unit;
      let sign = 1;
      if (s[0] === '-') { sign = -1; s = s.slice(1); } else if (s[0] === '+') s = s.slice(1);
      if (zeroMode === 'LZ') s = s.padEnd(int + dec, '0');
      return sign * parseInt(s || '0', 10) / Math.pow(10, dec) * unit;
    }
    function addHole(x, y, d) {
      holesPath.moveTo(x + d / 2, y); holesPath.arc(x, y, d / 2, 0, TAU); holesPath.closePath();
      grow(layer.bbox, x, y, d / 2);
      layer.holes.push({ x, y, d });
    }
    function addSlot(x0, y0, x1, y1, d) {
      let it = slotItems.get(d);
      if (!it) { it = { pol: 'D', kind: 'stroke', w: d, eo: false, path: new Path2D() }; slotItems.set(d, it); }
      it.path.moveTo(x0, y0); it.path.lineTo(x1, y1);
      grow(layer.bbox, x0, y0, d / 2); grow(layer.bbox, x1, y1, d / 2);
    }

    for (let raw of lines) {
      const s = raw.trim();
      if (!s) continue;
      if (s[0] === ';') {
        const m = /FILE_FORMAT\s*=\s*(\d+):(\d+)/i.exec(s);
        if (m) { int = +m[1]; dec = +m[2]; fmtSet = true; }
        continue;
      }
      if (header) {
        if (s === 'M48') continue;
        if (s === '%' || s === 'M95') { header = false; continue; }
        const mu = /^(METRIC|INCH)(?:,\s*(LZ|TZ))?(?:,\s*(\d+)\.(\d+))?/i.exec(s);
        if (mu) {
          unit = mu[1].toUpperCase() === 'INCH' ? 25.4 : 1;
          if (mu[2]) zeroMode = mu[2].toUpperCase();
          if (mu[3] && !fmtSet) { int = mu[3].length; dec = mu[4].length; fmtSet = true; }
          if (!fmtSet) { if (unit === 25.4) { int = 2; dec = 4; } else { int = 3; dec = 3; } }
          continue;
        }
        const mt = /^T(\d+).*?C([\d.]+)/.exec(s);
        if (mt) { tools[parseInt(mt[1], 10)] = parseFloat(mt[2]) * unit; continue; }
        continue;
      }
      let m = /^T(\d+)$/.exec(s);
      if (m) { tool = tools[parseInt(m[1], 10)] || 0.8; continue; }
      m = /^T(\d+)/.exec(s);
      if (m && !/^[XY]/.test(s)) { tool = tools[parseInt(m[1], 10)] || tool || 0.8; continue; }
      if (s === 'M30' || s === 'M00') break;
      const xy = /^(?:G0[05])?X([+-]?[\d.]+)Y([+-]?[\d.]+)(?:G85X([+-]?[\d.]+)Y([+-]?[\d.]+))?$/.exec(s);
      if (xy) {
        const d = tool || 0.8;
        const x = num(xy[1]), y = num(xy[2]);
        if (xy[3] !== undefined) addSlot(x, y, num(xy[3]), num(xy[4]), d);
        else addHole(x, y, d);
        continue;
      }
      const mv = /^G00X([+-]?[\d.]+)Y([+-]?[\d.]+)/.exec(s);
      if (mv) { slotStart = [num(mv[1]), num(mv[2])]; continue; }
      const g1 = /^G01X([+-]?[\d.]+)Y([+-]?[\d.]+)/.exec(s);
      if (g1 && slotStart) {
        const x = num(g1[1]), y = num(g1[2]);
        addSlot(slotStart[0], slotStart[1], x, y, tool || 0.8);
        slotStart = [x, y];
      }
    }
    layer.items.push({ pol: 'D', kind: 'fill', w: 0, eo: false, path: holesPath });
    slotItems.forEach(it => layer.items.push(it));
    return layer;
  }

  /* ---------- sniffing & layer classification ---------- */
  function sniff(text) {
    const head = text.slice(0, 20000);
    if (/%FS[LTD]?[AI]?X\d\dY\d\d/.test(head) || /%MO(MM|IN)\*%/.test(head)) return 'gerber';
    if (/^\s*M48\b/m.test(head) || /^\s*(METRIC|INCH)\b/m.test(head) && /^T\d+.*C[\d.]+/m.test(head)) return 'drill';
    if (/\bD0[123]\*/.test(head) && /\bG0[1-4]\b|\bD1\d\*/.test(head)) return 'gerber';
    return 'table';
  }

  const EXT = {
    gtl: ['copper', 'top'], gbl: ['copper', 'bottom'], gts: ['mask', 'top'], gbs: ['mask', 'bottom'],
    gto: ['silk', 'top'], gbo: ['silk', 'bottom'], gtp: ['paste', 'top'], gbp: ['paste', 'bottom'],
    gko: ['outline', null], gm1: ['outline', null], gml: ['outline', null], gm2: ['outline', null],
    g1: ['copper', 'inner'], g2: ['copper', 'inner'], g3: ['copper', 'inner'], g4: ['copper', 'inner'],
    gl2: ['copper', 'inner'], gl3: ['copper', 'inner'],
    drl: ['drill', null], xln: ['drill', null], exc: ['drill', null], ncd: ['drill', null], drd: ['drill', null],
  };

  function classify(name, layer) {
    const ff = layer && layer.attrs && layer.attrs.FileFunction;
    if (ff && ff.length) {
      const f = ff[0].toLowerCase();
      const tail = ff.slice(1).join(',').toLowerCase();
      const side = /\btop\b/.test(tail) ? 'top' : /\bbot/.test(tail) ? 'bottom' : null;
      if (f === 'copper') return { kind: 'copper', side: side || 'inner' };
      if (f === 'soldermask') return { kind: 'mask', side: side || 'top' };
      if (f === 'legend') return { kind: 'silk', side: side || 'top' };
      if (f === 'paste') return { kind: 'paste', side: side || 'top' };
      if (f === 'profile') return { kind: 'outline', side: null };
    }
    const n = name.toLowerCase();
    const ext = (/\.([a-z0-9]+)$/.exec(n) || [])[1];
    if (ext && EXT[ext]) return { kind: EXT[ext][0], side: EXT[ext][1] };
    const bot = /(b[._-]?(cu|mask|silk|paste)|bottom|[._-]bot[._-]|[._-]back)/.test(n);
    const side = bot ? 'bottom' : 'top';
    if (/edge[._-]?cuts|outline|profile|board[._-]?edge|\bmill/.test(n)) return { kind: 'outline', side: null };
    if (/paste/.test(n)) return { kind: 'paste', side };
    if (/mask/.test(n)) return { kind: 'mask', side };
    if (/silk|legend|overlay/.test(n)) return { kind: 'silk', side };
    if (/in\d+[._-]?cu|inner|[._-]l[2-9]\b/.test(n)) return { kind: 'copper', side: 'inner' };
    if (/(^|[^a-z])(f|b)[._-]?cu|copper|[._-]cu\b|toplayer|bottomlayer|[._-](top|bottom)\.(gbr|ger)$/.test(n)) return { kind: 'copper', side };
    if (/drill|pth|npth|\.drl/.test(n)) return { kind: 'drill', side: null };
    return { kind: 'other', side: null };
  }

  SMT.parseGerber = parseGerber;
  SMT.parseExcellon = parseExcellon;
  SMT.sniff = sniff;
  SMT.classify = classify;
  SMT.newBounds = newBounds;
  SMT.hasBounds = hasBounds;

  if (typeof module !== 'undefined' && module.exports) module.exports = SMT;
})(typeof window !== 'undefined' ? window : globalThis);

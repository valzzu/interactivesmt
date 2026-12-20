/* Auto-align pick-and-place coordinates to Gerber pads.
 *
 * Part origins usually sit at the centre of their pads, so a part centre coincides with a pad
 * (1-pad parts) or with the midpoint of a pad pair (resistors, caps, LEDs, ICs...). We build that
 * set of "feature points" from flashed pads, then let every part vote for the translation that
 * would put it on a feature (Hough voting). The peak is the board-to-placement offset. This is
 * global, so it also works when the two files use different origins. Y-flip is tried both ways.
 */
(function (root) {
  'use strict';
  const SMT = root.SMT = root.SMT || {};

  const CELL = 1.5;
  const PAIR_MAX = 3.5;   // mm: largest pad pair spacing treated as one part
  const BIN = 0.1;        // mm: vote bin size
  const TOL = 0.15;       // mm: a part counts as "centred on pads" within this distance
  const key = (ix, iy) => (ix + 20000) * 40000 + (iy + 20000);

  function gridOf(flat) {
    const map = new Map();
    for (let i = 0; i < flat.length; i += 2) {
      const k = key(Math.floor(flat[i] / CELL), Math.floor(flat[i + 1] / CELL));
      let a = map.get(k);
      if (!a) map.set(k, a = []);
      a.push(flat[i], flat[i + 1]);
    }
    return map;
  }

  // pad centres + midpoints of nearby pad pairs, de-duplicated
  function buildFeatures(flat) {
    const seen = new Set(), pts = [];
    const add = (x, y) => {
      const k = Math.round(x / 0.02) * 1000003 + Math.round(y / 0.02);
      if (seen.has(k)) return;
      seen.add(k); pts.push(x, y);
    };
    const n = flat.length / 2;
    const idx = new Map();
    for (let i = 0; i < n; i++) {
      const k = key(Math.floor(flat[2 * i] / CELL), Math.floor(flat[2 * i + 1] / CELL));
      let a = idx.get(k);
      if (!a) idx.set(k, a = []);
      a.push(i);
    }
    const rc = Math.ceil(PAIR_MAX / CELL);
    for (let i = 0; i < n; i++) {
      const x = flat[2 * i], y = flat[2 * i + 1];
      add(x, y);
      const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
      for (let dx = -rc; dx <= rc; dx++) {
        for (let dy = -rc; dy <= rc; dy++) {
          const a = idx.get(key(cx + dx, cy + dy));
          if (!a) continue;
          for (const j of a) {
            if (j <= i) continue;
            const ddx = flat[2 * j] - x, ddy = flat[2 * j + 1] - y;
            if (ddx * ddx + ddy * ddy <= PAIR_MAX * PAIR_MAX) add(x + ddx / 2, y + ddy / 2);
          }
        }
      }
      if (pts.length > 800000) break;
    }
    return { pts, grid: gridOf(pts), n: pts.length / 2 };
  }

  function makeIndex(flashes) {
    return { top: buildFeatures(flashes.top || []), bottom: buildFeatures(flashes.bottom || []) };
  }

  function nearest(f, x, y, maxR) {
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    const rings = Math.ceil(maxR / CELL);
    let best = Infinity, bx = NaN, by = NaN;
    for (let r = 0; r <= rings; r++) {
      if (best <= (r - 1) * CELL) break;
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const a = f.grid.get(key(cx + dx, cy + dy));
          if (!a) continue;
          for (let i = 0; i < a.length; i += 2) {
            const d = Math.hypot(a[i] - x, a[i + 1] - y);
            if (d < best) { best = d; bx = a[i]; by = a[i + 1]; }
          }
        }
      }
    }
    return best <= maxR ? { d: best, x: bx, y: by } : { d: Infinity, x: NaN, y: NaN };
  }

  const median = (a) => { a = a.slice().sort((p, q) => p - q); return a.length ? a[a.length >> 1] : 0; };

  function sampleParts(parts, index, max) {
    const usable = parts.filter((p) => index[p.side].n > 0);
    const stride = Math.max(1, Math.floor(usable.length / max));
    return usable.filter((_, i) => i % stride === 0);
  }

  /* fraction (0..1) of parts that sit within TOL of a pad or pad-pair midpoint */
  function alignScore(parts, index, flipY, ox, oy) {
    const sample = sampleParts(parts, index, 300);
    if (!sample.length) return 0;
    let hit = 0;
    for (const p of sample) {
      const n = nearest(index[p.side], p.x + ox, (flipY ? -p.y : p.y) + oy, TOL);
      if (n.d <= TOL) hit++;
    }
    return hit / sample.length;
  }

  function vote(sample, index, flipY) {
    const votes = new Map();
    for (const p of sample) {
      const f = index[p.side].pts;
      const px = p.x, py = flipY ? -p.y : p.y;
      for (let i = 0; i < f.length; i += 2) {
        const k = key(Math.round((f[i] - px) / BIN), Math.round((f[i + 1] - py) / BIN));
        votes.set(k, (votes.get(k) || 0) + 1);
      }
    }
    // rank bins by their 3x3 neighbourhood so quantisation edges don't split the peak
    let bestK = -1, bestV = 0;
    votes.forEach((v, k) => {
      if (v < bestV / 3) return;
      const ix = Math.floor(k / 40000), iy = k % 40000;
      let s = 0;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) s += votes.get((ix + dx) * 40000 + iy + dy) || 0;
      if (s > bestV) { bestV = s; bestK = k; }
    });
    if (bestK < 0) return null;
    return { votes: bestV, ox: (Math.floor(bestK / 40000) - 20000) * BIN, oy: ((bestK % 40000) - 20000) * BIN };
  }

  function refine(sample, index, flipY, ox, oy) {
    for (let it = 0; it < 4; it++) {
      const dxs = [], dys = [];
      for (const p of sample) {
        const y = (flipY ? -p.y : p.y) + oy;
        const n = nearest(index[p.side], p.x + ox, y, 0.4);
        if (isFinite(n.x)) { dxs.push(n.x - (p.x + ox)); dys.push(n.y - y); }
      }
      if (dxs.length < 2) break;
      const mx = median(dxs), my = median(dys);
      ox += mx; oy += my;
      if (Math.abs(mx) + Math.abs(my) < 0.002) break;
    }
    return [ox, oy];
  }

  /* Returns {flipY, ox, oy, matched, base, votes} or null when there is nothing to align against. */
  function autoAlign(parts, index) {
    const sample = sampleParts(parts, index, 80);
    if (!sample.length) return null;
    const base = alignScore(parts, index, false, 0, 0);
    let best = null;
    for (const flipY of [false, true]) {
      const v = vote(sample, index, flipY);
      if (v && (!best || v.votes > best.votes * 1.1)) best = { flipY, ox: v.ox, oy: v.oy, votes: v.votes };
    }
    if (!best) return null;
    const [ox, oy] = refine(sample, index, best.flipY, best.ox, best.oy);
    best.ox = Math.round(ox * 1000) / 1000;
    best.oy = Math.round(oy * 1000) / 1000;
    best.matched = alignScore(parts, index, best.flipY, best.ox, best.oy);
    best.base = base;
    return best;
  }

  SMT.makeAlignIndex = makeIndex;
  SMT.autoAlign = autoAlign;
  SMT.alignScore = alignScore;
  if (typeof module !== 'undefined' && module.exports) module.exports = SMT;
})(typeof window !== 'undefined' ? window : globalThis);

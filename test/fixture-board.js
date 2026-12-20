/* Test fixture only (not loaded by the app): generates a small board (Gerber, Excellon, pick-and-place). */
(function (root) {
  'use strict';
  const SMT = root.SMT = root.SMT || {};

  const f6 = (v) => Math.round(v * 1e6);
  const xy = (x, y) => 'X' + f6(x) + 'Y' + f6(y);

  const PKG = {
    '0603': { pad: [0.9, 0.95], pitch: 1.65, body: [3.0, 1.5] },
    '0805': { pad: [1.0, 1.45], pitch: 1.9, body: [3.4, 1.9] },
  };

  const PARTS = [
    { ref: 'U1', val: 'NE555', pkg: 'SOIC-8', x: 20, y: 15, rot: 0, side: 'top' },
    { ref: 'R1', val: '10k', pkg: '0603', x: 10, y: 22, rot: 0, side: 'top' },
    { ref: 'R2', val: '10k', pkg: '0603', x: 10, y: 18, rot: 0, side: 'top' },
    { ref: 'R3', val: '10k', pkg: '0603', x: 10, y: 14, rot: 0, side: 'top' },
    { ref: 'R4', val: '10k', pkg: '0603', x: 10, y: 10, rot: 0, side: 'top' },
    { ref: 'R5', val: '4.7k', pkg: '0603', x: 31, y: 22, rot: 90, side: 'top' },
    { ref: 'R6', val: '4.7k', pkg: '0603', x: 31, y: 18, rot: 90, side: 'top' },
    { ref: 'C1', val: '100nF', pkg: '0603', x: 31, y: 12, rot: 90, side: 'top' },
    { ref: 'C2', val: '100nF', pkg: '0603', x: 31, y: 8, rot: 90, side: 'top' },
    { ref: 'C3', val: '100nF', pkg: '0603', x: 26, y: 8, rot: 0, side: 'top' },
    { ref: 'D1', val: 'LED red', pkg: '0805', x: 20, y: 25, rot: 0, side: 'top' },
    { ref: 'D2', val: 'LED red', pkg: '0805', x: 25, y: 25, rot: 0, side: 'top' },
    { ref: 'C10', val: '1uF', pkg: '0603', x: 20, y: 6, rot: 0, side: 'bottom' },
    { ref: 'R10', val: '10k', pkg: '0603', x: 14, y: 6, rot: 0, side: 'bottom' },
  ];

  function padsOf(p) {
    const out = [];
    const rot = p.rot * Math.PI / 180, c = Math.cos(rot), s = Math.sin(rot);
    const put = (dx, dy, w, h) => {
      const swap = Math.abs(Math.round(p.rot)) % 180 === 90;
      out.push({ x: p.x + dx * c - dy * s, y: p.y + dx * s + dy * c, w: swap ? h : w, h: swap ? w : h });
    };
    if (p.pkg === 'SOIC-8') {
      for (let k = 0; k < 4; k++) {
        const y = 1.905 - k * 1.27;
        put(-2.7, y, 1.55, 0.6);
        put(2.7, y, 1.55, 0.6);
      }
    } else {
      const g = PKG[p.pkg];
      put(-g.pitch / 2, 0, g.pad[0], g.pad[1]);
      put(g.pitch / 2, 0, g.pad[0], g.pad[1]);
    }
    return out;
  }

  function bodyOf(p) {
    const b = p.pkg === 'SOIC-8' ? [4.2, 5.0] : PKG[p.pkg].body;
    return Math.abs(Math.round(p.rot)) % 180 === 90 ? [b[1], b[0]] : b;
  }

  function copperFile(side) {
    const apIds = new Map();
    const defs = [];
    const apFor = (w, h) => {
      const k = w + 'x' + h;
      if (!apIds.has(k)) { apIds.set(k, 10 + apIds.size); defs.push('%ADD' + apIds.get(k) + 'R,' + w + 'X' + h + '*%'); }
      return apIds.get(k);
    };
    const body = [];
    let last = -1;
    for (const p of PARTS.filter(q => q.side === side)) {
      for (const pad of padsOf(p)) {
        const id = apFor(pad.w, pad.h);
        if (id !== last) { body.push('D' + id + '*'); last = id; }
        body.push(xy(pad.x, pad.y) + 'D03*');
      }
    }
    const track = 'D99*';
    const lines = side === 'top'
      ? [[10.825, 22, 10.825, 25], [10.825, 18, 14, 18, 14, 16.2, 17.3, 16.2], [10.825, 14, 14, 14, 14, 14.9, 17.3, 14.9], [10.825, 10, 17.3, 13.6], [22.7, 16.2, 30.175 + 1, 16.2, 31, 17.175]]
      : [[14.825, 6, 19.175, 6]];
    const out = ['%TF.GenerationSoftware,InteractiveSMT,Demo*%',
      '%TF.FileFunction,Copper,' + (side === 'top' ? 'L1,Top' : 'L2,Bot') + '*%',
      '%FSLAX46Y46*%', '%MOMM*%'].concat(defs, ['%ADD99C,0.25*%', '%LPD*%']);
    out.push.apply(out, body);
    out.push(track);
    for (const l of lines) {
      out.push(xy(l[0], l[1]) + 'D02*');
      for (let i = 2; i < l.length; i += 2) out.push(xy(l[i], l[i + 1]) + 'D01*');
    }
    out.push('M02*');
    return out.join('\n') + '\n';
  }

  function silkFile() {
    const out = ['%TF.FileFunction,Legend,Top*%', '%FSLAX46Y46*%', '%MOMM*%', '%ADD10C,0.15*%', '%LPD*%', 'D10*'];
    for (const p of PARTS.filter(q => q.side === 'top')) {
      const [w, h] = bodyOf(p), x0 = p.x - w / 2, x1 = p.x + w / 2, y0 = p.y - h / 2, y1 = p.y + h / 2;
      out.push(xy(x0, y0) + 'D02*', xy(x1, y0) + 'D01*', xy(x1, y1) + 'D01*', xy(x0, y1) + 'D01*', xy(x0, y0) + 'D01*');
    }
    out.push('M02*');
    return out.join('\n') + '\n';
  }

  function outlineFile() {
    const out = ['%TF.FileFunction,Profile,NP*%', '%FSLAX46Y46*%', '%MOMM*%', '%ADD10C,0.1*%', 'D10*', 'G75*', '%LPD*%',
      xy(2, 0) + 'D02*', 'G01*', xy(38, 0) + 'D01*',
      'G03*', xy(40, 2) + 'I0J' + f6(2) + 'D01*',
      'G01*', xy(40, 28) + 'D01*',
      'G03*', xy(38, 30) + 'I' + f6(-2) + 'J0D01*',
      'G01*', xy(2, 30) + 'D01*',
      'G03*', xy(0, 28) + 'I0J' + f6(-2) + 'D01*',
      'G01*', xy(0, 2) + 'D01*',
      'G03*', xy(2, 0) + 'I' + f6(2) + 'J0D01*',
      'M02*'];
    return out.join('\n') + '\n';
  }

  function drillFile() {
    return ['M48', '; DRILL file {InteractiveSMT demo}', 'METRIC,TZ', 'T1C2.200', '%', 'G90', 'G05', 'T1',
      'X4.0Y4.0', 'X36.0Y4.0', 'X4.0Y26.0', 'X36.0Y26.0', 'M30'].join('\n') + '\n';
  }

  function posFile() {
    const rows = ['Ref,Val,Package,PosX,PosY,Rot,Side'];
    for (const p of PARTS) rows.push([p.ref, p.val, p.pkg, p.x.toFixed(4), p.y.toFixed(4), p.rot.toFixed(1), p.side].join(','));
    return rows.join('\n') + '\n';
  }

  SMT.demoFiles = function () {
    return [
      { name: 'demo-F_Cu.gbr', text: copperFile('top') },
      { name: 'demo-B_Cu.gbr', text: copperFile('bottom') },
      { name: 'demo-F_Silkscreen.gbr', text: silkFile() },
      { name: 'demo-Edge_Cuts.gbr', text: outlineFile() },
      { name: 'demo-PTH.drl', text: drillFile() },
      { name: 'demo-pos.csv', text: posFile() },
    ];
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = SMT;
})(typeof window !== 'undefined' ? window : globalThis);

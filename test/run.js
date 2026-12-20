/* Parser / alignment tests. Run: node test/run.js */
'use strict';
const assert = require('assert');

// Minimal Path2D stand-in: records commands so we can check parsing without a browser.
class Path2D {
  constructor() { this.cmds = []; }
  moveTo(x, y) { this.cmds.push(['M', x, y]); }
  lineTo(x, y) { this.cmds.push(['L', x, y]); }
  arc(cx, cy, r, a0, a1, ccw) { this.cmds.push(['A', cx, cy, r, a0, a1, !!ccw]); }
  closePath() { this.cmds.push(['Z']); }
  addPath(p, m) { this.cmds.push(['P', p.cmds.length, m]); }
}
global.Path2D = Path2D;

const SMT = require('../js/gerber.js');
require('../js/pnp.js');
require('../js/bom.js');
require('../js/zip.js');
require('../js/align.js');
require('./fixture-board.js');

let passed = 0;
const pending = [];
function test(name, fn) {
  const ok = () => { passed++; console.log('  ok  ' + name); };
  const bad = (e) => { console.error('FAIL  ' + name + '\n' + (e.stack || e)); process.exitCode = 1; };
  try {
    const r = fn();
    if (r && typeof r.then === 'function') pending.push(r.then(ok, bad)); else ok();
  } catch (e) { bad(e); }
}
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= (eps || 1e-6), (msg || '') + ' expected ' + b + ' got ' + a);

const demo = Object.fromEntries(SMT.demoFiles().map(f => [f.name, f.text]));

test('sniff identifies file kinds', () => {
  assert.strictEqual(SMT.sniff(demo['demo-F_Cu.gbr']), 'gerber');
  assert.strictEqual(SMT.sniff(demo['demo-PTH.drl']), 'drill');
  assert.strictEqual(SMT.sniff(demo['demo-pos.csv']), 'table');
});

test('copper layer: flashes and bounds', () => {
  const l = SMT.parseGerber(demo['demo-F_Cu.gbr']);
  assert.strictEqual(l.flashes.length / 2, 30);
  assert.strictEqual(l.attrs.FileFunction[0], 'Copper');
  assert.ok(l.bbox.minx > 5 && l.bbox.maxx < 35);
  assert.deepStrictEqual(SMT.classify('x.gbr', l), { kind: 'copper', side: 'top' });
});

test('bottom copper classified via X2 attribute', () => {
  const l = SMT.parseGerber(demo['demo-B_Cu.gbr']);
  assert.deepStrictEqual(SMT.classify('x.gbr', l), { kind: 'copper', side: 'bottom' });
  assert.strictEqual(l.flashes.length / 2, 4);
});

test('outline with arcs: bbox is the 40x30 board', () => {
  const l = SMT.parseGerber(demo['demo-Edge_Cuts.gbr']);
  near(l.bbox.minx, -0.05, 1e-6); near(l.bbox.miny, -0.05, 1e-6);
  near(l.bbox.maxx, 40.05, 1e-6); near(l.bbox.maxy, 30.05, 1e-6);
  const arcs = l.items.flatMap(i => i.path.cmds.filter(c => c[0] === 'A'));
  assert.strictEqual(arcs.length, 4);
  near(arcs[0][3], 2, 1e-6, 'radius'); near(arcs[0][1], 38, 1e-6, 'cx'); near(arcs[0][2], 2, 1e-6, 'cy');
  assert.strictEqual(arcs[0][6], false, 'G03 must sweep increasing angle');
  assert.deepStrictEqual(SMT.classify('x', l), { kind: 'outline', side: null });
});

test('excellon holes', () => {
  const l = SMT.parseExcellon(demo['demo-PTH.drl']);
  assert.strictEqual(l.holes.length, 4);
  near(l.holes[0].d, 2.2); near(l.holes[1].x, 36);
});

test('excellon: inch, leading-zero format, slots', () => {
  const t = ['M48', 'INCH,LZ', 'T1C0.0315', 'T2C0.05', '%', 'T1', 'X010000Y020000', 'T2', 'X010000Y010000G85X020000Y010000', 'M30'].join('\n');
  const l = SMT.parseExcellon(t);
  assert.strictEqual(l.holes.length, 1);
  near(l.holes[0].d, 0.0315 * 25.4, 1e-6);
  near(l.holes[0].x, 1.0 * 25.4, 1e-4);
  near(l.bbox.maxx, 2.0 * 25.4 + 0.025 * 25.4, 1e-3);
});

test('gerber: inches, trailing-zero omission, regions, clear polarity', () => {
  const g = ['%FSTAX25Y25*%', '%MOIN*%', '%ADD10C,0.05*%', '%ADD11R,0.1X0.2*%',
    'D11*', 'X1Y1D03*',
    'G36*', 'X0Y0D02*', 'G01*', 'X1Y0D01*', 'X1Y1D01*', 'X0Y1D01*', 'X0Y0D01*', 'G37*',
    '%LPC*%', 'D10*', 'X05Y05D03*', 'M02*'].join('\n');
  const l = SMT.parseGerber(g);
  // FSTAX25: 7 digits, trailing zeros omitted, so "1" => 1000000 => 10.00000 in
  const flash = l.flashes;
  near(flash[0], 254, 1e-6); near(flash[1], 254, 1e-6);
  assert.ok(l.items.some(i => i.pol === 'C'), 'clear item exists');
  assert.ok(l.items.some(i => i.kind === 'fill' && i.pol === 'D'));
  assert.ok(l.bbox.maxx > 254 + 0.05 * 25.4, 'bbox grows by aperture size');
});

test('gerber: aperture macro with expressions and parameters', () => {
  const g = ['%FSLAX33Y33*%', '%MOMM*%',
    '%AMBOX*', '0 comment*', '$3=$1x2*', '21,1,$3,$2,0,0,0*%',
    '%ADD10BOX,1.5X0.5*%', 'D10*', 'X5000Y5000D03*', 'M02*'].join('\n');
  const l = SMT.parseGerber(g);
  assert.strictEqual(l.flashes.length, 2);
  // box is $3 = 3.0 wide, 0.5 tall -> half-diagonal bounds
  near(l.bbox.minx, 5 - Math.hypot(1.5, 0.25), 1e-6);
});

test('gerber: single-quadrant arcs choose the right centre', () => {
  const g = ['%FSLAX24Y24*%', '%MOMM*%', '%ADD10C,0.1*%', 'D10*', 'G74*', 'G03*',
    'X10000Y10000D02*', 'X20000Y20000I10000J0D01*', 'M02*'].join('\n');
  const l = SMT.parseGerber(g);
  const a = l.items.flatMap(i => i.path.cmds.filter(c => c[0] === 'A'))[0];
  assert.ok(a, 'arc present');
  near(a[3], 1, 1e-6, 'radius');
  near(Math.hypot(a[1] - 1, a[2] - 1), 1, 1e-6, 'centre is 1mm from start');
});

test('layer name classification (KiCad / JLC / Altium names)', () => {
  const c = (n) => SMT.classify(n, null);
  assert.deepStrictEqual(c('board-F_Cu.gbr'), { kind: 'copper', side: 'top' });
  assert.deepStrictEqual(c('board-B_Cu.gbr'), { kind: 'copper', side: 'bottom' });
  assert.deepStrictEqual(c('board-F_Mask.gbr'), { kind: 'mask', side: 'top' });
  assert.deepStrictEqual(c('board-B_Silkscreen.gbr'), { kind: 'silk', side: 'bottom' });
  assert.deepStrictEqual(c('board-F_Paste.gbr'), { kind: 'paste', side: 'top' });
  assert.deepStrictEqual(c('board-Edge_Cuts.gbr'), { kind: 'outline', side: null });
  assert.deepStrictEqual(c('Gerber_TopLayer.GTL'), { kind: 'copper', side: 'top' });
  assert.deepStrictEqual(c('Gerber_BottomSilkscreenLayer.GBO'), { kind: 'silk', side: 'bottom' });
  assert.deepStrictEqual(c('Gerber_BoardOutlineLayer.GKO'), { kind: 'outline', side: null });
  assert.deepStrictEqual(c('board-PTH.drl'), { kind: 'drill', side: null });
});

test('pnp: KiCad csv', () => {
  const r = SMT.parsePnP(SMT.demoFiles().find(f => f.name === 'demo-pos.csv').text);
  assert.strictEqual(r.parts.length, 14);
  assert.strictEqual(r.parts[0].ref, 'U1');
  assert.strictEqual(r.parts.filter(p => p.side === 'bottom').length, 2);
});

test('pnp: KiCad ascii .pos', () => {
  const t = ['### Module positions - created on Mon', '### Printed by Pcbnew', '## Unit = mm, Angle = deg.', '## Side : All',
    '# Ref     Val        Package     PosX       PosY       Rot  Side',
    'C1        100nF      C_0603     12.5000    -20.2500   90.0000  top',
    'U1        NE555      SOIC-8     30.0000    -10.0000  180.0000  bottom', '## End'].join('\n');
  const r = SMT.parsePnP(t);
  assert.strictEqual(r.parts.length, 2);
  assert.deepStrictEqual([r.parts[0].ref, r.parts[0].x, r.parts[0].y, r.parts[0].rot, r.parts[0].side], ['C1', 12.5, -20.25, 90, 'top']);
  assert.strictEqual(r.parts[1].side, 'bottom');
});

test('pnp: JLCPCB CPL with mm suffixes', () => {
  const t = 'Designator,Val,Package,Mid X,Mid Y,Rotation,Layer\nR1,10k,R_0603,12.5mm,7.25mm,270,T\nR2,10k,R_0603,1mm,2mm,0,B\n';
  const r = SMT.parsePnP(t);
  assert.strictEqual(r.parts.length, 2);
  near(r.parts[0].x, 12.5); near(r.parts[0].y, 7.25); assert.strictEqual(r.parts[0].side, 'top');
  assert.strictEqual(r.parts[1].side, 'bottom');
});

test('pnp: Altium mil columns and semicolons', () => {
  const t = 'Designator;Comment;Layer;Footprint;Center-X(mil);Center-Y(mil);Rotation\nR1;"10k, 1%";TopLayer;0603;1000;2000;90\nC9;1u;BottomLayer;0603;500mil;0;0\n';
  const r = SMT.parsePnP(t);
  assert.strictEqual(r.parts.length, 2);
  near(r.parts[0].x, 25.4, 1e-6); near(r.parts[0].y, 50.8, 1e-6);
  assert.strictEqual(r.parts[0].val, '10k, 1%');
  assert.strictEqual(r.parts[1].side, 'bottom');
  near(r.parts[1].x, 12.7, 1e-6);
});

test('pnp: EasyEDA/JLC export - value from Comment, not Device (part number)', () => {
  const t = ['Designator,Device,Footprint,"Mid X","Mid Y","Ref X","Ref Y","Pad X","Pad Y",Pins,Layer,Rotation,SMD,Comment',
    'COUT1,CC0603KRX5R6BB106,C0603,23.749mm,122.555mm,23.749mm,122.555mm,23.049mm,122.555mm,2,T,0,Yes,10uF',
    'R4,0603WAF5101T5E,R0603,22.606mm,113.157mm,22.606mm,113.157mm,21.853mm,113.157mm,2,T,0,Yes,5.1kΩ',
    'RFBB1,"FRC0603J104 TS",R0603,22.86mm,117.856mm,22.86mm,117.856mm,23.613mm,117.856mm,2,B,180,Yes,100kΩ'].join('\n');
  const r = SMT.parsePnP(t);
  assert.strictEqual(r.parts.length, 3);
  assert.strictEqual(r.parts[0].val, '10uF');
  assert.strictEqual(r.parts[0].mpn, 'CC0603KRX5R6BB106');
  assert.strictEqual(r.parts[0].pkg, 'C0603');
  assert.strictEqual(r.parts[1].val, '5.1kΩ');
  near(r.parts[0].x, 23.749); near(r.parts[0].y, 122.555);
  assert.strictEqual(r.parts[2].side, 'bottom');
  assert.strictEqual(r.parts[2].mpn, 'FRC0603J104 TS');
});

test('pnp: Device used as value only when no Value/Comment column', () => {
  const r = SMT.parsePnP('Ref,Device,Package,PosX,PosY,Rot,Side\nR1,10k,0603,1,2,0,top\n');
  assert.strictEqual(r.parts[0].val, '10k');
});

const BOM = ['No.,Quantity,Comment,Designator,Footprint,Value,"Manufacturer Part",Manufacturer,"Supplier Part",Supplier',
  '1,1,47uF,C3,C1206,,GRM31CR61E476ME44L,muRata,C403725,LCSC',
  '2,2,22uF,"C4,C5",C0805,,CL21A226MAQNNNE,SAMSUNG,C45783,LCSC',
  '3,3,100nF,"CAUX1,LC1,LC3",C0402,,GRM155R71C104KA88D,MuRata,C71629,LCSC',
  '4,2,10k,R1-R2,R0603,,RC0603,YAGEO,,LCSC'].join('\n');

test('bom: EasyEDA/JLCPCB layout, grouped designators, supplier part column', () => {
  const b = SMT.parseBOM(BOM);
  assert.ok(b);
  assert.strictEqual(b.map.get('C3').spn, 'C403725');
  assert.strictEqual(b.map.get('C5').spn, 'C45783');
  assert.strictEqual(b.map.get('LC3').spn, 'C71629');
  assert.strictEqual(b.map.get('C3').val, '47uF', 'value comes from Comment when Value is empty');
  assert.strictEqual(b.map.get('C3').mpn, 'GRM31CR61E476ME44L');
  assert.strictEqual(b.map.get('C3').supplier, 'LCSC');
  assert.strictEqual(b.map.get('R2').spn, '', 'range R1-R2 expanded, empty supplier part kept empty');
  assert.ok(b.map.has('R1'));
});

test('bom: other header styles (KiCad, LCSC Part #, semicolons)', () => {
  const a = SMT.parseBOM('"Reference","Value","Footprint","Qty","LCSC Part #"\n"C1, C2","100nF","C_0603",2,C14663\n');
  assert.strictEqual(a.map.get('C2').spn, 'C14663');
  const b = SMT.parseBOM('Designator;Comment;Footprint;Mouser Part Number\nR1 R2;10k;0603;603-RC0603FR-0710KL\n');
  assert.strictEqual(b.map.get('R2').spn, '603-RC0603FR-0710KL');
});

test('bom: placement files and plain tables are not mistaken for a BOM', () => {
  assert.strictEqual(SMT.parseBOM(demo['demo-pos.csv']), null);
  assert.strictEqual(SMT.parseBOM('Designator,Device,Footprint,Mid X,Mid Y,Layer,Rotation,Comment\nR1,0603WAF,R0603,1mm,2mm,T,0,10k\n'), null);
});

test('xlsx: first sheet to csv, shared strings, inline strings, sparse cells', async () => {
  const zlib = require('zlib');
  const files = {
    'xl/sharedStrings.xml': '<sst><si><t>Designator</t></si><si><t>Supplier Part</t></si><si><r><t>R1,</t></r><r><t>R2</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2" t="inlineStr"><is><t>C1 &amp; 2</t></is></c></row></sheetData></worksheet>',
  };
  const parts = [], central = [];
  let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const nb = Buffer.from(name), db = Buffer.from(content), crc = zlib.crc32(db);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(db.length, 18); lh.writeUInt32LE(db.length, 22); lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(db.length, 20); ch.writeUInt32LE(db.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, nb, db); central.push(ch, nb);
    off += 30 + nb.length + db.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(2, 8); end.writeUInt16LE(2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  const zip = Buffer.concat([...parts, cd, end]);
  const entries = await SMT.readZip(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.length));
  const csv = SMT.xlsxToCSV(entries);
  assert.strictEqual(csv, 'Designator,,Supplier Part\n"R1,R2",,C1 & 2');
});

test('auto-align recovers a shifted + Y-flipped placement file', () => {
  const copperTop = SMT.parseGerber(demo['demo-F_Cu.gbr']);
  const copperBot = SMT.parseGerber(demo['demo-B_Cu.gbr']);
  const truth = SMT.parsePnP(demo['demo-pos.csv']).parts;
  const dx = 7.3, dy = -3.9;
  const moved = truth.map(p => ({ ...p, x: p.x + dx, y: -p.y + dy })); // placement tool exported Y-down and offset
  const index = SMT.makeAlignIndex({ top: copperTop.flashes, bottom: copperBot.flashes });
  const r = SMT.autoAlign(moved, index);
  assert.ok(r, 'result');
  assert.strictEqual(r.flipY, true);
  near(r.ox, -dx, 0.02, 'ox'); near(r.oy, dy, 0.02, 'oy');
  assert.ok(r.matched > 0.6, 'matched ' + r.matched);
  assert.ok(r.base < 0.2, 'unaligned base is poor: ' + r.base);
});

test('auto-align: already aligned file stays at zero offset', () => {
  const t = SMT.parseGerber(demo['demo-F_Cu.gbr']), b = SMT.parseGerber(demo['demo-B_Cu.gbr']);
  const parts = SMT.parsePnP(demo['demo-pos.csv']).parts;
  const r = SMT.autoAlign(parts, SMT.makeAlignIndex({ top: t.flashes, bottom: b.flashes }));
  assert.strictEqual(r.flipY, false);
  near(r.ox, 0, 0.02); near(r.oy, 0, 0.02);
});

test('auto-align: only one side has pads', () => {
  const t = SMT.parseGerber(demo['demo-F_Cu.gbr']);
  const parts = SMT.parsePnP(demo['demo-pos.csv']).parts.map(p => ({ ...p, x: p.x + 3, y: p.y + 2 }));
  const r = SMT.autoAlign(parts, SMT.makeAlignIndex({ top: t.flashes, bottom: [] }));
  near(r.ox, -3, 0.02); near(r.oy, -2, 0.02);
});

Promise.all(pending).then(() => console.log('\n' + passed + ' passed' + (process.exitCode ? ', FAILURES above' : '')));

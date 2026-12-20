/* Minimal ZIP reader (stored + deflate) using the browser's DecompressionStream. */
(function (root) {
  'use strict';
  const SMT = root.SMT = root.SMT || {};

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot unzip files (no DecompressionStream). Extract the zip first.');
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // returns [{ name, data:Uint8Array }]
  async function readZip(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Not a valid zip file');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const out = [];
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const lho = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + elen + clen;
      if (name.endsWith('/') || /(^|\/)(__MACOSX|\.DS_Store)/.test(name)) continue;
      const lnlen = dv.getUint16(lho + 26, true), lelen = dv.getUint16(lho + 28, true);
      const ds = lho + 30 + lnlen + lelen;
      const raw = u8.subarray(ds, ds + csize);
      let data;
      if (method === 0) data = raw;
      else if (method === 8) data = await inflateRaw(raw);
      else continue;
      out.push({ name: name.split('/').pop(), data });
    }
    return out;
  }

  /* First worksheet of an .xlsx (entries from readZip) as CSV text. Regex based so it also runs under node. */
  function xlsxToCSV(entries) {
    const dec = new TextDecoder();
    const get = (re) => entries.filter((e) => re.test(e.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))[0];
    const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
    const texts = (xml) => { let s = ''; const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g; let m; while ((m = re.exec(xml))) s += m[1]; return unesc(s); };
    const sheet = get(/^sheet\d+\.xml$/i);
    if (!sheet) throw new Error('No worksheet found in xlsx file');
    const ss = [];
    const sst = get(/^sharedStrings\.xml$/i);
    if (sst) { const re = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g; let m; const x = dec.decode(sst.data); while ((m = re.exec(x))) ss.push(texts(m[1])); }
    const col = (ref) => { let n = 0; for (const ch of /^[A-Z]+/i.exec(ref)[0].toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
    const rows = [];
    const xml = dec.decode(sheet.data);
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRe.exec(xml))) {
      const row = [];
      const cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm;
      while ((cm = cRe.exec(rm[1]))) {
        const attrs = cm[1], body = cm[2] || '';
        const r = /\br="([A-Z]+\d+)"/i.exec(attrs);
        const t = /\bt="(\w+)"/.exec(attrs);
        const v = /<v>([\s\S]*?)<\/v>/.exec(body);
        let val = '';
        if (t && t[1] === 's') val = v ? ss[+v[1]] || '' : '';
        else if (t && t[1] === 'inlineStr') val = texts(body);
        else if (v) val = unesc(v[1]);
        const idx = r ? col(r[1]) : row.length;
        while (row.length < idx) row.push('');
        row[idx] = val;
      }
      rows.push(row);
    }
    const q = (s) => (/[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
    return rows.map((r) => r.map((c) => q(c == null ? '' : String(c))).join(',')).join('\n');
  }

  SMT.readZip = readZip;
  SMT.xlsxToCSV = xlsxToCSV;
  if (typeof module !== 'undefined' && module.exports) module.exports = SMT;
})(typeof window !== 'undefined' ? window : globalThis);

// Minimal dependency-free PDF writer: A4 pages, Helvetica / Helvetica-Bold text, rectangles, lines and vector QR codes.
// (Written in-house because common PDF libraries misbehave when the install path contains characters like "*".)
import zlib from 'node:zlib';

const W = { // Helvetica glyph widths (1/1000 em) for ASCII 32..126
  r: [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584],
  b: [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584],
};
const clean = (s) => String(s ?? '').replace(/[^\x20-\x7e]/g, (c) => ({ '—': '-', '–': '-', '’': "'", '‘': "'", '“': '"', '”': '"', '₹': 'Rs.', '·': '-', '→': '->', '×': 'x' }[c] ?? '?'));
const esc = (s) => clean(s).replace(/([\\()])/g, '\\$1');
export function textWidth(text, size, bold = false) {
  let w = 0; for (const ch of clean(text)) { const i = ch.charCodeAt(0) - 32; w += (bold ? W.b : W.r)[i] ?? 556; } return (w * size) / 1000;
}
const hex = (h) => { const n = parseInt(h.replace('#', ''), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => (v / 255).toFixed(3)); };
const f = (n) => Number(n).toFixed(2);

export class Pdf {
  constructor() { this.pages = []; this.W = 595.28; this.H = 841.89; this.addPage(); }
  addPage() { this.page = []; this.pages.push(this.page); this.y = 48; }
  /** Coordinates are from the TOP-left in points. */
  rect(x, y, w, h, fill) { this.page.push(`${hex(fill).join(' ')} rg ${f(x)} ${f(this.H - y - h)} ${f(w)} ${f(h)} re f`); }
  line(x1, y1, x2, y2, color = '#d1d5db', width = 0.7) { this.page.push(`${hex(color).join(' ')} RG ${width} w ${f(x1)} ${f(this.H - y1)} m ${f(x2)} ${f(this.H - y2)} l S`); }
  /** align: left | right | center within [x, x+width] */
  text(str, x, y, { size = 10, bold = false, color = '#111827', width = 0, align = 'left' } = {}) {
    let tx = x; const w = textWidth(str, size, bold);
    if (width && align === 'right') tx = x + width - w; else if (width && align === 'center') tx = x + (width - w) / 2;
    this.page.push(`BT ${hex(color).join(' ')} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${f(tx)} ${f(this.H - y - size * 0.85)} Td (${esc(str)}) Tj ET`);
    return w;
  }
  /** Draws a QR code (modules from qrcode.create().modules) as vector squares. */
  qr(modules, x, y, size, color = '#111827') {
    const n = modules.size; const m = size / (n + 2); // 1-module quiet zone
    this.rect(x, y, size, size, '#ffffff');
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (modules.data[r * n + c]) this.rect(x + (c + 1) * m, y + (r + 1) * m, m + 0.05, m + 0.05, color);
  }
  build() {
    const objs = []; const add = (s) => { objs.push(s); return objs.length; };
    const cat = add(''); const pagesObj = add(''); const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids = [];
    for (const p of this.pages) {
      const data = zlib.deflateSync(Buffer.from(p.join('\n'), 'latin1'));
      const c = add({ stream: data, dict: '/Filter /FlateDecode' });
      kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${this.W} ${this.H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`));
    }
    objs[cat - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    const parts = [Buffer.from('%PDF-1.4\n')]; const offsets = []; let pos = parts[0].length;
    objs.forEach((o, i) => {
      offsets.push(pos);
      const b = typeof o === 'string' ? Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1')
        : Buffer.concat([Buffer.from(`${i + 1} 0 obj\n<< ${o.dict} /Length ${o.stream.length} >>\nstream\n`), o.stream, Buffer.from('\nendstream\nendobj\n')]);
      parts.push(b); pos += b.length;
    });
    const xref = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
    parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R >>\nstartxref\n${pos}\n%%EOF\n`));
    return Buffer.concat(parts);
  }
}

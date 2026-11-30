// Which screenshots changed versus main. The UI check captures every screen in every
// variant; the owner only needs the ones that differ from the same shot on main.
// Pure functions: PNG decode (8-bit, non-interlaced, no dependency), pixel diff with a
// small threshold, the changed area, what the card shows by default, and the caption.
import { inflateSync } from 'node:zlib';
import { pairKey, type ShotPair } from './shotpairs.js';

export interface Raster { width: number; height: number; data: Uint8Array } // RGBA

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];

// Decodes a PNG (8-bit grey, grey+alpha, RGB or RGBA, not interlaced: what Playwright writes).
export function decodePng(buf: Uint8Array): Raster {
  const b = Buffer.from(buf);
  if (b.length < 8 || SIG.some((v, i) => b[i] !== v)) throw new Error('not a PNG');
  let pos = 8, width = 0, height = 0, depth = 0, type = 0, interlace = 0;
  const idat: Buffer[] = [];
  while (pos + 8 <= b.length) {
    const len = b.readUInt32BE(pos);
    const kind = b.toString('latin1', pos + 4, pos + 8);
    const body = b.subarray(pos + 8, pos + 8 + len);
    if (kind === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); depth = body[8]!; type = body[9]!; interlace = body[12]!; }
    else if (kind === 'IDAT') idat.push(body);
    else if (kind === 'IEND') break;
    pos += 12 + len;
  }
  const ch = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (!ch || depth !== 8 || interlace !== 0 || !width || !height) throw new Error('unsupported PNG (need 8-bit, not interlaced)');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[y * stride + x - ch]! : 0;
      const up = y > 0 ? px[(y - 1) * stride + x]! : 0;
      const c = x >= ch && y > 0 ? px[(y - 1) * stride + x - ch]! : 0;
      let v = raw[src + x]!;
      if (f === 1) v += a;
      else if (f === 2) v += up;
      else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) {
        const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      } else if (f > 4) throw new Error('bad PNG filter');
      px[y * stride + x] = v & 255;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * ch;
    const [r, g, bl, al] = ch === 1 ? [px[s]!, px[s]!, px[s]!, 255] : ch === 2 ? [px[s]!, px[s]!, px[s]!, px[s + 1]!] : ch === 3 ? [px[s]!, px[s + 1]!, px[s + 2]!, 255] : [px[s]!, px[s + 1]!, px[s + 2]!, px[s + 3]!];
    data.set([r, g, bl, al], i * 4);
  }
  return { width, height, data };
}

export interface DiffResult {
  changed: boolean;
  sizeChanged: boolean;
  pixels: number;            // pixels that differ by more than the colour threshold
  ratio: number;             // pixels / total
  box: { x: number; y: number; w: number; h: number } | null; // changed area, to outline
}

export interface DiffOptions {
  colorThreshold?: number; // per-channel difference that counts as different (0-255)
  minPixels?: number;      // fewer differing pixels than this is noise (anti-aliasing)
}

// A shot is "changed" when more than a few pixels differ clearly. Different size always counts
// (the page got longer or shorter) and then the whole image is the changed area.
export function diffRasters(a: Raster, b: Raster, opts: DiffOptions = {}): DiffResult {
  const th = opts.colorThreshold ?? 16;
  const min = opts.minPixels ?? 20;
  if (a.width !== b.width || a.height !== b.height) {
    const w = Math.max(a.width, b.width), h = Math.max(a.height, b.height);
    return { changed: true, sizeChanged: true, pixels: w * h, ratio: 1, box: { x: 0, y: 0, w, h } };
  }
  let n = 0, x0 = a.width, y0 = a.height, x1 = -1, y1 = -1;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * 4;
      const d = Math.max(Math.abs(a.data[i]! - b.data[i]!), Math.abs(a.data[i + 1]! - b.data[i + 1]!), Math.abs(a.data[i + 2]! - b.data[i + 2]!), Math.abs(a.data[i + 3]! - b.data[i + 3]!));
      if (d > th) {
        n++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  const total = a.width * a.height;
  const changed = n >= min;
  return { changed, sizeChanged: false, pixels: n, ratio: total ? n / total : 0, box: changed ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } : null };
}

export interface ChangedShot { key: string; diff: DiffResult; pair: ShotPair }

// Keeps the pairs that differ. A new screen (no before) counts as changed; a removed one too.
// `load` returns the decoded image of a ref's name, or null if it can't be read (kept, to be safe).
export function changedShots(pairs: ShotPair[], load: (name: string) => Raster | null, opts?: DiffOptions): ChangedShot[] {
  const out: ChangedShot[] = [];
  for (const pair of pairs) {
    if (!pair.before || !pair.after) {
      out.push({ key: pair.key, pair, diff: { changed: true, sizeChanged: false, pixels: 0, ratio: 1, box: null } });
      continue;
    }
    const a = load(pair.before.name), b = load(pair.after.name);
    if (!a || !b) { out.push({ key: pair.key, pair, diff: { changed: true, sizeChanged: false, pixels: 0, ratio: 0, box: null } }); continue; }
    const diff = diffRasters(a, b, opts);
    if (diff.changed) out.push({ key: pair.key, pair, diff });
  }
  return out;
}

export const NO_VISUAL_CHANGE = 'No visual change';

export interface ShotView {
  summary: string;           // 'No visual change' or '3 screens changed'
  card: ChangedShot[];       // thumbnail on the card: one theme, phone
  page: ChangedShot[];       // task page: all changed variants, preferred ones first
  all: ShotPair[];           // behind "All screenshots", for debugging
}

const variant = (key: string): { viewport: string; theme: string } => {
  const parts = key.split('-');
  return { theme: parts[parts.length - 1] ?? '', viewport: parts[parts.length - 2] ?? '' };
};

// Card: the owner's theme (default light) on phone. If a screen changed only in other
// variants, its phone shot in any theme stands in so the card never hides a change.
export function shotView(all: ShotPair[], changed: ChangedShot[], theme = 'light'): ShotView {
  const rank = (c: ChangedShot) => { const v = variant(c.key); return (v.viewport === 'phone' ? 0 : 2) + (v.theme === theme ? 0 : 1); };
  const page = [...changed].sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key));
  const screen = (k: string) => k.split('-').slice(0, -2).join('-');
  const seen = new Set<string>();
  const card: ChangedShot[] = [];
  for (const c of page) {
    const s = screen(c.key);
    if (seen.has(s)) continue;
    seen.add(s);
    card.push(c);
  }
  const screens = seen.size;
  return { summary: changed.length ? `${screens} screen${screens === 1 ? '' : 's'} changed` : NO_VISUAL_CHANGE, card, page, all };
}

// One-line caption: a line of the final answer that names the screen, else written from the diff.
export function captionFor(c: ChangedShot, finalAnswer?: string): string {
  const screen = c.key.split('-').slice(0, -2).join(' ').replace(/\s+/g, ' ');
  const words = c.key.split('-').slice(0, -2).filter((w) => w.length > 2);
  for (const raw of (finalAnswer ?? '').split('\n')) {
    const line = raw.replace(/^[\s>*#-]+/, '').trim();
    if (!line || /^OpenPocket-/.test(line) || line.length > 200) continue;
    const low = line.toLowerCase();
    if (words.length && words.every((w) => low.includes(w))) return line;
  }
  if (!c.pair.before) return `New screen: ${screen}`;
  if (!c.pair.after) return `Screen removed: ${screen}`;
  if (c.diff.sizeChanged) return `${screen}: the page is a different height`;
  const pct = c.diff.ratio * 100;
  return `${screen}: ${pct < 1 ? 'a small area' : `${Math.round(pct)}% of the screen`} changed`;
}

export { pairKey };

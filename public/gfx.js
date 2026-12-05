// Pixel-exact drawing helpers for a 2:1 isometric world.
export const TW = 32, TH = 16;

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  return [c, g];
}

// Tile (x,y) -> screen offset of its north corner, relative to the tile (0,0) north corner.
export const iso = (x, y) => [(x - y) * TW / 2, (x + y) * TH / 2];

function hexToRgb(h) {
  h = h.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
// f > 0 lightens toward white, f < 0 darkens toward black.
export function shade(hex, f) {
  const [r, g, b] = hexToRgb(hex);
  const t = f < 0 ? 0 : 255, p = Math.abs(f);
  const c = (v) => Math.round(v + (t - v) * p);
  return `rgb(${c(r)},${c(g)},${c(b)})`;
}

// Scanline fill of a convex polygon: crisp, no anti-aliasing.
export function fillPoly(g, pts, color) {
  let minY = Infinity, maxY = -Infinity;
  for (const [, y] of pts) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  g.fillStyle = color;
  for (let y = Math.floor(minY); y < Math.ceil(maxY); y++) {
    const sy = y + 0.5;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
      if ((sy >= y0 && sy < y1) || (sy >= y1 && sy < y0)) {
        const x = x0 + (sy - y0) * (x1 - x0) / (y1 - y0);
        lo = Math.min(lo, x); hi = Math.max(hi, x);
      }
    }
    if (hi > lo) g.fillRect(Math.round(lo), y, Math.round(hi) - Math.round(lo), 1);
  }
}

export function line(g, x0, y0, x1, y1, color) {
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  g.fillStyle = color;
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    g.fillRect(x0, y0, 1, 1);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

export function strokePoly(g, pts, color) {
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    line(g, a[0], a[1], b[0], b[1], color);
  }
}

// Point inside a tile: (tx,ty) in tile units from the tile's north corner N, z pixels up.
// Snapped to 1/8 tile so every iso edge is a clean "2 across, 1 down" pixel staircase.
export const P = (N, tx, ty, z = 0) => {
  const a = 2 * Math.round(tx * 8), b = 2 * Math.round(ty * 8);
  return [Math.round(N[0]) + (a - b), Math.round(N[1]) + (a + b) / 2 - Math.round(z)];
};

// An isometric box on a tile. Footprint starts (ox,oy) tiles from the north corner, size w x d tiles,
// from height z0 to z1. Returns the corner points so callers can decorate faces.
// Pieces of one long object (a sofa or desk bench made of several tiles) pass which sides continue
// into a neighbour: opts.openL / openR (the -x / +x side) and opts.openB / openF (the -y / +y side).
// Those sides get no outline, highlight or end face, so the pieces join seamlessly.
export function box(g, N, ox, oy, w, d, z0, z1, color, opts = {}) {
  const n = P(N, ox, oy, z1), e = P(N, ox + w, oy, z1), s = P(N, ox + w, oy + d, z1), wv = P(N, ox, oy + d, z1);
  const eB = P(N, ox + w, oy, z0), sB = P(N, ox + w, oy + d, z0), wB = P(N, ox, oy + d, z0);
  const { openL, openR, openB, openF } = opts;
  const seg = (a, b, c) => line(g, a[0], a[1], b[0], b[1], c);
  if (!openF) fillPoly(g, [wv, s, sB, wB], opts.left || color);
  if (!openR) fillPoly(g, [s, e, eB, sB], opts.right || shade(color, -0.22));
  fillPoly(g, [n, e, s, wv], opts.top || shade(color, 0.16));
  const edge = shade(color, 0.35);
  if (!openF) seg(wv, s, edge);
  if (!openR) seg(s, e, edge);
  if (!openR && !openF) seg(s, sB, shade(color, 0.08));
  if (!opts.noOutline) {
    const out = opts.outline || shade(color, -0.6);
    if (!openB) seg(n, e, out);
    if (!openR && !openB) seg(e, eB, out);
    if (!openR) seg(eB, sB, out);
    if (!openF) seg(sB, wB, out);
    if (!openL && !openF) seg(wB, wv, out);
    if (!openL) seg(wv, n, out);
  }
  return { n, e, s, w: wv, eB, sB, wB };
}

// Sprite for one tile's furniture. The tile's north corner sits at (ax, ay) inside the sprite.
export function tileSprite(height, draw) {
  const w = TW + 4, h = height + TH + 6;
  const [c, g] = makeCanvas(w, h);
  const N = [TW / 2 + 2, height + 2];
  draw(g, N);
  return { canvas: c, ax: N[0], ay: N[1] };
}

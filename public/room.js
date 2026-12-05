// The office: layout, furniture sprites, static background, stations and pathfinding.
//
// Alignment rule: every position and size is a multiple of 1/8 tile (P() snaps to that grid),
// and every detail is drawn *on the plane it belongs to* (wall, cabinet front, table top), never as
// a flat screen rectangle. That keeps all edges on clean 2:1 pixel staircases.
import { TW, TH, makeCanvas, fillPoly, line, strokePoly, shade, box, tileSprite, P } from './gfx.js';

export const W = 16, H = 12, WALL_H = 72;
export const ORIGIN = [H * TW / 2 + 14, WALL_H + 16];
export const BUF_W = (W + H) * TW / 2 + 28;
export const BUF_H = (W + H) * TH / 2 + WALL_H + 34;
export const DOOR = { x: 0, y: 6 };

// Screen position (buffer pixels) of a tile point / tile center.
export const tileN = (x, y) => P(ORIGIN, x, y);
export const tileC = (x, y) => [ORIGIN[0] + (x - y) * TW / 2, ORIGIN[1] + (x + y) * TH / 2 + TH / 2];

// dir: 0 = +x, 1 = +y, 2 = -x, 3 = -y
export const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

function mulberry(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const px = (g, p, w, h, c) => { g.fillStyle = c; g.fillRect(p[0], p[1], w, h); };
const seg = (g, a, b, c) => line(g, a[0], a[1], b[0], b[1], c);

// Decals on box faces. faceX: the face at constant x (it faces +x, drawn on the right).
// faceY: the face at constant y (faces +y, drawn on the left). top: a flat rectangle at height z.
const faceX = (g, N, x, y0, y1, z0, z1, c) => fillPoly(g, [P(N, x, y0, z0), P(N, x, y1, z0), P(N, x, y1, z1), P(N, x, y0, z1)], c);
const faceY = (g, N, y, x0, x1, z0, z1, c) => fillPoly(g, [P(N, x0, y, z0), P(N, x1, y, z0), P(N, x1, y, z1), P(N, x0, y, z1)], c);
const topQ = (g, N, x0, y0, x1, y1, z, c) => fillPoly(g, [P(N, x0, y0, z), P(N, x1, y0, z), P(N, x1, y1, z), P(N, x0, y1, z)], c);
// A thin pole standing at the tile point (x,y): vertical lines are always crisp.
const pole = (g, N, x, y, z0, z1, c, w = 2) => { const b = P(N, x, y, z0); px(g, [b[0] - (w >> 1), b[1] - (z1 - z0)], w, z1 - z0, c); };
// Iso cross on the floor (office-chair / table feet).
const feet = (g, N, x, y, r, c) => {
  seg(g, P(N, x - r, y), P(N, x + r, y), c); seg(g, P(N, x, y - r), P(N, x, y + r), c);
  const a = P(N, x - r, y), b = P(N, x + r, y); seg(g, [a[0], a[1] - 1], [b[0], b[1] - 1], c);
  const d = P(N, x, y - r), e = P(N, x, y + r); seg(g, [d[0], d[1] - 1], [e[0], e[1] - 1], c);
};

// ------------------------------------------------------------ furniture sprites
const WOOD = '#b98552', WOOD_DARK = '#7a5232';

function deskSprite(o) {
  // o.axis 'x': the bench runs along x, chair on the -y side. 'y': runs along y, chair on the -x side.
  // o.start / o.end: first / last segment of a bench (gets a side panel).
  const r = mulberry(o.seed * 9973 + 17);
  r(); r();
  const item = Math.floor(r() * 5);
  return tileSprite(36, (g, N) => {
    const TOP = '#d9a86c';
    // Work in "bench" coordinates (u along the bench, v across it) and map to tile x/y.
    const X = o.axis === 'x';
    const bx = (u0, v0, du, dv, z0, z1, c, opt) => X ? box(g, N, u0, v0, du, dv, z0, z1, c, opt) : box(g, N, v0, u0, dv, du, z0, z1, c, opt);
    // sides that continue into the next desk of the bench
    const open = X ? { openL: !o.start, openR: !o.end } : { openB: !o.start, openF: !o.end };
    const u0 = o.start ? 0.125 : 0, u1 = o.end ? 0.875 : 1;
    if (o.start) bx(0.125, 0.125, 0.125, 0.75, 0, 13, WOOD_DARK);
    bx(u0, 0.625, u1 - u0, 0.125, 4, 13, WOOD, { noOutline: true, ...open }); // modesty panel
    if (o.end) bx(0.75, 0.125, 0.125, 0.75, 0, 13, WOOD_DARK);
    bx(u0, 0.125, u1 - u0, 0.75, 13, 16, TOP, open);
    // monitor: screen faces the chair, its back faces us
    bx(0.375, 0.25, 0.25, 0.125, 16, 18, '#3b4250');
    bx(0.25, 0.125, 0.5, 0.125, 18, 33, '#2f3541');
    const led = X ? P(N, 0.625, 0.25, 21) : P(N, 0.25, 0.625, 21);
    px(g, led, 1, 1, '#4cd964');
    // keyboard
    if (X) topQ(g, N, 0.25, 0.375, 0.75, 0.5, 16, '#e8ebef'); else topQ(g, N, 0.375, 0.25, 0.5, 0.75, 16, '#e8ebef');
    // desk clutter, in the front corner
    const iu = 0.75, iv = 0.625;
    const ix = X ? iu : iv, iy = X ? iv : iu;
    if (item === 0) box(g, N, ix, iy, 0.125, 0.125, 16, 21, '#ffffff', { top: '#6b3e1e' }); // coffee
    else if (item === 1) { // tiny plant
      box(g, N, ix, iy, 0.125, 0.125, 16, 20, '#d4703a', { top: '#5a3b1c' });
      const c = P(N, ix + 0.0625 * 0, iy, 20);
      px(g, [c[0] - 2, c[1] - 3], 5, 3, '#2e7d3e'); px(g, [c[0] - 1, c[1] - 5], 3, 2, '#5cc46b');
    } else if (item === 2) topQ(g, N, ix - 0.125, iy - 0.125, ix + 0.125, iy + 0.125, 16, '#fbf8ef'); // papers
    else if (item === 3) { // pencil cup
      box(g, N, ix, iy, 0.125, 0.125, 16, 21, '#34495e');
      const c = P(N, ix, iy, 21);
      px(g, [c[0] - 1, c[1] - 2], 1, 3, '#e74c3c'); px(g, [c[0], c[1] - 3], 1, 4, '#f1c40f'); px(g, [c[0] + 1, c[1] - 2], 1, 3, '#3498db');
    }
  });
}

function chairSprite(axis, color) {
  return tileSprite(26, (g, N) => {
    feet(g, N, 0.5, 0.5, 0.375, '#2b2f38');
    pole(g, N, 0.5, 0.5, 1, 8, '#555a66');
    box(g, N, 0.25, 0.25, 0.5, 0.5, 8, 11, color);
    if (axis === 'x') box(g, N, 0.25, 0.125, 0.5, 0.125, 11, 25, color); // backrest on -y
    else box(g, N, 0.125, 0.25, 0.125, 0.5, 11, 25, color);              // backrest on -x
  });
}

const BOOKS = ['#e74c3c', '#3498db', '#f1c40f', '#2ecc71', '#9b59b6', '#ecf0f1', '#e67e22', '#1abc9c', '#34495e'];

const SPRITES = {
  shelf: (seed) => tileSprite(46, (g, N) => {
    const col = '#8a5a32';
    box(g, N, 0, 0, 0.625, 1, 0, 44, col);
    const r = mulberry(seed);
    for (const z of [3, 15, 27]) {
      faceX(g, N, 0.625, 0.125, 0.875, z, z + 11, '#4a2f18'); // shelf cavity
      for (let y = 0.875; y > 0.125; y -= 0.125) {               // books, front to back
        if (r() < 0.15) continue;
        const q = P(N, 0.625, y, z);
        const hb = 7 + Math.floor(r() * 4);
        const c = BOOKS[Math.floor(r() * BOOKS.length)];
        px(g, [q[0], q[1] - hb], 2, hb, c);
        px(g, [q[0], q[1] - hb], 1, hb, shade(c, 0.25));
      }
      seg(g, P(N, 0.625, 0.125, z - 1), P(N, 0.625, 0.875, z - 1), '#5e3b1f');
    }
    // something on top
    if (seed % 2) { box(g, N, 0.25, 0.375, 0.125, 0.125, 44, 46, '#8a6d1c'); box(g, N, 0.25, 0.375, 0.125, 0.125, 46, 51, '#f1c40f', { top: '#f7dc6f' }); }
    else { box(g, N, 0.125, 0.375, 0.25, 0.25, 44, 48, '#c0703a', { top: '#5a3b1c' }); const c = P(N, 0.25, 0.5, 48); px(g, [c[0] - 3, c[1] - 4], 7, 4, '#2e7d3e'); px(g, [c[0] - 1, c[1] - 6], 3, 2, '#5cc46b'); }
  }),
  cabinet: () => tileSprite(32, (g, N) => {
    const col = '#8d9aae';
    box(g, N, 0, 0.125, 0.625, 0.75, 0, 30, col);
    for (const z of [10, 20]) seg(g, P(N, 0.625, 0.125, z), P(N, 0.625, 0.875, z), shade(col, -0.35));
    for (const z of [0, 10, 20]) {
      faceX(g, N, 0.625, 0.25, 0.5, z + 5, z + 8, '#fdf6d8');               // label card
      seg(g, P(N, 0.625, 0.5, z + 3), P(N, 0.625, 0.75, z + 3), '#eef3f8'); // handle
      seg(g, P(N, 0.625, 0.5, z + 2), P(N, 0.625, 0.75, z + 2), shade(col, -0.4));
    }
  }),
  rack: (frame) => tileSprite(48, (g, N) => {
    box(g, N, 0.125, 0.125, 0.75, 0.75, 0, 46, '#2f3440');
    const r = mulberry(7 + frame * 13);
    faceY(g, N, 0.875, 0.25, 0.75, 3, 43, '#1b1f27');
    for (let z = 6; z < 42; z += 5) {
      seg(g, P(N, 0.25, 0.875, z), P(N, 0.75, 0.875, z), '#303744');
      for (let x = 0.25; x < 0.75; x += 0.125) {
        const q = P(N, x, 0.875, z + 2);
        g.fillStyle = r() < 0.55 ? (r() < 0.5 ? '#3df57a' : '#2fb6ff') : (r() < 0.2 ? '#ff5a4a' : '#11151b');
        g.fillRect(q[0] + 1, q[1], 1, 1);
      }
    }
    seg(g, P(N, 0.875, 0.25, 44), P(N, 0.875, 0.75, 44), '#4a5263'); // top vent
  }),
  counter: (kind, open = {}) => tileSprite(40, (g, N) => {
    const col = '#5f7f96';
    box(g, N, 0, 0.125, 1, 0.75, 0, 16, col, open);
    const a = P(N, 0.5, 0.875, 2), b = P(N, 0.5, 0.875, 14); seg(g, a, b, shade(col, -0.35));
    if (open.openL) { const c = P(N, 0, 0.875, 2), d = P(N, 0, 0.875, 14); seg(g, c, d, shade(col, -0.35)); }
    for (const x of [0.375, 0.625]) { const h = P(N, x, 0.875, 12); px(g, h, 1, 3, '#dfe7ee'); }
    box(g, N, 0, 0, 1, 1, 16, 19, '#e9e3d6', open);
    if (kind === 'coffee') {
      box(g, N, 0.25, 0.25, 0.5, 0.375, 19, 34, '#2d2d2d');
      box(g, N, 0.375, 0.625, 0.25, 0.125, 19, 21, '#3c3c3c');
      box(g, N, 0.5, 0.625, 0.125, 0.125, 21, 25, '#ffffff', { top: '#6b3e1e' });
      const l = P(N, 0.375, 0.625, 30); px(g, l, 1, 1, '#ff4d4d');
    } else if (kind === 'sink') {
      topQ(g, N, 0.25, 0.25, 0.75, 0.75, 19, '#a9b8c4');
      topQ(g, N, 0.375, 0.375, 0.625, 0.625, 19, '#8a9aa8');
      box(g, N, 0.375, 0.125, 0.125, 0.125, 19, 28, '#c8d2da');
      box(g, N, 0.375, 0.125, 0.125, 0.25, 26, 28, '#c8d2da');
    } else {
      box(g, N, 0.125, 0.125, 0.625, 0.5, 19, 29, '#e4e4e4'); // microwave
      faceY(g, N, 0.625, 0.25, 0.625, 21, 27, '#2c3e50');
      const k = P(N, 0.688, 0.625, 25); px(g, k, 1, 1, '#4cd964');
      box(g, N, 0.75, 0.625, 0.125, 0.125, 19, 23, '#f1c40f');
    }
  }),
  fridge: () => tileSprite(54, (g, N) => {
    box(g, N, 0.125, 0.125, 0.75, 0.75, 0, 52, '#eef1f4');
    seg(g, P(N, 0.125, 0.875, 34), P(N, 0.875, 0.875, 34), '#b6c0c9');
    const h1 = P(N, 0.75, 0.875, 38), h2 = P(N, 0.75, 0.875, 24);
    px(g, [h1[0], h1[1]], 1, 7, '#9aa6b2'); px(g, [h2[0], h2[1]], 1, 8, '#9aa6b2');
    faceY(g, N, 0.875, 0.25, 0.375, 26, 29, '#e74c3c');   // magnets
    faceY(g, N, 0.875, 0.5, 0.625, 22, 25, '#3498db');
    faceY(g, N, 0.875, 0.375, 0.5, 42, 45, '#f1c40f');
  }),
  table: () => tileSprite(26, (g, N) => {
    feet(g, N, 0.5, 0.5, 0.25, '#2b2f38');
    pole(g, N, 0.5, 0.5, 1, 20, '#3b3f4a');
    box(g, N, 0.125, 0.125, 0.75, 0.75, 20, 23, '#f2f2f2');
    box(g, N, 0.5, 0.375, 0.125, 0.125, 23, 27, '#ffffff', { top: '#6b3e1e' });
  }),
  sofa: (part) => tileSprite(26, (g, N) => {
    const col = '#c94f4f';
    const left = part === 'left' || part === 'single', right = part === 'right' || part === 'single';
    const open = { openL: !left, openR: !right };                          // join seamlessly with neighbours
    box(g, N, 0, 0, 1, 0.25, 0, 22, col, open);                            // backrest
    box(g, N, 0, 0.25, 1, 0.625, 0, 7, shade(col, -0.12), open);           // base
    if (left) box(g, N, 0, 0.25, 0.125, 0.625, 0, 14, col);                // far arm
    const c0 = left ? 0.125 : 0, c1 = right ? 0.875 : 1;
    box(g, N, c0, 0.25, c1 - c0, 0.625, 7, 10, col, { top: shade(col, 0.22), ...open }); // seat cushion
    if (!left) seg(g, P(N, 0, 0.25, 10), P(N, 0, 0.875, 10), shade(col, -0.25));       // cushion seam
    if (!left) seg(g, P(N, 0, 0.25, 12), P(N, 0, 0.25, 21), shade(col, -0.18));         // back-cushion seam
    if (right) box(g, N, 0.875, 0.25, 0.125, 0.625, 0, 14, col);           // near arm
  }),
  beanbag: (color) => tileSprite(20, (g, N) => {
    const c = P(N, 0.5, 0.5, 0);
    // a soft rounded blob: half-widths from top to bottom, resting on the tile centre
    const rows = [4, 8, 10, 11, 12, 13, 13, 13, 13, 12, 11, 9, 6];
    const top = c[1] + 3 - rows.length;
    const OUT = shade(color, -0.55);
    rows.forEach((w, i) => {
      const y = top + i;
      const col = i < 3 ? shade(color, 0.22) : i > rows.length - 4 ? shade(color, -0.25) : color;
      px(g, [c[0] - w, y], w * 2, 1, col);
      px(g, [c[0] - w - 1, y], 1, 1, OUT); px(g, [c[0] + w, y], 1, 1, OUT);
      const prev = rows[i - 1] ?? 0, next = rows[i + 1] ?? 0;
      if (w > prev) { px(g, [c[0] - w, y - 1], w - prev, 1, OUT); px(g, [c[0] + prev, y - 1], w - prev, 1, OUT); }
      if (w > next) { px(g, [c[0] - w, y + 1], w - next, 1, OUT); px(g, [c[0] + next, y + 1], w - next, 1, OUT); }
    });
    px(g, [c[0] - 4, top], 8, 1, OUT);
    px(g, [c[0] - 6, top + rows.length], 12, 1, OUT);
    px(g, [c[0] - 5, top + 4], 10, 2, shade(color, -0.12)); // the seat dent
    px(g, [c[0] - 6, top + 2], 3, 1, shade(color, 0.45));  // highlight
  }),
  coffeetable: () => tileSprite(14, (g, N) => {
    box(g, N, 0.125, 0.125, 0.75, 0.75, 0, 8, '#e3c79c');
    topQ(g, N, 0.25, 0.25, 0.625, 0.5, 8, '#4a6fa5');
    box(g, N, 0.625, 0.5, 0.125, 0.125, 8, 12, '#ffffff', { top: '#6b3e1e' });
  }),
  phone: () => tileSprite(22, (g, N) => {
    box(g, N, 0.25, 0.25, 0.5, 0.5, 0, 13, WOOD);
    box(g, N, 0.375, 0.375, 0.25, 0.25, 13, 16, '#e74c3c');
    box(g, N, 0.375, 0.375, 0.25, 0.125, 16, 18, '#a93226');
  }),
  lamp: () => tileSprite(50, (g, N) => {
    feet(g, N, 0.5, 0.5, 0.25, '#2b2f38');
    pole(g, N, 0.5, 0.5, 1, 38, '#3b3f4a');
    box(g, N, 0.25, 0.25, 0.5, 0.5, 38, 48, '#f7e3a1', { left: '#f3d27a', right: '#e3bb5c', top: '#fff4cf' });
  }),
  plant: (big) => tileSprite(big ? 54 : 34, (g, N) => {
    const pz = big ? 12 : 9;
    box(g, N, 0.25, 0.25, 0.5, 0.5, 0, pz, '#c0703a', { top: '#5a3b1c' });
    const c = P(N, 0.5, 0.5, pz); // centre of the soil
    // leaves: [dx, dy, w, h] from the soil centre. The bottom clump fills the pot opening and a few
    // leaves droop over the rim, so the plant grows out of the soil instead of perching on it.
    const leaves = big
      ? [[-8, -3, 16, 5], [-10, 0, 4, 4], [6, 0, 4, 4], [-9, -10, 18, 8], [-13, -13, 6, 6], [7, -14, 6, 6],
         [-6, -20, 12, 8], [-9, -26, 5, 8], [4, -27, 5, 9], [-2, -34, 4, 12], [-5, -31, 3, 6], [2, -38, 3, 6]]
      : [[-6, -3, 12, 5], [-8, 0, 3, 3], [5, 0, 3, 3], [-6, -9, 12, 6], [-9, -12, 4, 5], [5, -13, 4, 6],
         [-2, -19, 4, 9], [-5, -16, 3, 5], [2, -21, 3, 6]];
    for (const [dx, dy, w, h] of leaves) px(g, [c[0] + dx - 1, c[1] + dy - 1], w + 2, h + 2, '#1f5e2e');
    for (const [dx, dy, w, h] of leaves) px(g, [c[0] + dx, c[1] + dy], w, h, '#3c9a4c');
    for (const [dx, dy, w] of leaves) px(g, [c[0] + dx, c[1] + dy], Math.max(1, w - 2), 1, '#6fd07f');
  }),
};

// ------------------------------------------------------------ layout
export const furniture = [];   // {kind, x, y, frames:[sprite]}
const shadows = [];            // footprints for soft contact shadows
const blocked = new Set();
const seats = new Set();
const key = (x, y) => `${x},${y}`;

function place(kind, x, y, sprite, opts = {}) {
  const frames = Array.isArray(sprite) ? sprite : [sprite];
  furniture.push({ kind, x, y, frames });
  blocked.add(key(x, y));
  if (opts.seat) seats.add(key(x, y));
  if (opts.shadow !== false) shadows.push({ x, y, s: opts.shadow || [0.125, 0.125, 0.75, 0.75] });
}

export const desks = [];        // {chair:{x,y}, desk:{x,y}, face, owner}
export const stations = {
  files: [], terminal: [], whiteboard: [], library: [], phone: [], sofa: [], chat: [], coffee: [],
};
const spot = (x, y, face, pose = 'work') => ({ x, y, face, pose, occupant: null });

let seed = 1;
const CHAIR_COLORS = ['#3d6fb6', '#d35454', '#3aa676'];
function benchX(x0, y, n, color) { // desks along x, chairs on the -y side (people face +y, toward us)
  for (let i = 0; i < n; i++) {
    const x = x0 + i;
    place('chair', x, y - 1, chairSprite('x', color), { seat: true, shadow: [0.25, 0.25, 0.5, 0.5] });
    place('desk', x, y, deskSprite({ axis: 'x', start: i === 0, end: i === n - 1, seed: seed++ }), { shadow: [i === 0 ? 0.125 : 0, 0.125, i === 0 || i === n - 1 ? 0.875 : 1, 0.75] });
    desks.push({ chair: { x, y: y - 1 }, desk: { x, y }, face: 1, owner: null });
  }
}
function benchY(x, y0, n, color) { // desks along y, chairs on the -x side (people face +x)
  for (let i = 0; i < n; i++) {
    const y = y0 + i;
    place('chair', x - 1, y, chairSprite('y', color), { seat: true, shadow: [0.25, 0.25, 0.5, 0.5] });
    place('desk', x, y, deskSprite({ axis: 'y', start: i === 0, end: i === n - 1, seed: seed++ }), { shadow: [0.125, i === 0 ? 0.125 : 0, 0.75, i === 0 || i === n - 1 ? 0.875 : 1] });
    desks.push({ chair: { x: x - 1, y }, desk: { x, y }, face: 0, owner: null });
  }
}
benchX(2, 5, 3, CHAIR_COLORS[0]);
benchX(6, 5, 3, CHAIR_COLORS[1]);
benchY(13, 5, 3, CHAIR_COLORS[2]);

const POT = [0.25, 0.25, 0.5, 0.5];
// left wall: library + records
place('plant', 0, 0, SPRITES.plant(true), { shadow: POT });
place('shelf', 0, 1, SPRITES.shelf(3), { shadow: [0, 0, 0.625, 1] }); place('shelf', 0, 2, SPRITES.shelf(8), { shadow: [0, 0, 0.625, 1] });
stations.library.push(spot(1, 1, 2), spot(1, 2, 2));
place('cabinet', 0, 3, SPRITES.cabinet(), { shadow: [0, 0.125, 0.625, 0.75] }); place('cabinet', 0, 4, SPRITES.cabinet(), { shadow: [0, 0.125, 0.625, 0.75] });
stations.files.push(spot(1, 3, 2), spot(1, 4, 2));
place('plant', 0, 8, SPRITES.plant(false), { shadow: POT });

// back wall: whiteboard, kitchen, servers
place('plant', 3, 0, SPRITES.plant(false), { shadow: POT });
stations.whiteboard.push(spot(5, 1, 3), spot(6, 1, 3), spot(7, 1, 3));
place('counter', 9, 0, SPRITES.counter('sink', { openR: true }), { shadow: [0, 0, 1, 1] });
place('counter', 10, 0, SPRITES.counter('coffee', { openL: true, openR: true }), { shadow: [0, 0, 1, 1] });
place('counter', 11, 0, SPRITES.counter('micro', { openL: true }), { shadow: [0, 0, 1, 1] });
place('fridge', 12, 0, SPRITES.fridge());
stations.coffee.push(spot(10, 1, 3, 'stand'), spot(9, 1, 3, 'stand'));
place('table', 10, 3, SPRITES.table(), { shadow: [0.25, 0.25, 0.5, 0.5] });
stations.chat.push(spot(9, 3, 0, 'stand'), spot(11, 3, 2, 'stand'));
for (const x of [13, 14, 15]) place('rack', x, 0, [SPRITES.rack(0), SPRITES.rack(1)]);
stations.terminal.push(spot(13, 1, 3), spot(14, 1, 3), spot(15, 1, 3));

// lounge
place('lamp', 1, 9, SPRITES.lamp(), { shadow: [0.25, 0.25, 0.5, 0.5] });
place('sofa', 2, 9, SPRITES.sofa('left'), { seat: true, shadow: [0, 0, 1, 0.875] });
place('sofa', 3, 9, SPRITES.sofa('mid'), { seat: true, shadow: [0, 0, 1, 0.875] });
place('sofa', 4, 9, SPRITES.sofa('right'), { seat: true, shadow: [0, 0, 1, 0.875] });
place('sofa', 6, 9, SPRITES.sofa('single'), { seat: true, shadow: [0, 0, 1, 0.875] });
place('coffeetable', 3, 10, SPRITES.coffeetable());
stations.sofa.push(spot(2, 9, 1, 'sit'), spot(3, 9, 1, 'sit'), spot(4, 9, 1, 'sit'), spot(6, 9, 1, 'sit'));
place('beanbag', 11, 10, SPRITES.beanbag('#f39c12'), { seat: true, shadow: [0.125, 0.125, 0.75, 0.75] });
place('beanbag', 13, 10, SPRITES.beanbag('#8e44ad'), { seat: true, shadow: [0.125, 0.125, 0.75, 0.75] });
stations.sofa.push(spot(11, 10, 1, 'sit'), spot(13, 10, 1, 'sit'));
place('phone', 8, 10, SPRITES.phone(), { shadow: [0.25, 0.25, 0.5, 0.5] });
stations.phone.push(spot(8, 9, 1));
place('plant', 15, 11, SPRITES.plant(false), { shadow: POT });
place('plant', 9, 6, SPRITES.plant(false), { shadow: POT });
place('plant', 15, 4, SPRITES.plant(true), { shadow: POT });

export function isWalkable(x, y) {
  return x >= 0 && y >= 0 && x < W && y < H && !blocked.has(key(x, y));
}
export const isSeat = (x, y) => seats.has(key(x, y));

// BFS; the goal (and start) may be a seat.
export function findPath(sx, sy, gx, gy) {
  if (sx === gx && sy === gy) return [];
  const ok = (x, y) => (x === gx && y === gy) || isWalkable(x, y);
  const prev = new Map([[key(sx, sy), null]]);
  const q = [[sx, sy]];
  while (q.length) {
    const [x, y] = q.shift();
    if (x === gx && y === gy) break;
    for (const [dx, dy] of DIRS) {
      const nx = x + dx, ny = y + dy, k = key(nx, ny);
      if (prev.has(k) || !ok(nx, ny)) continue;
      prev.set(k, [x, y]);
      q.push([nx, ny]);
    }
  }
  if (!prev.has(key(gx, gy))) return null;
  const path = [];
  let cur = [gx, gy];
  while (cur && !(cur[0] === sx && cur[1] === sy)) { path.unshift({ x: cur[0], y: cur[1] }); cur = prev.get(key(cur[0], cur[1])); }
  return path;
}

export function randomFloorTile(r = Math.random) {
  for (let i = 0; i < 100; i++) {
    const x = 1 + Math.floor(r() * (W - 2)), y = 2 + Math.floor(r() * (H - 3));
    if (isWalkable(x, y)) return { x, y };
  }
  return { x: 5, y: 7 };
}

export function freeNeighbor(x, y, taken = () => false) {
  for (const [dx, dy] of [...DIRS, [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [0, 2], [-2, 0], [0, -2]]) {
    const nx = x + dx, ny = y + dy;
    if (isWalkable(nx, ny) && !taken(nx, ny)) return { x: nx, y: ny };
  }
  return null;
}

// ------------------------------------------------------------ background
const LW = (y, z) => P(ORIGIN, 0, y, z);   // point on the left wall (x = 0)
const RW = (x, z) => P(ORIGIN, x, 0, z);   // point on the back wall (y = 0)
const F = (x, y) => P(ORIGIN, x, y);       // floor point
const quad = (x0, y0, x1, y1) => [F(x0, y0), F(x1, y0), F(x1, y1), F(x0, y1)];
// Wall-aligned rectangles: they follow the wall's slope like a poster pinned to it.
const wallB = (g, x0, x1, z0, z1, c) => fillPoly(g, [RW(x0, z0), RW(x1, z0), RW(x1, z1), RW(x0, z1)], c);
const wallL = (g, y0, y1, z0, z1, c) => fillPoly(g, [LW(y0, z0), LW(y1, z0), LW(y1, z1), LW(y0, z1)], c);
const wallBline = (g, x0, x1, z, c) => seg(g, RW(x0, z), RW(x1, z), c);
const wallLline = (g, y0, y1, z, c) => seg(g, LW(y0, z), LW(y1, z), c);

const zoneOf = (x, y) => (x >= 13 && y <= 2 ? 'server' : x >= 9 && x <= 12 && y <= 2 ? 'kitchen' : 'wood');

function drawFloor(g) {
  const r = mulberry(42);
  const WOODS = ['#c99a64', '#c4945e', '#cfa16b', '#bf8f59'];
  // wood planks: strips 1/4 tile wide running along x, staggered joints
  for (let j = 0; j < H * 4; j++) {
    const y0 = j / 4, y1 = (j + 1) / 4;
    let x = 0;
    const offset = ((j * 3) % 4) * 0.5;
    while (x < W) {
      const len = x === 0 ? 1 + offset : 2;
      const x1 = Math.min(W, x + len);
      fillPoly(g, quad(x, y0, x1, y1), WOODS[Math.floor(r() * WOODS.length)]);
      if (x1 < W) seg(g, F(x1, y0), F(x1, y1), '#9c7246');
      x = x1;
    }
    seg(g, F(0, y1), F(W, y1), 'rgba(120,80,45,0.45)');
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const z = zoneOf(x, y);
    if (z === 'server') {
      fillPoly(g, quad(x, y, x + 1, y + 1), '#58606e');
      fillPoly(g, quad(x + 0.125, y + 0.125, x + 0.875, y + 0.875), '#4b5261');
      seg(g, F(x + 0.125, y + 0.125), F(x + 0.875, y + 0.125), '#6b7484');
      seg(g, F(x + 0.125, y + 0.125), F(x + 0.125, y + 0.875), '#6b7484');
      for (const [u, v] of [[0.375, 0.375], [0.625, 0.375], [0.375, 0.625], [0.625, 0.625]]) px(g, F(x + u, y + v), 1, 1, '#363c47');
    } else if (z === 'kitchen') {
      for (const [u, v] of [[0, 0], [0.5, 0], [0, 0.5], [0.5, 0.5]]) {
        fillPoly(g, quad(x + u, y + v, x + u + 0.5, y + v + 0.5), (u + v) % 1 === 0 ? '#ece6d8' : '#5f8fa3');
      }
    }
  }
  // lounge rug
  fillPoly(g, quad(1.25, 8.25, 7.75, 11.75), '#2f4f7f');
  fillPoly(g, quad(1.5, 8.5, 7.5, 11.5), '#3f68a6');
  strokePoly(g, quad(1.75, 8.75, 7.25, 11.25), '#f0d48a');
  for (let x = 2.25; x < 7.2; x += 0.5) fillPoly(g, quad(x, 11.375, x + 0.25, 11.5), '#f0d48a');
  // beanbag rug
  fillPoly(g, quad(10.5, 9.5, 14.5, 11.5), '#7a3f63');
  strokePoly(g, quad(10.75, 9.75, 14.25, 11.25), '#e8a6c8');
  // door mat
  fillPoly(g, quad(0, 6, 1, 7), '#5d3f27');
  strokePoly(g, quad(0.125, 6.125, 0.875, 6.875), '#8a6240');
}

function drawLight(g) {
  // ambient occlusion where floor meets the walls
  for (let i = 0; i < 4; i++) {
    const t0 = i * 0.125, t1 = t0 + 0.125;
    g.globalAlpha = 0.18 - i * 0.04;
    fillPoly(g, quad(t0, 0, t1, H), '#2a1a0c');
    fillPoly(g, quad(t1, t0, W, t1), '#2a1a0c');
  }
  // sunlight through the back windows
  g.globalAlpha = 0.09;
  for (const [x0, x1] of [[0.75, 3.25], [9.125, 11.875]]) {
    fillPoly(g, [F(x0 + 0.25, 0.25), F(x1 - 0.25, 0.25), F(x1 + 1.25, 3.5), F(x0 + 1.75, 3.5)], '#fff6c8');
  }
  // contact shadows: the footprint, nudged 1/8 tile toward the front (light comes from the back windows)
  g.globalAlpha = 0.22;
  for (const s of shadows) {
    const [ox, oy, w, d] = s.s;
    fillPoly(g, quad(s.x + ox, s.y + oy, s.x + ox + w + 0.125, s.y + oy + d + 0.125), '#1d1208');
  }
  // warm pool under the floor lamp
  g.globalAlpha = 0.08;
  fillPoly(g, quad(0.5, 8.25, 2.5, 10.5), '#ffe9a8');
  g.globalAlpha = 1;
}

function drawWalls(g) {
  const T = ORIGIN, L = LW(H, 0), R = RW(W, 0);
  const LEFT = '#eadfca', BACK = '#ddcfb3';
  const WAIN_L = '#9cbfae', WAIN_B = '#8bae9d';
  fillPoly(g, [T, L, LW(H, WALL_H), LW(0, WALL_H)], LEFT);
  fillPoly(g, [T, R, RW(W, WALL_H), RW(0, WALL_H)], BACK);
  // wallpaper stripes
  for (let y = 0.25; y < H; y += 0.5) seg(g, LW(y, 27), LW(y, WALL_H - 4), 'rgba(150,120,80,0.10)');
  for (let x = 0.25; x < W; x += 0.5) seg(g, RW(x, 27), RW(x, WALL_H - 4), 'rgba(150,120,80,0.10)');
  // wainscoting panels + chair rail
  fillPoly(g, [T, L, LW(H, 24), LW(0, 24)], WAIN_L);
  fillPoly(g, [T, R, RW(W, 24), RW(0, 24)], WAIN_B);
  for (let y = 0.5; y < H; y += 1) seg(g, LW(y, 6), LW(y, 21), shade(WAIN_L, -0.15));
  for (let x = 0.5; x < W; x += 1) seg(g, RW(x, 6), RW(x, 21), shade(WAIN_B, -0.15));
  wallL(g, 0, H, 24, 27, '#f6f0e2');
  wallB(g, 0, W, 24, 27, '#ece4d2');
  wallLline(g, 0, H, 24, '#6f8f80');
  wallBline(g, 0, W, 24, '#6f8f80');
  // skirting
  wallL(g, 0, H, 0, 4, '#6e5640');
  wallB(g, 0, W, 0, 4, '#5f4935');
  // crown trim
  wallL(g, 0, H, WALL_H - 3, WALL_H, '#f8f3e8');
  wallB(g, 0, W, WALL_H - 3, WALL_H, '#efe8d8');
  // corner shading
  seg(g, [T[0], T[1] - WALL_H], T, shade(BACK, -0.25));
  seg(g, [T[0] + 1, T[1] - WALL_H + 1], [T[0] + 1, T[1]], shade(BACK, -0.12));

  // caps (wall thickness)
  const t = 6, top = T[1] - WALL_H;
  const lT = LW(H, WALL_H), rT = RW(W, WALL_H);
  const capL = [LW(0, WALL_H), lT, [lT[0] - t, lT[1] - t / 2], [T[0] - t, top - t / 2]];
  const capR = [RW(0, WALL_H), rT, [rT[0] + t, rT[1] - t / 2], [T[0] + t, top - t / 2]];
  fillPoly(g, capL, '#f4ede0'); fillPoly(g, capR, '#f4ede0');
  fillPoly(g, [[T[0], top], [T[0] - t, top - t / 2], [T[0], top - t], [T[0] + t, top - t / 2]], '#f4ede0');
  const lE = LW(H, 0), rE = RW(W, 0);
  fillPoly(g, [lE, [lE[0] - t, lE[1] - t / 2], [lT[0] - t, lT[1] - t / 2], lT], '#b8a88a');
  fillPoly(g, [rE, [rE[0] + t, rE[1] - t / 2], [rT[0] + t, rT[1] - t / 2], rT], '#a8977a');
  const OUT = '#3a2f22';
  const poly = (pts) => { for (let i = 0; i < pts.length - 1; i++) seg(g, pts[i], pts[i + 1], OUT); };
  poly([[T[0] - t, top - t / 2], [lT[0] - t, lT[1] - t / 2], [lE[0] - t, lE[1] - t / 2], lE]);
  poly([[T[0] + t, top - t / 2], [rT[0] + t, rT[1] - t / 2], [rE[0] + t, rE[1] - t / 2], rE]);
  seg(g, [T[0] - t, top - t / 2], [T[0], top - t], OUT); seg(g, [T[0], top - t], [T[0] + t, top - t / 2], OUT);
  seg(g, lT, LW(0, WALL_H), shade(LEFT, -0.2));
  seg(g, rT, RW(0, WALL_H), shade(BACK, -0.2));
}

function windowOn(g, x0, x1, z0, z1) {
  wallB(g, x0 - 0.125, x1 + 0.125, z0 - 3, z1 + 3, '#f7f2e6');           // frame
  wallB(g, x0 + 0.125, x1 - 0.125, z0 + 3, z1 - 3, '#7cc6f2');           // sky
  wallB(g, x0 + 0.125, x1 - 0.125, z0 + 3, z0 + 11, '#9ed97a');          // hills
  fillPoly(g, [RW(x0 + 0.125, z0 + 11), RW(x0 + 0.875, z0 + 17), RW(x0 + 1.625, z0 + 11)], '#7fc463');
  // clouds, pinned to the glass
  wallB(g, x0 + 0.5, x0 + 1, z1 - 10, z1 - 8, '#ffffff');
  wallB(g, x0 + 0.625, x0 + 0.875, z1 - 8, z1 - 7, '#ffffff');
  wallB(g, x1 - 0.875, x1 - 0.5, z1 - 15, z1 - 13, '#ffffff');
  // mullions
  const mid = (x0 + x1) / 2;
  seg(g, RW(mid, z0 + 3), RW(mid, z1 - 3), '#f7f2e6');
  wallBline(g, x0 + 0.125, x1 - 0.125, Math.round((z0 + z1) / 2), '#f7f2e6');
  // glass glint
  seg(g, RW(x0 + 0.25, z1 - 6), RW(x0 + 0.25, z1 - 12), 'rgba(255,255,255,0.55)');
  seg(g, RW(x0 + 0.375, z1 - 5), RW(x0 + 0.375, z1 - 8), 'rgba(255,255,255,0.55)');
  strokePoly(g, [RW(x0 - 0.125, z0 - 3), RW(x1 + 0.125, z0 - 3), RW(x1 + 0.125, z1 + 3), RW(x0 - 0.125, z1 + 3)], '#a08a68');
  wallB(g, x0 - 0.25, x1 + 0.25, z0 - 6, z0 - 3, '#d9cdb5');            // sill
}

function drawWallDecor(g) {
  windowOn(g, 0.75, 3.25, 32, 62);
  windowOn(g, 9.125, 11.875, 36, 62);

  // whiteboard
  wallB(g, 4.375, 8.625, 27, 61, '#9aa5ad');
  wallB(g, 4.5, 8.5, 28, 60, '#fbfbf7');
  wallB(g, 4.75, 8.25, 25, 27, '#8a959d'); // marker tray
  const scribbles = [['#e74c3c', 4.75, 6.25, 54], ['#2c3e50', 4.75, 6.75, 49], ['#2c3e50', 4.75, 6.5, 45], ['#27ae60', 4.75, 6.0, 41], ['#2980b9', 4.75, 6.75, 36], ['#2980b9', 4.75, 5.75, 32]];
  for (const [col, a, b, z] of scribbles) wallBline(g, a, b, z, col);
  // bullet points
  for (const z of [49, 45, 41]) { const b = RW(4.625, z); px(g, [b[0], b[1] - 1], 1, 2, '#2c3e50'); }
  // sticky notes, pinned flat to the board
  for (const [x, z, c] of [[7.0, 50, '#ffe066'], [7.5, 52, '#ff9ecf'], [7.0, 42, '#9ee6ff'], [7.5, 44, '#b6f09c']]) {
    wallB(g, x, x + 0.375, z, z + 6, c);
    wallBline(g, x, x + 0.375, z + 6, shade(c, -0.25));
    wallBline(g, x + 0.125, x + 0.25, z + 3, shade(c, -0.35));
  }

  // door on the left wall
  wallL(g, 5.875, 7.125, 0, 50, '#8a5a32');
  wallL(g, 6, 7, 0, 46, '#1e1510');
  wallL(g, 6, 7, 0, 5, '#3a2a1c');
  strokePoly(g, [LW(5.875, 0), LW(7.125, 0), LW(7.125, 50), LW(5.875, 50)], '#4a2f18');
  // exit sign, mounted flat on the wall above the door
  wallL(g, 6.125, 6.875, 54, 60, '#14301f');
  wallL(g, 6.25, 6.75, 55, 59, '#1fae5c');
  wallLline(g, 6.375, 6.625, 57, '#eafff1');

  // art above the lounge
  wallL(g, 8.5, 10.75, 33, 63, '#2b2b2b');
  wallL(g, 8.625, 10.625, 34, 62, '#f39c12');
  fillPoly(g, [LW(8.625, 34), LW(9.625, 48), LW(10.625, 40), LW(10.625, 34)], '#c0392b');
  fillPoly(g, [LW(8.625, 34), LW(9.125, 42), LW(9.75, 34)], '#8e2a1f');
  wallL(g, 9.75, 10.125, 50, 56, '#fff3c4'); // sun
  // small framed pictures
  for (const [y, c] of [[4.125, '#3498db'], [4.875, '#9b59b6']]) {
    wallL(g, y, y + 0.5, 44, 58, '#2b2b2b');
    wallL(g, y + 0.125, y + 0.375, 46, 56, c);
  }
  // clock, flat on the wall
  wallL(g, 2.25, 3, 50, 62, '#2c3e50');
  wallL(g, 2.375, 2.875, 51, 61, '#fdfdfd');
  const cc = LW(2.625, 56);
  px(g, [cc[0], cc[1] - 4], 1, 4, '#2c3e50');          // hour hand (vertical)
  seg(g, cc, LW(2.5, 56), '#c0392b');                 // minute hand, along the wall
  // server room sign
  wallB(g, 13.625, 14.375, 58, 64, '#2c3e50');
  wallBline(g, 13.75, 14.25, 61, '#4cd964');
}

export function buildBackground() {
  const [c, g] = makeCanvas(BUF_W, BUF_H);
  const L = F(0, H), B = F(W, H), R = F(W, 0);
  // floor thickness (front edges)
  fillPoly(g, [L, B, [B[0], B[1] + 8], [L[0], L[1] + 8]], '#7d5a38');
  fillPoly(g, [B, R, [R[0], R[1] + 8], [B[0], B[1] + 8]], '#5e4228');
  seg(g, [L[0], L[1] + 8], [B[0], B[1] + 8], '#24180d'); seg(g, [B[0], B[1] + 8], [R[0], R[1] + 8], '#24180d');
  seg(g, L, [L[0], L[1] + 8], '#24180d'); seg(g, R, [R[0], R[1] + 8], '#24180d'); seg(g, B, [B[0], B[1] + 8], '#3a2a1c');
  drawFloor(g);
  drawWalls(g);
  drawWallDecor(g);
  drawLight(g);
  seg(g, L, B, '#f0d6b0');
  seg(g, B, R, '#d9bd96');
  return c;
}

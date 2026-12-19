/* ============================================================
   util.js — shared math / helpers
   ============================================================ */
const U = {
  clamp: (v, a, b) => v < a ? a : (v > b ? b : v),
  lerp: (a, b, t) => a + (b - a) * t,
  rand: (a, b) => a + Math.random() * (b - a),
  randInt: (a, b) => Math.floor(a + Math.random() * (b - a + 1)),
  pick: arr => arr[Math.floor(Math.random() * arr.length)],
  shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  },
  // pick n distinct items honouring {weight} fields
  weightedPick(pool, n) {
    const src = pool.slice(), out = [];
    while (out.length < n && src.length) {
      let total = 0;
      for (const it of src) total += (it.weight || 1);
      let r = Math.random() * total, idx = 0;
      for (let i = 0; i < src.length; i++) {
        r -= (src[i].weight || 1);
        if (r <= 0) { idx = i; break; }
      }
      out.push(src.splice(idx, 1)[0]);
    }
    return out;
  },
  // smallest signed angle difference
  angDiff(a, b) {
    let d = (b - a) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  },
  now: () => performance.now() / 1000,
};

/* Which team each slot belongs to, per mode. Humans fill slots in order. */
const MODE_LAYOUTS = {
  '1v1':  [[0], [1]],
  '2v2':  [[0, 1], [2, 3]],
  'ffa3': [[0], [1], [2]],
  'ffa4': [[0], [1], [2], [3]],
};
function slotTeamsFor(mode) {
  const layout = MODE_LAYOUTS[mode] || MODE_LAYOUTS['1v1'];
  const out = [];
  layout.forEach((team, ti) => team.forEach(() => out.push(ti)));
  return out;
}

/* --- Axis aligned box collider -------------------------------------- */
class Box {
  constructor(x, y, z, sx, sy, sz) {       // centre x,z ; y = bottom
    this.min = { x: x - sx / 2, y: y, z: z - sz / 2 };
    this.max = { x: x + sx / 2, y: y + sy, z: z + sz / 2 };
  }
  get top() { return this.max.y; }
  containsXZ(x, z, pad = 0) {
    return x > this.min.x - pad && x < this.max.x + pad &&
           z > this.min.z - pad && z < this.max.z + pad;
  }
  // ray vs box slab test -> t or null
  ray(o, d, maxT) {
    let t0 = 0, t1 = maxT;
    for (const ax of ['x', 'y', 'z']) {
      const inv = 1 / (d[ax] || 1e-9);
      let a = (this.min[ax] - o[ax]) * inv, b = (this.max[ax] - o[ax]) * inv;
      if (a > b) { const t = a; a = b; b = t; }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
      if (t0 > t1) return null;
    }
    return t0 > 0 ? t0 : null;
  }
}

/* --- object pool for tracers / particles ---------------------------- */
class Pool {
  constructor(make, size) {
    this.items = [];
    for (let i = 0; i < size; i++) { const o = make(); o.visible = false; this.items.push(o); }
    this.i = 0;
  }
  take() { const o = this.items[this.i]; this.i = (this.i + 1) % this.items.length; return o; }
}

/* ============================================================
   maps.js — arena definitions. Each build() fills scene + colliders.
   ============================================================ */

/* Builder handed to every map so geometry + collision stay in sync. */
class MapBuilder {
  constructor(scene, colliders) {
    this.scene = scene; this.colliders = colliders;
    this.mats = {};
    this.geo = new THREE.BoxGeometry(1, 1, 1);
  }
  mat(color, opts = {}) {
    const key = color + '|' + JSON.stringify(opts);
    if (!this.mats[key]) {
      this.mats[key] = new THREE.MeshLambertMaterial({ color, ...opts });
    }
    return this.mats[key];
  }
  /** box with centre x,z and BOTTOM at y */
  box(x, y, z, sx, sy, sz, color, opts = {}) {
    const m = new THREE.Mesh(this.geo, this.mat(color, opts.matOpts || {}));
    m.scale.set(sx, sy, sz);
    m.position.set(x, y + sy / 2, z);
    m.castShadow = opts.noShadow !== true;
    m.receiveShadow = true;
    this.scene.add(m);
    if (!opts.ghost) this.colliders.push(new Box(x, y, z, sx, sy, sz));
    return m;
  }
  /** rotated box (yaw only) — collider approximated by AABB of footprint */
  rbox(x, y, z, sx, sy, sz, yaw, color, opts = {}) {
    const m = new THREE.Mesh(this.geo, this.mat(color, opts.matOpts || {}));
    m.scale.set(sx, sy, sz);
    m.position.set(x, y + sy / 2, z);
    m.rotation.y = yaw;
    m.castShadow = true; m.receiveShadow = true;
    this.scene.add(m);
    if (!opts.ghost) {
      const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
      this.colliders.push(new Box(x, y, z, sx * c + sz * s, sy, sx * s + sz * c));
    }
    return m;
  }
  cyl(x, y, z, r, h, color, seg = 16) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg), this.mat(color));
    m.position.set(x, y + h / 2, z);
    m.castShadow = true; m.receiveShadow = true;
    this.scene.add(m);
    this.colliders.push(new Box(x, y, z, r * 1.78, h, r * 1.78));
    return m;
  }
  /** ramp: walkable stair-stack so collision stays simple and reliable */
  ramp(x, z, len, wid, hi, yaw, color, steps = 8) {
    for (let i = 0; i < steps; i++) {
      const t = (i + .5) / steps;
      const d = (t - .5) * len;
      const ox = Math.cos(yaw) * d, oz = Math.sin(yaw) * d;
      this.rbox(x + ox, 0, z + oz, len / steps + .05, hi * t, wid, yaw, color, { noShadow: true });
    }
  }
  ground(size, color, grid) {
    const g = new THREE.Mesh(new THREE.PlaneGeometry(size, size), this.mat(color));
    g.rotation.x = -Math.PI / 2;
    g.receiveShadow = true;
    this.scene.add(g);
    if (grid !== false) {
      const gh = new THREE.GridHelper(size, size / 4, grid || 0x2a3147, grid || 0x222838);
      gh.position.y = 0.02;
      gh.material.opacity = .35; gh.material.transparent = true;
      this.scene.add(gh);
    }
    return g;
  }
  /** perimeter walls, half visible so you can see out */
  walls(half, h, color) {
    const t = 2;
    this.box(0, 0, -half, half * 2 + t, h, t, color, { matOpts: { transparent: true, opacity: .55 } });
    this.box(0, 0, half, half * 2 + t, h, t, color, { matOpts: { transparent: true, opacity: .55 } });
    this.box(-half, 0, 0, t, h, half * 2 + t, color, { matOpts: { transparent: true, opacity: .55 } });
    this.box(half, 0, 0, t, h, half * 2 + t, color, { matOpts: { transparent: true, opacity: .55 } });
  }
}

const MAPS = [
/* ---------------------------------------------------------------- 1 */
{
  id: 'foundry', name: 'FOUNDRY', desc: 'Tight industrial lanes and catwalks',
  sky: 0x11161f, fog: [0x11161f, 30, 120], sun: 0xffd9b0, amb: 0x3a4766, sunDir: [30, 50, 20],
  half: 34, lowY: -25,
  build(b) {
    b.ground(90, 0x1b2030, 0x2d3650);
    b.walls(34, 9, 0x2a3350);
    const S = 0x39445f, A = 0x4a5775, R = 0x8a4a3a;
    // central block w/ ramps + rooftop
    b.box(0, 0, 0, 14, 4.5, 14, A);
    b.ramp(0, 11.5, 9, 6, 4.5, Math.PI / 2, S);
    b.ramp(0, -11.5, 9, 6, 4.5, Math.PI / 2, S);
    b.box(0, 4.5, 0, 4, 2.6, 4, R);                       // rooftop cover
    // corner crate stacks
    for (const [sx, sz] of [[1,1],[1,-1],[-1,1],[-1,-1]]) {
      b.box(sx * 22, 0, sz * 22, 6, 3, 6, S);
      b.box(sx * 22, 3, sz * 19, 3, 2.4, 3, R);
      b.box(sx * 26, 0, sz * 14, 3, 5.5, 8, A);
      b.cyl(sx * 13, 0, sz * 27, 1.9, 6.5, 0x5b4a3a, 12);
    }
    // mid lane cover
    for (const s of [-1, 1]) {
      b.box(s * 11, 0, 0, 2.5, 2.2, 9, S);
      b.box(0, 0, s * 20, 11, 1.6, 2.5, S);
      b.box(s * 29, 0, 11, 3, 7, 6, A);     // kept clear of the side spawns
      b.box(s * 29, 0, -11, 3, 7, 6, A);
    }
    // catwalk bridge
    b.box(0, 7, -27, 26, .7, 4, 0x56637f);
    b.ramp(-16, -27, 11, 4, 7, 0, S, 10);
    b.ramp(16, -27, 11, 4, 7, Math.PI, S, 10);
  },
  spawns: [
    { x: 0, z: 29, yaw: Math.PI },  { x: 0, z: -29, yaw: 0 },
    { x: 29, z: 0, yaw: -Math.PI / 2 }, { x: -29, z: 0, yaw: Math.PI / 2 },
  ],
},
/* ---------------------------------------------------------------- 2 */
{
  id: 'dunes', name: 'DUNES', desc: 'Open sightlines, scattered rock cover',
  sky: 0xe8b87a, fog: [0xe8c08a, 45, 190], sun: 0xfff2d0, amb: 0x8a7a60, sunDir: [-40, 60, 25],
  half: 44, lowY: -25,
  build(b) {
    b.ground(120, 0xc9a06a, 0xb08a58);
    b.walls(44, 8, 0x8a6b45);
    const R1 = 0x9e7d55, R2 = 0x8a6a45, R3 = 0xb08f63;
    // big central mesa with two ramps
    b.cyl(0, 0, 0, 9, 5, R1, 10);
    b.ramp(0, 13, 10, 7, 5, Math.PI / 2, R2, 9);
    b.ramp(0, -13, 10, 7, 5, Math.PI / 2, R2, 9);
    b.box(0, 5, 0, 5, 2, 5, R3);
    // rock clusters
    const rocks = [[20,16,4.2,6],[ -20,16,3.4,4.6],[20,-16,3.8,5.4],[-20,-16,4.6,7],
                   [27,0,3.2,4.2],[-27,0,3.2,4.2],[0,27,3.6,5],[0,-27,3.6,5],
                   [14,30,2.4,3.2],[-14,30,2.4,3.2],[14,-30,2.4,3.2],[-14,-30,2.4,3.2],
                   [30,28,2.8,4],[-30,28,2.8,4],[30,-28,2.8,4],[-30,-28,2.8,4]];
    for (const [x, z, r, h] of rocks) {
      b.cyl(x, 0, z, r, h, R2, 7);
      b.cyl(x + r * .6, 0, z - r * .5, r * .55, h * .6, R3, 6);
    }
    // ruined walls
    for (const s of [-1, 1]) {
      b.rbox(s * 24, 0, 0, 14, 3.4, 1.6, Math.PI / 2, R3);
      b.rbox(0, 0, s * 20, 16, 2.6, 1.6, 0, R3);
      b.rbox(s * 12, 0, s * 8, 9, 4.2, 1.4, Math.PI / 4, R1);
    }
  },
  spawns: [
    { x: 0, z: 38, yaw: Math.PI }, { x: 0, z: -38, yaw: 0 },
    { x: 38, z: 0, yaw: -Math.PI / 2 }, { x: -38, z: 0, yaw: Math.PI / 2 },
  ],
},
/* ---------------------------------------------------------------- 3 */
{
  id: 'skyfort', name: 'SKYFORT', desc: 'Floating platforms. The fall kills.',
  sky: 0x1d2a4a, fog: [0x25365c, 60, 240], sun: 0xbfd4ff, amb: 0x3f4f7a, sunDir: [20, 70, -30],
  half: 70, lowY: -14, voidDeath: true, noGround: true,
  build(b) {
    const P = 0x3c4a6e, E = 0x5a6b94, G = 0x45d7ff;
    const plat = (x, y, z, sx, sz) => {
      b.box(x, y, z, sx, 1, sz, P);
      b.box(x, y + 1, z, sx, .18, sz, E, { ghost: true, noShadow: true });
    };
    // central hub
    plat(0, 0, 0, 22, 22);
    b.box(0, 1, 0, 6, 3.4, 6, E);
    for (const s of [-1, 1]) { b.box(s * 8, 1, 0, 2, 2.2, 10, E); b.box(0, 1, s * 8, 10, 2.2, 2, E); }
    // four outer pads + connecting bridges
    const pads = [[0, 34], [0, -34], [34, 0], [-34, 0]];
    for (const [px, pz] of pads) {
      plat(px, 2, pz, 16, 16);
      const dx = px ? Math.sign(px) : 0, dz = pz ? Math.sign(pz) : 0;
      b.box(px + dx * 5, 3, pz + dz * 5, 4, 2.4, 4, E);   // pushed to the outer edge

      // bridge from hub to pad
      plat(px - dx * 13, 1, pz - dz * 13, dx ? 12 : 5, dz ? 12 : 5);
    }
    // diagonal mini pads
    for (const [sx, sz] of [[1,1],[1,-1],[-1,1],[-1,-1]]) {
      plat(sx * 21, 5, sz * 21, 9, 9);
      b.box(sx * 21, 6, sz * 21, 2.4, 2.4, 2.4, E);
    }
    // high sniper spire
    plat(0, 11, 0, 7, 7);
    for (const s of [-1, 1]) plat(s * 11, 8, 0, 9, 4);
    // glowing edge beacons
    for (const [px, pz] of pads) {
      const l = new THREE.Mesh(new THREE.BoxGeometry(.5, 3, .5),
        new THREE.MeshBasicMaterial({ color: G }));
      l.position.set(px, 4.5, pz); b.scene.add(l);
    }
  },
  spawns: [
    { x: 0, z: 34, yaw: Math.PI, y: 3 }, { x: 0, z: -34, yaw: 0, y: 3 },
    { x: 34, z: 0, yaw: -Math.PI / 2, y: 3 }, { x: -34, z: 0, yaw: Math.PI / 2, y: 3 },
  ],
},
/* ---------------------------------------------------------------- 4 */
{
  id: 'colosseum', name: 'COLOSSEUM', desc: 'A round pit with a king-of-the-hill tower',
  sky: 0x2a1c2e, fog: [0x2a1c2e, 35, 150], sun: 0xffc0a0, amb: 0x5a3f55, sunDir: [-25, 55, -35],
  half: 38, lowY: -25,
  build(b) {
    b.ground(100, 0x332536, 0x4a3550);
    const W = 0x4b3a54, S = 0x5f4a69, G = 0xffc94d;
    // circular arena wall from segments
    const N = 28, R = 38;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      b.rbox(Math.cos(a) * R, 0, Math.sin(a) * R, 9.2, 10, 2.4, -a, W,
             { matOpts: { transparent: true, opacity: .9 } });
    }
    // tiered central tower
    b.cyl(0, 0, 0, 11, 2.2, S, 24);
    b.cyl(0, 2.2, 0, 7.5, 2.2, W, 20);
    b.cyl(0, 4.4, 0, 4.2, 2.4, S, 16);
    const crown = new THREE.Mesh(new THREE.TorusGeometry(2.6, .28, 8, 24),
      new THREE.MeshBasicMaterial({ color: G }));
    crown.rotation.x = Math.PI / 2; crown.position.y = 8.2; b.scene.add(crown);
    // four ramps up the tower
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + Math.PI / 4;
      b.ramp(Math.cos(a) * 15, Math.sin(a) * 15, 11, 5.5, 2.2, a + Math.PI / 2, S, 7);
    }
    // pillars ring
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      b.cyl(Math.cos(a) * 24, 0, Math.sin(a) * 24, 2, 7.5, W, 10);
      b.box(Math.cos(a) * 30, 0, Math.sin(a) * 30, 5, 2.4, 5, S);
    }
    // scattered low cover
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + .3;
      b.rbox(Math.cos(a) * 17, 0, Math.sin(a) * 17, 4.5, 1.8, 1.6, -a, S);
    }
  },
  spawns: [
    { x: 0, z: 28, yaw: Math.PI }, { x: 0, z: -28, yaw: 0 },
    { x: 28, z: 0, yaw: -Math.PI / 2 }, { x: -28, z: 0, yaw: Math.PI / 2 },
  ],
},
];

const MAP_BY_ID = {};
for (const m of MAPS) MAP_BY_ID[m.id] = m;

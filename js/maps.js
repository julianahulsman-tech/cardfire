/* ============================================================
   maps.js — arena definitions.

   Two kinds of geometry live here:
   - SOLID: box / rbox / cyl / ramp / walls. These create colliders.
   - DECOR: everything else. Never collides, so it is only ever placed
     somewhere a player cannot walk through it — on walls, overhead,
     flat on the floor, on unreachable ledges, or outside the arena.
   ============================================================ */

const TILE = 3.2;            // world units per texture repeat

/* scale a box's UVs so every face shows the texture at the same density */
function tileBoxUV(geo, sx, sy, sz, t) {
  const uv = geo.attributes.uv;
  if (!uv || !uv.setXY) return;
  const dims = [[sz, sy], [sz, sy], [sx, sz], [sx, sz], [sx, sy], [sx, sy]];
  for (let f = 0; f < 6; f++) {
    const [w, h] = dims[f];
    for (let i = 0; i < 4; i++) {
      const k = f * 4 + i;
      uv.setXY(k, uv.getX(k) * w / t, uv.getY(k) * h / t);
    }
  }
  uv.needsUpdate = true;
}
function scaleUV(geo, su, sv) {
  const uv = geo.attributes.uv;
  if (!uv || !uv.setXY) return;
  for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * su, uv.getY(k) * sv);
  uv.needsUpdate = true;
}

class MapBuilder {
  constructor(scene, colliders) {
    this.scene = scene;
    this.colliders = colliders;
    this.mats = {};
    this.anims = [];
    this.lights = 0;
    this.ambientCfg = null;
    this.theme = {
      tex: null, cylTex: null, rampTex: null, groundTex: null, wallTex: null,
      rough: .85, metal: .08, wallStyle: 'barrier', barrier: 0x45d7ff,
    };
  }
  setTheme(t) { Object.assign(this.theme, t); }
  animate(fn) { this.anims.push(fn); }
  ambient(cfg) { this.ambientCfg = cfg; }

  /* ---------------- materials ---------------- */
  mat(color, o = {}) {
    const key = [color, o.tex, o.accent, o.rough, o.metal, o.opacity, o.emissive,
                 o.emissiveIntensity, o.bump, o.flat, o.side, o.basic, o.selfLit].join('|');
    if (this.mats[key]) return this.mats[key];
    let m;
    if (o.basic) {
      m = new THREE.MeshBasicMaterial({ color, fog: o.fog !== false });
    } else {
      const p = {
        color: o.tex ? 0xffffff : color,
        roughness: o.rough === undefined ? this.theme.rough : o.rough,
        metalness: o.metal === undefined ? this.theme.metal : o.metal,
        flatShading: !!o.flat,
        envMapIntensity: this.theme.envI === undefined ? .8 : this.theme.envI,
      };
      if (o.tex) {
        const t = TEX.get(o.tex, color, o.accent);
        p.map = t; p.bumpMap = t;
        p.bumpScale = o.bump === undefined ? .1 : o.bump;
      }
      if (o.selfLit && p.map) {
        p.emissive = new THREE.Color(0xffffff);
        p.emissiveMap = p.map;
        p.emissiveIntensity = o.selfLit;
      }
      if (o.emissive !== undefined) {
        p.emissive = new THREE.Color(o.emissive);
        p.emissiveIntensity = o.emissiveIntensity === undefined ? 1 : o.emissiveIntensity;
      }
      m = new THREE.MeshStandardMaterial(p);
    }
    if (o.opacity !== undefined) { m.transparent = true; m.opacity = o.opacity; m.depthWrite = o.opacity > .6; }
    if (o.side) m.side = o.side;
    return this.mats[key] = m;
  }
  /* resolve the theme's defaults for a solid surface */
  surf(color, opts, fallbackTex) {
    const o = Object.assign({}, opts.matOpts || {});
    for (const k of ['tex', 'accent', 'rough', 'metal', 'emissive', 'emissiveIntensity', 'bump', 'opacity', 'flat', 'basic', 'selfLit'])
      if (opts[k] !== undefined && o[k] === undefined) o[k] = opts[k];
    if (o.tex === undefined) o.tex = fallbackTex === undefined ? this.theme.tex : fallbackTex;
    /* legacy see-through walls become solid unless a map asks otherwise */
    if (o.transparent && o.opacity !== undefined && !opts.keepAlpha) { delete o.opacity; }
    delete o.transparent;
    return this.mat(color, o);
  }
  _mesh(geo, mat, opts) {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = opts.noShadow !== true && !opts.glow;
    m.receiveShadow = !opts.glow;
    this.scene.add(m);
    return m;
  }

  /* ---------------- SOLID geometry (makes colliders) ---------------- */
  /** box with centre x,z and BOTTOM at y */
  box(x, y, z, sx, sy, sz, color, opts = {}) {
    const geo = new THREE.BoxGeometry(sx, sy, sz);
    tileBoxUV(geo, sx, sy, sz, opts.tile || TILE);
    const m = this._mesh(geo, this.surf(color, opts), opts);
    m.position.set(x, y + sy / 2, z);
    if (opts.invisible) m.visible = false;
    if (!opts.ghost) this.colliders.push(new Box(x, y, z, sx, sy, sz));
    return m;
  }
  /** rotated box (yaw only) — collider approximated by AABB of footprint */
  rbox(x, y, z, sx, sy, sz, yaw, color, opts = {}) {
    const geo = new THREE.BoxGeometry(sx, sy, sz);
    tileBoxUV(geo, sx, sy, sz, opts.tile || TILE);
    const m = this._mesh(geo, this.surf(color, opts, opts.isRamp ? (this.theme.rampTex || this.theme.tex) : undefined), opts);
    m.position.set(x, y + sy / 2, z);
    m.rotation.y = yaw;
    if (opts.invisible) m.visible = false;
    if (!opts.ghost) this.rotCollider(x, y, z, sx, sy, sz, yaw, opts.isRamp ? .8 : null);
    return m;
  }
  /* An axis-aligned box around a rotated box is far too big at 45° — a 9 x 1.4m wall
     becomes a 7.4 x 7.4m invisible block. Split diagonal shapes into small chunks
     whose boxes hug the visible shape instead. Axis-aligned shapes are untouched. */
  rotCollider(x, y, z, sx, sy, sz, yaw, chunk) {
    const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
    if (c > .999 || s > .999) {
      this.colliders.push(new Box(x, y, z, sx * c + sz * s, sy, sx * s + sz * c));
      return;
    }
    const size = chunk || Math.max(.6, Math.min(sx, sz));
    const nx = Math.max(1, Math.ceil(sx / size - 1e-6)), nz = Math.max(1, Math.ceil(sz / size - 1e-6));
    const lx = sx / nx, lz = sz / nz;
    const ux = Math.cos(yaw), uz = -Math.sin(yaw);       // local +x in world
    const vx = Math.sin(yaw), vz = Math.cos(yaw);        // local +z in world
    const w = lx * c + lz * s, d = lx * s + lz * c;
    for (let i = 0; i < nx; i++) {
      for (let k = 0; k < nz; k++) {
        const a = -sx / 2 + (i + .5) * lx, b = -sz / 2 + (k + .5) * lz;
        this.colliders.push(new Box(x + ux * a + vx * b, y, z + uz * a + vz * b, w, sy, d));
      }
    }
  }
  cyl(x, y, z, r, h, color, seg = 16, opts = {}) {
    const geo = new THREE.CylinderGeometry(r, r, h, seg);
    scaleUV(geo, Math.max(1, Math.round(2 * Math.PI * r / TILE)), Math.max(1, h / TILE));
    const tex = opts.tex !== undefined ? opts.tex : (this.theme.cylTex || this.theme.tex);
    const m = this._mesh(geo, this.surf(color, opts, tex), opts);
    m.position.set(x, y + h / 2, z);
    if (opts.invisible) m.visible = false;
    if (!opts.ghost) this.colliders.push(new Box(x, y, z, r * 1.78, h, r * 1.78));
    return m;
  }
  /** ramp: walkable stair-stack so collision stays simple and reliable */
  ramp(x, z, len, wid, hi, yaw, color, steps = 8) {
    for (let i = 0; i < steps; i++) {
      const t = (i + .5) / steps;
      const d = (t - .5) * len;
      const ox = Math.cos(yaw) * d, oz = Math.sin(yaw) * d;
      this.rbox(x + ox, 0, z + oz, len / steps + .05, hi * t, wid, yaw, color, { noShadow: true, isRamp: true });
    }
  }
  ground(size, color, grid) {
    const geo = new THREE.PlaneGeometry(size, size);
    scaleUV(geo, size / (TILE * 2.2), size / (TILE * 2.2));
    const g = new THREE.Mesh(geo, this.mat(color, { tex: this.theme.groundTex, rough: .95, metal: 0, bump: .12 }));
    g.rotation.x = -Math.PI / 2;
    g.receiveShadow = true;
    this.scene.add(g);
    if (grid !== false && this.theme.grid) {
      const gh = new THREE.GridHelper(size, size / 4, grid || 0x2a3147, grid || 0x222838);
      gh.position.y = 0.02;
      gh.material.opacity = .12; gh.material.transparent = true;
      this.scene.add(gh);
    }
    return g;
  }
  /** perimeter walls — same colliders as ever, drawn per the theme */
  walls(half, h, color) {
    const t = 2, th = this.theme;
    const segs = [[0, -half, half * 2 + t, t], [0, half, half * 2 + t, t],
                  [-half, 0, t, half * 2 + t], [half, 0, t, half * 2 + t]];
    for (const [x, z, sx, sz] of segs) {
      this.colliders.push(new Box(x, 0, z, sx, h, sz));
      if (th.wallStyle === 'solid') {
        this.box(x, 0, z, sx, h, sz, color, { ghost: true, tex: th.wallTex || th.tex, accent: th.wallAccent });
        this.box(x, h, z, sx + .6, .5, sz + .6, color, { ghost: true, tex: th.wallTex || th.tex });   // coping
      } else {
        this.box(x, 0, z, sx, 2.2, sz, color, { ghost: true, tex: th.wallTex || th.tex });
        this.box(x, 2.2, z, sx * .998, h - 2.2, sz * .5, th.barrier,
          { ghost: true, noShadow: true, glow: true, tex: null, opacity: .1, emissive: th.barrier, emissiveIntensity: .6, keepAlpha: true });
        this.glow(x, h - .1, z, sx, .1, sz * .6, th.barrier, 1.6);
        this.glow(x, 2.2, z, sx, .08, sz * .6, th.barrier, 1.2);
      }
    }
  }

  solid(x, y, z, sx, sy, sz) { this.colliders.push(new Box(x, y, z, sx, sy, sz)); }

  /* ---------------- DECOR (never collides) ---------------- */
  deco(x, y, z, sx, sy, sz, color, opts = {}) {
    return this.box(x, y, z, sx, sy, sz, color, Object.assign({ ghost: true }, opts));
  }
  rdeco(x, y, z, sx, sy, sz, yaw, color, opts = {}) {
    return this.rbox(x, y, z, sx, sy, sz, yaw, color, Object.assign({ ghost: true }, opts));
  }
  cdeco(x, y, z, r, h, color, seg = 12, opts = {}) {
    return this.cyl(x, y, z, r, h, color, seg, Object.assign({ ghost: true }, opts));
  }
  /** self-lit strip / panel */
  glow(x, y, z, sx, sy, sz, color, intensity = 1.4) {
    const m = this.box(x, y, z, sx, sy, sz, color,
      { ghost: true, glow: true, tex: null, emissive: color, emissiveIntensity: intensity, rough: .4, metal: 0 });
    return m;
  }
  /** cylinder between two points */
  pipe(a, b, r, color, opts = {}) {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz);
    const geo = new THREE.CylinderGeometry(r, r, len, opts.seg || 10);
    scaleUV(geo, 1, len / TILE);
    const m = this._mesh(geo, this.mat(color, { tex: opts.tex, rough: opts.rough === undefined ? .45 : opts.rough,
      metal: opts.metal === undefined ? .6 : opts.metal, emissive: opts.emissive, emissiveIntensity: opts.emissiveIntensity }),
      { noShadow: opts.noShadow, glow: opts.glow });
    m.position.set((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    const dir = new THREE.Vector3(dx, dy, dz).normalize();
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    return m;
  }
  /** irregular low-poly boulder */
  rock(x, y, z, r, color, squash = 1, opts = {}) {
    const geo = new THREE.IcosahedronGeometry(r, 1);
    const p = geo.attributes.position;
    if (p && p.setXYZ) {
      const seen = {};
      for (let i = 0; i < p.count; i++) {
        const vx = p.getX(i), vy = p.getY(i), vz = p.getZ(i);
        const k = vx.toFixed(3) + ',' + vy.toFixed(3) + ',' + vz.toFixed(3);   // keep shared vertices welded
        const j = opts.jitter || [.72, 1.18];
        const f = seen[k] || (seen[k] = U.rand(j[0], j[1]));
        p.setXYZ(i, vx * f, vy * f * squash, vz * f);
      }
      p.needsUpdate = true;
      if (geo.computeVertexNormals) geo.computeVertexNormals();
    }
    const m = this._mesh(geo, this.mat(color, { tex: opts.tex === undefined ? 'rock' : opts.tex, flat: true,
      rough: .95, metal: 0, bump: .5 }), opts);
    m.position.set(x, y, z);
    if (opts.spin) m.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
    else m.rotation.set(U.rand(-.08, .08), Math.random() * Math.PI * 2, U.rand(-.08, .08));
    return m;
  }
  /** flat decal lying on a floor */
  disc(x, y, z, r, color, opts = {}) {
    const geo = new THREE.CylinderGeometry(r, r, .02, opts.seg || 28);
    const m = this._mesh(geo, this.mat(color, { tex: opts.tex, rough: opts.rough === undefined ? .9 : opts.rough,
      metal: 0, opacity: opts.opacity, emissive: opts.emissive, emissiveIntensity: opts.emissiveIntensity }),
      { noShadow: true });
    m.castShadow = false;
    m.position.set(x, y + .011, z);
    if (opts.sx) m.scale.set(opts.sx, 1, opts.sz || opts.sx);
    return m;
  }
  /** additive glow billboard */
  glowSprite(x, y, z, size, color, opacity = .9) {
    const mat = new THREE.SpriteMaterial({ map: TEX.get('glow'), color, transparent: true, opacity,
      depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    const s = new THREE.Sprite(mat);
    s.position.set(x, y, z);
    s.scale.set(size, size, 1);
    this.scene.add(s);
    return s;
  }
  /** a real light — capped, because every one costs every lit pixel */
  lamp(x, y, z, color, intensity = 1.2, dist = 24) {
    if (this.lights >= 6) return null;
    this.lights++;
    const l = new THREE.PointLight(color, intensity, dist, 1.6);
    l.position.set(x, y, z);
    this.scene.add(l);
    return l;
  }
  /** flat plane carrying a texture (sign, banner, sail) */
  plane(x, y, z, w, h, yaw, texture, opts = {}) {
    const mat = opts.lit === false
      ? new THREE.MeshBasicMaterial({ map: texture, transparent: true, side: THREE.DoubleSide, toneMapped: false })
      : new THREE.MeshStandardMaterial({ map: texture, transparent: true, side: THREE.DoubleSide, roughness: .9, metalness: 0,
          emissive: opts.emissive !== undefined ? new THREE.Color(opts.emissive) : undefined,
          emissiveMap: opts.emissive !== undefined ? texture : null,
          emissiveIntensity: opts.emissiveIntensity || 1, alphaTest: .05 });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    m.position.set(x, y, z);
    m.rotation.y = yaw;
    if (opts.tilt) m.rotation.x = opts.tilt;
    m.castShadow = !!opts.shadow;
    this.scene.add(m);
    return m;
  }
  /** rising smoke from a stack */
  smoke(x, y, z, color = 0x6a6470, n = 7, scale = 1) {
    const tex = TEX.get('puff');
    const parts = [];
    for (let i = 0; i < n; i++) {
      const mat = new THREE.SpriteMaterial({ map: tex, color, transparent: true, opacity: 0, depthWrite: false });
      const s = new THREE.Sprite(mat);
      this.scene.add(s);
      parts.push({ s, t: i / n });
    }
    this.animate(dt => {
      for (const p of parts) {
        p.t += dt * .07;
        if (p.t > 1) p.t -= 1;
        const k = p.t;
        p.s.position.set(x + Math.sin(k * 5 + x) * 2.2 * k, y + k * 22 * scale, z + k * 4 * scale);
        const sz = (3 + k * 14) * scale;
        p.s.scale.set(sz, sz, 1);
        p.s.material.opacity = Math.sin(k * Math.PI) * .42;
      }
    });
  }

  /* ---------------- sky ---------------- */
  sky(o) {
    const tex = TEX.get('sky', [o.top, o.mid, o.horizon, o.below, o.stars || 0].join(','));
    const geo = new THREE.SphereGeometry(420, 48, 24);
    const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: false });
    const dome = new THREE.Mesh(geo, mat);
    this.skyTex = tex;                     // the engine also lights metal with this
    dome.renderOrder = -10;
    this.scene.add(dome);
    if (o.sun) {
      const d = new THREE.Vector3(o.sun.dir[0], o.sun.dir[1], o.sun.dir[2]).normalize().multiplyScalar(380);
      this.glowSprite(d.x, d.y, d.z, o.sun.size * 5, o.sun.color, .55);
      this.glowSprite(d.x, d.y, d.z, o.sun.size, 0xffffff, 1);
    }
    return dome;
  }
}

/* TEX.sky takes one packed key, unpack it here */
TEX.skyFromKey = TEX.sky;
TEX.sky = function (packed) {
  const [top, mid, horizon, below, stars] = String(packed).split(',').map(Number);
  return TEX.skyFromKey.call(TEX, top, mid, horizon, below, stars);
};

/* shared little helpers for decor */
const QUAD = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
function dome(b, x, y, z, r, color, sy = .45, opts = {}) {
  const geo = new THREE.SphereGeometry(r, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  const m = b._mesh(geo, b.mat(color, { tex: opts.tex, rough: opts.rough === undefined ? .5 : opts.rough,
    metal: opts.metal === undefined ? .5 : opts.metal }), {});
  m.position.set(x, y, z);
  m.scale.y = sy;
  return m;
}
function sail(b, a, c, d, color) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]], 3));
  if (g.computeVertexNormals) g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, side: THREE.DoubleSide, roughness: .95, metalness: 0 }));
  m.castShadow = true;
  b.scene.add(m);
  return m;
}

const MAPS = [
/* ================================================================ FOUNDRY */
{
  id: 'foundry', name: 'FOUNDRY', desc: 'Tight industrial lanes and catwalks',
  sky: 0x2b2026, fog: [0x2b2026, 46, 175], sun: 0xffc08a, amb: 0x2a1f18, sunDir: [30, 34, 20],
  sunI: 1.3, hemiI: .65, fill: [0x7f90c0, .22], exposure: 1.08, hemiSky: 0x5a5262,
  half: 34, lowY: -25,
  build(b) {
    b.setTheme({ tex: 'panel', cylTex: 'panel', rampTex: 'panel', groundTex: 'concrete', wallTex: 'panel',
                 wallStyle: 'solid', wallAccent: 0xd08a2a, rough: .6, metal: .35, envI: .75 });
    b.sky({ top: 0x06070c, mid: 0x1a1820, horizon: 0x6a3e2a, below: 0x1a1414, stars: 90,
            sun: { dir: [30, 7, 20], color: 0xff8a40, size: 34 } });
    b.ground(420, 0x55575d);
    b.walls(34, 9, 0x454c5c);
    const S = 0x4a5468, A = 0x58647a, R = 0x6a3a28;
    // central block w/ ramps + rooftop
    b.box(0, 0, 0, 14, 4.5, 14, A, { accent: 0xe0a030 });
    b.ramp(0, 11.5, 9, 6, 4.5, -Math.PI / 2, S, 10);   // climbs toward the block (was backwards)
    b.ramp(0, -11.5, 9, 6, 4.5, Math.PI / 2, S, 10);     // 10 steps: 0.45m rises you can walk up
    b.box(0, 4.5, 0, 4, 2.6, 4, R, { tex: 'concrete' });                    // rooftop cover
    // corner crate stacks
    b.tanks = [];
    for (const [sx, sz] of QUAD) {
      b.box(sx * 22, 0, sz * 22, 6, 3, 6, S);
      b.box(sx * 22, 3, sz * 19, 3, 2.4, 3, R, { tex: 'concrete' });
      b.box(sx * 26, 0, sz * 14, 3, 5.5, 8, A, { accent: 0x2f6fb0 });
      /* the two far tanks used to stand on the catwalk ramps and block them halfway up */
      const tx = sz < 0 ? sx * 28.5 : sx * 13, tz = sz < 0 ? -29.5 : 27;
      b.cyl(tx, 0, tz, 1.9, 6.5, 0x46606a, 20, { metal: .6 });
      b.tanks.push([tx, tz]);
    }
    // mid lane cover
    for (const s of [-1, 1]) {
      b.box(s * 11, 0, 0, 2.5, 2.2, 9, S);
      b.box(0, 0, s * 20, 11, 1.6, 2.5, S, { tex: 'concrete' });
      b.box(s * 29, 0, 11, 3, 7, 6, A);     // kept clear of the side spawns
      b.box(s * 29, 0, -11, 3, 7, 6, A);
    }
    // catwalk bridge
    b.box(0, 7, -27, 26, .7, 4, 0x6a7690, { metal: .6 });
    /* the catwalk ramps used to run 2.5m underneath the deck, so the top was under a ceiling.
       Now each one ends at the deck's edge and rises to its surface. */
    b.ramp(-18.5, -27, 11, 4, 7.7, 0, S, 16);
    b.ramp(18.5, -27, 11, 4, 7.7, Math.PI, S, 16);
  },
  decorate(b) {
    const STEEL = 0x707a8c, DARK = 0x272b33, WARM = 0xffb06a, HAZ = 0xe8a630, RUST = 0x7c4630;

    /* --- floor markings (flat — you walk straight over them) --- */
    const paint = (x, z, sx, sz, c = HAZ) => b.deco(x, 0, z, sx, .02, sz, c, { tex: null, rough: .65, metal: 0, noShadow: true });
    paint(0, 7.35, 15.4, .5); paint(0, -7.35, 15.4, .5); paint(7.35, 0, .5, 15.4); paint(-7.35, 0, .5, 15.4);
    for (const s of [-1, 1]) { paint(s * 17, 0, .25, 60); paint(0, s * 25.5, 30, .25); }
    for (const s of [-1, 1]) b.deco(0, 0, s * 16.4, 6, .03, .8, HAZ, { tex: 'hazard', accent: 0x14161b, noShadow: true });
    for (let i = 0; i < 16; i++) {
      b.disc(U.rand(-31, 31), 0, U.rand(-31, 31), U.rand(.7, 2.4), 0x101115,
             { opacity: U.rand(.35, .6), sx: U.rand(.8, 1.4), sz: U.rand(.6, 1.2) });
    }

    /* --- the truss overhead: well above anyone's head --- */
    for (const gz of [-27, -14, 0, 14]) {
      b.deco(0, 11.2, gz, 72, .9, .32, STEEL, { tex: 'panel', metal: .65 });
      b.deco(0, 11.05, gz, 72, .14, 1.0, STEEL, { tex: 'panel', metal: .65 });
      b.deco(0, 12.05, gz, 72, .14, 1.0, STEEL, { tex: 'panel', metal: .65 });
    }
    for (const gx of [-20, 20]) b.deco(gx, 12.2, 0, .5, .7, 72, STEEL, { tex: 'panel', metal: .65 });
    for (const gz of [-27, -14, 0, 14]) for (const s of [-1, 1]) {
      b.deco(s * 36, 0, gz, 1.2, 12.3, 1.2, STEEL, { tex: 'panel', metal: .65 });       // outside the wall
    }

    /* --- hanging work lamps; four of them cast real light --- */
    [[-12, -14], [12, -14], [-12, 14], [12, 14], [-22, 0], [22, 0]].forEach(([lx, lz], i) => {
      b.pipe({ x: lx, y: 11.05, z: lz }, { x: lx, y: 9.4, z: lz }, .035, DARK);
      b.deco(lx, 9.08, lz, 1.7, .34, .8, DARK, { tex: 'panel', metal: .5 });
      b.glow(lx, 9.04, lz, 1.5, .06, .62, WARM, 2.4);
      b.glowSprite(lx, 8.85, lz, 3.4, WARM, .45);
      if (i < 4) b.lamp(lx, 8.5, lz, WARM, 1.5, 28);
    });

    /* --- pipe runs on every wall, all above head height --- */
    const W = 32.55;
    const runs = [[-W, -W, W, -W], [-W, W, W, W], [-W, -W, -W, W], [W, -W, W, W]];
    for (const [ax, az, bx, bz] of runs) {
      b.pipe({ x: ax, y: 3.9, z: az }, { x: bx, y: 3.9, z: bz }, .27, RUST, { metal: .5, rough: .55 });
      b.pipe({ x: ax, y: 4.6, z: az }, { x: bx, y: 4.6, z: bz }, .15, 0x627086);
      b.pipe({ x: ax, y: 7.7, z: az }, { x: bx, y: 7.7, z: bz }, .34, 0x3e4656);
      const n = 9;
      for (let i = 1; i < n; i++) {                                      // brackets
        const t = i / n, px = ax + (bx - ax) * t, pz = az + (bz - az) * t;
        b.deco(px, 3.5, pz, .3, 4.6, .3, DARK, { tex: null, metal: .6, rough: .5 });
      }
    }
    for (const [cx, cz] of QUAD) {                                       // risers joining the runs
      b.pipe({ x: cx * W, y: 3.9, z: cz * W }, { x: cx * W, y: 9, z: cz * W }, .27, RUST, { metal: .5, rough: .55 });
    }

    /* --- vents and service panels set into the walls --- */
    for (const t of [-24, -8, 8, 24]) {
      for (const [nx, nz, yaw] of [[t, -33.02, 0], [t, 33.02, 0], [-33.02, t, Math.PI / 2], [33.02, t, Math.PI / 2]]) {
        b.rdeco(nx, 5.4, nz, 2.4, 1.4, .1, yaw, 0x2a3039, { tex: 'panel', metal: .5 });
        for (let k = 0; k < 4; k++) b.rdeco(nx, 5.58 + k * .28, nz, 2.1, .07, .16, yaw, 0x12151a, { tex: null });
      }
    }

    /* --- a lit sign over the catwalk --- */
    b.plane(0, 6.2, -32.92, 6.6, 1.65, 0, TEX.get('sign', 'SECTOR 07', 0xffa640), { lit: false });
    b.lamp(0, 6.2, -31.5, 0xff9a40, .7, 12);

    /* --- barrels on the high crates (out of reach) --- */
    const barrel = [0x8a3826, 0x2f5a8a, 0x8a7826];
    for (const [sx, sz] of QUAD) {
      [[-1.3, 2.2], [.3, 2.4], [1.7, 1.7]].forEach(([ox, oz], i) =>
        b.cdeco(sx * 22 + ox, 3, sz * (22 + oz), .45, 1.15, barrel[i], 14, { tex: 'panel', metal: .45 }));
      b.cdeco(sx * 26 + .5, 5.5, sz * 16.5, .45, 1.15, barrel[0], 14, { tex: 'panel', metal: .45 });
      b.cdeco(sx * 26 - .6, 5.5, sz * 16.9, .45, 1.15, barrel[1], 14, { tex: 'panel', metal: .45 });
    }

    /* --- storage tanks: steel bands, domed caps, a warning light --- */
    for (const [tx, tz] of b.tanks) {
      for (const by of [1.1, 3.3, 5.5]) b.cdeco(tx, by, tz, 1.95, .22, 0x353a44, 20, { tex: null, metal: .75, rough: .35 });
      dome(b, tx, 6.5, tz, 1.9, 0x46606a, .42, { tex: 'panel' });
      b.glow(tx, 7.25, tz, .22, .22, .22, 0xff3a24, 3);
      b.glowSprite(tx, 7.4, tz, 1.4, 0xff3a24, .7);
    }

    /* --- catwalk: lit edges and hanger rods, no fake railing over a real drop --- */
    b.glow(0, 7.71, -29.02, 26, .04, .1, HAZ, 1.8);
    b.glow(0, 7.71, -24.98, 26, .04, .1, HAZ, 1.8);
    for (let x = -12; x <= 12; x += 4) {
      b.pipe({ x, y: 7.7, z: -29.12 }, { x, y: 10.6, z: -29.12 }, .03, DARK);
      b.pipe({ x, y: 7.7, z: -24.88 }, { x, y: 10.6, z: -24.88 }, .03, DARK);
    }
    b.deco(0, 6.75, -27, 26, .25, 3.4, DARK, { tex: 'panel', metal: .6 });     // underside framing

    /* --- the central block: lit trim around the roof edge --- */
    b.glow(0, 4.47, 7.02, 14, .05, .06, HAZ, 1.5); b.glow(0, 4.47, -7.02, 14, .05, .06, HAZ, 1.5);
    b.glow(7.02, 4.47, 0, .06, .05, 14, HAZ, 1.5); b.glow(-7.02, 4.47, 0, .06, .05, 14, HAZ, 1.5);

    /* --- the city beyond the walls --- */
    const stacks = [[-52, -48, 2.6, 44], [-38, -64, 2.2, 34], [50, -56, 3, 48], [64, 18, 2.4, 38], [-62, 28, 2.8, 41], [28, 64, 2.2, 31]];
    for (const [x, z, r, h] of stacks) {
      b.cdeco(x, 0, z, r, h, 0x4c4442, 16, { tex: 'concrete' });
      b.cdeco(x, h * .82, z, r * 1.06, 1.1, 0x8a2a20, 16, { tex: null, rough: .6, metal: 0 });
      b.glow(x, h + .05, z, .5, .5, .5, 0xff3020, 3);
      b.glowSprite(x, h + .6, z, 5, 0xff3020, .75);
      b.smoke(x, h + 1, z, 0x5c545a, 6, 1.4);
    }
    const blocks = [[-56, -10, 22, 18, 14], [56, -28, 18, 24, 16], [-30, 56, 26, 14, 12],
                    [40, 50, 16, 20, 22], [0, -62, 30, 16, 18], [-62, -42, 14, 26, 14], [58, 46, 14, 30, 14]];
    for (const [x, z, sx, sy, sz] of blocks) {
      b.deco(x, 0, z, sx, sy, sz, 0x363a44, { tex: 'windows', accent: 0xffbf6a, tile: 7, selfLit: .9, metal: .1 });
      b.deco(x, sy, z, sx + .4, .5, sz + .4, 0x24272e, { tex: null });
    }

    b.ambient({ count: 260, color: 0xffd9a8, size: .07, area: 32, yMin: .2, yMax: 10.5,
                drift: [.18, .05, .1], opacity: .55, additive: true });
  },
  spawns: [
    { x: 0, z: 29, yaw: Math.PI },  { x: 0, z: -29, yaw: 0 },
    { x: 29, z: 0, yaw: -Math.PI / 2 }, { x: -29, z: 0, yaw: Math.PI / 2 },
  ],
},
/* ================================================================ DUNES */
{
  id: 'dunes', name: 'DUNES', desc: 'Open sightlines, scattered rock cover',
  sky: 0xe6cfa4, fog: [0xe8d2a8, 80, 300], sun: 0xfff0d4, amb: 0xc9a06a, sunDir: [-40, 60, 25],
  sunI: 1.65, hemiI: .8, fill: [0x9ab4e0, .25], exposure: .86, hemiSky: 0xb8d0ee,
  half: 44, lowY: -25,
  build(b) {
    b.setTheme({ tex: 'rock', cylTex: 'rock', rampTex: 'stone', groundTex: 'sand', wallTex: 'stone',
                 wallStyle: 'solid', rough: .95, metal: 0, envI: .45 });
    b.sky({ top: 0x2a68b8, mid: 0x7fb0de, horizon: 0xf4dfb8, below: 0xd9b98c,
            sun: { dir: [-40, 60, 25], color: 0xfff0c0, size: 24 } });
    b.ground(520, 0xdcb27a);
    b.walls(44, 8, 0xc9a474);
    const R1 = 0xb48c5c, R2 = 0xa07c50, R3 = 0xd0ae7c;
    // big central mesa with two ramps
    b.cyl(0, 0, 0, 9, 5, R1, 18);
    b.ramp(0, 13, 10, 7, 5, -Math.PI / 2, R2, 11);       // climbs toward the mesa (was backwards)
    b.ramp(0, -13, 10, 7, 5, Math.PI / 2, R2, 11);       // 11 steps: walkable rises
    b.box(0, 5, 0, 5, 2, 5, R3, { tex: 'stone' });
    // rock clusters — the collider is the old cylinder; what you see is a boulder over it
    const rocks = [[20,16,4.2,6],[ -20,16,3.4,4.6],[20,-16,3.8,5.4],[-20,-16,4.6,7],
                   [27,0,3.2,4.2],[-27,0,3.2,4.2],[0,27,3.6,5],[0,-27,3.6,5],
                   [14,30,2.4,3.2],[-14,30,2.4,3.2],[14,-30,2.4,3.2],[-14,-30,2.4,3.2],
                   [30,28,2.8,4],[-30,28,2.8,4],[30,-28,2.8,4],[-30,-28,2.8,4]];
    b.rockSpots = [];
    for (const [x, z, r, h] of rocks) {
      b.cyl(x, 0, z, r, h, R2, 7, { invisible: true });
      b.cyl(x + r * .6, 0, z - r * .5, r * .55, h * .6, R3, 6, { invisible: true });
      b.rockSpots.push([x, z, r, h], [x + r * .6, z - r * .5, r * .55, h * .6]);
    }
    // ruined walls
    for (const s of [-1, 1]) {
      b.rbox(s * 24, 0, 0, 14, 3.4, 1.6, Math.PI / 2, R3, { tex: 'stone' });
      b.rbox(0, 0, s * 20, 16, 2.6, 1.6, 0, R3, { tex: 'stone' });
      b.rbox(s * 12, 0, s * 8, 9, 4.2, 1.4, Math.PI / 4, R1, { tex: 'stone' });
    }
  },
  decorate(b) {
    const SAND = 0xdcb27a, STONE = 0xd0ae7c, DARKSTONE = 0x9c7c58;

    /* --- boulders drawn over each rock collider --- */
    for (const [x, z, r, h] of b.rockSpots) {
      const col = r > 3 ? 0xa07c50 : 0xb8946a;
      b.rock(x, h * .45, z, r * .93, col, (h * .55) / (r * .93), { jitter: [.86, 1.07] });
      b.rock(x, .02, z, r * 1.12, SAND, .06, { tex: 'sand', jitter: [.92, 1.05] });       // low drift at the base
    }
    /* --- the mesa: a rough rim and a low rubble skirt --- */
    for (let i = 0; i < 22; i++) {
      const a = i / 22 * Math.PI * 2, rr = U.rand(9.1, 9.8);
      if (Math.abs(Math.sin(a)) > .93) continue;                         // keep the ramps clear
      b.rock(Math.cos(a) * rr, .02, Math.sin(a) * rr, U.rand(.25, .5), 0xa88458, .45);      // step-over rubble
    }
    b.disc(0, 5, 0, 8.9, 0xc49a68, { tex: 'sand' });                     // windblown sand on top

    /* --- the ruins: broken tops (unreachable) and fallen blocks --- */
    for (const s of [-1, 1]) {
      for (let k = -2; k <= 2; k++) {
        if (Math.random() < .35) continue;
        b.deco(s * 24, 3.4, k * 2.7, 1.6, U.rand(.4, 1.6), 1.3, STONE, { tex: 'stone' });
      }
      for (let k = -3; k <= 3; k++) {
        if (Math.random() < .4) continue;
        b.deco(k * 2.2, 2.6, s * 20, 1.4, U.rand(.3, 1.2), 1.6, STONE, { tex: 'stone' });
      }
      /* an urn or two on the wall tops */
      urn(b, s * 24, 3.4, s * 4.2, 0xb05a32);
      urn(b, s * 13.77, 4.2, s * 6.23, 0x9c4c2c);              // on the diagonal wall's top
    }
    for (let i = 0; i < 16; i++) {                                       // rubble at the foot of the ruins
      const s = i % 2 ? 1 : -1, side = i % 4 < 2 ? 1 : -1;
      b.rock(s * 24 + side * U.rand(1.1, 2.3), .02, U.rand(-7, 7), U.rand(.18, .36), DARKSTONE, .5, { tex: 'stone' });
    }

    /* --- the arena wall: crenellations and pilasters --- */
    const H = 44;
    for (let t = -42; t <= 42; t += 3) {
      for (const [x, z] of [[t, -H], [t, H], [-H, t], [H, t]]) {
        b.deco(x, 8.5, z, 1.3, 1, 1.3, STONE, { tex: 'stone' });
      }
    }
    for (let t = -36; t <= 36; t += 12) {
      for (const [x, z] of [[t, -43.3], [t, 43.3], [-43.3, t], [43.3, t]]) {
        b.cdeco(x, 0, z, .5, 8, 0xe2c28e, 12, { tex: 'stone' });
        b.deco(x, 7.5, z, 1.4, .5, 1.4, 0xe2c28e, { tex: 'stone' });
      }
    }

    /* --- shade sails strung high across the corners --- */
    const sails = [0xb4583c, 0xe6d8bc, 0x3c7480, 0xe6d8bc];
    QUAD.forEach(([sx, sz], i) => {
      const cx = sx * 43, cz = sz * 43;
      sail(b, [cx, 8.4, cz], [cx - sx * 14, 7.2, cz], [cx, 7.2, cz - sz * 14], sails[i]);
    });

    /* --- the world beyond: dunes and buttes on the horizon, a few palms --- */
    for (let i = 0; i < 14; i++) {
      const a = i / 14 * Math.PI * 2 + U.rand(-.2, .2), r = U.rand(20, 34), d = U.rand(50 + r, 125);
      const g = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12),
        b.mat(SAND, { tex: 'sand', rough: 1, metal: 0, bump: .4 }));
      g.position.set(Math.cos(a) * d, -r * .08, Math.sin(a) * d);
      g.scale.set(r, r * U.rand(.16, .26), r * U.rand(.7, 1));
      g.rotation.y = a;
      g.receiveShadow = true;
      b.scene.add(g);
    }
    for (const [x, z, r, h] of [[-110, -60, 22, 34], [95, -95, 30, 26], [130, 40, 18, 40], [-80, 110, 26, 30], [40, 140, 20, 22]]) {
      b.rock(x, h * .4, z, r, 0xb07a4c, h / (r * 1.6), { jitter: [.8, 1.12] });
    }
    for (const [x, z] of [[-52, -50], [-58, -40], [54, 52], [60, 44], [-56, 56], [50, -56]]) palm(b, x, z);

    b.ambient({ count: 340, color: 0xf2dcac, size: .05, area: 44, yMin: .1, yMax: 3.2,
                drift: [5.5, .15, 1.4], opacity: .55 });
  },
  spawns: [
    { x: 0, z: 38, yaw: Math.PI }, { x: 0, z: -38, yaw: 0 },
    { x: 38, z: 0, yaw: -Math.PI / 2 }, { x: -38, z: 0, yaw: Math.PI / 2 },
  ],
},
/* ================================================================ SKYFORT */
{
  id: 'skyfort', name: 'SKYFORT', desc: 'Floating platforms. The fall kills.',
  sky: 0x0b1226, fog: [0x0e1532, 100, 380], sun: 0xc8dcff, amb: 0x4c3c90, sunDir: [20, 70, -30],
  sunI: 1.6, hemiI: .9, fill: [0x9a6cff, 1.1], fillBelow: true, exposure: 1.18, hemiSky: 0x4e5e9e,
  half: 70, lowY: -14, voidDeath: true, noGround: true, previewDist: 46,
  build(b) {
    b.setTheme({ tex: 'panel', rough: .45, metal: .55, envI: 1.3 });
    b.sky({ top: 0x020309, mid: 0x0a1030, horizon: 0x2c2f70, below: 0x2a1e54, stars: 950 });   // the abyss glows
    const P = 0x3c4a6e, E = 0x5c6d96;
    b.plats = [];
    const plat = (x, y, z, sx, sz) => {
      b.box(x, y, z, sx, 1, sz, P, { metal: .6 });
      /* deck plating, now flush with where you actually stand (it used to float 18cm above your feet) */
      b.box(x, y + .825, z, sx + .02, .18, sz + .02, 0x26304a,
            { ghost: true, noShadow: true, tex: 'tile', accent: 0x45d7ff, rough: .35, metal: .5 });
      b.plats.push([x, y, z, sx, sz]);
    };
    // central hub
    plat(0, 0, 0, 22, 22);
    b.box(0, 1, 0, 6, 3.4, 6, E, { accent: 0x45d7ff });
    for (const s of [-1, 1]) { b.box(s * 8, 1, 0, 2, 2.2, 10, E); b.box(0, 1, s * 8, 10, 2.2, 2, E); }
    // four outer pads + connecting bridges
    b.pads = [[0, 34], [0, -34], [34, 0], [-34, 0]];
    for (const [px, pz] of b.pads) {
      plat(px, 2, pz, 16, 16);
      const dx = px ? Math.sign(px) : 0, dz = pz ? Math.sign(pz) : 0;
      b.box(px + dx * 5, 3, pz + dz * 5, 4, 2.4, 4, E, { accent: 0x9a6aff });   // pushed to the outer edge
      plat(px - dx * 13, 1, pz - dz * 13, dx ? 12 : 5, dz ? 12 : 5);
    }
    // diagonal mini pads
    for (const [sx, sz] of QUAD) {
      plat(sx * 21, 5, sz * 21, 9, 9);
      b.box(sx * 21, 6, sz * 21, 2.4, 2.4, 2.4, E);
    }
    // high sniper spire
    plat(0, 11, 0, 7, 7);
    for (const s of [-1, 1]) plat(s * 11, 8, 0, 9, 4);
    // (the old glowing beacons stood exactly on the spawn points — gone; see the pylons below)
  },
  decorate(b) {
    const CYAN = 0x45d7ff, VIOLET = 0x9a6aff, HULL = 0x5a668e;
    let T = 0;
    b.animate(dt => { T += dt; });

    /* --- every platform: lit deck edges, and a tapered hull with a thruster underneath --- */
    const thrusters = [];
    for (const [x, y, z, sx, sz] of b.plats) {
      const ty = y + 1.006;
      b.glow(x, ty, z - sz / 2 + .07, sx, .03, .12, CYAN, 1.3);
      b.glow(x, ty, z + sz / 2 - .07, sx, .03, .12, CYAN, 1.3);
      b.glow(x - sx / 2 + .07, ty, z, .12, .03, sz, CYAN, 1.3);
      b.glow(x + sx / 2 - .07, ty, z, .12, .03, sz, CYAN, 1.3);

      const depth = Math.min(sx, sz) * (y > 4 ? .34 : .72);        // raised platforms: shallow, so they do not loom
      const geo = new THREE.CylinderGeometry(.7071, .7071 * .2, 1, 4, 1);
      if (geo.rotateY) geo.rotateY(Math.PI / 4);                  // square cross-section, axis-aligned
      const hull = b._mesh(geo, b.mat(HULL, { tex: 'panel', metal: .35, rough: .5, flat: true }), {});
      hull.scale.set(sx, depth, sz);
      hull.position.set(x, y - depth / 2, z);
      b.glow(x, y - depth - .3, z, sx * .16, .3, sz * .16, CYAN, 3);
      thrusters.push(b.glowSprite(x, y - depth - .9, z, Math.min(sx, sz) * .7, CYAN, .7));
    }
    b.animate(() => thrusters.forEach((s, i) => { s.material.opacity = .45 + .25 * Math.sin(T * 2.4 + i * 1.7); }));

    /* --- pylons on the pad-edge blocks, pulsing --- */
    const orbs = [];
    for (const [px, pz] of b.pads) {
      const dx = px ? Math.sign(px) : 0, dz = pz ? Math.sign(pz) : 0;
      const cx = px + dx * 5, cz = pz + dz * 5;
      b.pipe({ x: cx, y: 5.4, z: cz }, { x: cx, y: 8.8, z: cz }, .09, 0x8a96b4);
      b.glow(cx, 8.8, cz, .36, .36, .36, VIOLET, 3);
      orbs.push(b.glowSprite(cx, 9, cz, 3, VIOLET, .8));
    }
    b.animate(() => orbs.forEach((s, i) => { const k = 2.6 + Math.sin(T * 3 + i) * .6; s.scale.set(k, k, 1); }));

    /* --- a holographic ring turning above the hub --- */
    const ringMat = new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: .75, toneMapped: false });
    const r1 = new THREE.Mesh(new THREE.TorusGeometry(2.6, .05, 6, 64), ringMat);
    const r2 = new THREE.Mesh(new THREE.TorusGeometry(1.9, .04, 6, 64), ringMat);
    r1.position.set(0, 7.4, 0); r2.position.set(0, 7.4, 0);
    b.scene.add(r1, r2);
    b.glowSprite(0, 7.4, 0, 5, CYAN, .35);
    b.animate(dt => { r1.rotation.x = 1.2 + Math.sin(T * .5) * .2; r1.rotation.z += dt * .6; r2.rotation.y += dt * 1.1; r2.rotation.x = .4; });

    /* --- energy conduits running under the bridges --- */
    for (const [px, pz] of b.pads) {
      const dx = px ? Math.sign(px) : 0, dz = pz ? Math.sign(pz) : 0;
      b.pipe({ x: dx * 10, y: -.7, z: dz * 10 }, { x: dx * 27, y: 1.2, z: dz * 27 }, .16, CYAN,
             { emissive: CYAN, emissiveIntensity: 1.6, glow: true, metal: 0 });
    }

    /* --- rocks drifting in the void --- */
    const drift = [];
    for (let i = 0; i < 20; i++) {
      const a = Math.random() * Math.PI * 2, d = U.rand(58, 140), y0 = U.rand(-48, 26);
      const m = b.rock(Math.cos(a) * d, y0, Math.sin(a) * d, U.rand(1.4, 6.5), 0x5a5c78, U.rand(.7, 1.1), { spin: true });
      drift.push({ m, y0, ph: Math.random() * 6, sp: U.rand(.12, .32) });
      if (i % 3 === 0) b.glowSprite(m.position.x, m.position.y + 2, m.position.z, 3, VIOLET, .5);
    }
    b.animate(dt => drift.forEach(k => {
      k.m.position.y = k.y0 + Math.sin(T * k.sp + k.ph) * 1.4;
      k.m.rotation.y += dt * k.sp * .35;
    }));

    /* --- the abyss: two cloud decks drifting at different speeds, far below --- */
    const cloudTex = TEX.get('clouds');
    const deck = (y, size, color, op, speed) => {
      const mat = new THREE.MeshBasicMaterial({ map: cloudTex, color, transparent: true, opacity: op, depthWrite: false });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
      m.rotation.x = -Math.PI / 2; m.position.y = y;
      b.scene.add(m);
      return { m, speed };
    };
    const decks = [deck(-62, 1100, 0x8a96d8, .5, .005), deck(-90, 1400, 0x4a3a8a, .6, -.003)];
    b.animate(dt => decks.forEach(d => { if (d.m.material.map) d.m.material.map.offset.x += dt * d.speed; }));

    /* --- a ringed giant hanging in the sky --- */
    const pl = new THREE.Mesh(new THREE.SphereGeometry(38, 48, 24),
      new THREE.MeshBasicMaterial({ map: TEX.get('planet', 0xc08a6a, 0x6a4a6a), fog: false }));
    pl.position.set(-290, 150, -300);
    pl.rotation.z = .35;
    b.scene.add(pl);
    const ring = new THREE.Mesh(new THREE.RingGeometry(50, 74, 96),
      new THREE.MeshBasicMaterial({ color: 0xc9a88a, transparent: true, opacity: .35, side: THREE.DoubleSide, fog: false }));
    ring.position.copy(pl.position);
    ring.rotation.set(-1.15, .2, .35);
    b.scene.add(ring);

    b.ambient({ count: 260, color: 0x8fe9ff, size: .09, area: 50, yMin: -6, yMax: 15,
                drift: [0, .4, 0], opacity: .7, additive: true });
  },
  spawns: [
    { x: 0, z: 34, yaw: Math.PI, y: 3 }, { x: 0, z: -34, yaw: 0, y: 3 },
    { x: 34, z: 0, yaw: -Math.PI / 2, y: 3 }, { x: -34, z: 0, yaw: Math.PI / 2, y: 3 },
  ],
},
/* ================================================================ COLOSSEUM */
{
  id: 'colosseum', name: 'COLOSSEUM', desc: 'A round pit with a king-of-the-hill tower',
  sky: 0x3a2438, fog: [0x4c2c3a, 75, 270], sun: 0xffb27a, amb: 0x5a3a28, sunDir: [-25, 40, -35],
  sunI: 1.5, hemiI: .72, fill: [0x8a6ad0, .32], exposure: 1.15, hemiSky: 0x7a5a8c,
  half: 38, lowY: -25, previewDist: 27,
  build(b) {
    b.setTheme({ tex: 'stone', cylTex: 'stone', rampTex: 'stone', groundTex: 'sand', rough: .9, metal: 0, envI: .6 });
    b.sky({ top: 0x120a22, mid: 0x3c2252, horizon: 0xec844c, below: 0x2a1a20, stars: 320,
            sun: { dir: [-25, 8, -35], color: 0xff9050, size: 38 } });
    b.ground(420, 0xbc8a5c);
    const W = 0x9c8472, S = 0xb49a86;
    /* The arena wall: a sealed ring of colliders under a continuous drawn wall.
       It used to be 28 radial fins with 6m gaps — you could walk out between them. */
    for (let i = 0; i < 96; i++) {
      const a = i / 96 * Math.PI * 2;
      b.solid(Math.cos(a) * 38.6, 0, Math.sin(a) * 38.6, 2.6, 10, 2.6);
    }
    for (let i = 0; i < 56; i++) {
      const a = i / 56 * Math.PI * 2;
      b.rdeco(Math.cos(a) * 38.2, 0, Math.sin(a) * 38.2, 2.4, 10, 4.4, -a, W, { tex: 'stone' });
    }
    // tiered central tower
    b.cyl(0, 0, 0, 11, 2.2, S, 48);
    b.cyl(0, 2.2, 0, 7.5, 2.2, W, 40);
    b.cyl(0, 4.4, 0, 4.2, 2.4, S, 32);
    // four ramps up the tower
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + Math.PI / 4;
      b.ramp(Math.cos(a) * 15, Math.sin(a) * 15, 11, 5.5, 2.2, a + Math.PI / 2, S, 7);
    }
    // pillars ring
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      b.cyl(Math.cos(a) * 24, 0, Math.sin(a) * 24, 2, 7.5, W, 16);
      b.box(Math.cos(a) * 30, 0, Math.sin(a) * 30, 5, 2.4, 5, S);
    }
    // scattered low cover
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + .3;
      b.rbox(Math.cos(a) * 17, 0, Math.sin(a) * 17, 4.5, 1.8, 1.6, -a, S);
    }
  },
  decorate(b) {
    const STONE = 0xb49a86, DARK = 0x2a1e24, GOLD = 0xffc94d, BRONZE = 0x9a6a3a;
    let T = 0;
    b.animate(dt => { T += dt; });

    /* --- floor: a mosaic ring around the tower --- */
    b.disc(0, 0, 0, 13.8, 0x6a5444, { tex: 'stone', seg: 64 });
    b.disc(0, .006, 0, 12.3, 0xc9a050, { seg: 64 });


    /* --- the wall's inner face: arches, a cornice, a parapet --- */
    for (let i = 0; i < 56; i++) {
      const a = i / 56 * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      b.rdeco(ca * 36.86, 9.55, sa * 36.86, .55, .5, 4.4, -a, STONE, { tex: 'stone' });     // cornice
      b.rdeco(ca * 38.2, 10, sa * 38.2, 2.8, .7, 4.4, -a, STONE, { tex: 'stone' });         // parapet
      if (i % 2) continue;
      b.rdeco(ca * 36.95, 0, sa * 36.95, .1, 4.4, 2.5, -a, DARK, { tex: null, rough: 1 });  // arch opening
      b.pipe({ x: ca * 36.9, y: 4.4, z: sa * 36.9 }, { x: ca * 37.0, y: 4.4, z: sa * 37.0 }, 1.25, DARK,
             { tex: null, rough: 1, metal: 0, seg: 20, noShadow: true });
      b.rdeco(ca * 36.93, 5.55, sa * 36.93, .14, .45, .7, -a, STONE, { tex: 'stone' });     // keystone
    }

    /* --- torches between the arches; four of them really light the sand --- */
    const flames = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 56, ca = Math.cos(a), sa = Math.sin(a);
      const x = ca * 36.6, z = sa * 36.6;
      b.pipe({ x: ca * 36.95, y: 4.9, z: sa * 36.95 }, { x, y: 5.3, z }, .07, BRONZE, { metal: .7 });
      b.cdeco(x, 5.25, z, .22, .35, BRONZE, 10, { tex: null, metal: .7, rough: .4 });
      const fl = new THREE.Mesh(new THREE.ConeGeometry(.2, .6, 8),
        new THREE.MeshBasicMaterial({ color: 0xffa040, toneMapped: false }));
      fl.position.set(x, 5.9, z);
      b.scene.add(fl);
      const sp = b.glowSprite(x, 5.95, z, 2.6, 0xff8a30, .85);
      const light = i % 2 === 0 ? b.lamp(ca * 35.6, 6, sa * 35.6, 0xff9040, 1.5, 22) : null;
      flames.push({ fl, sp, light, ph: Math.random() * 6 });
    }
    b.animate(() => flames.forEach(f => {
      const k = 1 + Math.sin(T * 11 + f.ph) * .08 + Math.sin(T * 23 + f.ph * 2) * .05;
      f.fl.scale.set(1, k, 1);
      f.sp.scale.set(2.6 * k, 2.6 * k, 1);
      if (f.light) f.light.intensity = 1.5 * k;
    }));

    /* --- banners hanging from the cornice --- */
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8 + .17, ca = Math.cos(a), sa = Math.sin(a);
      const tex = TEX.get('banner', i % 2 ? 0x2a46a0 : 0xa82a2a, GOLD);
      b.plane(ca * 36.75, 6.6, sa * 36.75, 2.2, 5.4, Math.atan2(-ca, -sa), tex, {});
      b.pipe({ x: ca * 36.8 - sa * 1.3, y: 9.35, z: sa * 36.8 + ca * 1.3 },
             { x: ca * 36.8 + sa * 1.3, y: 9.35, z: sa * 36.8 - ca * 1.3 }, .06, BRONZE, { metal: .7 });
    }

    /* --- the stands: one lathed stepped mass, and a crowd --- */
    const prof = [[39.3, 0], [39.3, 10.4]];
    const steps = 9;
    for (let k = 0; k < steps; k++) {
      const r0 = 39.3 + k * 2.1, h = 10.4 + (k + 1) * 1.55;
      prof.push([r0, h], [r0 + 2.1, h]);
    }
    prof.push([39.3 + steps * 2.1 + .4, 25.5], [39.3 + steps * 2.1 + .4, 0]);
    const lathePts = prof.map(([r, y]) => new THREE.Vector2(r, y));
    const stands = new THREE.Mesh(new THREE.LatheGeometry(lathePts, 72),
      b.mat(0x8c7462, { tex: 'stone', rough: .92, metal: 0 }));
    stands.material.side = THREE.DoubleSide;
    scaleUV(stands.geometry, 40, 7);
    stands.receiveShadow = true;
    b.scene.add(stands);

    const cloth = [0xa83a2a, 0x2a4aa0, 0xd8c8a8, 0x6a8a3a, 0x8a5a2a, 0xc8a040, 0x5a3a6a, 0xe0e0d8];
    const seats = [];
    for (let k = 0; k < steps; k++) {
      const y = 10.4 + (k + 1) * 1.55;
      for (const off of [.6, 1.5]) {                          // two rows on every tread
        const r = 39.3 + k * 2.1 + off;
        const n = Math.floor(2 * Math.PI * r / .62);
        for (let i = 0; i < n; i++) {
          if (Math.random() < .14) continue;
          const a = (i + U.rand(-.25, .25)) / n * Math.PI * 2;
          const rr = r + U.rand(-.12, .12);
          seats.push([Math.cos(a) * rr, y, Math.sin(a) * rr, a, U.rand(.85, 1.12)]);
        }
      }
    }
    if (THREE.InstancedMesh) {
      const skin = [0xf1c8a0, 0xd8a47a, 0xb07a52, 0x8a5a3a, 0x5e3a26];
      const body = new THREE.InstancedMesh(new THREE.BoxGeometry(.36, .7, .28),
        new THREE.MeshStandardMaterial({ roughness: .9, metalness: 0 }), seats.length);
      const head = new THREE.InstancedMesh(new THREE.BoxGeometry(.22, .24, .22),
        new THREE.MeshStandardMaterial({ roughness: .8, metalness: 0 }), seats.length);
      const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), scl = new THREE.Vector3();
      const col = new THREE.Color(), up = new THREE.Vector3(0, 1, 0);
      seats.forEach(([x, y, z, a, h], i) => {
        q.setFromAxisAngle(up, -a - Math.PI / 2);
        pos.set(x, y + .35 * h, z); scl.set(1, h, 1);
        mtx.compose(pos, q, scl); body.setMatrixAt(i, mtx);
        body.setColorAt(i, col.setHex(cloth[(Math.random() * cloth.length) | 0]));
        pos.set(x, y + .7 * h + .13, z); scl.set(1, 1, 1);
        mtx.compose(pos, q, scl); head.setMatrixAt(i, mtx);
        head.setColorAt(i, col.setHex(skin[(Math.random() * skin.length) | 0]));
      });
      body.castShadow = head.castShadow = false;
      b.scene.add(body, head);
      /* the crowd sways a little — cheap: nudge a slice of them each frame */
      let ci = 0;
      b.animate(() => {
        for (let n = 0; n < 60; n++) {
          ci = (ci + 1) % seats.length;
          const [x, y, z, a, h] = seats[ci];
          const bob = Math.max(0, Math.sin(T * 6 + ci)) * .12;
          q.setFromAxisAngle(up, -a - Math.PI / 2);
          pos.set(x, y + .7 * h + .13 + bob, z); scl.set(1, 1, 1);
          mtx.compose(pos, q, scl); head.setMatrixAt(ci, mtx);
        }
        head.instanceMatrix.needsUpdate = true;
      });
    }

    /* --- shade sails over the top tiers --- */
    for (let i = 0; i < 10; i++) {
      const a0 = i / 10 * Math.PI * 2, a1 = a0 + .52;
      const rOut = 58.5, rIn = 49;
      sail(b, [Math.cos(a0) * rOut, 27.5, Math.sin(a0) * rOut], [Math.cos(a1) * rOut, 27.5, Math.sin(a1) * rOut],
              [Math.cos((a0 + a1) / 2) * rIn, 24.5, Math.sin((a0 + a1) / 2) * rIn], i % 2 ? 0xe8d8b8 : 0xa83a2a);
    }

    /* --- pillars: bases and capitals; statues on the plinths --- */
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8, ca = Math.cos(a), sa = Math.sin(a);
      b.cdeco(ca * 24, 0, sa * 24, 2.12, .45, STONE, 20);
      b.deco(ca * 24, 7.5, sa * 24, 4.6, .6, 4.6, STONE, { tex: 'stone' });
      b.cdeco(ca * 24, 6.9, sa * 24, 2.06, .14, GOLD, 20, { tex: null, metal: .8, rough: .3 });
      statue(b, ca * 30, 2.4, sa * 30, Math.atan2(-ca, -sa));
    }

    /* --- the tower: gold bands, a crown, and a beam of light above the summit --- */
    b.cdeco(0, 1.88, 0, 11.03, .22, GOLD, 64, { tex: null, metal: .85, rough: .3 });
    b.cdeco(0, 4.08, 0, 7.53, .22, GOLD, 56, { tex: null, metal: .85, rough: .3 });
    b.cdeco(0, 6.48, 0, 4.23, .22, GOLD, 48, { tex: null, metal: .85, rough: .3 });
    const crown = new THREE.Mesh(new THREE.TorusGeometry(2.6, .26, 10, 48),
      new THREE.MeshStandardMaterial({ color: GOLD, metalness: .9, roughness: .25, emissive: new THREE.Color(0x6a4a10) }));
    crown.rotation.x = Math.PI / 2; crown.position.y = 9.6;
    b.scene.add(crown);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2.4, 40, 24, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: .07, side: THREE.DoubleSide,
                                    depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    beam.position.y = 26.8;
    beam.material.opacity = .045;
    b.scene.add(beam);
    b.glowSprite(0, 9.6, 0, 7, GOLD, .45);
    b.animate(dt => { crown.rotation.z += dt * .3; beam.material.opacity = .04 + Math.sin(T * 1.3) * .012; });

    b.ambient({ count: 220, color: 0xffa050, size: .08, area: 36, yMin: .5, yMax: 16,
                drift: [.1, .55, 0], opacity: .75, additive: true });
  },
  spawns: [
    { x: 0, z: 28, yaw: Math.PI }, { x: 0, z: -28, yaw: 0 },
    { x: 28, z: 0, yaw: -Math.PI / 2 }, { x: -28, z: 0, yaw: Math.PI / 2 },
  ],
},
];

/* ---------------- props used by the decor passes ---------------- */
function urn(b, x, y, z, color) {
  const pts = [[0, 0], [.22, 0], [.3, .12], [.36, .38], [.3, .62], [.17, .78], [.2, .9], [0, .9]]
    .map(([r, h]) => new THREE.Vector2(r, h));
  const m = b._mesh(new THREE.LatheGeometry(pts, 16), b.mat(color, { tex: 'concrete', rough: .8, metal: 0, bump: .15 }), {});
  m.position.set(x, y, z);
  return m;
}
function palm(b, x, z) {
  let px = x, py = 0, pz = z;
  const lean = Math.random() * Math.PI * 2, segs = 6;
  for (let i = 0; i < segs; i++) {                                  // a curving trunk
    const nx = px + Math.cos(lean) * (.25 + i * .12), nz = pz + Math.sin(lean) * (.25 + i * .12), ny = py + 1.8;
    b.pipe({ x: px, y: py, z: pz }, { x: nx, y: ny, z: nz }, .34 - i * .025, 0x7a5a3a, { tex: 'rock', metal: 0, rough: 1 });
    px = nx; py = ny; pz = nz;
  }
  for (let f = 0; f < 9; f++) {                                     // fronds
    const a = f / 9 * Math.PI * 2;
    const tip = { x: px + Math.cos(a) * 4.6, y: py - 1.6, z: pz + Math.sin(a) * 4.6 };
    const mid = { x: px + Math.cos(a) * 2.3, y: py + .5, z: pz + Math.sin(a) * 2.3 };
    b.pipe({ x: px, y: py, z: pz }, mid, .16, 0x4a7a32, { metal: 0, rough: .9 });
    b.pipe(mid, tip, .12, 0x3e6a2a, { metal: 0, rough: .9 });
  }
}
function statue(b, x, y, z, yaw) {
  const C = 0xcfc2b0, o = { tex: 'stone' };
  const g = new THREE.Group();
  const part = (sx, sy, sz, px, py, pz) => {
    const geo = new THREE.BoxGeometry(sx, sy, sz);
    tileBoxUV(geo, sx, sy, sz, 1.2);
    const m = new THREE.Mesh(geo, b.mat(C, o));
    m.position.set(px, py, pz);
    m.castShadow = true; m.receiveShadow = true;
    g.add(m);
  };
  part(1.1, .3, .9, 0, .15, 0);                      // base
  part(.34, 1.2, .38, -.2, .9, 0); part(.34, 1.2, .38, .2, .9, 0);   // legs
  part(.9, 1.1, .5, 0, 2.05, 0);                     // torso
  part(.26, .9, .28, -.6, 2.1, 0); part(.26, .9, .28, .6, 2.15, -.15);  // arms
  part(.42, .48, .42, 0, 2.88, 0);                   // head
  part(.08, 3.4, .08, .72, 2.4, -.25);               // spear
  part(.18, .5, .14, .72, 4.15, -.25);               // spearhead
  part(.12, 1.1, .9, -.78, 2.0, .1);                 // shield
  g.position.set(x, y, z);
  g.rotation.y = yaw;
  b.scene.add(g);
}

const MAP_BY_ID = {};
for (const m of MAPS) MAP_BY_ID[m.id] = m;

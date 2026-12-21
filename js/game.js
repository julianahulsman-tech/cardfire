/* ============================================================
   game.js — engine: scene, match flow, physics, combat, fx
   ============================================================ */

const TEAM_COLORS = [0x45a0ff, 0xff5c5c, 0xb36bff, 0xffc94d];
const BOT_NAMES = ['VIPER', 'ONYX', 'HALO', 'RAVEN', 'ECHO', 'KILO', 'NOVA', 'ZERO', 'RUST', 'SABLE'];

class Game {
  constructor() {
    this.canvas = document.getElementById('view');
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(78, 1, 0.08, 600);
    this.scene.add(this.camera);

    this.viewModel = buildViewModel();
    this.camera.add(this.viewModel);

    /* lights reused across maps */
    this.sun = new THREE.DirectionalLight(0xffffff, 1.05);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    const sc = this.sun.shadow.camera;
    sc.left = -55; sc.right = 55; sc.top = 55; sc.bottom = -55; sc.near = 1; sc.far = 240;
    this.scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x303848, .85);
    this.scene.add(this.hemi);

    this.arena = new THREE.Group();
    this.scene.add(this.arena);
    this.colliders = [];

    this.fighters = [];
    this.grenades = []; this.drones = []; this.fields = [];
    this.phase = 'menu';
    this.round = 1;
    this.frozen = true;

    this.ui = new UI(this);
    this.net = new Net(this);
    this.auth = true;            // am I allowed to apply damage / own the match?
    this.cardLog = [];
    this.ui.initLobby();
    this.initFx();
    this.initInput();
    this.resize();
    addEventListener('resize', () => this.resize());

    this.lastT = U.now();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /* ================= input ================= */
  initInput() {
    this.keys = {};
    this.mouse = { dx: 0, dy: 0, down: false, right: false };
    this.abilityQueue = -1;
    this.sens = 0.0022;

    addEventListener('keydown', e => {
      if (e.repeat) return;
      this.keys[e.code] = true;
      if (e.code === 'KeyQ') this.abilityQueue = 0;
      if (e.code === 'KeyE') this.abilityQueue = 1;
      if (e.code === 'KeyF') this.abilityQueue = 2;
      if (e.code === 'Escape' && this.phase !== 'menu') this.pause();
      if (['Space', 'KeyQ', 'KeyE', 'KeyF', 'Tab'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', e => { this.keys[e.code] = false; });

    this.canvas.addEventListener('mousedown', e => {
      if (this.phase === 'menu' || this.phase === 'over') return;
      if (document.pointerLockElement !== this.canvas) { this.requestLock(); return; }
      if (e.button === 0) this.mouse.down = true;
      if (e.button === 2) this.mouse.right = true;
    });
    addEventListener('mouseup', e => {
      if (e.button === 0) this.mouse.down = false;
      if (e.button === 2) this.mouse.right = false;
    });
    this.canvas.addEventListener('contextmenu', e => e.preventDefault());
    addEventListener('blur', () => { this.mouse.down = false; this.mouse.right = false; });
    addEventListener('mousemove', e => {
      if (document.pointerLockElement === this.canvas) {
        this.mouse.dx += e.movementX; this.mouse.dy += e.movementY;
      }
    });
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === this.canvas;
      if (!locked && (this.phase === 'countdown' || this.phase === 'fight')) this.pause();
    });
  }
  requestLock() {
    if (!this.canvas.requestPointerLock) return;
    try {
      const r = this.canvas.requestPointerLock();
      if (r && r.catch) r.catch(() => {});       // Chrome rejects if asked too soon
    } catch (e) { /* user will click to lock */ }
  }

  readInput() {
    if (this.paused) return this.idleInput();     // online, the match runs on behind the pause menu
    const k = this.keys;
    const inp = {
      fwd: k.KeyW || k.ArrowUp ? 1 : 0,
      back: k.KeyS || k.ArrowDown ? 1 : 0,
      left: k.KeyA || k.ArrowLeft ? 1 : 0,
      right: k.KeyD || k.ArrowRight ? 1 : 0,
      jump: k.Space ? 1 : 0,
      sprint: k.ShiftLeft || k.ShiftRight ? 1 : 0,
      fire: this.mouse.down ? 1 : 0,
      guard: this.mouse.right ? 1 : 0,
      reload: k.KeyR ? 1 : 0,
      ability: this.abilityQueue,
    };
    this.abilityQueue = -1;
    return inp;
  }

  /* ================= match flow ================= */
  startMatch(cfg) {
    if (this.net.on) this.net.leave();
    this.net.mode = 'off';
    this.auth = true;
    this.cfg = { ...cfg };
    this.winTarget = cfg.rounds;
    this.round = 1;
    this.ui.hide('#menu'); this.ui.hide('#endscreen'); this.ui.hide('#pause');

    // tear down previous fighters
    for (const f of this.fighters) {
      if (f.mesh) this.scene.remove(f.mesh);
      if (f.plate) this.scene.remove(f.plate.sprite);
    }
    this.fighters = [];

    /* ---- team layout ---- */
    const slotTeams = slotTeamsFor(cfg.mode);
    const names = U.shuffle(BOT_NAMES);
    slotTeams.forEach((ti, i) => {
      const isPlayer = (i === 0);
      this.fighters.push(new Fighter(this, {
        name: isPlayer ? 'YOU' : names[i % names.length],
        team: ti, slot: i, isPlayer,
        color: TEAM_COLORS[ti], skill: cfg.diff,
      }));
    });
    this.player = this.fighters[0];
    this.teamCount = new Set(slotTeams).size;

    this.ui.hudOn(true);
    this.loadMap(cfg.map === 'random' ? U.pick(MAPS).id : cfg.map);
    this.startRound();
    this.requestLock();
  }

  loadMap(id) {
    // clear old arena (textures are shared across maps, so only geometry + materials go)
    const seen = new Set();
    this.arena.traverse(o => {
      if (o === this.arena) return;
      if (o.geometry && o.geometry.dispose) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const mt of mats) if (mt && mt.dispose && !seen.has(mt)) { seen.add(mt); mt.dispose(); }
    });
    this.scene.remove(this.arena);
    this.arena = new THREE.Group();
    this.scene.add(this.arena);
    this.colliders = [];

    const m = MAP_BY_ID[id] || MAPS[0];
    this.map = m;
    const b = new MapBuilder(this.arena, this.colliders);
    m.build(b);                 // solids: these define collision
    if (m.decorate) m.decorate(b);   // decor: never collides

    this.scene.background = new THREE.Color(m.sky);
    this.scene.fog = new THREE.Fog(m.fog[0], m.fog[1], m.fog[2]);
    this.sun.color.setHex(m.sun);
    this.sun.intensity = m.sunI || 1.2;
    this.sun.position.set(...m.sunDir);
    this.sun.target.position.set(0, 0, 0);
    this.hemi.color.setHex(m.hemiSky !== undefined ? m.hemiSky : m.sky);    // ambient from above
    this.hemi.groundColor.setHex(m.amb);
    this.hemi.intensity = m.hemiI || .8;
    this.renderer.toneMappingExposure = m.exposure || 1.1;
    if (m.fill) {                                  // a soft counter-light so shadows are not black
      const f = new THREE.DirectionalLight(m.fill[0], m.fill[1]);
      f.position.set(-m.sunDir[0], m.fillBelow ? -60 : Math.abs(m.sunDir[1]) * .6, -m.sunDir[2]);
      this.arena.add(f);
    }
    /* image-based lighting from the map's own sky, so metal reflects something */
    if (this.envMap) { this.envMap.dispose(); this.envMap = null; }
    this.scene.environment = null;
    if (b.skyTex && THREE.PMREMGenerator) {
      try {
        this.pmrem = this.pmrem || new THREE.PMREMGenerator(this.renderer);
        const prev = b.skyTex.mapping;
        b.skyTex.mapping = THREE.EquirectangularReflectionMapping;
        this.envMap = this.pmrem.fromEquirectangular(b.skyTex).texture;
        b.skyTex.mapping = prev;
        this.scene.environment = this.envMap;
      } catch (e) { this.scene.environment = null; }
    }
    this.buildAmbient(b.ambientCfg);
    const anims = b.anims;
    this.mapTick = dt => {
      for (const fn of anims) fn(dt);
      this.tickAmbient(dt);
    };
  }

  /* floating motes / blowing sand / embers — one Points cloud per map */
  buildAmbient(cfg) {
    this.ambientCfg = cfg;
    this.ambientPts = null;
    if (!cfg || !THREE.Points) return;
    const n = cfg.count, pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = U.rand(-cfg.area, cfg.area);
      pos[i * 3 + 1] = U.rand(cfg.yMin, cfg.yMax);
      pos[i * 3 + 2] = U.rand(-cfg.area, cfg.area);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color: cfg.color, size: cfg.size, transparent: true, opacity: cfg.opacity,
      depthWrite: false, sizeAttenuation: true, map: TEX.get('glow'),
      blending: cfg.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.ambientPts = new THREE.Points(g, mat);
    this.ambientPts.frustumCulled = false;
    this.arena.add(this.ambientPts);
    this.ambientT = 0;
  }
  tickAmbient(dt) {
    const p = this.ambientPts, cfg = this.ambientCfg;
    if (!p || !cfg) return;
    this.ambientT += dt;
    const a = p.geometry.attributes.position, arr = a.array, A = cfg.area;
    const [vx, vy, vz] = cfg.drift;
    for (let i = 0; i < arr.length; i += 3) {
      arr[i] += (vx + Math.sin(this.ambientT * .7 + i) * .25) * dt;
      arr[i + 1] += (vy + Math.cos(this.ambientT * .9 + i * .3) * .08) * dt;
      arr[i + 2] += (vz + Math.cos(this.ambientT * .6 + i * .7) * .25) * dt;
      if (arr[i] > A) arr[i] -= 2 * A; else if (arr[i] < -A) arr[i] += 2 * A;
      if (arr[i + 2] > A) arr[i + 2] -= 2 * A; else if (arr[i + 2] < -A) arr[i + 2] += 2 * A;
      if (arr[i + 1] > cfg.yMax) arr[i + 1] = cfg.yMin; else if (arr[i + 1] < cfg.yMin) arr[i + 1] = cfg.yMax;
    }
    a.needsUpdate = true;
  }

  spawnPoints() {
    const sp = U.shuffle(this.map.spawns);
    const out = [];
    // keep teammates near each other, enemies apart
    const byTeam = {};
    for (const f of this.fighters) (byTeam[f.team] = byTeam[f.team] || []).push(f);
    let i = 0;
    for (const t in byTeam) {
      const base = sp[i % sp.length]; i++;
      const len = Math.hypot(base.x, base.z) || 1;
      const inx = -base.x / len, inz = -base.z / len;      // toward the middle of the map
      const sx = -inz, sz = inx;                           // and sideways from that
      byTeam[t].forEach((f, k) => {
        const side = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 3.0;
        out[f.slot] = {
          x: base.x + sx * side + inx * 1.6 * k,
          z: base.z + sz * side + inz * 1.6 * k,
          y: base.y || 0.05,
          yaw: base.yaw,
        };
      });
    }
    return out;
  }

  startRound() {
    if (this.cfg.map === 'random' && this.round > 1) this.loadMap(U.pick(MAPS).id);
    const sp = this.spawnPoints();
    for (const f of this.fighters) { f.resetForRound(sp[f.slot]); }
    if (this.net.mode === 'host') {
      this.net.toAll({ k: 'round', n: this.round, map: this.map.id, spawns: sp });
    }
    this.grenades.forEach(g => this.scene.remove(g.mesh)); this.grenades = [];
    this.drones.forEach(d => this.scene.remove(d.mesh)); this.drones = [];
    this.fields.forEach(f => this.scene.remove(f.mesh)); this.fields = [];

    this.phase = 'countdown';
    this.phaseT = 3.2;
    this.frozen = false;
    this.ui.buildHud(this.player);
    this.ui.scoreboard(this.fighters, this.winTarget, this.round);
    this.ui.msg('ROUND ' + this.round, this.map.name, 2.2);
  }

  onDeath(f) {
    if (this.phase !== 'fight') return;
    if (!this.auth) { if (f.isPlayer) this.ui.msg('ELIMINATED', 'spectating…', 2.4); return; }
    const teamsAlive = new Set(this.fighters.filter(x => x.alive).map(x => x.team));
    if (f.isPlayer) this.ui.msg('ELIMINATED', 'spectating…', 2.4);
    if (teamsAlive.size <= 1) {
      const winner = [...teamsAlive][0];
      this.endRound(winner === undefined ? -1 : winner);
    }
  }

  endRound(winnerTeam) {
    this.phase = 'roundover';
    this.phaseT = 2.6;
    this.winnerTeam = winnerTeam;
    if (this.net.mode === 'host') this.net.toAll({ k: 'rend', w: winnerTeam });
    if (winnerTeam >= 0) {
      for (const f of this.fighters) if (f.team === winnerTeam) f.score++;
      const won = this.player.team === winnerTeam;
      const nm = this.fighters.find(f => f.team === winnerTeam);
      this.ui.msg(won ? 'ROUND WON' : 'ROUND LOST',
        this.teamCount > 2 || this.cfg.mode === '2v2'
          ? (won ? 'your team takes it' : (nm ? nm.name + "'s side takes it" : '')) : '', 2.5);
    } else {
      this.ui.msg('DRAW', '', 2.5);
    }
    this.ui.scoreboard(this.fighters, this.winTarget, this.round);
  }

  /* draft: winners get 1 card, losers get 2 (comeback) */
  beginDraft() {
    this.clearPause();
    this.phase = 'draft';
    this.cardLog = [];
    if (document.pointerLockElement) document.exitPointerLock();

    const picksFor = f => (f.team === this.winnerTeam ? 1 : 2);
    if (this.net.mode === 'host') this.net.hostBeginDraft(this.winnerTeam);
    // bots pick immediately; humans elsewhere pick for themselves
    for (const f of this.fighters) {
      if (f.isPlayer || f.netId) continue;
      for (let i = 0; i < picksFor(f); i++) {
        const hand = draftHand(f, 3);
        if (hand.length) this.giveCard(f, f.ai ? f.ai.pickCard(hand) : U.pick(hand));
      }
    }
    this.playerPicks = picksFor(this.player);
    this.nextPlayerPick();
  }

  nextPlayerPick() {
    if (this.phase !== 'draft') return;            // time ran out between two picks
    if (this.playerPicks <= 0) { this.afterDraft(); return; }
    const total = (this.player.team === this.winnerTeam ? 1 : 2);
    const n = total - this.playerPicks + 1;
    const hand = draftHand(this.player, 3);
    if (!hand.length) { this.afterDraft(); return; }
    const won = this.player.team === this.winnerTeam;
    this.ui.showDraft(hand, this.player,
      won ? 'ROUND WON' : 'ROUND LOST',
      total > 1 ? `Choose upgrade ${n} of ${total} — losing a round earns an extra card`
                : 'Choose one upgrade',
      card => {
        this.giveCard(this.player, card);
        this.playerPicks--;
        this.ui.buildHud(this.player);
        setTimeout(() => this.nextPlayerPick(), 120);
      });
  }

  afterDraft() {
    if (this.net.mode === 'host' && this.net.awaitPicks.size > 0 && U.now() < this.net.draftDeadline) {
      this.pendingNextRound = true;
      this.ui.draftWaiting('Waiting for the other players…');
      return;
    }
    this.hostFinishDraft();
  }

  hostFinishDraft() {
    this.pendingNextRound = false;
    if (this.net.mode === 'host') {
      for (; this.playerPicks > 0; this.playerPicks--) {     // I ran out of time myself
        const h = draftHand(this.player, 1);
        if (h.length) this.giveCard(this.player, h[0]);
      }
      this.net.draftOpen = false;                            // nothing more may be applied
      for (const netId of [...this.net.awaitPicks]) {        // never picked -> pick for them
        const f = this.fighterByNet(netId);
        const owed = this.net.picksLeft[netId] || 1;
        if (f) {
          for (let i = 0; i < owed; i++) {
            const h = draftHand(f, 1);
            if (h.length) this.giveCard(f, h[0]);
          }
        }
        this.net.picksLeft[netId] = 0;
        this.net.awaitPicks.delete(netId);
      }
      this.net.toAll({ k: 'cards', list: this.cardLog });
      this.cardLog = [];
    }
    this.ui.hide('#draft');
    const champ = this.fighters.find(f => f.score >= this.winTarget);
    if (champ) { this.endMatch(champ.team); return; }
    this.round++;
    this.startRound();
    this.requestLock();
  }

  endMatch(team) {
    this.clearPause();
    if (this.net.mode === 'host') this.net.toAll({ k: 'mend', team });
    this.phase = 'over';
    this.frozen = true;
    if (document.pointerLockElement) document.exitPointerLock();
    this.ui.hudOn(false);
    this.ui.showEnd(this.fighters, this.player.team === team, this.winTarget);
  }

  pause() {
    if (this.phase === 'menu' || this.phase === 'over' || this.phase === 'draft') return;
    if (this.paused) return;
    this.paused = true;
    document.getElementById('pausehint').textContent = this.net.on
      ? 'The match is still going. Click resume to get back in.' : 'Click to resume';
    this.ui.show('#pause');
    if (document.pointerLockElement) document.exitPointerLock();
  }
  resume() {
    this.paused = false;
    this.ui.hide('#pause');
    this.requestLock();
  }
  clearPause() {
    this.paused = false;
    this.ui.hide('#pause');
  }
  quitToMenu() {
    if (this.net.on) this.net.leave();
    this.auth = true;
    this.paused = false;
    this.phase = 'menu';
    this.frozen = true;
    this.ui.hide('#pause');
    this.ui.hudOn(false);
    this.ui.show('#menu');
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /* ================= helpers ================= */
  sameTeam(a, b) { return a.team === b.team; }
  dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); }
  dist2d(a, b) { return Math.hypot(a.x - b.x, a.z - b.z); }

  hasLOS(from, to) {
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < .001) return true;
    const d = { x: dx / len, y: dy / len, z: dz / len };
    for (const b of this.colliders) {
      const t = b.ray(from, d, len);
      if (t !== null && t < len - .15) return false;
    }
    return true;
  }

  groundAhead(x, z, y) {
    if (!this.map.noGround) return true;
    for (const b of this.colliders) {
      if (b.containsXZ(x, z, .25) && b.max.y <= y + .7 && b.max.y > y - 7) return true;
    }
    return false;
  }

  /* axis-aligned hull for shooting / explosions */
  hull(f) {
    return new Box(f.pos.x, f.pos.y, f.pos.z, .82, PH.height, .82);
  }
  headHull(f) {
    return new Box(f.pos.x, f.pos.y + 1.5, f.pos.z, .46, .45, .46);
  }
}

/* ============================================================
   Game.prototype part 2 — physics, combat, fx, audio, loop
   ============================================================ */
Object.assign(Game.prototype, {

/* ---------------- collision & movement ---------------- */
moveFighter(f, dt) {
  const r = PH.radius, h = PH.height;

  /* --- vertical --- */
  const prevBottom = f.pos.y;
  f.pos.y += f.vel.y * dt;
  f.grounded = false;

  if (!this.map.noGround && f.pos.y <= 0) { f.pos.y = 0; f.vel.y = 0; f.grounded = true; }

  for (const b of this.colliders) {
    if (!b.containsXZ(f.pos.x, f.pos.z, r)) continue;
    if (f.pos.y < b.max.y && f.pos.y + h > b.min.y) {
      if (f.vel.y <= 0 && prevBottom >= b.max.y - 0.05) {
        f.pos.y = b.max.y; f.vel.y = 0; f.grounded = true;
      } else if (f.vel.y > 0 && prevBottom + h <= b.min.y + 0.05) {
        f.pos.y = b.min.y - h; f.vel.y = 0;
      }
    }
  }

  /* --- horizontal --- */
  f.pos.x += f.vel.x * dt;
  f.pos.z += f.vel.z * dt;

  for (let pass = 0; pass < 2; pass++) {
    for (const b of this.colliders) {
      if (f.pos.y >= b.max.y - 0.02) continue;        // walking on top of it
      if (f.pos.y + h <= b.min.y + 0.02) continue;    // under it
      if (!b.containsXZ(f.pos.x, f.pos.z, r)) continue;

      const stepH = b.max.y - f.pos.y;
      if (stepH > 0 && stepH <= PH.step && f.vel.y <= 0.6) {
        f.pos.y = b.max.y; f.vel.y = 0; f.grounded = true;
        continue;
      }
      const dxL = (b.min.x - r) - f.pos.x, dxR = (b.max.x + r) - f.pos.x;
      const dzL = (b.min.z - r) - f.pos.z, dzR = (b.max.z + r) - f.pos.z;
      const px = Math.abs(dxL) < Math.abs(dxR) ? dxL : dxR;
      const pz = Math.abs(dzL) < Math.abs(dzR) ? dzL : dzR;
      if (Math.abs(px) < Math.abs(pz)) { f.pos.x += px; f.vel.x = 0; }
      else { f.pos.z += pz; f.vel.z = 0; }
    }
  }

  /* --- arena bounds --- */
  if (!this.map.noGround) {
    const lim = this.map.half - 1.2;
    f.pos.x = U.clamp(f.pos.x, -lim, lim);
    f.pos.z = U.clamp(f.pos.z, -lim, lim);
  }

  /* --- the long way down --- */
  if (f.pos.y < this.map.lowY) {
    if (!this.auth && f.isPlayer) {
      this.net.sendDead();              // host confirms it and tells everyone
      f.pos.y = this.map.lowY; f.vel.y = 0;
    } else {
      f.takeDamage(9999, f.lastAttacker || null, { trueDmg: true });
    }
  }
},

/* ---------------- shooting ---------------- */
spreadDir(f, spread) {
  const d = f.aimDir();
  if (spread > 0) {
    const a = Math.random() * Math.PI * 2, rr = Math.random() * spread;
    const rx = Math.cos(f.yaw), rz = -Math.sin(f.yaw);
    d.x += rx * Math.cos(a) * rr;
    d.z += rz * Math.cos(a) * rr;
    d.y += Math.sin(a) * rr;
    const l = Math.hypot(d.x, d.y, d.z);
    d.x /= l; d.y /= l; d.z /= l;
  }
  return d;
},

castShot(f, o, d, range, pierceCount, damageFn) {
  let wallT = range;
  for (const b of this.colliders) {
    const t = b.ray(o, d, range);
    if (t !== null && t < wallT) wallT = t;
  }
  const hits = [];
  for (const e of this.fighters) {
    if (e === f || !e.alive || this.sameTeam(e, f)) continue;
    const t = this.hull(e).ray(o, d, range);
    if (t !== null && t < wallT) {
      const th = this.headHull(e).ray(o, d, range);
      hits.push({ e, t, head: th !== null });
    }
  }
  hits.sort((a, b) => a.t - b.t);

  let used = 0, lastHitT = 0;
  for (const hit of hits) {
    if (used >= pierceCount) break;
    used++;
    lastHitT = hit.t;
    const dealt = damageFn(hit);
    this.fx.blood({ x: o.x + d.x * hit.t, y: o.y + d.y * hit.t, z: o.z + d.z * hit.t }, hit.e.color);
    if (f.isPlayer && dealt > 0) this.ui.hitmark(!hit.e.alive);
  }
  const stopped = used >= pierceCount && hits.length > used;
  const end = stopped ? lastHitT : wallT;
  if (!stopped && wallT < range) {
    this.fx.impact({ x: o.x + d.x * wallT, y: o.y + d.y * wallT, z: o.z + d.z * wallT });
  }
  return { end, hits: used };
},

fireBullet(f, spread) {
  const o = f.eyePos();
  const d = this.spreadDir(f, spread);
  if (this.net.on) this.net.pendingHits.length = 0;
  const res = this.castShot(f, o, d, WEAPON.range, 1 + f.s.pierce, hit => {
    let dmg = f.bulletDamage();
    const crit = Math.random() < f.s.crit;
    if (crit) dmg *= 2;
    if (hit.head) dmg *= WEAPON.headMul;
    return this.applyHit(f, hit.e, dmg, hit.head);
  });
  const from = this.muzzleOf(f);
  const to = { x: o.x + d.x * res.end, y: o.y + d.y * res.end, z: o.z + d.z * res.end };
  this.fx.tracer(from, to, f.isPlayer ? 0xfff0a0 : f.color);
  this.fx.muzzle(f);
  if (this.net.on) {
    this.net.sendShot(from, to, this.net.isGuest ? this.net.pendingHits.splice(0) : null, f.slot);
  }
},

railShot(f) {
  const o = f.eyePos();
  const d = f.aimDir();
  if (this.net.on) this.net.pendingHits.length = 0;
  const res = this.castShot(f, o, d, 220, 99, hit =>
    this.applyHit(f, hit.e, 85 * f.s.damageMul, hit.head));
  const to = { x: o.x + d.x * res.end, y: o.y + d.y * res.end, z: o.z + d.z * res.end };
  const from = this.muzzleOf(f);
  this.fx.beam(from, to, 0x45d7ff);
  this.fx.muzzle(f);
  if (this.net.on) {
    this.net.sendShot(from, to, this.net.isGuest ? this.net.pendingHits.splice(0) : null, f.slot);
  }
},

muzzleOf(f) {
  if (f.isPlayer) {
    const v = new THREE.Vector3();
    this.viewModel.userData.muzzle.getWorldPosition(v);
    return { x: v.x, y: v.y, z: v.z };
  }
  const d = f.aimDir();
  return { x: f.pos.x + d.x * 1.0, y: f.pos.y + 1.3, z: f.pos.z + d.z * 1.0 };
},

/* ---------------- area damage ---------------- */
explode(pos, radius, dmg, owner, opts = {}) {
  if (!this.auth) {                     // guests only draw it; the host does the damage
    this.fx.ring(pos, radius, opts.color || 0xff8a3d);
    this.fx.burst(pos, opts.color || 0xff8a3d, 14);
    this.sfx('boom', { pos });
    return;
  }
  if (this.net.mode === 'host') {
    this.net.toAll({ k: 'fx', e: [pos.x, pos.y, pos.z], r: radius, c: opts.color || 0xff8a3d });
  }
  this.fx.ring(pos, radius, opts.color || 0xff8a3d);
  this.fx.burst(pos, opts.color || 0xff8a3d, 14);
  for (const e of this.fighters) {
    if (!e.alive) continue;
    if (e === owner) { if (!opts.self) continue; }
    else if (owner && this.sameTeam(e, owner)) continue;        // no friendly fire
    const mid = { x: e.pos.x, y: e.pos.y + .9, z: e.pos.z };
    const d = this.dist(pos, mid);
    if (d > radius) continue;
    if (!this.hasLOS(pos, mid) && !this.hasLOS(pos, e.eyePos())) continue;
    const falloff = 1 - .55 * (d / radius);
    e.lastAttacker = owner;
    const dealt = e.takeDamage(dmg * falloff, owner, { pos });
    if (opts.knock) {
      const k = opts.knock * (1 - d / radius);
      const dx = mid.x - pos.x, dz = mid.z - pos.z;
      const l = Math.max(.6, Math.hypot(dx, dz));
      const v = [(dx / l) * k, k * .45, (dz / l) * k];
      if (e.remote && e.netId) {                    // they move themselves: tell them
        this.net.toOne(e.netId, { k: 'kb', rd: this.round, v });
      } else {
        e.vel.x += v[0]; e.vel.y += v[1]; e.vel.z += v[2];
        e.grounded = false;
      }
    }
    if (owner && owner.isPlayer && dealt > 0) this.ui.hitmark(!e.alive);
  }
  this.sfx('boom', { pos });
},

/* ---------------- projectiles & deployables ---------------- */
spawnGrenade(pos, vel, owner, dmg, radius) {
  if (!this.auth) return;               // the host owns projectiles
  const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(.19, 0),
    new THREE.MeshBasicMaterial({ color: 0xff8a3d }));
  mesh.position.set(pos.x, pos.y, pos.z);
  this.scene.add(mesh);
  this.grenades.push({ pos: { ...pos }, vel: { ...vel }, fuse: 1.5, owner, dmg, radius, mesh });
},

updateGrenades(dt) {
  for (let i = this.grenades.length - 1; i >= 0; i--) {
    const g = this.grenades[i];
    g.fuse -= dt;
    g.vel.y -= 26 * dt;
    g.pos.x += g.vel.x * dt; g.pos.y += g.vel.y * dt; g.pos.z += g.vel.z * dt;

    if (!this.map.noGround && g.pos.y < .19) {
      g.pos.y = .19; g.vel.y = Math.abs(g.vel.y) * .42;
      g.vel.x *= .7; g.vel.z *= .7;
    }
    for (const b of this.colliders) {
      if (!b.containsXZ(g.pos.x, g.pos.z, .19)) continue;
      if (g.pos.y > b.max.y || g.pos.y < b.min.y - .19) continue;
      if (g.pos.y > b.max.y - .3 && g.vel.y < 0) {
        g.pos.y = b.max.y + .19; g.vel.y = Math.abs(g.vel.y) * .42;
        g.vel.x *= .7; g.vel.z *= .7;
      } else {
        const dxL = (b.min.x - .2) - g.pos.x, dxR = (b.max.x + .2) - g.pos.x;
        const dzL = (b.min.z - .2) - g.pos.z, dzR = (b.max.z + .2) - g.pos.z;
        const px = Math.abs(dxL) < Math.abs(dxR) ? dxL : dxR;
        const pz = Math.abs(dzL) < Math.abs(dzR) ? dzL : dzR;
        if (Math.abs(px) < Math.abs(pz)) { g.pos.x += px; g.vel.x *= -.45; }
        else { g.pos.z += pz; g.vel.z *= -.45; }
      }
    }
    g.mesh.position.set(g.pos.x, g.pos.y, g.pos.z);
    g.mesh.rotation.x += dt * 9; g.mesh.rotation.y += dt * 7;
    const blink = g.fuse < .6 && Math.sin(g.fuse * 40) > 0;
    g.mesh.material.color.setHex(blink ? 0xffffff : 0xff8a3d);

    if (g.fuse <= 0 || g.pos.y < this.map.lowY) {
      if (g.fuse <= 0) this.explode(g.pos, g.radius, g.dmg, g.owner, { knock: 15, color: 0xff8a3d });
      this.scene.remove(g.mesh);
      this.grenades.splice(i, 1);
    }
  }
},

spawnDrone(owner) {
  if (!this.auth) return;
  const grp = new THREE.Group();
  const body = new THREE.Mesh(new THREE.OctahedronGeometry(.3, 0),
    new THREE.MeshLambertMaterial({ color: owner.color }));
  const eye = new THREE.Mesh(new THREE.SphereGeometry(.1, 8, 8),
    new THREE.MeshBasicMaterial({ color: 0xff4d6d }));
  eye.position.z = -.26;
  grp.add(body, eye);
  grp.position.set(owner.pos.x, owner.pos.y + 2.4, owner.pos.z);
  this.scene.add(grp);
  this.drones.push({
    owner, mesh: grp, life: 10, nextShot: 0,
    pos: { x: owner.pos.x, y: owner.pos.y + 2.4, z: owner.pos.z },
    phase: Math.random() * 6.28,
  });
},

updateDrones(dt) {
  const t = U.now();
  for (let i = this.drones.length - 1; i >= 0; i--) {
    const d = this.drones[i];
    d.life -= dt;
    d.phase += dt * 1.6;
    const o = d.owner;
    // hover beside its owner
    const hx = o.pos.x + Math.cos(d.phase) * 2.0;
    const hz = o.pos.z + Math.sin(d.phase) * 2.0;
    const hy = o.pos.y + 2.5;
    d.pos.x = U.lerp(d.pos.x, hx, 1 - Math.pow(.0015, dt));
    d.pos.y = U.lerp(d.pos.y, hy, 1 - Math.pow(.0015, dt));
    d.pos.z = U.lerp(d.pos.z, hz, 1 - Math.pow(.0015, dt));
    d.mesh.position.set(d.pos.x, d.pos.y, d.pos.z);

    // acquire & shoot
    let tgt = null, bd = 1e9;
    for (const e of this.fighters) {
      if (!e.alive || this.sameTeam(e, o) || e.cloaked()) continue;
      const dd = this.dist(d.pos, e.eyePos());
      if (dd < 45 && dd < bd && this.hasLOS(d.pos, e.eyePos())) { bd = dd; tgt = e; }
    }
    if (tgt) {
      d.mesh.lookAt(tgt.pos.x, tgt.pos.y + 1.4, tgt.pos.z);
      if (t >= d.nextShot && this.phase === 'fight') {
        d.nextShot = t + .38;
        const from = { ...d.pos };
        const to = tgt.eyePos();
        const dir = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
        const l = Math.hypot(dir.x, dir.y, dir.z);
        dir.x /= l; dir.y /= l; dir.z /= l;
        tgt.lastAttacker = o;
        const dealt = tgt.takeDamage(8 * o.s.damageMul, o);
        this.fx.tracer(from, to, o.color);
        if (o.isPlayer && dealt > 0) this.ui.hitmark(!tgt.alive);
        this.sfx('shot', { pos: from });
      }
    }
    if (d.life <= 0 || !o.alive) {
      this.fx.burst(d.pos, o.color, 8);
      this.scene.remove(d.mesh);
      this.drones.splice(i, 1);
    }
  }
},

spawnField(pos, radius, dur, owner) {
  if (!this.auth) return;
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, .12, 24),
    new THREE.MeshBasicMaterial({ color: 0xb36bff, transparent: true, opacity: .3 }));
  mesh.position.set(pos.x, .08, pos.z);
  this.scene.add(mesh);
  this.fields.push({ pos: { x: pos.x, y: 0, z: pos.z }, radius, until: U.now() + dur, owner, mesh });
},

updateFields(dt) {
  const t = U.now();
  for (let i = this.fields.length - 1; i >= 0; i--) {
    const fl = this.fields[i];
    fl.mesh.rotation.y += dt * .8;
    for (const e of this.fighters) {
      if (!e.alive || this.sameTeam(e, fl.owner)) continue;
      if (this.dist2d(fl.pos, e.pos) < fl.radius && Math.abs(e.pos.y - fl.pos.y) < 4) {
        e.slowUntil = t + .2;
      }
    }
    if (t > fl.until) { this.scene.remove(fl.mesh); this.fields.splice(i, 1); }
  }
},
});

/* ============================================================
   Game.prototype part 3 — fx, audio, camera, main loop
   ============================================================ */
Object.assign(Game.prototype, {

initFx() {
  const basic = c => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 1, depthWrite: false });
  const boxG = new THREE.BoxGeometry(1, 1, 1);
  const ringG = new THREE.RingGeometry(.86, 1, 28);

  this.tracers = new Pool(() => { const m = new THREE.Mesh(boxG, basic(0xfff0a0)); this.scene.add(m); return m; }, 48);
  this.parts   = new Pool(() => { const m = new THREE.Mesh(boxG, basic(0xffffff)); this.scene.add(m); return m; }, 200);
  this.rings   = new Pool(() => {
    const m = new THREE.Mesh(ringG, new THREE.MeshBasicMaterial(
      { color: 0xffffff, transparent: true, opacity: 1, side: THREE.DoubleSide, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; this.scene.add(m); return m;
  }, 16);
  this.fxActive = [];

  const self = this;
  this.fx = {
    tracer(from, to, color) {
      const m = self.tracers.take();
      const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
      const len = Math.hypot(dx, dy, dz) || .01;
      m.visible = true;
      m.material.color.setHex(color); m.material.opacity = .95;
      m.position.set(from.x + dx / 2, from.y + dy / 2, from.z + dz / 2);
      m.lookAt(to.x, to.y, to.z);
      m.scale.set(.035, .035, len);
      self.fxActive.push({ o: m, t: 0, dur: .055, kind: 'fade' });
    },
    beam(from, to, color) {
      const m = self.tracers.take();
      const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
      const len = Math.hypot(dx, dy, dz) || .01;
      m.visible = true;
      m.material.color.setHex(color); m.material.opacity = 1;
      m.position.set(from.x + dx / 2, from.y + dy / 2, from.z + dz / 2);
      m.lookAt(to.x, to.y, to.z);
      m.scale.set(.17, .17, len);
      self.fxActive.push({ o: m, t: 0, dur: .22, kind: 'fade' });
    },
    burst(pos, color, n = 10, spd = 7) {
      for (let i = 0; i < n; i++) {
        const m = self.parts.take();
        m.visible = true;
        m.material.color.setHex(color); m.material.opacity = 1;
        m.position.set(pos.x, pos.y, pos.z);
        const s = U.rand(.06, .16);
        m.scale.set(s, s, s);
        self.fxActive.push({
          o: m, t: 0, dur: U.rand(.3, .65), kind: 'particle',
          vel: { x: U.rand(-1, 1) * spd, y: U.rand(.2, 1) * spd, z: U.rand(-1, 1) * spd }
        });
      }
    },
    blood(pos, color) { this.burst(pos, color, 5, 4); },
    impact(pos) {
      this.burst(pos, 0xffd9a0, 4, 5);
      const m = self.parts.take();
      m.visible = true;
      m.material.color.setHex(0xffffff); m.material.opacity = 1;
      m.position.set(pos.x, pos.y, pos.z);
      m.scale.set(.22, .22, .22);
      self.fxActive.push({ o: m, t: 0, dur: .09, kind: 'fade' });
    },
    ring(pos, radius, color) {
      const m = self.rings.take();
      m.visible = true;
      m.material.color.setHex(color); m.material.opacity = .9;
      m.position.set(pos.x, pos.y + .1, pos.z);
      m.scale.set(.3, .3, .3);
      self.fxActive.push({ o: m, t: 0, dur: .5, kind: 'ring', r1: radius });
    },
    trail(pos, color) { this.burst(pos, color, 7, 3); },
    death(f) {
      this.burst({ x: f.pos.x, y: f.pos.y + 1, z: f.pos.z }, f.color, 26, 9);
      this.ring({ x: f.pos.x, y: f.pos.y + .2, z: f.pos.z }, 3.6, f.color);
      self.sfx('death', f);
    },
    healPop(f) { this.burst({ x: f.pos.x, y: f.pos.y + 1.2, z: f.pos.z }, 0x3ddc84, 4, 2.4); },
    ember(f, color) {
      const m = self.parts.take();
      m.visible = true;
      m.material.color.setHex(color); m.material.opacity = 1;
      m.position.set(f.pos.x + U.rand(-.3, .3), f.pos.y + U.rand(.4, 1.7), f.pos.z + U.rand(-.3, .3));
      const s = U.rand(.05, .11);
      m.scale.set(s, s, s);
      self.fxActive.push({ o: m, t: 0, dur: U.rand(.35, .7), kind: 'particle',
        vel: { x: U.rand(-.6, .6), y: U.rand(1.2, 2.6), z: U.rand(-.6, .6) } });
    },
    steam(f) {
      this.burst({ x: f.pos.x, y: f.pos.y + 1.1, z: f.pos.z }, 0xdfe7ef, 12, 3.2);
      self.sfx('steam', f);
    },
    freeze(f) {
      this.ring({ x: f.pos.x, y: f.pos.y + .3, z: f.pos.z }, 3.2, ELEM.freeze.color);
      this.burst({ x: f.pos.x, y: f.pos.y + 1, z: f.pos.z }, ELEM.freeze.color, 16, 4.5);
    },
    guardFront(f, d) {
      return { x: f.pos.x - Math.sin(f.yaw) * d, y: f.pos.y + 1.15, z: f.pos.z - Math.cos(f.yaw) * d };
    },
    shieldRaise(f) {
      this.ring({ x: f.pos.x, y: f.pos.y + .3, z: f.pos.z }, 4.5, f.color);
      this.burst(this.guardFront(f, .9), 0x8fe9ff, 10, 4);
    },
    sparks(f, color) {
      this.burst({ x: f.pos.x, y: f.pos.y + 1.1, z: f.pos.z }, color, 2, 5);
    },
    lockdown(f) {
      this.ring({ x: f.pos.x, y: f.pos.y + 1.3, z: f.pos.z }, 2.2, 0xffc94d);
      this.burst({ x: f.pos.x, y: f.pos.y + 1.3, z: f.pos.z }, 0xffc94d, 8, 3);
    },
    guardHit(f) {
      this.burst(this.guardFront(f, .9), 0x8fe9ff, 5, 4);
      self.sfx('guardhit', f);
    },
    guardBreak(f) {
      this.ring({ x: f.pos.x, y: f.pos.y + .4, z: f.pos.z }, 3.4, 0xff4d6d);
      this.burst(this.guardFront(f, .9), 0x8fe9ff, 18, 7);
    },
    muzzle(f) {
      if (f.isPlayer) {
        const mz = self.viewModel.userData.muzzle;
        mz.visible = true;
        clearTimeout(self._mzT);
        self._mzT = setTimeout(() => { mz.visible = false; }, 38);
      } else {
        this.burst(self.muzzleOf(f), 0xffe9a0, 2, 3);
      }
    },
  };
},

updateFx(dt) {
  for (let i = this.fxActive.length - 1; i >= 0; i--) {
    const e = this.fxActive[i];
    e.t += dt;
    const p = e.t / e.dur;
    if (p >= 1) { e.o.visible = false; this.fxActive.splice(i, 1); continue; }
    if (e.kind === 'fade') {
      e.o.material.opacity = 1 - p;
    } else if (e.kind === 'particle') {
      e.vel.y -= 26 * dt;
      e.o.position.x += e.vel.x * dt;
      e.o.position.y += e.vel.y * dt;
      e.o.position.z += e.vel.z * dt;
      e.o.material.opacity = 1 - p;
    } else if (e.kind === 'ring') {
      const s = .3 + (e.r1 - .3) * (1 - Math.pow(1 - p, 2.2));
      e.o.scale.set(s, s, s);
      e.o.material.opacity = .9 * (1 - p);
    }
  }
},

/* ---------------- audio ---------------- */
initAudio() {
  if (this.actx) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  this.actx = new AC();
  const len = this.actx.sampleRate * .5;
  const buf = this.actx.createBuffer(1, len, this.actx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 1.5);
  this.noiseBuf = buf;
  this.master = this.actx.createGain();
  this.master.gain.value = .33;
  this.master.connect(this.actx.destination);
},

sfx(name, src) {
  if (!this.actx || this.actx.state === 'suspended') return;
  let vol = 1;
  if (src) {
    const p = src.pos || src;
    if (p && p.x !== undefined && !(src.isPlayer)) {
      const c = this.camera.position;
      const d = Math.hypot(p.x - c.x, (p.y || 0) - c.y, p.z - c.z);
      vol = Math.pow(U.clamp(1 - d / 75, 0, 1), 1.7);
    }
  }
  if (vol <= .01) return;
  const t = this.actx.currentTime;
  const g = this.actx.createGain();
  g.connect(this.master);

  const noise = (dur, freq, q, v) => {
    const s = this.actx.createBufferSource(); s.buffer = this.noiseBuf;
    const f = this.actx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    s.connect(f); f.connect(g);
    g.gain.setValueAtTime(v * vol, t);
    g.gain.exponentialRampToValueAtTime(.0008, t + dur);
    s.start(t); s.stop(t + dur);
  };
  const tone = (dur, f0, f1, type, v) => {
    const o = this.actx.createOscillator();
    o.type = type || 'square';
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    o.connect(g);
    g.gain.setValueAtTime(v * vol, t);
    g.gain.exponentialRampToValueAtTime(.0008, t + dur);
    o.start(t); o.stop(t + dur);
  };

  switch (name) {
    case 'shot':   noise(.09, 1500, .8, .5); tone(.07, 420, 90, 'square', .22); break;
    case 'boom':   noise(.45, 190, .6, .95); tone(.4, 110, 32, 'sine', .5); break;
    case 'nova':   tone(.35, 180, 900, 'sawtooth', .35); noise(.3, 800, 1.5, .4); break;
    case 'rail':   tone(.3, 1400, 180, 'sawtooth', .4); noise(.18, 2600, 2, .3); break;
    case 'reload': noise(.05, 2600, 3, .3); setTimeout(() => this.sfx('click'), 180); break;
    case 'click':  noise(.04, 1800, 4, .25); break;
    case 'heal':   tone(.3, 500, 1100, 'sine', .3); break;
    case 'shield': tone(.28, 300, 760, 'triangle', .33); break;
    case 'cloak':  tone(.4, 900, 160, 'sine', .3); break;
    case 'dash':   noise(.16, 700, 1.2, .35); break;
    case 'throw':  noise(.1, 420, 2, .25); break;
    case 'deploy': tone(.2, 260, 620, 'square', .25); break;
    case 'death':  noise(.3, 320, .9, .6); tone(.32, 300, 60, 'sawtooth', .3); break;
    case 'freeze': tone(.45, 1500, 240, 'triangle', .33); noise(.2, 3200, 2.5, .22); break;
    case 'steam':  noise(.35, 2200, .7, .32); break;
    case 'guardhit': noise(.07, 1700, 3, .3); tone(.06, 700, 420, 'triangle', .16); break;
    case 'guardbreak': noise(.3, 500, .8, .7); tone(.3, 420, 70, 'square', .35); break;
    case 'shieldup': tone(.22, 240, 700, 'triangle', .3); noise(.1, 1200, 1.5, .18); break;
    case 'lock':    tone(.25, 180, 90, 'square', .4); noise(.15, 600, 2, .25); break;
  }
},

/* ---------------- camera ---------------- */
menuCam(dt) {
  this.menuA = (this.menuA || 0) + dt * .09;
  const r = 52;
  this.camera.position.set(Math.cos(this.menuA) * r, 22, Math.sin(this.menuA) * r);
  this.camera.lookAt(0, 3, 0);
  this.viewModel.visible = false;
  if (this.mapTick) this.mapTick(dt);
  this.updateFx(dt);
},

updateCamera(dt) {
  const p = this.player;
  if (p && p.alive) {
    const sp = Math.min(1, p.horizSpeed() / 7.4);
    const sway = Math.sin(p.bob * 2.6) * .028 * sp;
    const bobY = Math.abs(Math.cos(p.bob * 2.6)) * .026 * sp;
    this.camera.position.set(p.pos.x, p.pos.y + p.eye + bobY, p.pos.z);
    this.camera.rotation.set(p.pitch, p.yaw, 0, 'YXZ');
    const rc = p.recoilT;
    this.viewModel.visible = true;
    this.viewModel.position.set(.19 + sway * .6, -.19 + bobY * .5 - rc * .018, -.1 + rc * .1);
    this.viewModel.rotation.set(rc * .22, sway * .7, rc * .05);
    this.viewModel.userData.cell.material.color.setHex(
      p.reloading ? 0xff4d6d : (p.clip / p.magSize() < .25 ? 0xffc94d : 0x45d7ff));
    const gm = this.viewModel.userData.guard;
    gm.visible = p.shieldUp;
    if (p.shieldUp) {
      const frac = U.clamp(1 - p.shieldAbsorbed / Math.max(1, p.shieldInteg()), 0, 1);
      gm.children[0].material.opacity = .12 + .22 * frac;
      gm.children[1].material.opacity = .25 + .45 * frac;
      if (SHIELD.has(p, 'saw')) gm.rotation.z += dt * 14;
      this.viewModel.position.x = .19 - .1;          // tuck the gun in behind the plate
      this.viewModel.rotation.z = .22;
    }
  } else {
    // spectate: orbit whoever is still standing (teammates first)
    const alive = this.fighters.filter(f => f.alive);
    const tgt = alive.find(f => p && this.sameTeam(f, p)) || alive[0];
    this.viewModel.visible = false;
    if (tgt) {
      this.specA = (this.specA || 0) + dt * .3;
      const r = 8.5;
      this.camera.position.set(
        tgt.pos.x + Math.cos(this.specA) * r,
        tgt.pos.y + 4.4,
        tgt.pos.z + Math.sin(this.specA) * r);
      this.camera.lookAt(tgt.pos.x, tgt.pos.y + 1.2, tgt.pos.z);
    }
  }
  // keep the shadow frustum near the action
  const c = this.camera.position;
  this.sun.position.set(c.x + this.map.sunDir[0], this.map.sunDir[1], c.z + this.map.sunDir[2]);
  this.sun.target.position.set(c.x, 0, c.z);
  this.sun.target.updateMatrixWorld();
},

feed(text, color) { this.ui.feed(text, color); },

idleInput() {
  this.abilityQueue = -1;
  return { fwd: 0, back: 0, left: 0, right: 0, jump: 0, sprint: 0, fire: 0, reload: 0, ability: -1, guard: 0 };
},

/* ---------------- simulation step ---------------- */
step(dt) {
  const p = this.player;
  /* mouse look is allowed in every live phase */
  if (p && p.alive && document.pointerLockElement === this.canvas) {
    p.yaw -= this.mouse.dx * this.sens;
    p.pitch -= this.mouse.dy * this.sens;
    p.pitch = U.clamp(p.pitch, -1.52, 1.52);
  }
  this.mouse.dx = 0; this.mouse.dy = 0;
  this.net.tick(dt);

  const needLock = document.pointerLockElement !== this.canvas &&
                   (this.phase === 'fight' || this.phase === 'countdown');
  document.getElementById('lockhint').classList.toggle('hidden', !needLock);

  if (this.phase === 'draft') {
    /* nobody can hold up the others for long, the host included */
    if (this.net.mode === 'host' && (U.now() > this.net.draftDeadline ||
        (this.pendingNextRound && this.net.awaitPicks.size === 0))) {
      this.hostFinishDraft();
    }
    this.updateFx(dt); this.updateCamera(dt); return;
  }

  if (this.phase === 'countdown') {
    if (this.auth) this.phaseT -= dt;
    const n = Math.ceil(this.phaseT - .2);
    if (n !== this._cdN && n > 0 && this.phaseT < 3) { this._cdN = n; this.sfx('click'); }
    if (this.auth && this.phaseT <= 0) { this.phase = 'fight'; this.ui.msg('FIGHT', '', .8); this.sfx('nova'); }
  } else if (this.phase === 'roundover') {
    if (this.auth) {
      this.phaseT -= dt;
      if (this.phaseT <= 0) { this.beginDraft(); return; }
    }
  }

  const fighting = this.phase === 'fight';
  for (const f of this.fighters) {
    if (f.remote) { this.lerpRemote(f, dt); f.remoteUpdate(dt); f.syncMesh(); continue; }
    let inp;
    if (!fighting) inp = this.idleInput();
    else if (f.isPlayer) inp = this.readInput();
    else inp = f.ai.think(dt);
    f.update(dt, inp);
    f.syncMesh();
  }

  this.updateGrenades(dt);
  this.updateDrones(dt);
  this.updateFields(dt);
  this.updateFx(dt);
  if (this.mapTick) this.mapTick(dt);
  this.updateCamera(dt);

  this._sbT = (this._sbT || 0) + dt;
  if (this._sbT > .4) { this._sbT = 0; this.ui.scoreboard(this.fighters, this.winTarget, this.round); }
},

frameDt() {
  const now = U.now();
  const dt = Math.min(now - this.lastT, .06);  // don't let a stutter teleport anyone
  this.lastT = now;
  return dt;
},

/* Browsers stop drawing a tab you switch away from. Offline that is a free pause,
   but online it would freeze the match for everyone, so a worker (which is not
   throttled) keeps the simulation going until you come back. */
startNetTicker() {
  if (this.ticker || typeof Worker === 'undefined') return;
  try {
    const src = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 33)'], { type: 'text/javascript' }));
    this.ticker = new Worker(src);
    this.ticker.onmessage = () => {
      if (!document.hidden || !this.net.on || this.frozen) return;
      if (this.phase === 'menu' || this.phase === 'over') return;
      this.step(this.frameDt());
    };
  } catch (e) { this.ticker = null; }
},

loop() {
  requestAnimationFrame(this.loop);
  const dt = this.frameDt();

  if (!this.paused || this.net.on) {
    if (this.phase === 'preview') this.previewCam(dt);
    else if (this.phase === 'menu' || this.phase === 'over') this.menuCamOrIdle(dt);
    else if (!this.frozen) this.step(dt);
  }
  this.ui.update(dt, this.player);
  this.renderer.render(this.scene, this.camera);
},

/* ?preview=<map>&view=<n>: frame an arena with no menu — for screenshots and art passes */
startPreview(id, view) {
  ['#menu', '#lobby', '#hud'].forEach(s => { const e = document.querySelector(s); if (e) e.classList.add('hidden'); });
  this.loadMap(id);
  this.phase = 'preview';
  this.previewView = view || 0;
  /* two figures for scale, standing between the camera and the middle */
  const sp = this.map.spawns[0];
  const len = Math.hypot(sp.x, sp.z) || 1;
  this.previewDummies = [0, 1].map(i => {
    const m = buildFighterMesh(TEAM_COLORS[i + 1]);
    const d = 4.5 + i * 3, side = (i ? 1.8 : -1.6);
    m.position.set(sp.x - sp.x / len * d + (sp.z / len) * side, sp.y || 0,
                   sp.z - sp.z / len * d - (sp.x / len) * side);
    m.rotation.y = Math.atan2(sp.x, sp.z);
    this.arena.add(m);
    return m;
  });
},
previewCam(dt) {
  const m = this.map, v = this.previewView;
  this.viewModel.visible = false;
  if (v === 1) {                                  // eye height at a spawn, looking in
    const sp = m.spawns[0], y = (sp.y || 0) + PH.eye;
    this.camera.position.set(sp.x, y, sp.z);
    this.camera.lookAt(0, y - 1.2, 0);
  } else if (v === 2) {                           // low across the arena from the side
    const sp = m.spawns[2] || m.spawns[0], y = (sp.y || 0) + 3.5;
    this.camera.position.set(sp.x * .9, y, sp.z * .9 + 6);
    this.camera.lookAt(-sp.x * .3, y - 2.5, 0);
  } else {                                        // elevated three-quarter overview
    const h = m.previewDist || m.half;
    this.camera.position.set(h * .92, h * .55 + 6, h * .92);
    this.camera.lookAt(0, 1, 0);
  }
  if (this.map.sunDir) {
    const c = this.camera.position;
    this.sun.position.set(c.x + m.sunDir[0], m.sunDir[1], c.z + m.sunDir[2]);
    this.sun.target.position.set(c.x, 0, c.z);
    this.sun.target.updateMatrixWorld();
  }
  if (this.mapTick) this.mapTick(dt);
  this.updateFx(dt);
},

menuCamOrIdle(dt) {
  if (this.phase === 'menu') this.menuCam(dt);
  else { this.updateFx(dt); }
},

});

/* ================= boot ================= */
const GAME = new Game();
GAME.loadMap('foundry');
(() => {
  const q = new URLSearchParams(location.search);
  const id = q.get('preview');
  if (id && MAP_BY_ID[id]) GAME.startPreview(id, +(q.get('view') || 0));
  /* ?info=1 — live render stats, for checking what a map costs */
  if (q.get('info')) {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:8px;top:8px;z-index:99;font:12px/1.5 monospace;color:#0f0;' +
                        'background:rgba(0,0,0,.65);padding:6px 9px;border-radius:4px;white-space:pre;pointer-events:none';
    document.body.appendChild(box);
    let frames = 0, t0 = performance.now();
    const tick = () => {
      frames++;
      const now = performance.now();
      if (now - t0 > 500) {
        const r = GAME.renderer.info;
        box.textContent = `map        ${GAME.map ? GAME.map.id : '-'}
fps        ${(frames * 1000 / (now - t0)).toFixed(0)}
` +
          `draw calls ${r.render.calls}
triangles  ${r.render.triangles}
geometries ${r.memory.geometries}
` +
          `textures   ${r.memory.textures}
programs   ${r.programs ? r.programs.length : '-'}
colliders  ${GAME.colliders.length}`;
        frames = 0; t0 = now;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
})();
const unlockAudio = () => { GAME.initAudio(); if (GAME.actx && GAME.actx.state === 'suspended') GAME.actx.resume(); };
addEventListener('mousedown', unlockAudio, { once: false });
addEventListener('keydown', unlockAudio, { once: false });

/* ============================================================
   Game.prototype part 4 — multiplayer: roster, rounds, sync
   ============================================================ */
Object.assign(Game.prototype, {

fighterByNet(netId) { return this.fighters.find(f => f.netId === netId) || null; },

/* ---- the host decides who sits in which slot ---- */
hostBuildRoster(settings, netRoster) {
  const slotTeams = slotTeamsFor(settings.mode);
  const names = U.shuffle(BOT_NAMES);
  return slotTeams.map((ti, i) => {
    const human = netRoster[i];
    return {
      name: human ? human.name : names[i % names.length],
      team: ti, netId: human ? human.id : null, color: TEAM_COLORS[ti],
    };
  });
},

buildNetRoster(mode, mapId, spec, rounds) {
  this.cfg = Object.assign({}, this.cfg, { mode, map: mapId, rounds });
  this.winTarget = rounds;
  for (const f of this.fighters) {
    if (f.mesh) this.scene.remove(f.mesh);
    if (f.plate) this.scene.remove(f.plate.sprite);
  }
  const myId = this.net.id;
  this.fighters = spec.map((s, i) => new Fighter(this, {
    name: s.netId === myId ? 'YOU' : s.name,
    team: s.team, slot: i, color: s.color,
    isPlayer: s.netId === myId,
    skill: this.cfg.diff === undefined ? 1 : this.cfg.diff,
    netId: s.netId,
    remote: s.netId !== myId && (this.net.isGuest || s.netId !== null),
  }));
  this.player = this.fighters.find(f => f.isPlayer) || this.fighters[0];
  this.teamCount = new Set(spec.map(s => s.team)).size;
  this.loadMap(mapId);
  this.ui.hudOn(true);
  this.ui.buildHud(this.player);
},

startNetMatch(settings, netRoster) {
  this.ui.hide('#menu'); this.ui.hide('#lobby'); this.ui.hide('#endscreen'); this.ui.hide('#pause');
  this.paused = false;
  this.round = 1;
  this.pendingNextRound = false;
  this.auth = this.net.isHost;
  this.startNetTicker();
  this.cfg = Object.assign({}, settings);

  if (this.net.isHost) {
    const mapId = settings.map === 'random' ? U.pick(MAPS).id : settings.map;
    const spec = this.hostBuildRoster(settings, netRoster);
    this.netSpec = spec;
    this.buildNetRoster(settings.mode, mapId, spec, settings.rounds);
    this.net.toAll({ k: 'setup', mode: settings.mode, map: mapId, roster: spec, rounds: settings.rounds });
    this.startRound();
  } else {
    this.frozen = true;
    this.phase = 'countdown';
    this.ui.msg('JOINING MATCH', 'waiting for the host', 3);
  }
  this.requestLock();
},

/* ---- rounds, driven by the host ---- */
netStartRound(m) {
  if (m.map && (!this.map || this.map.id !== m.map)) this.loadMap(m.map);
  for (const f of this.fighters) {
    const sp = m.spawns[f.slot] || m.spawns[0];
    f.resetForRound(sp);
  }
  this.grenades.forEach(g => this.scene.remove(g.mesh)); this.grenades = [];
  this.drones.forEach(d => this.scene.remove(d.mesh)); this.drones = [];
  this.fields.forEach(f => this.scene.remove(f.mesh)); this.fields = [];
  this.round = m.n;
  this.phase = 'countdown';
  this.phaseT = 3.2;
  this.frozen = false;
  this.ui.hide('#draft');
  this.ui.hudOn(true);
  this.ui.buildHud(this.player);
  this.ui.scoreboard(this.fighters, this.winTarget, this.round);
  this.ui.msg('ROUND ' + this.round, this.map.name, 2.2);
  this.requestLock();
},
netEndRound(m) {
  this.phase = 'roundover';
  const won = this.player && this.player.team === m.w;
  this.ui.msg(m.w < 0 ? 'DRAW' : (won ? 'ROUND WON' : 'ROUND LOST'), '', 2.5);
},
netDraft(m) {
  this.clearPause();
  this.phase = 'draft';
  if (document.pointerLockElement) document.exitPointerLock();
  this.net.draftTotal = 0;
  const mine = m.hands[this.net.id];
  if (!mine || !mine.length) { this.ui.draftWaiting('Opponents are drafting…'); return; }
  this.net.draftQueue = mine.map(ids => ids.map(id => CARD_BY_ID[id]).filter(Boolean));
  this.netNextPick(m.w);
},
netNextPick(winnerTeam) {
  if (this.phase !== 'draft') return;        // time ran out between two picks
  const q = this.net.draftQueue;
  if (!q.length) { this.ui.draftWaiting('Waiting for the other players…'); return; }
  const hand = q.shift();
  const total = this.net.draftTotal || (this.net.draftTotal = q.length + 1);
  const n = total - q.length;
  const won = this.player && this.player.team === winnerTeam;
  this.ui.showDraft(hand, this.player,
    won ? 'ROUND WON' : 'ROUND LOST',
    total > 1 ? `Choose upgrade ${n} of ${total} — losing a round earns an extra card`
              : 'Choose one upgrade',
    card => {
      this.net.toHost({ k: 'pick', cardId: card.id });
      if (q.length) setTimeout(() => this.netNextPick(winnerTeam), 120);
      else { this.net.draftTotal = 0; this.ui.draftWaiting('Waiting for the other players…'); }
    });
},
netCards(list) {
  for (const [slot, cardId] of list) {
    const f = this.fighters[slot], c = CARD_BY_ID[cardId];
    if (f && c) f.takeCard(c);
  }
  this.ui.buildHud(this.player);
},
netEndMatch(team) {
  this.clearPause();
  this.phase = 'over';
  this.frozen = true;
  if (document.pointerLockElement) document.exitPointerLock();
  this.ui.hudOn(false);
  this.ui.showEnd(this.fighters, this.player && this.player.team === team, this.winTarget);
},
netTakeover(slot, name) {
  const f = this.fighters[slot];
  if (f) { f.name = name; f.netId = null; }
},
netLocalDeath() {
  this.fx.death(this.player);
  this.ui.msg('ELIMINATED', 'spectating…', 2.4);
},
netFx(m) {
  if (m.e) {
    this.fx.ring({ x: m.e[0], y: m.e[1], z: m.e[2] }, m.r || 6, m.c || 0xff8a3d);
    this.fx.burst({ x: m.e[0], y: m.e[1], z: m.e[2] }, m.c || 0xff8a3d, 12);
    this.sfx('boom', { pos: { x: m.e[0], y: m.e[1], z: m.e[2] } });
  }
},
netDropped(reason) {
  this.net.mode = 'off';
  this.auth = true;
  this.paused = false;
  this.phase = 'menu';
  this.frozen = true;
  this.ui.hudOn(false);
  this.ui.hide('#draft'); this.ui.hide('#pause'); this.ui.hide('#endscreen');
  if (document.pointerLockElement) document.exitPointerLock();
  this.ui.show('#menu');
  this.ui.lobbyError(reason || 'Disconnected.');
},
quitToLobby() {
  this.phase = 'menu';
  this.frozen = true;
  this.ui.hudOn(false);
  this.ui.hide('#draft'); this.ui.hide('#endscreen'); this.ui.hide('#pause');
  if (document.pointerLockElement) document.exitPointerLock();
  this.ui.show('#lobby');
  this.ui.lobbyEnter(this.net);
},

/* ---- host bookkeeping for cards ---- */
giveCard(f, card) {
  f.takeCard(card);
  if (this.net.mode === 'host') this.cardLog.push([f.slot, card.id]);
},
hostNotePick(netId, slot, cardId) {
  this.cardLog.push([slot, cardId]);
},

/* ---- damage routing: the host is the only one who may apply it ---- */
applyHit(shooter, target, dmg, head) {
  if (this.auth) {
    target.lastAttacker = shooter;
    const dealt = target.takeDamage(dmg, shooter);
    this.applyElements(shooter, target);
    return dealt;
  }
  this.net.pendingHits.push([target.slot, Math.round(dmg), head ? 1 : 0]);
  return dmg;                        // predicted, so the hitmarker still feels right
},

/* every element card the shooter owns lands with the bullet */
applyElements(shooter, target) {
  const e = shooter.s.elems;
  if (!e || !target.alive) return;
  /* wet lands first so cryo gets its conduction bonus; a build carrying both
     water and fire does not cancel itself out. */
  const order = ['wet', 'freeze', 'poison', 'burn'];
  let carried = 0;
  for (const k of order) if (e[k] > 0) carried++;
  const opts = carried > 1 ? { noCancel: true } : undefined;
  for (const k of order) if (e[k] > 0) ST.apply(this, target, k, e[k], shooter, opts);
},

/* ---- replay the other players' movement, slightly in the past ---- */
lerpRemote(f, dt) {
  /* a guest hears everyone through the host; the host hears each guest directly */
  const clock = this.net.isGuest ? this.net.clock : f.clock;
  if (clock === f.clock) clock.tick(dt);
  const t = f.track.at(clock.time());
  if (!t) return;
  const dx = t.x - f.pos.x, dz = t.z - f.pos.z;
  f.pos.x = t.x; f.pos.y = t.y; f.pos.z = t.z;
  f.yaw = t.yaw; f.pitch = t.pitch;
  /* measured speed drives the walk animation and lets bots lead their aim */
  const step = Math.hypot(dx, dz), k = Math.min(1, dt * 12);
  if (dt > 0 && step < TELEPORT) {
    f.vel.x = U.lerp(f.vel.x, dx / dt, k); f.vel.z = U.lerp(f.vel.z, dz / dt, k);
    f.bob += step * 1.7;
  }
},

/* ---- guests draw the host's grenades / drones / fields ---- */
syncNetEntities(s) {
  const want = (list, n, make) => {
    while (list.length < n) list.push(make());
    for (let i = 0; i < list.length; i++) list[i].visible = i < n;
  };
  const E = this.net.netEnts;
  want(E.gren, s.gr.length, () => {
    const m = new THREE.Mesh(new THREE.IcosahedronGeometry(.19, 0),
      new THREE.MeshBasicMaterial({ color: 0xff8a3d }));
    this.scene.add(m); return m;
  });
  s.gr.forEach((g, i) => E.gren[i].position.set(g[0], g[1], g[2]));

  want(E.drone, s.dr.length, () => {
    const m = new THREE.Mesh(new THREE.OctahedronGeometry(.3, 0),
      new THREE.MeshLambertMaterial({ color: 0xffffff }));
    this.scene.add(m); return m;
  });
  s.dr.forEach((d, i) => {
    E.drone[i].position.set(d[0], d[1], d[2]);
    const o = this.fighters[d[3]];
    if (o) E.drone[i].material.color.setHex(o.color);
  });

  want(E.field, s.fd.length, () => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, .12, 24),
      new THREE.MeshBasicMaterial({ color: 0xb36bff, transparent: true, opacity: .3 }));
    this.scene.add(m); return m;
  });
  s.fd.forEach((f, i) => {
    E.field[i].position.set(f[0], .08, f[1]);
    E.field[i].scale.set(f[2], 1, f[2]);
  });
},

});

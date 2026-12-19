/* ============================================================
   ai.js — bot brain. Produces the same input object a human does.
   ============================================================ */

const SKILL = [
  { name: 'Rookie',  turn: 3.2, err: 0.085, react: 0.42, hold: 0.55, abil: 0.35, burst: [3, 5], dmgTake: 1.0 },
  { name: 'Veteran', turn: 5.5, err: 0.042, react: 0.24, hold: 0.75, abil: 0.7,  burst: [5, 9], dmgTake: 1.0 },
  { name: 'Elite',   turn: 8.5, err: 0.019, react: 0.13, hold: 0.9,  abil: 1.0,  burst: [8, 14], dmgTake: 1.0 },
];

class BotBrain {
  constructor(f) {
    this.f = f;
    this.cfg = SKILL[U.clamp(f.skill, 0, 2)];
    this.reset();
  }
  reset() {
    this.target = null;
    this.strafe = Math.random() < .5 ? 1 : -1;
    this.strafeT = 0;
    this.seenT = 0;       // how long current target has been visible
    this.lostT = 99;      // time since lost sight
    this.lastKnown = null;
    this.burstLeft = 0;
    this.burstRest = 0;
    this.jumpT = U.rand(1, 4);
    this.abilT = U.rand(.5, 2);
    this.wanderA = Math.random() * Math.PI * 2;
    this.stuckT = 0;
    this.prevPos = { x: 0, z: 0 };
  }

  think(dt) {
    const f = this.f, g = f.g, cfg = this.cfg;
    const inp = { fwd: 0, back: 0, left: 0, right: 0, jump: 0, sprint: 0, fire: 0, reload: 0, ability: -1 };
    if (!f.alive || g.phase !== 'fight') return inp;

    /* ---------- pick target ---------- */
    const cands = g.fighters.filter(o => o.alive && !g.sameTeam(o, f));
    if (!cands.length) return inp;
    if (!this.target || !this.target.alive || this.retargetT <= 0) {
      let best = null, bestScore = -1e9;
      for (const o of cands) {
        const d = g.dist(f.pos, o.pos);
        let sc = -d;
        if (g.hasLOS(f.eyePos(), o.eyePos())) sc += 28;
        if (o.cloaked()) sc -= 60;
        if (o === this.target) sc += 8;
        if (o.hp < o.maxHp * .4) sc += 14;        // finish the wounded
        if (sc > bestScore) { bestScore = sc; best = o; }
      }
      this.target = best;
      this.retargetT = U.rand(.6, 1.4);
    }
    this.retargetT -= dt;
    const tgt = this.target;
    if (!tgt) return inp;

    const dist = g.dist(f.pos, tgt.pos);
    const visible = !tgt.cloaked() && g.hasLOS(f.eyePos(), tgt.eyePos());
    if (visible) { this.seenT += dt; this.lostT = 0; this.lastKnown = { ...tgt.pos }; }
    else { this.seenT = 0; this.lostT += dt; }

    /* ---------- aim ---------- */
    const aimAt = visible ? tgt : (this.lostT < 3 && this.lastKnown ? { pos: this.lastKnown } : null);
    if (aimAt) {
      const ap = aimAt.pos;
      // lead the target a little based on their velocity
      const lead = visible ? Math.min(.28, dist / 180) : 0;
      const tx = ap.x + (tgt.vel.x || 0) * lead;
      const tz = ap.z + (tgt.vel.z || 0) * lead;
      const ty = (ap.y !== undefined ? ap.y : 0) + tgt.eye * .78;
      const dx = tx - f.pos.x, dz = tz - f.pos.z, dy = ty - (f.pos.y + f.eye);
      const wantYaw = Math.atan2(-dx, -dz);
      const wantPitch = Math.atan2(dy, Math.hypot(dx, dz));
      const turn = cfg.turn * dt * (visible ? 1 : .5);
      f.yaw += U.clamp(U.angDiff(f.yaw, wantYaw), -turn, turn);
      f.pitch += U.clamp(U.angDiff(f.pitch, wantPitch), -turn, turn);
      f.pitch = U.clamp(f.pitch, -1.2, 1.2);
      // aim wobble so bots are not laser-perfect
      this.wob = (this.wob || 0) + dt * 3.1;
      f.yaw += Math.sin(this.wob) * cfg.err * .6;
      f.pitch += Math.cos(this.wob * 1.3) * cfg.err * .35;
    }

    /* ---------- movement ---------- */
    const ideal = 13;                       // preferred engagement distance
    const low = f.hp / f.maxHp < .35;
    this.strafeT -= dt;
    if (this.strafeT <= 0) { this.strafe = Math.random() < .5 ? 1 : -1; this.strafeT = U.rand(.7, 2.1); }

    if (visible) {
      if (dist > ideal + 5) inp.fwd = 1;
      else if (dist < ideal - 6 || low) inp.back = 1;
      if (this.strafe > 0) inp.right = 1; else inp.left = 1;
      if (dist > 26) inp.sprint = 1;
    } else if (this.lastKnown && this.lostT < 6) {
      // push toward last known position
      const dx = this.lastKnown.x - f.pos.x, dz = this.lastKnown.z - f.pos.z;
      f.yaw += U.clamp(U.angDiff(f.yaw, Math.atan2(-dx, -dz)), -cfg.turn * dt, cfg.turn * dt);
      inp.fwd = 1; inp.sprint = 1;
    } else {
      // wander toward the middle-ish
      this.wanderA += U.rand(-1, 1) * dt;
      const dx = Math.cos(this.wanderA) * 20 - f.pos.x, dz = Math.sin(this.wanderA) * 20 - f.pos.z;
      f.yaw += U.clamp(U.angDiff(f.yaw, Math.atan2(-dx, -dz)), -cfg.turn * dt, cfg.turn * dt);
      inp.fwd = 1; inp.sprint = 1;
    }

    /* ---------- don't walk off the world ---------- */
    if (g.map.voidDeath || true) {
      const dir = f.moveDirRaw(inp);
      if (dir) {
        const ax = f.pos.x + dir.x * 2.4, az = f.pos.z + dir.z * 2.4;
        if (!g.groundAhead(ax, az, f.pos.y)) {
          inp.fwd = 0; inp.back = 1; inp.sprint = 0;
          this.strafe *= -1;
        }
      }
      // keep inside the arena bounds
      const lim = g.map.half - 3;
      if (Math.abs(f.pos.x) > lim || Math.abs(f.pos.z) > lim) {
        const dxc = -f.pos.x, dzc = -f.pos.z;
        f.yaw += U.clamp(U.angDiff(f.yaw, Math.atan2(-dxc, -dzc)), -cfg.turn * dt, cfg.turn * dt);
        inp.back = 0; inp.fwd = 1;
      }
    }

    /* ---------- unstick ---------- */
    const moved = Math.hypot(f.pos.x - this.prevPos.x, f.pos.z - this.prevPos.z);
    this.prevPos.x = f.pos.x; this.prevPos.z = f.pos.z;
    if (moved < .02 && (inp.fwd || inp.back)) this.stuckT += dt; else this.stuckT = 0;
    if (this.stuckT > .5) { inp.jump = 1; this.strafe *= -1; this.stuckT = 0; this.wanderA += 2.1; }

    /* ---------- jump juke ---------- */
    this.jumpT -= dt;
    if (this.jumpT <= 0) { this.jumpT = U.rand(1.6, 5); if (visible && Math.random() < .5) inp.jump = 1; }

    /* ---------- shooting ---------- */
    if (f.clip <= 0) inp.reload = 1;
    else if (!visible && this.lostT > 1.6 && f.clip < f.magSize() * .5) inp.reload = 1;

    const aimErr = aimAt ? Math.abs(U.angDiff(f.yaw, Math.atan2(-(tgt.pos.x - f.pos.x), -(tgt.pos.z - f.pos.z)))) : 9;
    const inCone = aimErr < (0.06 + 6 / Math.max(6, dist));
    this.burstRest -= dt;
    if (visible && inCone && dist < WEAPON.range * .8 && this.seenT > cfg.react) {
      if (this.burstLeft <= 0 && this.burstRest <= 0) {
        this.burstLeft = U.randInt(cfg.burst[0], cfg.burst[1]);
      }
      if (this.burstLeft > 0) {
        inp.fire = 1;
        if (f.canFire()) { this.burstLeft--; if (this.burstLeft <= 0) this.burstRest = U.rand(.18, .5) * (2 - cfg.hold); }
      }
    } else this.burstLeft = 0;

    /* ---------- the shield ---------- */
    inp.guard = 0;
    const hurtRecently = U.now() - f.lastHurt < .85;
    const shieldFree = f.shieldUp || (!f.shieldLatch && U.now() >= f.shieldReady);
    if (shieldFree && !ST.stunned(f)) {
      const saw = SHIELD.has(f, 'saw'), force = SHIELD.has(f, 'forcefield');
      if (saw && visible && dist < 4.6) inp.guard = 1;               // press the blade into them
      else if (force && visible && dist < 7.5) inp.guard = 1;         // shove them off
      else if (ST.locked(f) && hurtRecently) inp.guard = 1;           // cannot shoot anyway
      else if (f.reloading && hurtRecently) inp.guard = 1;
      else if (low && hurtRecently && dist < 24) inp.guard = 1;
      else if (hurtRecently && this.burstRest > 0 && Math.random() < cfg.hold) inp.guard = 1;
      else if (f.st.burn > 0 && hurtRecently && dist < 14) inp.guard = 1;
    }
    if (inp.guard) { inp.fire = 0; inp.reload = 0; }
    /* a saw build wants to close the gap while the blade is out */
    if (inp.guard && SHIELD.has(f, 'saw') && visible && dist > 2.2) { inp.fwd = 1; inp.back = 0; }

    /* ---------- abilities ---------- */
    this.abilT -= dt;
    if (this.abilT <= 0 && f.abilities.length) {
      this.abilT = U.rand(.4, 1.1);
      if (Math.random() < cfg.abil) {
        const idx = this.chooseAbility(dist, visible, low);
        if (idx >= 0) inp.ability = idx;
      }
    }
    return inp;
  }

  chooseAbility(dist, visible, low) {
    const f = this.f, t = U.now();
    const ready = i => f.abilities[i] && f.abilities[i].ready <= t;
    const want = [];
    f.abilities.forEach((a, i) => {
      if (!ready(i)) return;
      let score = 0;
      switch (a.id) {
        case 'heal':       score = low ? 95 : (f.hp < f.maxHp * .7 ? 25 : 0); break;
        case 'overshield': score = visible && dist < 24 ? 70 : 10; break;
        case 'cloak':      score = low ? 80 : 5; break;
        case 'dash':       score = visible && (dist > 18 || low) ? 60 : 25; break;
        case 'leap':       score = visible && dist < 16 ? 55 : 10; break;
        case 'grenade':    score = visible && dist > 8 && dist < 30 ? 80 : (dist < 8 ? 0 : 15); break;
        case 'nova':       score = dist < 9 ? 90 : 0; break;
        case 'rail':       score = visible && dist > 14 ? 85 : 20; break;
        case 'drone':      score = visible ? 65 : 20; break;
        case 'slow':       score = visible && dist > 9 && dist < 26 ? 60 : 0; break;
      }
      if (score > 0) want.push({ i, score: score + U.rand(0, 12) });
    });
    if (!want.length) return -1;
    want.sort((a, b) => b.score - a.score);
    return want[0].score > 30 ? want[0].i : -1;
  }

  /* bots draft cards too — weighted toward a coherent build */
  pickCard(hand) {
    const f = this.f;
    let best = hand[0], bestScore = -1e9;
    for (const c of hand) {
      let s = U.rand(0, 20);
      if (c.kind === 'ability' && f.abilities.length < 2) s += 28;
      if (c.rarity === 'epic') s += 10;
      if (c.rarity === 'legend') s += 18;
      if (c.id === 'hp1' || c.id === 'shield1') s += 14;
      if (c.id === 'dmg1') s += 12;
      if (c.id === 'glass' && f.maxHp < 110) s -= 25;
      if (f.cardCount[c.id]) s += 6;             // bots like to double down
      if (s > bestScore) { bestScore = s; best = c; }
    }
    return best;
  }
}

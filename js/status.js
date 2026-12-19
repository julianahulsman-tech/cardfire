/* ============================================================
   status.js — elemental effects carried by bullets, and the
   combos between them. The host owns these; guests receive the
   timers in snapshots so their own movement matches.
   ============================================================ */

const ELEM = {
  burn: {
    id: 'burn', name: 'Burn', glyph: '\u2668', color: 0xff6a2a,
    dps: 6, time: 4, dpsPer: 2, timePer: 1,
  },
  poison: {
    id: 'poison', name: 'Poison', glyph: '\u2622', color: 0x7ddc3d,
    dps: 3.5, time: 7, dpsPer: 1.5, timePer: 1,
  },
  freeze: {
    id: 'freeze', name: 'Freeze', glyph: '\u2744', color: 0x8fdcff,
    chill: 22, stun: 1.0, chillPer: 8, stunPer: .25,
  },
  wet: {
    id: 'wet', name: 'Wet', glyph: '≈', color: 0x4aa8ff,
    time: 5, timePer: 2,
  },
};

/* chill decays, and a stun grants a short immunity so you can never be chain-locked */
const CHILL_DECAY = 16;      // per second
const STUN_IMMUNE = 2.6;     // seconds after a stun ends

const ST = {
  fresh() {
    return {
      burn: 0, burnDps: 0, burnSrc: null,
      pois: 0, poisDps: 0, poisSrc: null,
      wet: 0, chill: 0, stun: 0, immune: 0,
      lock: 0,            // weapon locked down
      blind: 0,           // flashed by a shield
      aegis: 0, aegisPow: 0,
    };
  },

  stunned(f) { return !!f.st && f.st.stun > 0; },
  locked(f) { return !!f.st && f.st.lock > 0; },
  wetted(f) { return !!f.st && f.st.wet > 0; },

  /* ---- applying an element on hit (host only) ---- */
  /* opts.noCancel: several elements arriving on the SAME bullet do not
     douse each other — only separate hits trade fire for water. */
  apply(g, target, elem, stacks, source, opts) {
    const st = target.st;
    const e = ELEM[elem];
    if (!e || !target.alive || !st) return;
    const noCancel = !!(opts && opts.noCancel);

    switch (elem) {
      case 'burn': {
        let time = e.time + e.timePer * (stacks - 1);
        if (st.wet > 0 && !noCancel) { st.wet = 0; time *= .5; g.fx.steam(target); }  // boils the water off
        st.burn = Math.max(st.burn, time);
        st.burnDps = Math.max(st.burnDps, e.dps + e.dpsPer * (stacks - 1));
        st.burnSrc = source;
        break;
      }
      case 'poison': {
        st.pois = Math.max(st.pois, e.time + e.timePer * (stacks - 1));
        st.poisDps = Math.max(st.poisDps, e.dps + e.dpsPer * (stacks - 1));
        st.poisSrc = source;
        break;
      }
      case 'freeze': {
        if (st.immune > 0) break;
        const wetBonus = st.wet > 0 ? 2.2 : 1;                            // water conducts the cold
        st.chill = Math.min(100, st.chill + (e.chill + e.chillPer * (stacks - 1)) * wetBonus);
        if (st.chill >= 100) {
          st.chill = 0;
          st.stun = (e.stun + e.stunPer * (stacks - 1)) * (st.wet > 0 ? 1.8 : 1);
          st.immune = st.stun + STUN_IMMUNE;
          g.fx.freeze(target);
          g.sfx('freeze', target);
          if (target.isPlayer) g.ui.msg('FROZEN', '', .8);
          g.feed(`${target.name} is frozen solid`, ELEM.freeze.color);
        }
        break;
      }
      case 'wet': {
        if (st.burn > 0 && !noCancel) { st.burn = 0; g.fx.steam(target); }            // the fire goes out
        st.wet = Math.max(st.wet, e.time + e.timePer * (stacks - 1));
        break;
      }
    }
  },

  /* ---- per-frame (host applies damage; everyone draws) ---- */
  tick(g, f, dt) {
    const st = f.st;
    if (!st) return;
    if (st.immune > 0) st.immune -= dt;

    if (st.stun > 0) {
      st.stun -= dt;
      if (st.stun <= 0) st.stun = 0;
    }
    if (st.chill > 0 && st.stun <= 0) st.chill = Math.max(0, st.chill - CHILL_DECAY * dt);
    if (st.wet > 0) st.wet -= dt;
    if (st.lock > 0) st.lock = Math.max(0, st.lock - dt);
    if (st.blind > 0) st.blind = Math.max(0, st.blind - dt);
    if (st.aegis > 0) st.aegis = Math.max(0, st.aegis - dt);

    /* burn and poison feed on each other */
    const both = st.burn > 0 && st.pois > 0 ? 1.25 : 1;

    if (st.burn > 0) {
      st.burn -= dt;
      if (g.auth && f.alive) f.takeDamage(st.burnDps * both * dt, st.burnSrc, { dot: true });
      if (Math.random() < dt * 14) g.fx.ember(f, ELEM.burn.color);
    }
    if (st.pois > 0) {
      st.pois -= dt;
      if (g.auth && f.alive) f.takeDamage(st.poisDps * both * dt, st.poisSrc, { dot: true });
      if (Math.random() < dt * 9) g.fx.ember(f, ELEM.poison.color);
    }
    if (st.wet > 0 && Math.random() < dt * 6) g.fx.ember(f, ELEM.wet.color);
  },

  /* movement feel while wet: you keep walking, you just stop gripping */
  frictionMul(f) { return this.wetted(f) ? 0.17 : 1; },
  accelMul(f) { return this.wetted(f) ? 0.42 : 1; },

  /* what the HUD shows */
  active(f) {
    const out = [];
    if (!f || !f.st) return out;
    if (f.st.burn > 0) out.push({ e: ELEM.burn, t: f.st.burn });
    if (f.st.pois > 0) out.push({ e: ELEM.poison, t: f.st.pois });
    if (f.st.wet > 0) out.push({ e: ELEM.wet, t: f.st.wet });
    if (f.st.stun > 0) out.push({ e: ELEM.freeze, t: f.st.stun });
    if (f.st.lock > 0) out.push({ e: { id: 'lock', glyph: '⛔', color: 0xffc94d, name: 'Locked' }, t: f.st.lock });
    if (f.st.blind > 0) out.push({ e: { id: 'blind', glyph: '☀', color: 0xffffff, name: 'Blinded' }, t: f.st.blind });
    return out;
  },
};

/* ============================================================
   SHIELD — right mouse. Not a stamina bar: you get it for a few
   seconds, then wait out a cooldown. Cards shorten that wait and
   bolt real weapons onto the plate.
   ============================================================ */
const SHIELD = {
  dur: 2.6,            // seconds it stays up
  cd: 9,               // seconds before you can raise it again
  block: 0.85,         // fraction of a covered hit removed
  integrity: 120,      // damage it can eat before shattering early
  shatterPenalty: 1.6, // cooldown multiplier when it shatters
  speedMul: 0.5,
  arc: 0.52,           // ~115 degrees of cover
  sawRange: 2.9,
  sawDps: 48,
  pushRadius: 9,
  pushDmg: 18,
  pushForce: 30,
  blastRadius: 7.5,
  blastDmg: 35,
  lockTime: 2.2,
  siphon: 0.35,
  staticSlow: 2.0,
  aegisRadius: 6.5,
  aegisDr: 0.25,

  covers(f, fromPos) {
    if (!f.shieldUp) return false;
    const dx = fromPos.x - f.pos.x, dz = fromPos.z - f.pos.z;
    const l = Math.hypot(dx, dz) || 1;
    const fx = -Math.sin(f.yaw), fz = -Math.cos(f.yaw);
    return (dx / l) * fx + (dz / l) * fz > this.arc;
  },

  mods(f) { return f.s.shieldMods || {}; },
  has(f, k) { return (f.s.shieldMods && f.s.shieldMods[k]) || 0; },

  /* ---- the moment it goes up ---- */
  onRaise(g, f) {
    g.fx.shieldRaise(f);
    g.sfx('shieldup', f);
    const push = this.has(f, 'forcefield');
    if (push && g.auth) {
      g.explode({ x: f.pos.x, y: f.pos.y + 1, z: f.pos.z },
        this.pushRadius + 1.5 * (push - 1), this.pushDmg * push, f,
        { knock: this.pushForce + 6 * (push - 1), color: 0x8fe9ff, self: false });
      g.sfx('nova', f);
    }
    if (this.has(f, 'flash') && g.auth) {
      for (const o of g.fighters) {
        if (!o.alive || g.sameTeam(o, f)) continue;
        if (g.dist(o.pos, f.pos) > 16 || !this.covers(f, o.pos)) continue;
        o.st.blind = Math.max(o.st.blind, 2.2);
        if (o.isPlayer) g.ui.blind(2.2);
      }
      g.fx.ring({ x: f.pos.x, y: f.pos.y + 1.2, z: f.pos.z }, 10, 0xffffff);
    }
  },

  /* ---- the moment it comes down ---- */
  onDrop(g, f, shattered) {
    if (this.has(f, 'blast') && g.auth) {
      const n = this.has(f, 'blast');
      g.explode({ x: f.pos.x, y: f.pos.y + 1, z: f.pos.z },
        this.blastRadius, this.blastDmg * n, f, { knock: 12, color: 0xff8a3d, self: false });
    }
    if (shattered) { g.fx.guardBreak(f); g.sfx('guardbreak', f); }
  },

  /* ---- while it is up ---- */
  tick(g, f, dt) {
    const saw = this.has(f, 'saw');
    if (saw && g.auth) {
      const reach = this.sawRange + .5 * (saw - 1);
      for (const o of g.fighters) {
        if (!o.alive || o === f || g.sameTeam(o, f)) continue;
        if (g.dist2d(f.pos, o.pos) > reach) continue;
        if (Math.abs(o.pos.y - f.pos.y) > 2.2) continue;
        if (!this.covers(f, o.pos)) continue;                 // the saw is on the front rim
        o.lastAttacker = f;
        o.takeDamage(this.sawDps * saw * dt, f, { dot: true });
        if (Math.random() < dt * 16) g.fx.sparks(o, 0xffd9a0);
      }
    }
    const aegis = this.has(f, 'aegis');
    if (aegis) {
      for (const o of g.fighters) {
        if (!o.alive || !g.sameTeam(o, f)) continue;
        if (o !== f && g.dist(o.pos, f.pos) > this.aegisRadius) continue;
        o.st.aegis = Math.max(o.st.aegis, .15);
        o.st.aegisPow = this.aegisDr * aegis;
      }
    }
  },

  /* ---- something hit the plate ---- */
  onBlock(g, f, attacker, absorbed) {
    g.fx.guardHit(f);
    if (!g.auth || !attacker || attacker === f || !attacker.s) return;

    const lock = this.has(f, 'lockdown');
    if (lock) {
      ST.lockWeapon(g, attacker, this.lockTime + .6 * (lock - 1), f);
    }
    const refl = f.s.shieldReflect;
    if (refl > 0) attacker.takeDamage(absorbed * refl, f, { dot: true });

    const sip = this.has(f, 'siphon');
    if (sip) f.heal(absorbed * this.siphon * sip);

    if (this.has(f, 'pyre')) ST.apply(g, attacker, 'burn', this.has(f, 'pyre'), f);
    if (this.has(f, 'cryo')) ST.apply(g, attacker, 'freeze', this.has(f, 'cryo'), f);
    if (this.has(f, 'static')) {
      attacker.slowUntil = Math.max(attacker.slowUntil, U.now() + this.staticSlow);
    }
  },
};

/* lockdown lives in the status block so it syncs like the elements do */
ST.lockWeapon = function (g, target, time, source) {
  if (!target.alive || !target.st) return;
  target.st.lock = Math.max(target.st.lock, time);
  g.fx.lockdown(target);
  g.sfx('lock', target);
  if (target.isPlayer) g.ui.msg('WEAPON LOCKED', '', .9);
  g.feed(`${source ? source.name : 'A shield'} locked ${target.name}'s weapon`, 0xffc94d);
};

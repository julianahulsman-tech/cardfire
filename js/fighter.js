/* ============================================================
   fighter.js — player & bot body: physics, weapon, stats, cards
   ============================================================ */

const PH = {
  radius: 0.42, height: 1.85, eye: 1.62,
  gravity: 30, jump: 10.4, accel: 110, airAccel: 32,
  friction: 11, airDrag: 0.6, maxFall: -55, step: 0.52,
};

class Fighter {
  constructor(game, cfg) {
    this.g = game;
    this.name = cfg.name;
    this.team = cfg.team;            // team index; FFA => unique per fighter
    this.slot = cfg.slot;            // index in game.fighters
    this.isPlayer = !!cfg.isPlayer;
    this.color = cfg.color;
    this.skill = cfg.skill ?? 1;

    this.pos = { x: 0, y: 0, z: 0 };
    this.vel = { x: 0, y: 0, z: 0 };
    this.yaw = 0; this.pitch = 0;
    this.eye = PH.eye;

    this.score = 0; this.kills = 0; this.deaths = 0; this.dmgDealt = 0;
    this.cards = []; this.cardCount = {}; this.abilities = [];
    this.perks = {};

    this.baseStats();
    this.recalc(true);
    this.st = ST.fresh();
    this.shieldUp = false;
    this.shieldT = 0;
    this.shieldReady = 0;
    this.shieldAbsorbed = 0;
    this.shieldLatch = false;

    if (!this.isPlayer) {
      this.mesh = buildFighterMesh(this.color);
      game.scene.add(this.mesh);
      this.plate = buildNamePlate(this.color);
      game.scene.add(this.plate.sprite);
      this.shieldMesh = buildGuardPlate(this.color);
      game.scene.add(this.shieldMesh);
    }
    this.netId = cfg.netId === undefined ? null : cfg.netId;
    this.remote = !!cfg.remote;
    this.track = new Track();                    // where the network says they were
    this.clock = new NetClock(1 / STATE_HZ);     // host: this guest's own clock
    this.ai = (this.isPlayer || this.remote) ? null : new BotBrain(this);
  }

  /* ---------------- stats ---------------- */
  baseStats() {
    this.s = {
      hpBonus: 0, maxHpMul: 1, shieldBonus: 0,
      damageMul: 1, reloadMul: 1, fireRateMul: 1, cdMul: 1, speedMul: 1,
      magBonus: 0, crit: 0, pierce: 0, lifesteal: 0, regen: 0, dr: 0,
      extraJumps: 0, adrenaline: 0, killRefund: 0, pellets: 1, spread: 0,
      shRegenMul: 1, shDelay: 4.5,
      bloodlust: false, secondWind: false,
      elems: {},                 // element -> card stacks, carried by every bullet
      shieldCdMul: 1, shieldDurBonus: 0, shieldIntegMul: 1, shieldReflect: 0,
      shieldMods: {},            // forcefield / saw / lockdown / ... -> stacks
    };
  }
  recalc(full) {
    const hpRatio = this.maxHp ? this.hp / this.maxHp : 1;
    this.maxHp = Math.round((100 + this.s.hpBonus) * this.s.maxHpMul);
    this.maxShield = Math.round(this.s.shieldBonus);
    if (full) { this.hp = this.maxHp; this.shield = this.maxShield; }
    else this.hp = Math.max(1, Math.min(this.maxHp, Math.round(this.maxHp * hpRatio)));
  }
  magSize()      { return WEAPON.mag + this.s.magBonus; }
  fireInterval() { return WEAPON.interval / this.s.fireRateMul; }
  reloadTime()   { return WEAPON.reload * this.s.reloadMul * (this.adrenalineOn() ? .7 : 1); }
  moveSpeed()    { let v = 7.4 * this.s.speedMul * (this.adrenalineOn() ? 1.3 : 1);
                   if (this.slowUntil > U.now()) v *= .5;
                   if (this.shieldUp) v *= SHIELD.speedMul;
                   return v; }
  shieldCdTime() { return SHIELD.cd * this.s.shieldCdMul; }
  shieldDur()    { return SHIELD.dur + this.s.shieldDurBonus; }
  shieldInteg()  { return SHIELD.integrity * this.s.shieldIntegMul; }
  shieldLeft()   { return Math.max(0, this.shieldReady - U.now()); }
  bulletDamage() {
    let d = WEAPON.dmg * this.s.damageMul;
    if (this.s.bloodlust) d *= 1 + .04 * this.bloodStacks;
    return d;
  }
  adrenalineOn() { return this.s.adrenaline > 0 && this.hp < this.maxHp * .4; }
  cloaked()      { return this.cloakUntil > U.now(); }

  /* ---------------- round lifecycle ---------------- */
  resetForRound(spawn) {
    this.pos = { x: spawn.x, y: spawn.y || 0.02, z: spawn.z };
    this.vel = { x: 0, y: 0, z: 0 };
    this.yaw = spawn.yaw; this.pitch = 0;
    this.recalc(true);
    this.alive = true;
    this.clip = this.magSize();
    this.reloading = false; this.reloadT = 0;
    this.nextShot = 0;
    this.jumpsLeft = 1 + this.s.extraJumps;
    this.grounded = false;
    this.iframes = 0; this.cloakUntil = 0; this.tempShieldUntil = 0; this.slowUntil = 0;
    this.lastHurt = -99; this.bloodStacks = 0; this.bloodUntil = 0;
    this.usedSecondWind = false;
    this.slamArmed = false;
    this.jumpCd = 0;
    this.st = ST.fresh();
    this.shieldUp = false;
    this.shieldT = 0;
    this.shieldReady = 0;
    this.shieldAbsorbed = 0;
    this.shieldLatch = false;
    this.recoilT = 0; this.bob = 0;
    this.killedBy = null;
    this.lastAttacker = null;
    this.track.clear();
    this.srvHp = undefined;
    for (const a of this.abilities) a.ready = 0;
    if (this.mesh) { this.mesh.visible = true; this.mesh.traverse(o => { if (o.material) o.material.opacity = 1; }); }
    if (this.plate) this.plate.sprite.visible = true;
    if (this.ai) this.ai.reset();
  }

  /* ---------------- cards ---------------- */
  takeCard(card) {
    const owned = this.cardCount[card.id] || 0;
    this.cardCount[card.id] = owned + 1;
    this.cards.push(card.id);
    const label = card.apply(this, this.g);
    if (label) this.perks[label] = (this.perks[label] || 0) + 1;
  }
  grantAbility(id) {
    const have = this.abilities.find(a => a.id === id);
    if (have) { have.cdMul *= 0.7; return; }          // duplicate -> shorter cooldown
    if (this.abilities.length >= 3) { this.s.cdMul *= .85; return; }
    this.abilities.push({ id, def: ABILITIES[id], ready: 0, cdMul: 1 });
  }
  abilityCd(a) { return a.def.cd * a.cdMul * this.s.cdMul; }
  useAbility(i) {
    const a = this.abilities[i];
    if (!a || !this.alive || ST.stunned(this)) return false;
    const t = U.now();
    if (a.ready > t) return false;
    if (a.def.cast(this.g, this)) {
      a.ready = t + this.abilityCd(a);
      if (this.isPlayer && this.g.net.isGuest) this.g.net.sendAbility(a.id);
      return true;
    }
    return false;
  }
  refundCooldowns(frac) {
    const t = U.now();
    for (const a of this.abilities) {
      if (a.ready > t) a.ready = Math.max(t, a.ready - this.abilityCd(a) * frac);
    }
  }

  /* ---------------- combat ---------------- */
  heal(amount) {
    if (!this.alive) return;
    this.hp = Math.min(this.maxHp, this.hp + amount);
    this.g.fx.healPop(this);
  }
  takeDamage(amount, from, opts = {}) {
    if (!this.alive) return 0;
    if (this.iframes > 0 && !opts.trueDmg) return 0;

    /* a raised shield eats most of a frontal hit, and shatters if overloaded */
    if (!opts.dot && !opts.trueDmg && this.shieldUp) {
      const src = opts.pos || (from && from !== this ? from.pos : null);
      if (src && SHIELD.covers(this, src)) {
        const absorbed = amount * SHIELD.block;
        amount -= absorbed;
        this.shieldAbsorbed += absorbed;
        SHIELD.onBlock(this.g, this, from, absorbed);
        if (this.shieldAbsorbed >= this.shieldInteg()) {
          this.dropShield(true);
          if (this.isPlayer) this.g.ui.msg('SHIELD SHATTERED', '', .9);
        }
      }
    }
    /* standing inside an ally's Aegis */
    if (this.st && this.st.aegis > 0 && !opts.trueDmg) amount *= (1 - this.st.aegisPow);

    let dmg = amount * (1 - this.s.dr);
    const before = this.hp + this.shield;

    if (this.shield > 0) {
      const absorbed = Math.min(this.shield, dmg);
      this.shield -= absorbed; dmg -= absorbed;
    }
    this.hp -= dmg;
    this.lastHurt = U.now();
    this.cloakUntil = 0;

    if (this.hp <= 0 && this.s.secondWind && !this.usedSecondWind) {
      this.usedSecondWind = true;
      this.hp = 1; this.shield = Math.max(this.maxShield, 50);
      this.g.fx.ring({ x: this.pos.x, y: this.pos.y + .5, z: this.pos.z }, 4, 0xffc94d);
      this.g.feed(`${this.name} refused to die`, this.color);
    }
    const dealt = before - (this.hp + this.shield);

    if (from && from !== this && from.s) {
      from.dmgDealt += dealt;
      if (from.s.lifesteal) from.heal(dealt * from.s.lifesteal);
      if (from.s.bloodlust) {
        from.bloodStacks = Math.min(10, from.bloodStacks + 1);
        from.bloodUntil = U.now() + 4;
      }
    }
    if (this.hp <= 0) this.die(from);
    else if (this.isPlayer && !opts.dot) this.g.ui.hurt(dealt / this.maxHp);
    return dealt;
  }
  die(from) {
    if (!this.alive) return;
    this.alive = false;
    this.shieldUp = false;
    if (this.shieldMesh) this.shieldMesh.visible = false;
    this.deaths++;
    this.killedBy = from;
    this.vel = { x: 0, y: 0, z: 0 };
    if (this.mesh) this.mesh.visible = false;
    if (this.plate) this.plate.sprite.visible = false;
    this.g.fx.death(this);
    if (from && from !== this && from.s) {
      from.kills++;
      from.killRefund();
      if (from.remote && from.netId && this.g.auth) this.g.net.toOne(from.netId, { k: 'ref' });
      this.g.feed(`${from.name} \u2192 ${this.name}`, from.color);
    } else {
      this.g.feed(`${this.name} was eliminated`, 0x8b95ad);
    }
    this.g.onDeath(this);
  }

  killRefund() {
    if (!this.s.killRefund) return;
    this.clip = this.magSize(); this.reloading = false;
    this.refundCooldowns(this.s.killRefund);
  }

  startReload() {
    if (this.reloading || this.clip >= this.magSize()) return;
    if (this.shieldUp || ST.stunned(this)) return;
    this.reloading = true;
    this.reloadT = this.reloadTime();
    this.reloadTotal = this.reloadT;
    if (this.isPlayer) this.g.sfx('reload');
  }
  canFire() {
    return this.alive && !this.reloading && this.clip > 0 && U.now() >= this.nextShot &&
           !this.shieldUp && !ST.stunned(this) && !ST.locked(this);
  }
  fire() {
    if (!this.canFire()) return false;
    this.clip--;
    this.nextShot = U.now() + this.fireInterval();
    this.recoilT = 1;
    this.cloakUntil = 0;
    const spreadBase = (this.horizSpeed() > 2 ? WEAPON.moveSpread : WEAPON.spread) + this.s.spread;
    for (let p = 0; p < this.s.pellets; p++) {
      this.g.fireBullet(this, spreadBase * (p ? 1.6 : 1));
    }
    this.pitch -= WEAPON.recoil * (this.isPlayer ? 1 : .4);
    if (this.clip <= 0) this.startReload();
    this.g.sfx('shot', this);
    return true;
  }

  /* ---------------- helpers ---------------- */
  horizSpeed() { return Math.hypot(this.vel.x, this.vel.z); }
  eyePos() { return { x: this.pos.x, y: this.pos.y + this.eye, z: this.pos.z }; }
  aimDir() {
    const cp = Math.cos(this.pitch);
    return { x: -Math.sin(this.yaw) * cp, y: Math.sin(this.pitch), z: -Math.cos(this.yaw) * cp };
  }
  moveDir() {
    const m = this.input || {};
    let fx = 0, fz = 0;
    if (m.fwd) fz -= 1; if (m.back) fz += 1;
    if (m.left) fx -= 1; if (m.right) fx += 1;
    if (!fx && !fz) { const a = this.aimDir(); return { x: a.x, z: a.z }; }
    const len = Math.hypot(fx, fz);
    fx /= len; fz /= len;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    return { x: fx * c + fz * s, z: -fx * s + fz * c };    // yaw-rotated
  }

  /* ---------------- per-frame ---------------- */
  /* timers and regeneration — the host runs these for remote players too */
  passives(dt) {
    const t = U.now();
    if (this.iframes > 0) this.iframes -= dt;
    if (this.s.bloodlust && this.bloodUntil < t) this.bloodStacks = 0;
    if (this.tempShieldUntil && this.tempShieldUntil < t) {
      this.shield = Math.min(this.shield, this.maxShield);
      this.tempShieldUntil = 0;
    }
    if (t - this.lastHurt > 3 && this.s.regen > 0 && this.hp < this.maxHp) {
      this.hp = Math.min(this.maxHp, this.hp + this.s.regen * dt);
    }
    if (t - this.lastHurt > this.s.shDelay && this.shield < this.maxShield) {
      this.shield = Math.min(this.maxShield, this.shield + 22 * this.s.shRegenMul * dt);
    }
  }
  update(dt, input) {
    this.input = input;
    if (!this.alive) return;

    this.passives(dt);
    ST.tick(this.g, this, dt);
    if (ST.stunned(this)) {
      input = { fwd: 0, back: 0, left: 0, right: 0, jump: 0, sprint: 0, fire: 0, reload: 0, ability: -1, guard: 0 };
      this.input = input;
    }
    this.updateShield(dt, input);
    /* weapon */
    if (this.reloading) {
      this.reloadT -= dt;
      if (this.reloadT <= 0) { this.reloading = false; this.clip = this.magSize(); }
    }
    if (input.fire && !this.shieldUp) this.fire();
    if (input.reload) this.startReload();
    for (let i = 0; i < 3; i++) if (input.ability === i) this.useAbility(i);

    this.physics(dt, input);
    if (this.recoilT > 0) this.recoilT = Math.max(0, this.recoilT - dt * 7);
  }

  raiseShield() {
    this.shieldUp = true;
    this.shieldT = this.shieldDur();
    this.shieldAbsorbed = 0;
    SHIELD.onRaise(this.g, this);
  }
  dropShield(shattered) {
    if (!this.shieldUp) return;
    this.shieldUp = false;
    this.shieldLatch = true;                 // let go before you can raise it again
    this.shieldReady = U.now() + this.shieldCdTime() * (shattered ? SHIELD.shatterPenalty : 1);
    SHIELD.onDrop(this.g, this, shattered);
    if (this.shieldMesh) this.shieldMesh.visible = false;
  }
  updateShield(dt, input) {
    const t = U.now();
    if (!input.guard) this.shieldLatch = false;

    if (this.shieldUp) {
      this.shieldT -= dt;
      SHIELD.tick(this.g, this, dt);
      if (this.shieldT <= 0 || !input.guard || ST.stunned(this)) this.dropShield(false);
    } else if (input.guard && !this.shieldLatch && t >= this.shieldReady && !ST.stunned(this)) {
      this.raiseShield();
    }

    if (this.shieldMesh) {
      this.shieldMesh.visible = this.shieldUp;
      if (this.shieldUp) {
        this.shieldMesh.position.set(
          this.pos.x - Math.sin(this.yaw) * .78, this.pos.y + 1.15, this.pos.z - Math.cos(this.yaw) * .78);
        this.shieldMesh.rotation.y = this.yaw;
        const saw = SHIELD.has(this, 'saw');
        if (saw) this.shieldMesh.rotation.z += dt * 14;
      }
    }
  }

  physics(dt, input) {
    const wantDir = (input.fwd || input.back || input.left || input.right)
      ? this.moveDirRaw(input) : null;

    let speed = this.moveSpeed() * (input.sprint && input.fwd ? 1.24 : 1);
    const accel = (this.grounded ? PH.accel : PH.airAccel) * ST.accelMul(this);

    if (wantDir) {
      this.vel.x += wantDir.x * accel * dt;
      this.vel.z += wantDir.z * accel * dt;
    }
    /* friction / clamp */
    if (this.grounded) {
      const f = Math.max(0, 1 - PH.friction * ST.frictionMul(this) * dt);
      if (!wantDir) { this.vel.x *= f; this.vel.z *= f; }
    }
    const hs = this.horizSpeed();
    const slide = ST.wetted(this) ? 1.35 : 1;
    const cap = this.grounded ? speed * slide : Math.max(speed, hs * .999);
    if (hs > cap) { const k = cap / hs; this.vel.x *= k; this.vel.z *= k; }

    /* jump */
    if (this.jumpCd > 0) this.jumpCd -= dt;
    if (input.jump && this.jumpsLeft > 0 && this.jumpCd <= 0) {
      this.vel.y = PH.jump;
      this.jumpsLeft--;
      this.grounded = false;
      this.jumpCd = 0.18;
    }

    /* gravity */
    this.vel.y = Math.max(PH.maxFall, this.vel.y - PH.gravity * dt);

    this.g.moveFighter(this, dt);

    if (this.grounded) {
      this.jumpsLeft = 1 + this.s.extraJumps;
      if (this.slamArmed) {
        if (this.isPlayer && this.g.net.isGuest) this.g.net.sendSlam();
        this.slam(this.pos);
      }
    }
    this.bob += this.horizSpeed() * dt * 1.7;
  }

  slam(at) {
    this.slamArmed = false;
    this.g.explode({ x: at.x, y: at.y + .3, z: at.z }, 7, 45, this,
                   { knock: 16, color: 0xffc94d, self: false });
    this.g.sfx('nova');
  }

  moveDirRaw(m) {
    let fx = 0, fz = 0;
    if (m.fwd) fz -= 1; if (m.back) fz += 1;
    if (m.left) fx -= 1; if (m.right) fx += 1;
    if (!fx && !fz) return null;
    const len = Math.hypot(fx, fz); fx /= len; fz /= len;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    return { x: fx * c + fz * s, z: -fx * s + fz * c };
  }

  /* remote players: the host still ticks their burn and guard */
  remoteUpdate(dt) {
    if (!this.alive) return;
    if (this.g.auth) this.passives(dt);
    ST.tick(this.g, this, dt);
    if (this.shieldUp) {
      this.shieldT -= dt;
      SHIELD.tick(this.g, this, dt);
      if (this.shieldT <= 0) this.dropShield(false);
    }
    if (this.shieldMesh) {
      this.shieldMesh.visible = this.shieldUp;
      if (this.shieldUp) {
        this.shieldMesh.position.set(
          this.pos.x - Math.sin(this.yaw) * .78, this.pos.y + 1.15, this.pos.z - Math.cos(this.yaw) * .78);
        this.shieldMesh.rotation.y = this.yaw;
        if (SHIELD.has(this, 'saw')) this.shieldMesh.rotation.z += dt * 14;
      }
    }
  }

  /* sync avatar mesh (bots only) */
  syncMesh() {
    if (!this.mesh) return;
    this.mesh.position.set(this.pos.x, this.pos.y, this.pos.z);
    this.mesh.rotation.y = this.yaw;
    const cl = this.cloaked();
    this.mesh.traverse(o => {
      if (o.material && o.material.transparent !== undefined) {
        o.material.transparent = cl;
        o.material.opacity = cl ? .18 : 1;
      }
    });
    const legs = this.mesh.userData.legs;
    if (legs) {
      const sw = Math.sin(this.bob * 2.6) * Math.min(.6, this.horizSpeed() * .08);
      legs[0].rotation.x = sw; legs[1].rotation.x = -sw;
    }
    const head = this.mesh.userData.head;
    if (head) head.rotation.x = U.clamp(-this.pitch, -.5, .5);
    if (this.plate) {
      this.plate.sprite.position.set(this.pos.x, this.pos.y + 2.35, this.pos.z);
      drawNamePlate(this.plate, this.name, this.hp / this.maxHp,
                    this.maxShield ? this.shield / Math.max(1, this.maxShield) : 0, this.st);
    }
  }
}

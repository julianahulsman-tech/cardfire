/* ============================================================
   cards.js — the draft pool: stat buffs + special abilities
   Every card has apply(f, g) and returns a short perk label.
   ============================================================ */

/* ---------------- ABILITIES (bound to Q / E / F) ---------------- */
const ABILITIES = {
  dash: {
    id: 'dash', name: 'Blink Dash', glyph: '\u27A4', cd: 5,
    desc: 'Burst forward through space. Brief invulnerability.',
    cast(g, f) {
      const dir = f.moveDir();
      f.vel.x = dir.x * 34; f.vel.z = dir.z * 34;
      if (!f.grounded) f.vel.y = Math.max(f.vel.y, 2);
      f.iframes = 0.28;
      g.fx.trail(f.pos, f.team);
      g.sfx('dash');
      return true;
    }
  },
  leap: {
    id: 'leap', name: 'Kinetic Leap', glyph: '\u2191', cd: 7,
    desc: 'Launch skyward and slam down for area damage on landing.',
    cast(g, f) {
      f.vel.y = 17;
      f.slamArmed = true;
      g.sfx('dash');
      return true;
    }
  },
  grenade: {
    id: 'grenade', name: 'Frag Charge', glyph: '\u25C9', cd: 8,
    desc: 'Lob a bouncing charge. 55 damage in a wide blast.',
    cast(g, f) {
      const d = f.aimDir();
      g.spawnGrenade(
        { x: f.pos.x + d.x * .8, y: f.pos.y + f.eye - .2, z: f.pos.z + d.z * .8 },
        { x: d.x * 24, y: d.y * 24 + 5, z: d.z * 24 }, f, 55, 6.5
      );
      g.sfx('throw');
      return true;
    }
  },
  nova: {
    id: 'nova', name: 'Shock Nova', glyph: '\u2733', cd: 9,
    desc: 'Discharge a ring: 40 damage and heavy knockback nearby.',
    cast(g, f) {
      g.explode({ x: f.pos.x, y: f.pos.y + .9, z: f.pos.z }, 9, 40, f, { knock: 26, color: 0x45d7ff, self: false });
      g.sfx('nova');
      return true;
    }
  },
  heal: {
    id: 'heal', name: 'Med Pulse', glyph: '\u271A', cd: 14,
    desc: 'Restore 55 health to yourself and nearby allies.',
    cast(g, f) {
      g.fx.ring({ x: f.pos.x, y: f.pos.y + .4, z: f.pos.z }, 7, 0x3ddc84);
      for (const o of g.fighters) {
        if (!o.alive || !g.sameTeam(o, f)) continue;
        if (o === f || g.dist(o.pos, f.pos) < 7) o.heal(55);
      }
      g.sfx('heal');
      return true;
    }
  },
  overshield: {
    id: 'overshield', name: 'Bastion Field', glyph: '\u25C8', cd: 16,
    desc: 'Project 70 temporary shield for 6 seconds.',
    cast(g, f) {
      f.shield = Math.min(f.maxShield + 70, f.shield + 70);
      f.tempShieldUntil = U.now() + 6;
      g.fx.ring({ x: f.pos.x, y: f.pos.y + .4, z: f.pos.z }, 3.4, 0x45d7ff);
      g.sfx('shield');
      return true;
    }
  },
  cloak: {
    id: 'cloak', name: 'Phase Cloak', glyph: '\u25CC', cd: 18,
    desc: 'Vanish for 4s. Enemies lose track of you. Firing breaks it.',
    cast(g, f) {
      f.cloakUntil = U.now() + 4;
      g.sfx('cloak');
      return true;
    }
  },
  rail: {
    id: 'rail', name: 'Rail Shot', glyph: '\u2316', cd: 10,
    desc: 'Fire a piercing beam: 85 damage through everything in line.',
    cast(g, f) {
      g.railShot(f);
      g.sfx('rail');
      return true;
    }
  },
  drone: {
    id: 'drone', name: 'Sentry Drone', glyph: '\u2699', cd: 20,
    desc: 'Deploy a drone that hunts and shoots enemies for 10 seconds.',
    cast(g, f) {
      g.spawnDrone(f);
      g.sfx('deploy');
      return true;
    }
  },
  slow: {
    id: 'slow', name: 'Tar Field', glyph: '\u25D4', cd: 13,
    desc: 'Create a field that halves enemy speed for 5 seconds.',
    cast(g, f) {
      const d = f.aimDir();
      g.spawnField({ x: f.pos.x + d.x * 7, y: 0, z: f.pos.z + d.z * 7 }, 6.5, 5, f);
      g.sfx('deploy');
      return true;
    }
  },
};

/* ---------------- CARD POOL ---------------- */
/* kind: stat | ability | weapon   rarity: common | rare | epic | legend */
const CARDS = [
  /* ---- reload / ammo ---- */
  { id: 'reload1', name: 'Rapid Loader', glyph: '\u21BB', kind: 'stat', rarity: 'common', weight: 10, max: 5,
    desc: 'Reload 22% faster.',
    apply: f => { f.s.reloadMul *= 0.78; return 'Reload'; } },
  { id: 'mag', name: 'Drum Magazine', glyph: '\u2637', kind: 'weapon', rarity: 'common', weight: 9, max: 5,
    desc: '+5 rounds per magazine.',
    apply: f => { f.s.magBonus += 5; f.clip = f.magSize(); return 'Mag'; } },
  { id: 'firerate', name: 'Hair Trigger', glyph: '\u22EF', kind: 'weapon', rarity: 'rare', weight: 7, max: 4,
    desc: 'Fire 16% faster.',
    apply: f => { f.s.fireRateMul *= 1.16; return 'Fire rate'; } },

  /* ---- damage ---- */
  { id: 'dmg1', name: 'Overcharge', glyph: '\u26A1', kind: 'stat', rarity: 'common', weight: 10, max: 6,
    desc: '+18% weapon damage.',
    apply: f => { f.s.damageMul *= 1.18; return 'Damage'; } },
  { id: 'crit', name: 'Hollow Points', glyph: '\u2727', kind: 'weapon', rarity: 'rare', weight: 7, max: 3,
    desc: '+22% chance to deal double damage.',
    apply: f => { f.s.crit += 0.22; return 'Crit'; } },
  { id: 'pierce', name: 'Tungsten Core', glyph: '\u2192', kind: 'weapon', rarity: 'epic', weight: 4, max: 2,
    desc: 'Shots pierce one extra enemy and punch through cover edges.',
    apply: f => { f.s.pierce += 1; return 'Pierce'; } },
  { id: 'glass', name: 'Glass Cannon', glyph: '\u25C6', kind: 'stat', rarity: 'epic', weight: 4, max: 2,
    desc: '+45% damage, but \u221225% maximum health.',
    apply: f => { f.s.damageMul *= 1.45; f.s.maxHpMul *= 0.75; f.recalc(true); return 'Glass'; } },

  /* ---- health / defence ---- */
  { id: 'hp1', name: 'Vital Surge', glyph: '\u2665', kind: 'stat', rarity: 'common', weight: 10, max: 6,
    desc: '+35 maximum health and heal for the same.',
    apply: f => { f.s.hpBonus += 35; f.recalc(); f.heal(35); return 'Health'; } },
  { id: 'jugg', name: 'Juggernaut', glyph: '\u26C9', kind: 'stat', rarity: 'rare', weight: 6, max: 3,
    desc: '+85 maximum health, \u221210% movement speed.',
    apply: f => { f.s.hpBonus += 85; f.s.speedMul *= 0.9; f.recalc(); f.heal(85); return 'Juggernaut'; } },
  { id: 'armor', name: 'Bulwark Plating', glyph: '\u26E8', kind: 'stat', rarity: 'rare', weight: 6, max: 4,
    desc: 'Take 15% less damage from all sources.',
    apply: f => { f.s.dr = 1 - (1 - f.s.dr) * 0.85; return 'Armor'; } },
  { id: 'regen', name: 'Nanoweave', glyph: '\u2748', kind: 'stat', rarity: 'rare', weight: 6, max: 4,
    desc: 'Regenerate 5 health per second after 3s without taking damage.',
    apply: f => { f.s.regen += 5; return 'Regen'; } },
  { id: 'lifesteal', name: 'Vampiric Rounds', glyph: '\u2620', kind: 'weapon', rarity: 'rare', weight: 6, max: 4,
    desc: 'Heal for 14% of all damage you deal.',
    apply: f => { f.s.lifesteal += 0.14; return 'Lifesteal'; } },

  /* ---- shield ---- */
  { id: 'shield1', name: 'Hardlight Cell', glyph: '\u25A3', kind: 'stat', rarity: 'common', weight: 10, max: 6,
    desc: '+45 shield. Shields recharge out of combat.',
    apply: f => { f.s.shieldBonus += 45; f.recalc(); f.shield = f.maxShield; return 'Shield'; } },
  { id: 'shieldfast', name: 'Capacitor Bank', glyph: '\u29C9', kind: 'stat', rarity: 'rare', weight: 6, max: 3,
    desc: 'Shields recharge twice as fast and start 1s sooner.',
    apply: f => { f.s.shRegenMul *= 2; f.s.shDelay = Math.max(.8, f.s.shDelay - 1); return 'Recharge'; } },

  /* ---- speed / mobility ---- */
  { id: 'speed1', name: 'Light Step', glyph: '\u279C', kind: 'stat', rarity: 'common', weight: 10, max: 5,
    desc: '+12% movement speed.',
    apply: f => { f.s.speedMul *= 1.12; return 'Speed'; } },
  { id: 'djump', name: 'Aerial Rig', glyph: '\u21C8', kind: 'stat', rarity: 'rare', weight: 6, max: 2,
    desc: 'Gain an extra mid-air jump.',
    apply: f => { f.s.extraJumps += 1; return 'Air jump'; } },
  { id: 'adrenaline', name: 'Adrenaline', glyph: '\u2764', kind: 'stat', rarity: 'epic', weight: 4, max: 2,
    desc: 'Below 40% health: +30% speed and +30% reload speed.',
    apply: f => { f.s.adrenaline += 1; return 'Adrenaline'; } },

  /* ---- cooldown ---- */
  { id: 'cd1', name: 'Flow State', glyph: '\u29D7', kind: 'stat', rarity: 'common', weight: 9, max: 5,
    desc: 'Ability cooldowns recharge 20% faster.',
    apply: f => { f.s.cdMul *= 0.8; return 'Cooldown'; } },
  { id: 'killcd', name: 'Executioner', glyph: '\u2694', kind: 'stat', rarity: 'epic', weight: 4, max: 2,
    desc: 'Kills instantly reload your weapon and refund 40% of all cooldowns.',
    apply: f => { f.s.killRefund += 0.4; return 'Executioner'; } },

  /* ---- legendary ---- */
  { id: 'berserk', name: 'Bloodlust', glyph: '\u2668', kind: 'stat', rarity: 'legend', weight: 2, max: 1,
    desc: 'Each hit you land stacks +4% damage for 4s, up to +40%.',
    apply: f => { f.s.bloodlust = true; return 'Bloodlust'; } },
  { id: 'secondwind', name: 'Second Wind', glyph: '\u2638', kind: 'stat', rarity: 'legend', weight: 2, max: 1,
    desc: 'Once per round, survive a lethal hit at 1 HP with a full shield.',
    apply: f => { f.s.secondWind = true; return 'Second Wind'; } },
  { id: 'twin', name: 'Twin Barrels', glyph: '\u2016', kind: 'weapon', rarity: 'legend', weight: 2, max: 1,
    desc: 'Fire two rounds per shot at 65% damage each. Spread increases.',
    apply: f => { f.s.pellets += 1; f.s.damageMul *= 0.65; f.s.spread += 0.012; return 'Twin'; } },
  /* ---- elemental rounds: what your bullets DO ---- */
  { id: 'e_burn', name: 'Incendiary Rounds', glyph: '♨', kind: 'element', rarity: 'rare', weight: 9, max: 3,
    desc: 'Your shots set targets alight: 6 damage per second for 4s. Stacks raise both.',
    apply: f => { f.s.elems.burn = (f.s.elems.burn || 0) + 1; return 'Burn'; } },
  { id: 'e_poison', name: 'Venom Rounds', glyph: '☢', kind: 'element', rarity: 'rare', weight: 9, max: 3,
    desc: 'Your shots poison: 3.5 damage per second for 7s. Ignores nothing, forgives nothing.',
    apply: f => { f.s.elems.poison = (f.s.elems.poison || 0) + 1; return 'Poison'; } },
  { id: 'e_freeze', name: 'Cryo Rounds', glyph: '❄', kind: 'element', rarity: 'epic', weight: 7, max: 3,
    desc: 'Hits build chill. At full chill the target is frozen in place for 1s, then briefly immune.',
    apply: f => { f.s.elems.freeze = (f.s.elems.freeze || 0) + 1; return 'Freeze'; } },
  { id: 'e_wet', name: 'Hydro Rounds', glyph: '≈', kind: 'element', rarity: 'rare', weight: 9, max: 3,
    desc: 'Soaks targets for 5s: they slide instead of gripping. Water conducts cold and kills fire.',
    apply: f => { f.s.elems.wet = (f.s.elems.wet || 0) + 1; return 'Wet'; } },
  { id: 'e_all', name: 'Elemental Core', glyph: '✵', kind: 'element', rarity: 'legend', weight: 2, max: 1,
    desc: 'One stack of every element on every shot: burn, poison, chill and soak. They do not cancel each other.',
    apply: f => {
      for (const k of ['burn', 'poison', 'freeze', 'wet']) f.s.elems[k] = (f.s.elems[k] || 0) + 1;
      return 'Elemental';
    } },

  /* ---- the shield (right mouse): cooldown, then real weapons on it ---- */
  { id: 's_cd', name: 'Shield Capacitor', glyph: '⧗', kind: 'shield', rarity: 'common', weight: 10, max: 5,
    desc: 'Your shield comes back 18% sooner. Stacks hard.',
    apply: f => { f.s.shieldCdMul *= 0.82; return 'Shield CD'; } },
  { id: 's_dur', name: 'Extended Plate', glyph: '▭', kind: 'shield', rarity: 'common', weight: 9, max: 4,
    desc: 'Hold the shield up 0.9s longer each time you raise it.',
    apply: f => { f.s.shieldDurBonus += 0.9; return 'Shield time'; } },
  { id: 's_integ', name: 'Hardened Plate', glyph: '⛨', kind: 'shield', rarity: 'rare', weight: 7, max: 3,
    desc: 'The shield absorbs 60% more damage before it shatters.',
    apply: f => { f.s.shieldIntegMul *= 1.6; return 'Plate'; } },

  { id: 's_force', name: 'Forcefield', glyph: '◎', kind: 'shield', rarity: 'epic', weight: 5, max: 2,
    desc: 'Raising the shield detonates a field: everyone within 9m is hurled away for 18 damage.',
    apply: f => { f.s.shieldMods.forcefield = (f.s.shieldMods.forcefield || 0) + 1; return 'Forcefield'; } },
  { id: 's_saw', name: 'Saw Edge', glyph: '⚙', kind: 'shield', rarity: 'epic', weight: 5, max: 3,
    desc: 'A spinning blade rims the shield: 48 damage per second to anyone you press it against.',
    apply: f => { f.s.shieldMods.saw = (f.s.shieldMods.saw || 0) + 1; return 'Saw'; } },
  { id: 's_lock', name: 'Lockdown Clamps', glyph: '⛔', kind: 'shield', rarity: 'epic', weight: 5, max: 2,
    desc: "Anything your shield blocks seizes that shooter's weapon for 2.2s. They can still move — they just cannot shoot.",
    apply: f => { f.s.shieldMods.lockdown = (f.s.shieldMods.lockdown || 0) + 1; return 'Lockdown'; } },
  { id: 's_blast', name: 'Backblast', glyph: '✹', kind: 'shield', rarity: 'epic', weight: 4, max: 2,
    desc: 'Dropping the shield releases a shockwave: 35 damage in 7.5m.',
    apply: f => { f.s.shieldMods.blast = (f.s.shieldMods.blast || 0) + 1; return 'Backblast'; } },

  { id: 's_reflect', name: 'Kinetic Deflection', glyph: '↺', kind: 'shield', rarity: 'epic', weight: 5, max: 3,
    desc: 'The shield throws 25% of everything it blocks straight back at the shooter.',
    apply: f => { f.s.shieldReflect += 0.25; return 'Deflect'; } },
  { id: 's_siphon', name: 'Siphon Plate', glyph: '☙', kind: 'shield', rarity: 'rare', weight: 7, max: 3,
    desc: 'Heal for 35% of everything the shield absorbs.',
    apply: f => { f.s.shieldMods.siphon = (f.s.shieldMods.siphon || 0) + 1; return 'Siphon'; } },
  { id: 's_pyre', name: 'Pyre Plate', glyph: '♨', kind: 'shield', rarity: 'rare', weight: 7, max: 3,
    desc: 'Shots that hit your shield set the shooter alight.',
    apply: f => { f.s.shieldMods.pyre = (f.s.shieldMods.pyre || 0) + 1; return 'Pyre'; } },
  { id: 's_cryo', name: 'Rime Plate', glyph: '❄', kind: 'shield', rarity: 'rare', weight: 7, max: 3,
    desc: 'Shots that hit your shield chill the shooter. Enough of them and they freeze.',
    apply: f => { f.s.shieldMods.cryo = (f.s.shieldMods.cryo || 0) + 1; return 'Rime'; } },
  { id: 's_static', name: 'Static Plate', glyph: '⚡', kind: 'shield', rarity: 'rare', weight: 7, max: 3,
    desc: 'Shots that hit your shield slow the shooter by half for 2s.',
    apply: f => { f.s.shieldMods.static = (f.s.shieldMods.static || 0) + 1; return 'Static'; } },
  { id: 's_flash', name: 'Flash Plate', glyph: '☀', kind: 'shield', rarity: 'rare', weight: 6, max: 2,
    desc: 'Raising the shield blinds every enemy in front of you for 2.2s.',
    apply: f => { f.s.shieldMods.flash = (f.s.shieldMods.flash || 0) + 1; return 'Flash'; } },
  { id: 's_aegis', name: 'Aegis Field', glyph: '☸', kind: 'shield', rarity: 'rare', weight: 6, max: 3,
    desc: 'While your shield is up, you and allies within 6.5m take 25% less damage.',
    apply: f => { f.s.shieldMods.aegis = (f.s.shieldMods.aegis || 0) + 1; return 'Aegis'; } },
];

/* ability cards are generated from the ABILITIES table */
for (const k in ABILITIES) {
  const a = ABILITIES[k];
  CARDS.push({
    id: 'ab_' + a.id, name: a.name, glyph: a.glyph, kind: 'ability',
    rarity: (a.cd >= 16 ? 'epic' : 'rare'), weight: 7, max: 3, ability: a.id,
    desc: a.desc,
    apply: f => { f.grantAbility(a.id); return a.name; }
  });
}

const CARD_BY_ID = {};
for (const c of CARDS) CARD_BY_ID[c.id] = c;

/* Build a draft hand of n cards that are legal for this fighter. */
function draftHand(f, n = 3) {
  const legal = CARDS.filter(c => {
    const owned = f.cardCount[c.id] || 0;
    if (owned >= c.max) return false;
    // ability cards need a free slot unless already owned (then they refund cd)
    if (c.kind === 'ability' && !owned && f.abilities.length >= 3) return false;
    return true;
  });
  const hand = U.weightedPick(legal, Math.min(n, legal.length));
  while (hand.length < n && legal.length) hand.push(U.pick(legal));   // safety net
  return hand;
}

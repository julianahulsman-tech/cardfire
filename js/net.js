/* ============================================================
   net.js — multiplayer transport + match synchronisation.

   Model: one player is the HOST and owns the truth (health, kills,
   rounds, cards, bots). Everyone simulates their own body locally so
   movement and shooting feel instant, and reports it to the host.
   Fine for playing with friends; it trusts the people you invite.

   Built to stay playable at 100-300 ms:
   - you hit what you SEE: the shooter decides, so no leading for lag
   - other players are replayed slightly in the past (NetClock), with
     just enough delay to hide how unevenly packets arrive
   - messages carry their round, so stragglers can't touch the next one
   ============================================================ */

const SNAP_HZ = 20;      // host -> guests
const STATE_HZ = 30;     // guest -> host

/* Turns uneven packet arrivals into an even playback time.
   Tracks the sender's clock from the FASTEST packets seen, measures how late the
   others run, and plays back far enough behind to cover that. */
class NetClock {
  constructor(step) { this.step = step; this.off = null; this.late = 0; this.delay = step * 2; }
  /* ts: the sender's own clock, in seconds */
  stamp(ts) {
    const lag = U.now() - ts;
    if (this.off === null) this.off = lag;
    else if (lag < this.off) {                             // a faster packet than ever:
      this.delay += this.off - lag;                        // absorb it, so playback doesn't skip
      this.off = lag;
    }
    else this.off += (lag - this.off) * .002;              // follow slow clock drift
    this.late = Math.max(lag - this.off, this.late * .995);
  }
  /* once per frame; stretches time a little rather than jumping */
  tick(dt) {
    const want = U.clamp(this.step * 1.3 + this.late, this.step * 1.5, .35);
    this.delay += U.clamp(want - this.delay, -.05 * dt, .2 * dt);
  }
  time() { return U.now() - (this.off || 0) - this.delay; }
}

/* one fighter's recent positions, sampled at a NetClock time */
const TELEPORT = 7;              // metres between two updates: a respawn, not a sprint
const EXTRAPOLATE = .12;         // seconds we'll guess ahead when packets are missing
class Track {
  constructor() { this.b = []; }
  clear() { this.b.length = 0; }
  push(t, x, y, z, yaw, pitch) {
    const b = this.b, l = b[b.length - 1];
    if (l && t <= l.t) return;
    if (l && Math.hypot(x - l.x, y - l.y, z - l.z) > TELEPORT) b.length = 0;
    b.push({ t, x, y, z, yaw, pitch });
    if (b.length > 40) b.shift();
  }
  last() { return this.b[this.b.length - 1]; }
  at(t) {
    const b = this.b, n = b.length;
    if (!n) return null;
    if (t <= b[0].t || n === 1) return b[0];
    let i = n - 1;
    while (i > 0 && b[i - 1].t > t) i--;
    const p = b[i - 1], q = b[i];
    const k = (Math.min(t, q.t + EXTRAPOLATE) - p.t) / (q.t - p.t);
    const k1 = Math.min(1, k);                             // never guess where someone will aim
    return {
      x: U.lerp(p.x, q.x, k), y: U.lerp(p.y, q.y, k1), z: U.lerp(p.z, q.z, k),
      yaw: p.yaw + U.angDiff(p.yaw, q.yaw) * k1, pitch: U.lerp(p.pitch, q.pitch, k1),
    };
  }
}

class Net {
  constructor(game) {
    this.g = game;
    this.ws = null;
    this.id = 0;
    this.code = '';
    this.isHost = false;
    this.mode = 'off';            // 'off' | 'host' | 'guest'
    this.roster = [];
    this.settings = null;
    this.ping = 0;                // to the server
    this.matchPing = 0;           // all the way to the host and back
    this.seq = 0; this.lastSeq = 0;
    this.clock = new NetClock(1 / SNAP_HZ);
    this.guestPings = {};         // host: netId -> ms
    this.snapT = 0; this.stateT = 0; this.pingT = 0; this.deadT = 0;
    this.pendingHits = [];
    this.netEnts = { gren: [], drone: [], field: [] };
    this.draftPicks = {};         // host: netId -> [cardIds]
    this.awaitPicks = new Set();
    this.draftQueue = [];         // guest: hands still to show
  }

  get on() { return this.mode !== 'off'; }
  get isGuest() { return this.mode === 'guest'; }

  /* ---------------- transport ---------------- */
  url() {
    if (this.customUrl) return this.customUrl;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + location.host;
  }
  connect() {
    if (this.ws && this.ws.readyState === 1) return Promise.resolve();
    if (this.connecting) return this.connecting;              // double-clicked
    this.connecting = this.dial().finally(() => { this.connecting = null; });
    return this.connecting;
  }
  dial() {
    return new Promise((res, rej) => {
      let ws;
      try { ws = new WebSocket(this.url()); }
      catch (e) { rej(new Error('Bad server address')); return; }
      this.ws = ws;
      const to = setTimeout(() => { try { ws.close(); } catch (e) {} rej(new Error('Could not reach the server')); }, 12000);
      ws.onopen = () => { clearTimeout(to); this.startPinging(ws); res(); };
      ws.onerror = () => { clearTimeout(to); rej(new Error('Could not reach the server')); };
      ws.onclose = () => {
        clearInterval(this.pingIv);
        if (this.ws === ws && (this.on || this.code)) this.onClosed('Lost connection to the server.');
      };
      ws.onmessage = e => {
        if (this.ws !== ws) return;                           // a connection we already left
        /* strangers can be on the other end: no text they send may contain markup */
        let m;
        try { m = JSON.parse(e.data, (k, v) => typeof v === 'string' ? v.replace(/[<>&"`]/g, '') : v); }
        catch (err) { return; }
        this.handle(m);
      };
    });
  }
  startPinging(ws) {
    clearInterval(this.pingIv);
    this.ping = 0;
    const go = () => { if (this.ws === ws) this.send({ t: 'ping', ts: Math.round(U.now() * 1000) }); };
    go();
    this.pingIv = setInterval(go, 2000);
  }
  /* my upload is backed up: skip updates that the next one replaces anyway */
  get congested() { return !!this.ws && this.ws.bufferedAmount > 24000; }
  send(o) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o));
  }
  toHost(m) { this.send({ t: 'r', to: 'host', m }); }
  toAll(m) { this.send({ t: 'r', to: 'all', m }); }
  toOne(id, m) { this.send({ t: 'r', to: id, m }); }          // host only

  async create(name, settings) {
    await this.connect();
    this.send({ t: 'create', name, settings });
  }
  async join(code, name) {
    await this.connect();
    this.send({ t: 'join', code, name });
  }
  async quick(name, settings) {
    await this.connect();
    this.send({ t: 'quick', name, settings });
  }
  leave() {
    this.send({ t: 'leave' });
    this.reset();
  }
  reset() {
    const ws = this.ws;
    this.ws = null;
    this.mode = 'off';
    this.code = ''; this.roster = []; this.isHost = false; this.pub = false;
    clearInterval(this.pingIv);
    try { if (ws) ws.close(); } catch (e) {}
  }
  /* what to send a friend. far: does it work beyond this house? */
  invite() {
    const tail = '/?join=' + this.code;
    if (this.publicUrl) return { url: this.publicUrl + tail, far: true };
    if (this.customUrl) return { url: this.customUrl.replace(/^ws/, 'http').replace(/\/$/, '') + tail, far: /^wss:/.test(this.customUrl) };
    if (/^(localhost|127\.)/.test(location.hostname || '')) return { url: (this.lanUrl || location.origin) + tail, far: false };
    return { url: location.origin + tail, far: location.protocol === 'https:' };
  }

  /* ---------------- lobby / control messages ---------------- */
  handle(m) {
    const g = this.g;
    switch (m.t) {
      case 'joined':
        this.id = m.id; this.code = m.code; this.isHost = m.host;
        this.roster = m.roster; this.settings = m.settings;
        this.pub = !!m.pub; this.publicUrl = m.url || ''; this.lanUrl = m.lan || '';
        g.ui.lobbyEnter(this);
        break;
      case 'roster':
        this.roster = m.roster;
        g.ui.lobbyRoster(this);
        break;
      case 'joined-other':
        g.ui.lobbyNote(m.name + ' joined');
        break;
      case 'left':
        g.ui.lobbyNote((m.name || 'A player') + ' left');
        if (this.isHost && g.phase !== 'menu') this.hostTakeover(m.id, m.name);
        break;
      case 'count': g.ui.lobbyCount(m.s); break;
      case 'settings':
        this.settings = m.settings;
        g.ui.lobbySettings(m.settings);
        break;
      case 'start':
        this.settings = m.settings;
        this.roster = m.roster;
        this.mode = this.isHost ? 'host' : 'guest';
        /* a new match may have a new host, whose counters start over */
        this.lastSeq = 0; this.matchPing = 0; this.guestPings = {};
        this.clock = new NetClock(1 / SNAP_HZ);
        this.pendingHits.length = 0; this.draftQueue = [];
        this.awaitPicks.clear(); this.draftOpen = false;
        this.pingT = 0;
        g.startNetMatch(m.settings, m.roster);
        break;
      case 'lobby':
        g.quitToLobby();
        break;
      case 'closed':
        this.onClosed(m.reason);
        break;
      case 'err':
        g.ui.lobbyError(m.msg);
        break;
      case 'pong': {
        const rtt = Math.round(U.now() * 1000 - m.ts);
        this.ping = this.ping ? Math.round(this.ping * .7 + rtt * .3) : rtt;
        this.send({ t: 'rtt', ms: this.ping });
        break;
      }
      case 'r':
        this.game(m.from, m.m);
        break;
    }
  }
  onClosed(reason) {
    const wasOn = this.on;
    this.reset();
    if (wasOn) this.g.netDropped(reason);
    else this.g.ui.lobbyError(reason);
  }

  /* ---------------- per-frame ---------------- */
  tick(dt) {
    if (!this.on) return;
    this.clock.tick(dt);
    if (this.mode === 'host') {
      this.snapT -= dt;
      if (this.snapT <= 0) {
        this.snapT = Math.max(0, this.snapT + 1 / SNAP_HZ);
        if (!this.congested) this.sendSnapshot();
      }
    } else {
      this.stateT -= dt;
      if (this.stateT <= 0) {
        this.stateT = Math.max(0, this.stateT + 1 / STATE_HZ);
        if (!this.congested) this.sendState();
      }
      this.pingT -= dt;
      if (this.pingT <= 0) { this.pingT = 1.5; this.toHost({ k: 'pg', ts: Math.round(U.now() * 1000), ms: this.matchPing }); }
    }
  }

  /* ---------------- host -> guests ---------------- */
  sendSnapshot() {
    const g = this.g;
    const r2 = v => Math.round(v * 100) / 100;
    const f = g.fighters.map(x => [
      x.slot, r2(x.pos.x), r2(x.pos.y), r2(x.pos.z), r2(x.yaw), r2(x.pitch),
      Math.round(x.hp), Math.round(x.shield), Math.round(x.maxHp), Math.round(x.maxShield),
      (x.alive ? 1 : 0) | (x.cloaked() ? 2 : 0) | (x.shieldUp ? 4 : 0),
      x.score, x.clip, x.reloading ? 1 : 0,
      x.kills, Math.round(x.dmgDealt),
      r2(x.shieldT),
      r2(x.st.burn), r2(x.st.pois), r2(x.st.wet), r2(x.st.stun), Math.round(x.st.chill),
      r2(Math.max(0, x.shieldReady - U.now())), r2(x.st.lock), r2(x.st.blind),
      r2(Math.max(0, x.slowUntil - U.now())), x.bloodStacks,
    ]);
    this.toAll({
      k: 'snap', q: ++this.seq, ts: Math.round(U.now() * 1000), ph: g.phase, pt: r2(g.phaseT || 0), rd: g.round, f,
      gr: g.grenades.map(x => [r2(x.pos.x), r2(x.pos.y), r2(x.pos.z)]),
      dr: g.drones.map(x => [r2(x.pos.x), r2(x.pos.y), r2(x.pos.z), x.owner.slot]),
      fd: g.fields.map(x => [r2(x.pos.x), r2(x.pos.z), x.radius]),
    });
  }

  /* ---------------- guest -> host ---------------- */
  sendState() {
    const p = this.g.player;
    if (!p) return;
    const r2 = v => Math.round(v * 100) / 100;
    this.toHost({
      k: 'st', rd: this.g.round, ts: Math.round(U.now() * 1000),
      x: r2(p.pos.x), y: r2(p.pos.y), z: r2(p.pos.z),
      yw: r2(p.yaw), pt: r2(p.pitch), cl: p.clip, rl: p.reloading ? 1 : 0,
      gd: p.shieldUp ? 1 : 0,
    });
  }

  /* cast from where I really am, not where the host last saw me */
  sendAbility(id) {
    const p = this.g.player, r2 = v => Math.round(v * 100) / 100;
    this.toHost({ k: 'ab', rd: this.g.round, i: id, p: [r2(p.pos.x), r2(p.pos.y), r2(p.pos.z)], yw: r2(p.yaw), pt: r2(p.pitch) });
  }
  sendSlam() {
    const p = this.g.player.pos;
    this.toHost({ k: 'slam', rd: this.g.round, p: [p.x, p.y, p.z] });
  }
  sendDead() {                       // I keep falling until the host answers: don't repeat it every frame
    if (U.now() < this.deadT) return;
    this.deadT = U.now() + .5;
    this.toHost({ k: 'dead', rd: this.g.round });
  }

  /* bullets: one message carries the tracer and any hits it scored */
  sendShot(from, to, hits, slot) {
    const r2 = v => Math.round(v * 100) / 100;
    this.toAll({
      k: 'sh', a: [r2(from.x), r2(from.y), r2(from.z)], b: [r2(to.x), r2(to.y), r2(to.z)],
      s: slot === undefined ? (this.g.player ? this.g.player.slot : 0) : slot,
      rd: this.g.round,
      h: hits && hits.length ? hits : undefined,
    });
  }

  /* ---------------- game messages ---------------- */
  game(from, m) {
    const g = this.g;
    if (!m || !m.k) return;
    switch (m.k) {
      /* ---- host -> guests ---- */
      case 'snap': if (this.isGuest) this.applySnapshot(m); break;
      case 'setup': if (this.isGuest) g.buildNetRoster(m.mode, m.map, m.roster, m.rounds); break;
      case 'round': if (this.isGuest) g.netStartRound(m); break;
      case 'rend':  if (this.isGuest) g.netEndRound(m); break;
      case 'draft': if (this.isGuest) g.netDraft(m); break;
      case 'cards': if (this.isGuest) g.netCards(m.list); break;
      case 'mend':  if (this.isGuest) g.netEndMatch(m.team); break;
      case 'feed':  g.ui.feed(m.x, m.c); break;
      case 'msg':   if (this.isGuest) g.ui.msg(m.x, m.s || '', m.d || 1.6); break;
      case 'fx':    g.netFx(m); break;
      case 'takeover': if (this.isGuest) g.netTakeover(m.slot, m.name); break;

      case 'kb':                                   // a blast threw me: I own my movement
        if (this.isGuest && g.player && g.player.alive && m.rd === g.round) {
          const p = g.player;
          p.vel.x += m.v[0]; p.vel.y += m.v[1]; p.vel.z += m.v[2];
          p.grounded = false;
        }
        break;
      case 'ref':                                  // I got a kill with Executioner
        if (this.isGuest && g.player) g.player.killRefund();
        break;
      case 'po':
        if (this.isGuest) {
          const rtt = Math.round(U.now() * 1000 - m.ts);
          this.matchPing = this.matchPing ? Math.round(this.matchPing * .6 + rtt * .4) : rtt;
        }
        break;

      /* ---- guest -> host ---- */
      case 'pg':
        if (!this.isHost) break;
        this.guestPings[from] = +m.ms || 0;
        this.toOne(from, { k: 'po', ts: +m.ts || 0 });
        break;
      case 'st': {
        if (!this.isHost || m.rd !== g.round) break;       // sent before the last respawn
        const f = g.fighterByNet(from);
        if (![m.x, m.y, m.z, m.yw, m.pt, m.ts].every(Number.isFinite)) break;
        if (f && f.alive) {
          const ts = m.ts / 1000;
          f.clock.stamp(ts);
          f.track.push(ts, m.x, m.y, m.z, m.yw, m.pt);
          f.clip = m.cl | 0; f.reloading = !!m.rl;
          /* run the real shield lifecycle on my copy, cooldown included */
          if (m.gd && !f.shieldUp && U.now() >= f.shieldReady && !ST.stunned(f)) f.raiseShield();
          else if (!m.gd && f.shieldUp) f.dropShield(false);
        }
        break;
      }
      case 'ab': {
        if (!this.isHost || m.rd !== g.round || g.phase !== 'fight') break;
        const f = g.fighterByNet(from);
        const slot = f && f.alive && f.abilities.find(a => a.id === m.i);
        if (!slot || slot.ready > U.now() + .5) break;     // half a second of slack for lag
        slot.ready = U.now() + f.abilityCd(slot);
        if (m.i === 'rail') break;                         // its hits arrive with the shot itself
        if (Array.isArray(m.p) && [...m.p, m.yw, m.pt].every(Number.isFinite)) {
          f.pos.x = m.p[0]; f.pos.y = m.p[1]; f.pos.z = m.p[2];
          f.yaw = m.yw; f.pitch = m.pt;
        }
        slot.def.cast(g, f);
        break;
      }
      case 'slam': {                               // they landed a Kinetic Leap
        if (!this.isHost || m.rd !== g.round || g.phase !== 'fight') break;
        const f = g.fighterByNet(from);
        if (f && f.alive && f.slamArmed && Array.isArray(m.p) && m.p.every(Number.isFinite)) {
          f.slam({ x: m.p[0], y: m.p[1], z: m.p[2] });
        }
        break;
      }
      case 'pick': {
        if (!this.isHost) break;
        this.hostPick(from, m.cardId);
        break;
      }
      case 'dead': {
        if (!this.isHost || m.rd !== g.round) break;       // a fall from the round before
        const f = g.fighterByNet(from);
        if (f && f.alive) f.die(f.lastAttacker || null);
        break;
      }

      /* ---- anyone -> everyone ---- */
      case 'sh': {
        const shooter = g.fighters[m.s];
        g.fx.tracer({ x: m.a[0], y: m.a[1], z: m.a[2] }, { x: m.b[0], y: m.b[1], z: m.b[2] },
                    shooter ? shooter.color : 0xfff0a0);
        g.sfx('shot', { pos: { x: m.a[0], y: m.a[1], z: m.a[2] } });
        if (this.isHost && m.rd === g.round && g.phase === 'fight') {
          const src = g.fighterByNet(from);
          if (src) src.cloakUntil = 0;                     // firing breaks cloak
          for (const [slot, dmg] of Array.isArray(m.h) ? m.h : []) {
            const tgt = g.fighters[slot];
            if (!tgt || !tgt.alive || !src || g.sameTeam(tgt, src)) continue;
            if (!(dmg > 0)) continue;
            tgt.lastAttacker = src;
            tgt.takeDamage(Math.min(dmg, 400), src);         // sanity clamp
            g.applyElements(src, tgt);
          }
        }
        break;
      }
    }
  }

  /* ---------------- guest: apply authoritative state ---------------- */
  applySnapshot(s) {
    const g = this.g;
    if (s.q <= this.lastSeq) return;               // ignore out-of-order
    this.lastSeq = s.q;
    const ts = s.ts / 1000;
    this.clock.stamp(ts);

    if (g.phase !== s.ph) {
      const was = g.phase;
      g.phase = s.ph;
      if (s.ph === 'fight' && was === 'countdown') { g.ui.msg('FIGHT', '', .8); g.sfx('nova'); }
    }
    g.phaseT = s.pt; g.round = s.rd;

    for (const row of s.f) {
      const f = g.fighters[row[0]];
      if (!f) continue;
      const alive = (row[10] & 1) !== 0;
      const cloak = (row[10] & 2) !== 0;
      f.maxHp = row[8]; f.maxShield = row[9]; f.score = row[11];
      f.kills = row[14]; f.dmgDealt = row[15];
      /* the host owns elemental timers — my own movement depends on them */
      f.st.burn = row[17]; f.st.pois = row[18];
      f.st.wet = row[19]; f.st.stun = row[20]; f.st.chill = row[21];
      f.st.lock = row[23]; f.st.blind = row[24];
      if (f.isPlayer) {
        /* my own body: the host owns my health, I own my position */
        const wasAlive = f.alive;
        /* compare with what the host said last time, not with my own guess: a heal I
           cast is only a prediction until it answers, and must not look like a hit */
        const before = f.srvHp === undefined ? 0 : f.srvHp;
        f.hp = row[6]; f.shield = row[7];
        f.srvHp = f.hp + f.shield;
        f.slowUntil = U.now() + (row[25] || 0);
        f.bloodStacks = row[26] || 0; f.bloodUntil = U.now() + 1;
        if (row[24] > 0 && !(f.st.blind > 0)) g.ui.blind(row[24]);
        const lost = before - f.srvHp;
        if (lost > 0 && wasAlive) {              // the host says I got hit
          f.lastHurt = U.now();
          g.ui.hurt(lost / Math.max(1, f.maxHp));
        }
        f.alive = alive;
        if (wasAlive && !alive) g.netLocalDeath();
        if (!wasAlive && alive) { f.alive = true; }
      } else {
        f.track.push(ts, row[1], row[2], row[3], row[4], row[5]);
        f.hp = row[6]; f.shield = row[7];
        f.clip = row[12]; f.reloading = !!row[13];
        const wasAlive = f.alive;
        f.alive = alive;
        f.cloakUntil = cloak ? U.now() + 1 : 0;
        f.shieldUp = (row[10] & 4) !== 0;
        f.shieldT = row[16];
        f.shieldReady = U.now() + row[22];
        if (wasAlive && !alive) { g.fx.death(f); }
        if (f.mesh) f.mesh.visible = alive;
        if (f.plate) f.plate.sprite.visible = alive;
      }
    }
    g.syncNetEntities(s);
  }

  /* ---------------- host: drafting ---------------- */
  hostBeginDraft(winnerTeam) {
    const g = this.g;
    this.draftPicks = {};
    this.awaitPicks = new Set();
    this.picksLeft = {};
    this.draftOpen = true;
    const hands = {};
    const picks = {};
    for (const f of g.fighters) {
      const n = (f.team === winnerTeam ? 1 : 2);
      if (f.netId && f.netId !== this.id) {
        const list = [];
        for (let i = 0; i < n; i++) list.push(draftHand(f, 3).map(c => c.id));
        hands[f.netId] = list;
        picks[f.netId] = n;
        this.picksLeft[f.netId] = n;          // wait for ALL of their picks, not just one
        this.awaitPicks.add(f.netId);
        this.draftPicks[f.netId] = [];
      }
    }
    this.toAll({ k: 'draft', w: winnerTeam, hands, picks });
    this.draftDeadline = U.now() + 30;
  }
  hostPick(netId, cardId) {
    const g = this.g;
    if (!this.draftOpen) return;                    // too late — it would never be broadcast
    const left = this.picksLeft[netId] || 0;
    if (left <= 0) return;                          // they already used their picks
    const f = g.fighterByNet(netId);
    const card = CARD_BY_ID[cardId];
    if (!f || !card) return;
    const owned = f.cardCount[card.id] || 0;
    if (owned >= card.max) return;                  // reject illegal pick
    f.takeCard(card);
    (this.draftPicks[netId] = this.draftPicks[netId] || []).push(cardId);
    this.picksLeft[netId] = left - 1;
    if (this.picksLeft[netId] <= 0) this.awaitPicks.delete(netId);
    g.hostNotePick(netId, f.slot, cardId);
  }

  /* host: a player vanished — hand their fighter to the AI */
  hostTakeover(netId, name) {
    const g = this.g;
    const f = g.fighterByNet(netId);
    if (!f) return;
    const at = f.track.last();
    if (at) { f.pos.x = at.x; f.pos.y = at.y; f.pos.z = at.z; }
    f.vel = { x: 0, y: 0, z: 0 };
    f.netId = null;
    f.remote = false;
    delete this.guestPings[netId];
    f.name = (name || f.name) + ' (BOT)';
    f.ai = new BotBrain(f);
    this.awaitPicks.delete(netId);
    this.toAll({ k: 'takeover', slot: f.slot, name: f.name });
    g.feed(f.name + ' took over for a dropped player', 0x8b95ad);
  }
}

/* ============================================================
   ui.js — menus, HUD, card draft, end screen
   ============================================================ */

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const hex = n => '#' + n.toString(16).padStart(6, '0');

class UI {
  constructor(game) {
    this.g = game;
    this.cfg = { mode: '1v1', rounds: 5, map: 'foundry', diff: 1 };
    this.buildMenu();
    this.bindButtons();
    this.flash = 0;
    this.hitT = 0;
    this.msgT = 0;
  }

  /* ---------------- menu ---------------- */
  buildMenu() {
    const wrap = $('#opt-map');
    wrap.innerHTML = MAPS.map(m =>
      `<button data-v="${m.id}" class="opt${m.id === this.cfg.map ? ' sel' : ''}">
         <b>${m.name}</b><small>${m.desc}</small></button>`).join('') +
      `<button data-v="random" class="opt"><b>RANDOM</b><small>New arena each round</small></button>`;

    const groups = { '#opt-mode': 'mode', '#opt-rounds': 'rounds', '#opt-map': 'map', '#opt-diff': 'diff' };
    for (const sel in groups) {
      const key = groups[sel];
      $(sel).addEventListener('click', e => {
        const b = e.target.closest('.opt'); if (!b) return;
        $$(sel + ' .opt').forEach(o => o.classList.remove('sel'));
        b.classList.add('sel');
        const v = b.dataset.v;
        this.cfg[key] = (key === 'rounds' || key === 'diff') ? +v : v;
      });
    }
  }
  bindButtons() {
    $('#playbtn').onclick = () => this.g.startMatch(this.cfg);
    $('#againbtn').onclick = () => {
      this.hide('#endscreen');
      const net = this.g.net;
      if (net.on && net.isHost) {
        net.send({ t: 'settings', settings: this.netSettings() });
        net.send({ t: 'start' });
      } else if (!net.on) this.g.startMatch(this.cfg);
    };
    $('#menubtn').onclick = () => {
      this.hide('#endscreen');
      if (this.g.net.on) this.g.quitToMenu(); else this.show('#menu');
    };
    $('#resumebtn').onclick = () => this.g.resume();
    $('#quitbtn').onclick = () => this.g.quitToMenu();
  }
  show(s) { $(s).classList.remove('hidden'); }
  hide(s) { $(s).classList.add('hidden'); }

  /* ---------------- HUD ---------------- */
  hudOn(on) { $('#hud').classList.toggle('hidden', !on); }

  buildHud(player) {
    // ability slots
    const keys = ['Q', 'E', 'F'];
    $('#abilities').innerHTML = player.abilities.map((a, i) =>
      `<div class="abil" data-i="${i}"><span class="key">${keys[i]}</span>
        <span class="gl">${a.def.glyph}</span>
        <div class="cd"></div><div class="cdn"></div></div>`).join('');
    this.abilEls = $$('#abilities .abil').map(el => ({
      el, cd: el.querySelector('.cd'), num: el.querySelector('.cdn')
    }));
    $('#shieldwrap').classList.toggle('hidden', player.maxShield <= 0);
    // perks
    const p = player.perks;
    $('#perklist').innerHTML = Object.keys(p).map(k =>
      `<span class="perk">${k}${p[k] > 1 ? ' <b>x' + p[k] + '</b>' : ''}</span>`).join('');
  }

  update(dt, player) {
    if (!player) return;
    const t = U.now();
    $('#hpfill').style.transform = `scaleX(${U.clamp(player.hp / player.maxHp, 0, 1)})`;
    $('#hptext').textContent = Math.max(0, Math.ceil(player.hp));
    if (player.maxShield > 0 || player.shield > 0) {
      $('#shieldwrap').classList.remove('hidden');
      const cap = Math.max(player.maxShield, player.shield);
      $('#shfill').style.transform = `scaleX(${U.clamp(player.shield / Math.max(1, cap), 0, 1)})`;
      $('#shtext').textContent = Math.ceil(player.shield);
    }
    /* shield: time remaining while up, cooldown progress while down */
    const cdLeft = player.shieldLeft ? player.shieldLeft() : 0;
    let frac, label;
    if (player.shieldUp) {
      frac = U.clamp(player.shieldT / Math.max(.01, player.shieldDur()), 0, 1);
      label = player.shieldT.toFixed(1) + 's';
    } else if (cdLeft > 0) {
      frac = U.clamp(1 - cdLeft / Math.max(.01, player.shieldCdTime()), 0, 1);
      label = cdLeft.toFixed(1) + 's';
    } else { frac = 1; label = 'READY'; }
    $('#gdfill').style.transform = `scaleX(${frac})`;
    $('#gdtext').textContent = label;
    $('#guardwrap').classList.toggle('up', !!player.shieldUp);
    $('#guardwrap').classList.toggle('cooling', !player.shieldUp && cdLeft > 0);

    if (this.blindT > 0) {
      this.blindT -= dt;
      $('#blindflash').style.opacity = U.clamp(this.blindT / 1.2, 0, .93);
    }

    /* elemental status on me */
    const act = ST.active(player);
    const chill = player.st ? player.st.chill : 0;
    let chips = act.map(a =>
      `<span class="schip" style="--c:${hex(a.e.color)}">${a.e.glyph} ${a.t.toFixed(1)}s</span>`).join('');
    if (chill > 4 && !act.some(a => a.e.id === 'freeze')) {
      chips += `<span class="schip" style="--c:${hex(ELEM.freeze.color)}">${ELEM.freeze.glyph} ${Math.round(chill)}%</span>`;
    }
    $('#statuslist').innerHTML = chips;

    $('#ammoclip').textContent = player.clip;
    $('#ammomag').textContent = player.magSize();
    $('#ammo').classList.toggle('empty', player.clip === 0);
    $('#crosshair').classList.toggle('guarding', !!player.shieldUp);

    const rb = $('#reloadbar');
    if (player.reloading) {
      rb.classList.remove('hidden');
      $('#reloadfill').style.width = (100 * (1 - player.reloadT / player.reloadTotal)) + '%';
    } else rb.classList.add('hidden');

    if (this.abilEls) {
      player.abilities.forEach((a, i) => {
        const e = this.abilEls[i]; if (!e) return;
        const cd = player.abilityCd(a);
        const left = Math.max(0, a.ready - t);
        e.cd.style.transform = `scaleY(${U.clamp(left / cd, 0, 1)})`;
        e.num.textContent = left > .1 ? Math.ceil(left) : '';
        e.el.classList.toggle('ready', left <= 0);
      });
    }

    if (this.flash > 0) {
      this.flash = Math.max(0, this.flash - dt * 1.9);
      $('#dmgflash').style.opacity = this.flash;
    }
    if (this.hitT > 0) {
      this.hitT -= dt;
      if (this.hitT <= 0) $('#hitmarker').classList.remove('on');
    }
    if (this.msgT > 0) {
      this.msgT -= dt;
      if (this.msgT <= 0) $('#centermsg').classList.remove('show');
    }
    this.netT = (this.netT || 0) - dt;
    if (this.netT <= 0) { this.netT = .5; this.netStat(); }
  }

  /* how far away the others are. The host shows its slowest guest. */
  netStat() {
    const net = this.g.net, el = $('#netstat');
    const ms = !net.on ? 0 : net.isGuest ? net.matchPing : Math.max(0, ...Object.values(net.guestPings));
    el.classList.toggle('hidden', !ms);
    if (!ms) return;
    el.textContent = ms + ' ms';
    el.style.color = ms < 120 ? '#3ddc84' : ms < 250 ? '#ffc94d' : '#ff6b6b';
  }

  scoreboard(fighters, target, round) {
    const teams = {};
    for (const f of fighters) {
      if (!teams[f.team]) teams[f.team] = { score: 0, color: f.color, names: [], alive: 0, you: false };
      const t = teams[f.team];
      t.score = f.score; t.names.push(f.name);
      if (f.alive) t.alive++;
      if (f.isPlayer) { t.you = true; t.color = f.color; }
    }
    $('#scoreboard').innerHTML = Object.keys(teams).map(k => {
      const t = teams[k];
      const label = t.names.length > 1 ? (t.you ? 'YOUR TEAM' : 'TEAM ' + (+k + 1)) : t.names[0];
      return `<div class="sb${t.alive ? '' : ' dead'}${t.you ? ' you' : ''}" style="border-top-color:${hex(t.color)}">
        <span>${label}</span><span class="sbs">${t.score}</span></div>`;
    }).join('');
    $('#roundlabel').textContent = `ROUND ${round}  \u00B7  FIRST TO ${target}`;
  }

  feed(text, color) {
    const d = document.createElement('div');
    d.className = 'kf';
    d.style.borderLeft = '3px solid ' + hex(color);
    d.textContent = text;
    const kf = $('#killfeed');
    kf.appendChild(d);
    setTimeout(() => d.remove(), 4200);
    while (kf.children.length > 5) kf.firstChild.remove();
  }
  hurt(frac) { this.flash = Math.min(1, this.flash + .25 + frac * 1.6); }
  blind(t) { this.blindT = Math.max(this.blindT || 0, t); }
  hitmark(kill) {
    const h = $('#hitmarker');
    h.classList.remove('on'); void h.offsetWidth; h.classList.add('on');
    h.style.borderColor = kill ? '#ffc94d' : '#ff4d6d';
    this.hitT = .3;
  }
  msg(text, sub, dur = 1.6) {
    const m = $('#centermsg');
    m.innerHTML = text + (sub ? `<small>${sub}</small>` : '');
    m.classList.add('show');
    this.msgT = dur;
  }

  /* ---------------- card draft ---------------- */
  showDraft(hand, player, title, sub, onPick) {
    $('#draft-title').textContent = title;
    $('#draft-sub').textContent = sub;
    const row = $('#cardrow');
    row.innerHTML = hand.map((c, i) => {
      const owned = player.cardCount[c.id] || 0;
      const dupNote = (c.kind === 'ability' && owned) ? ' <i style="color:var(--gold)">(already owned \u2014 cuts its cooldown by 30%)</i>' : '';
      return `<div class="card${owned ? ' stack' : ''}" data-rar="${c.rarity}" data-i="${i}">
        <div class="tier"></div>
        <span class="glyph">${c.glyph}</span>
        <h4>${c.name}</h4>
        <p>${c.desc}${dupNote}</p>
        <span class="kind">${
          c.kind === 'ability' ? 'Ability' : c.kind === 'weapon' ? 'Weapon' :
          c.kind === 'element' ? 'Element' : c.kind === 'shield' ? 'Shield' : 'Stat'} \u00B7 ${c.rarity}</span>
      </div>`;
    }).join('');
    $('#draft-foot').textContent = this.g.net.on
      ? 'The other players are drafting too…' : 'Opponents are drafting too…';
    row.querySelectorAll('.card').forEach(el => {
      el.onclick = () => {
        this.hide('#draft');
        onPick(hand[+el.dataset.i]);
      };
    });
    this.show('#draft');
  }

  /* ---------------- end ---------------- */
  showEnd(fighters, playerWon, target) {
    $('#endtitle').textContent = playerWon ? 'VICTORY' : 'DEFEAT';
    $('#endtitle').className = playerWon ? 'win' : 'lose';
    const seen = {};
    $('#endscore').innerHTML = fighters.map(f => {
      if (seen[f.team]) return '';
      seen[f.team] = 1;
      const mates = fighters.filter(o => o.team === f.team);
      const nm = mates.length > 1 ? (f.isPlayer || mates.some(m => m.isPlayer) ? 'YOUR TEAM' : 'TEAM ' + (f.team + 1)) : f.name;
      const k = mates.reduce((a, m) => a + m.kills, 0);
      const d = mates.reduce((a, m) => a + m.deaths, 0);
      return `<div class="escore" style="border-top:3px solid ${hex(f.color)}">
        <div class="nm">${nm}</div><div class="sc">${f.score}</div>
        <div class="kd">${k} kills \u00B7 ${d} deaths</div></div>`;
    }).join('');
    const p = fighters.find(f => f.isPlayer);
    const list = p ? Object.keys(p.perks).map(k => k + (p.perks[k] > 1 ? ' x' + p.perks[k] : '')).join(' \u00B7 ') : '';
    $('#endperks').innerHTML = p
      ? `<b>Your build:</b> ${list || 'no cards drafted'}<br>
         ${p.kills} kills \u00B7 ${Math.round(p.dmgDealt)} damage dealt \u00B7
         ${p.abilities.map(a => a.def.name).join(', ') || 'no abilities'}`
      : '';
    const net = this.g.net;
    $('#againbtn').classList.toggle('hidden', net.on && !net.isHost);
    $('#againbtn').textContent = net.on ? 'PLAY AGAIN' : 'REMATCH';
    $('#menubtn').textContent = net.on ? 'LEAVE GAME' : 'MAIN MENU';
    this.show('#endscreen');
  }
}

/* ============================================================
   UI.prototype — online lobby
   ============================================================ */
const LOBBY_OPTS = [
  { key: 'mode',   label: 'Mode',   opts: [['1v1', '1 v 1'], ['2v2', '2 v 2'], ['ffa3', '1v1v1'], ['ffa4', '1v1v1v1']] },
  { key: 'rounds', label: 'Rounds', opts: [[3, '3'], [5, '5'], [7, '7'], [11, '11']], num: true },
  { key: 'map',    label: 'Map',    opts: MAPS.map(m => [m.id, m.name]).concat([['random', 'RANDOM']]) },
  { key: 'diff',   label: 'Bot skill', opts: [[0, 'Rookie'], [1, 'Veteran'], [2, 'Elite']], num: true },
];

Object.assign(UI.prototype, {

initLobby() {
  const net = this.g.net;

  /* settings grid, editable by the host only */
  $('#lobby-settings').innerHTML = LOBBY_OPTS.map(gr =>
    `<div class="lrow"><span class="lkey">${gr.label}</span><span class="lopts" data-key="${gr.key}">` +
    gr.opts.map(([v, t]) => `<button class="lopt" data-v="${v}">${t}</button>`).join('') +
    `</span></div>`).join('');

  $('#lobby-settings').addEventListener('click', e => {
    const b = e.target.closest('.lopt'); if (!b) return;
    if (!net.isHost) return;
    const key = b.parentElement.dataset.key;
    if (net.pub && key === 'mode') { this.lobbyNote('Quick match players queued for this mode, so it stays'); return; }
    const spec = LOBBY_OPTS.find(o => o.key === key);
    this.cfg[key] = spec.num ? +b.dataset.v : b.dataset.v;
    this.lobbyPaint();
    net.send({ t: 'settings', settings: this.netSettings() });
  });

  $('#onlinebtn').onclick = () => {
    this.hide('#menu');
    this.show('#lobby');
    this.lobbyConnectView();
  };
  $('#quick-mode').innerHTML = LOBBY_OPTS[0].opts.map(([v, t]) =>
    `<button class="lopt" data-v="${v}">${t}</button>`).join('');
  $('#quick-mode').addEventListener('click', e => {
    const b = e.target.closest('.lopt'); if (!b) return;
    this.cfg.mode = b.dataset.v;
    this.quickPaint();
  });
  $('#quickbtn').onclick = () => this.lobbyGo('quick');
  $('#invitebtn').onclick = () => this.copyInvite();
  $('#lobbymenubtn').onclick = () => { this.hide('#lobby'); this.show('#menu'); };
  $('#hostbtn').onclick = () => this.lobbyGo('host');
  $('#joinbtn').onclick = () => this.lobbyGo('join');
  $('#pcode').addEventListener('keydown', e => { if (e.key === 'Enter') this.lobbyGo('join'); });
  $('#startbtn').onclick = () => {
    if (!net.isHost) return;
    const seats = slotTeamsFor(this.cfg.mode).length;
    if (net.roster.length > seats) {
      this.lobbyNote(`Only ${seats} can play this mode and ${net.roster.length} are here. Pick a bigger mode.`);
      return;
    }
    if (net.roster.length < 2 && !confirm('Start with no other players? Bots will fill in.')) return;
    net.send({ t: 'settings', settings: this.netSettings() });
    net.send({ t: 'start' });
  };
  $('#leavebtn').onclick = () => {
    net.leave();
    this.lobbyConnectView();
  };

  try {
    const saved = localStorage.getItem('cardfire.name');
    if (saved) $('#pname').value = saved;
  } catch (e) {}

  /* opened from an invite link: straight to the lobby with the code filled in */
  const code = (new URLSearchParams(location.search || '').get('join') || '').replace(/[^\w]/g, '').toUpperCase().slice(0, 4);
  if (code) {
    this.hide('#menu');
    this.lobbyConnectView();
    $('#pcode').value = code;
    $('#lobby-how').textContent = 'You have been invited! Type your name and press JOIN.';
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
  }
},

quickPaint() {
  $('#quick-mode').querySelectorAll('.lopt').forEach(b => b.classList.toggle('sel', b.dataset.v === this.cfg.mode));
},

/* "3 players online" under the quick match button */
quickStat() {
  const el = $('#quick-stat');
  el.textContent = '';
  if (location.protocol === 'file:' || typeof fetch === 'undefined') return;
  fetch('/healthz').then(r => r.json()).then(s => {
    el.textContent = s.waiting ? `${s.waiting} waiting for a match right now`
      : s.online ? `${s.online} online on this server` : 'Nobody is on this server yet. Start a match and others can join you.';
  }).catch(() => {});
},

copyInvite() {
  const { url } = this.g.net.invite();
  const done = ok => {
    $('#invitebtn').textContent = ok ? 'COPIED! SEND IT TO A FRIEND' : 'COPY THIS LINK:';
    if (!ok) $('#invitenote').textContent = url;
    setTimeout(() => { $('#invitebtn').textContent = 'COPY INVITE LINK'; }, 2500);
  };
  /* the clipboard API only exists on https and localhost */
  const old = () => {
    const t = document.createElement('textarea');
    t.value = url; document.body.appendChild(t); t.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
    t.remove(); done(ok);
  };
  if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => done(true), old); else old();
},

lobbyCount(s) {
  clearInterval(this.countIv);
  const el = $('#count');
  el.classList.toggle('hidden', !s);
  if (!s) return;
  let left = s;
  const paint = () => { el.textContent = left > 0 ? 'Match starts in ' + left : 'Starting…'; };
  paint();
  this.countIv = setInterval(() => { left--; paint(); if (left <= 0) clearInterval(this.countIv); }, 1000);
},

netSettings() {
  return { mode: this.cfg.mode, rounds: this.cfg.rounds, map: this.cfg.map, diff: this.cfg.diff };
},

lobbyConnectView() {
  this.show('#lobby');
  $('#lobby-connect').classList.remove('hidden');
  $('#lobby-room').classList.add('hidden');
  $('#lobbyback').classList.remove('hidden');
  const onFile = location.protocol === 'file:';
  $('#serverwrap').classList.toggle('hidden', !onFile);
  $('#lobby-fine').textContent = onFile
    ? 'You opened the game from a file, so type the address the server printed (for example 192.168.1.20:8080).'
    : '';
  this.quickPaint();
  this.quickStat();
},

lobbyGo(what) {
  const net = this.g.net;
  const name = ($('#pname').value || 'PLAYER').toUpperCase().slice(0, 12);
  try { localStorage.setItem('cardfire.name', name); } catch (e) {}
  const custom = $('#pserver') ? ($('#pserver').value || '').trim() : '';
  if (custom) {
    /* https and plain domain names are secure; bare IPs and host:port are a server at home */
    const host = custom.toLowerCase().replace(/^\w+:\/\//, '').split(/[\/?]/)[0];
    const secure = /^(https|wss):/i.test(custom) || (!/^\w+:\/\//.test(custom) && /[a-z]\.[a-z]+$/.test(host));
    net.customUrl = (secure ? 'wss://' : 'ws://') + host;
  } else {
    net.customUrl = null;
  }
  $('#lobby-err').classList.add('hidden');
  const fail = e => this.lobbyError(e.message || String(e));
  if (what === 'host') net.create(name, this.netSettings()).catch(fail);
  else if (what === 'quick') net.quick(name, this.netSettings()).catch(fail);
  else {
    const code = ($('#pcode').value || '').toUpperCase().trim();
    if (code.length < 3) { this.lobbyError('Type the 4-letter code your friend gave you.'); return; }
    net.join(code, name).catch(fail);
  }
},

lobbyEnter(net) {
  this.show('#lobby');
  this.hide('#menu');
  $('#lobby-connect').classList.add('hidden');
  $('#lobby-room').classList.remove('hidden');
  $('#lobbyback').classList.add('hidden');
  $('#roomcode').innerHTML = 'CODE <b>' + net.code + '</b>';
  $('#roomhint').textContent = net.pub
    ? (net.isHost ? 'Looking for opponents… the match starts by itself, or press START to begin with bots.'
                  : 'Opponent found! The match starts by itself.')
    : net.isHost ? 'Share that code. Up to 4 players; empty slots are filled with bots.'
                 : 'Waiting for the host to start the match.';
  this.lobbyCount(0);
  $('#invitebtn').textContent = 'COPY INVITE LINK';
  $('#invitenote').textContent = net.invite().far
    ? 'The link works from anywhere in the world.'
    : 'This link only works on your own wifi. For friends further away, close the server and run play-online.bat instead.';
  $('#startbtn').classList.toggle('hidden', !net.isHost);
  $('#settingsowner').textContent = net.isHost ? '(you choose)' : '(the host chooses)';
  $('#lobby-settings').classList.toggle('readonly', !net.isHost);
  if (net.settings) Object.assign(this.cfg, net.settings);
  this.lobbyPaint();
  this.lobbyRoster(net);
},

lobbyRoster(net) {
  const slotTeams = slotTeamsFor(this.cfg.mode);
  const n = net.roster.length;
  $('#playercount').textContent = `(${n}/4)`;
  $('#playerlist').innerHTML = net.roster.map((p, i) => {
    const team = slotTeams[i] === undefined ? 0 : slotTeams[i];
    return `<div class="prow">
      <span class="pdot" style="background:${hex(TEAM_COLORS[team])}"></span>
      <span class="pname">${p.name}${p.id === net.id ? ' <i>(you)</i>' : ''}</span>
      ${p.host ? '<span class="pbadge">HOST</span>' : ''}
      <span class="pping">${p.ping ? p.ping + 'ms' : ''}</span>
    </div>`;
  }).join('');
  this.lobbyPreview(net);
},

lobbyPreview(net) {
  const slotTeams = slotTeamsFor(this.cfg.mode);
  const teams = {};
  slotTeams.forEach((t, i) => {
    const p = net.roster[i];
    (teams[t] = teams[t] || []).push(p ? (p.id === net.id ? 'YOU' : p.name) : 'BOT');
  });
  const sides = Object.keys(teams).map(t =>
    `<span style="color:${hex(TEAM_COLORS[t])}">${teams[t].join(' + ')}</span>`);
  $('#teampreview').innerHTML = '<div class="vs">' + sides.join(' <b>vs</b> ') + '</div>';
},

lobbyPaint() {
  for (const gr of LOBBY_OPTS) {
    const wrap = $(`#lobby-settings .lopts[data-key="${gr.key}"]`);
    if (!wrap) continue;
    wrap.querySelectorAll('.lopt').forEach(b => {
      const v = gr.num ? +b.dataset.v : b.dataset.v;
      b.classList.toggle('sel', v === this.cfg[gr.key]);
    });
  }
  if (this.g.net.code) this.lobbyPreview(this.g.net);
},

lobbySettings(s) {
  Object.assign(this.cfg, s);
  this.lobbyPaint();
  this.lobbyRoster(this.g.net);
},

lobbyError(msg) {
  const e = $('#lobby-err');
  e.textContent = msg;
  e.classList.remove('hidden');
  this.show('#lobby');
  if (!this.g.net.code) this.lobbyConnectView();
},

lobbyNote(text) {
  const l = $('#lobbylog');
  const d = document.createElement('div');
  d.className = 'lnote';
  d.textContent = text;
  l.appendChild(d);
  setTimeout(() => d.remove(), 6000);
  while (l.children.length > 4) l.firstChild.remove();
},

draftWaiting(text) {
  $('#draft-title').textContent = 'ROUND OVER';
  $('#draft-sub').textContent = text || 'Waiting…';
  $('#cardrow').innerHTML = '<div class="spinner" style="margin:10px auto"></div>';
  $('#draft-foot').textContent = '';
  this.show('#draft');
},

});

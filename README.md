# CARDFIRE — 3D card-draft arena shooter

Fight a round → draft a card → fight again with your new build. Solo against bots,
or up to **4 players online**.

## Playing solo
Open **index.html** in a browser. No server, no build step, no internet needed
(Three.js is vendored in `vendor/`).

## Playing with friends

One person hosts. On that machine:

```
node server/server.js
```

(or double-click **start-server.bat** on Windows, or run `npm start`)

It prints the addresses to use:

```
  You:            http://localhost:8080
  Friends (LAN):  http://192.168.1.20:8080
```

Everyone opens that address in a browser → **PLAY WITH FRIENDS** → the host clicks
**HOST A GAME** and reads out the 4-letter code → everyone else types it and clicks
**JOIN**. The host picks mode, rounds, map and bot skill, then hits **START MATCH**.

- **Up to 4 players.** Empty slots are filled with bots, so 2 friends can play 2v2
  with a bot each, or 1v1v1v1 with two bots.
- Players fill team slots in join order — in `2v2` the first two to join are a team.
  The lobby shows the matchup (`YOU + ONYX vs GUEST + BOT`) before you start.
- If someone drops mid-match a bot takes over their fighter and the match continues.
  If the **host** drops, the room closes and everyone returns to the lobby.
- **Friends over the internet:** the server is a normal HTTP server, so host it
  anywhere that gives you a public URL (Render, Railway, a VPS, or a tunnel like
  `ngrok http 8080` / `cloudflared`). Over HTTPS the game uses `wss://` automatically.
- Opened `index.html` as a file instead of through the server? The lobby then shows a
  **Server address** box — type the address the host's server printed.

### How the netcode works
One player is the **host** and owns the truth: health, kills, rounds, cards and all
the bots. Everyone simulates their own body locally, so your own movement and
shooting have no input lag, and reports it to the host 30 times a second. The host
sends the authoritative world back 20 times a second, and the other players are
interpolated smoothly between those updates.

The host trusts the hit reports it receives (with a damage sanity clamp). That is the
right trade for playing with people you invited — it keeps shooting responsive — but
it does mean you shouldn't host a public game for strangers.

## Setup options
| Option | Choices |
|---|---|
| Mode | `1v1` · `2v2` · `1v1v1` · `1v1v1v1` |
| Rounds | first side to **3 / 5 / 7 / 11** round wins |
| Map | Foundry · Dunes · Skyfort · Colosseum · Random (new arena every round) |
| Bot skill | Rookie / Veteran / Elite — aim speed, reaction time and ability use |

## Controls
`WASD` move · `Space` jump · `Shift` sprint · `Mouse` aim ·
**`LMB` shoot** · **`RMB` guard** · `R` reload · `Q` `E` `F` abilities · `Esc` pause

### The shield (right mouse)
Not a stamina bar — an ability on a cooldown. Press RMB and the plate comes up for
**2.6 seconds**, then goes on a **9 second cooldown** once it drops. It removes
**85% of any hit landing in the front ~115°** of where you are looking and nothing
from the sides or behind. You cannot shoot or reload with it up and you move at half
speed.

- Letting go early drops it early, and the cooldown starts from that moment — so
  tapping it for one incoming burst gets it back sooner than holding it out.
- Holding the button down through the cooldown will not auto-raise it; you have to
  release and press again.
- Absorb more than **120 damage** in a single raise and it **shatters**: you eat that
  hit in full and the cooldown runs **1.6× longer**.
- Being frozen forces it down.

Three cards tune the shield itself: **Shield Capacitor** (−18% cooldown, stacks to
five for a ~3.3s wait), **Extended Plate** (+0.9s uptime) and **Hardened Plate**
(+60% before it shatters).

### Bolting weapons onto it
| Card | What the shield does |
|---|---|
| **Forcefield** | Raising it hurls everyone within 9m away for 18 damage |
| **Saw Edge** | A spinning blade on the rim: 48 dmg/sec to anyone you press it against |
| **Lockdown Clamps** | Anything it blocks seizes that shooter's weapon for 2.2s — they can still move, they just cannot shoot |
| **Backblast** | Dropping it releases a 35 damage shockwave in 7.5m |
| **Kinetic Deflection** | Throws 25% of what it blocks back at the shooter |
| **Siphon Plate** | Heals you for 35% of what it absorbs |
| **Pyre Plate** | Shots that hit it set the shooter alight |
| **Rime Plate** | Shots that hit it chill the shooter — enough and they freeze |
| **Static Plate** | Shots that hit it slow the shooter by half for 2s |
| **Flash Plate** | Raising it blinds every enemy in front for 2.2s |
| **Aegis Field** | While it is up, you and allies within 6.5m take 25% less damage |

All of them stack, and they combine: a Saw + Forcefield build shoves you off and then
grinds you down, while Rime + Lockdown freezes and disarms anyone who shoots at you.

## Elements — what your bullets do
Element cards attach a status to every shot you fire.

| Element | Effect |
|---|---|
| **Burn** | 6 damage/sec for 4s. Refreshes on every hit. |
| **Poison** | 3.5 damage/sec for 7s — slower, but it outlasts a fight. |
| **Freeze** | Each hit builds *chill*. At 100 the target is **frozen in place** for 1s: no moving, shooting or guarding. Then they are immune for 2.6s, so nobody gets chain-locked. Chill drains off on its own. |
| **Wet** | Soaked for 5s. Friction collapses, so they slide instead of gripping — they can still walk, they just cannot stop or turn sharply. |

Stacking a card raises both the damage and the duration.

### Combinations
- **Wet + Freeze** — water conducts: chill builds **2.2×** faster and the freeze
  lasts **1.8×** longer. Three hits to freeze a soaked target instead of five.
- **Wet + Burn** — they cancel. Soaking someone puts the fire out; igniting someone
  wet boils the water off and the burn only runs half as long.
- **Burn + Poison** — both tick **25% faster** while they overlap.
- Elements arriving on the *same bullet* never cancel each other, so an
  **Elemental Core** build applies all four cleanly.

## Cards
**Stat cards** buff reload speed, ability cooldown, damage, health, move speed or
shield — plus crit, lifesteal, armour, regen, pierce, extra air jumps and trade-off
cards like Glass Cannon and Juggernaut. Most stack 3–6 times.

**Element cards** put burn, poison, freeze or wet on every shot, and **shield cards**
turn the block into a weapon of its own (both covered above).

**Ability cards** fill up to three slots (`Q`/`E`/`F`): Blink Dash, Kinetic Leap,
Frag Charge, Shock Nova, Med Pulse, Bastion Field, Phase Cloak, Rail Shot, Sentry
Drone and Tar Field. Drafting one you already own cuts its cooldown by 30%.

Winners draft **one** card per round, losers draft **two**, so matches stay close.
Bots draft from the same pool, so the opposition scales up with you.

## Layout
```
index.html        shell, HUD, menus, lobby     js/ai.js        bot brain + bot drafting
style.css         all UI styling               js/net.js       multiplayer sync
js/util.js        math, AABB, pools            js/ui.js        menus, HUD, draft, lobby
js/cards.js       card pool + abilities        js/game.js      engine: scene, rounds, combat, fx
js/maps.js        the four arenas              server/server.js  HTTP + room server
js/status.js      elements, combos, shield     
js/weapons.js     weapon stats + meshes        server/ws.js      WebSocket (no dependencies)
js/fighter.js     physics, weapon, stats       vendor/         Three.js r150
```

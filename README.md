# CARDFIRE — 3D card-draft arena shooter

Fight a round → draft a card → fight again with your new build. Solo against bots,
or up to **4 players online**.

## Playing solo
Open **index.html** in a browser. No server, no build step, no internet needed
(Three.js is vendored in `vendor/`).

## Playing online

### Friends anywhere in the world
Double-click **play-online.bat** (or run `npm run online`). It starts the game and opens a
free Cloudflare tunnel to it: a temporary public `https://` address, with no account and no
router settings. The first run downloads Cloudflare's tunnel program (about 60 MB, checked
against a pinned fingerprint).

Then **PLAY ONLINE** → **HOST A GAME** → **COPY INVITE LINK**, and send the link. Your
friend only needs a browser. Keep the window open while you play; the address changes
every time you start it.

### Friends on the same wifi
Double-click **start-server.bat** (or run `npm start`) and use the invite link the same way.

### An address that is always up
Host it for good and **QUICK MATCH** pairs up whoever is on it. [render.yaml](render.yaml)
sets this up on Render's free plan: sign in at render.com, choose *New → Blueprint*, and pick
this repository. The free plan sleeps when nobody is playing, so the first visit can take
about a minute. Choose the `region` in that file closest to the middle of your players. Any
other host that runs Node works too: `node server/server.js`, with the port in `PORT`.

### Good to know
- **Up to 4 players.** Empty slots are filled with bots.
- Players fill team slots in join order: in `2v2` the first two to join are a team.
- **Quick match** starts by itself: 4 seconds after the room fills, or 15 seconds after a
  second player arrives (bots take the rest).
- The number under the round counter is the delay to the other players. Under 120 ms is
  great, up to 250 ms is fine.
- If someone drops mid-match a bot takes over. If the **host** drops, the match ends.
- Opened `index.html` as a file? The lobby shows a **Server address** box instead.

### How the netcode works
One player is the **host** and owns the truth: health, kills, rounds, cards and the bots.
Everyone simulates their own body, so your own movement and shooting have no input lag.

- **You hit what you see.** The shooter's screen decides, so there is no leading for lag.
  The flip side: at high ping you can be hit just after reaching cover.
- **Smooth movement.** Other players are replayed about 0.1 s in the past; that grows by
  itself on an uneven connection (`NetClock` and `Track` in `js/net.js`).
- **No stragglers.** Messages carry their round, so a late hit can't land in the next one.

The server only hands out the game's own files, limits message size and rate, and stops
guests from sending anything only the host may say. The host still trusts guests' hit
reports, so it is **not cheat-proof** against a determined stranger.

## Setup options
| Option | Choices |
|---|---|
| Mode | `1v1` · `2v2` · `1v1v1` · `1v1v1v1` |
| Rounds | first side to **3 / 5 / 7 / 11** round wins |
| Map | **Foundry** (industrial dusk, catwalks, a lit skyline) · **Dunes** (sandstone fort, boulders, palms) · **Skyfort** (floating platforms over a glowing abyss) · **Colosseum** (a packed arena at sunset) · Random (new arena every round) |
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
js/textures.js    procedural surface textures  js/status.js      elements, combos, shield
js/weapons.js     weapon stats + meshes        server/ws.js      WebSocket (no dependencies)
server/online.js  public address for faraway friends
js/fighter.js     physics, weapon, stats       vendor/         Three.js r150
```

## For developers
Two URL switches help when working on the maps:

- `?preview=<map>&view=<0|1|2>` skips the menu and frames an arena — an overview,
  eye level from a spawn, or a low side angle. Maps: `foundry`, `dunes`, `skyfort`,
  `colosseum`.
- `?info=1` overlays live render stats: draw calls, triangles, textures, shader
  programs and collider count.

Every surface texture is drawn procedurally at load (`js/textures.js`), so the game
still ships with no image files. In `js/maps.js`, `build()` places the **solid**
geometry that defines collision; `decorate()` adds detail that never collides, and
is only ever placed where nobody can walk through it — on walls, overhead, flat on the
floor, on unreachable ledges, or outside the arena.

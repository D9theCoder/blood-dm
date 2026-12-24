# `blood-dm` Design Specification — Blood Moon Easter Egg & `blood-lang.org` Theme

This document captures the visual and motion analysis of the official Blood programming language website (`https://blood-lang.org/`) and specifies the hidden **Blood Moon** Easter egg, transformation choreography, themed UI system, and menacing Settings unlock for `blood-dm`.

All visual references live under [`docs/design/`](docs/design/) so every design decision is grounded in captured imagery and verified Blood `0.0.21` `pkg/ui` (D3D12) primitives.

---

## 1. Visual & Motion Audit of `https://blood-lang.org/`

> **Typography Constraint:** Keep `blood-dm`'s existing font stack (`InterVariable.ttf` Medium/Semibold + tabular `Segoe UI` digits in `app/core/src/look.blood`). Do **not** import `blood-lang.org`'s display or monospace fonts.

### 1.1 Reference Captures

| Reference | Section | Key Takeaways |
|---|---|---|
| ![Hero & Benchmarks](docs/design/ref-01-hero-benchmarks.png) | **Hero & Really Fast** | Stenciled crimson `<mark>` highlight stamps (`#DC1F3A` fill, `#0A0A0A` ink text), minimal underline tabs (`AGENT` / `TERMINAL`, `GREP`..`SIZE`), stippled crimson progress bars over 45° diagonal hatched tracks (`///////`), crimson inline links (`GitHub ↗`). |
| ![Metaprogramming & Moon](docs/design/ref-02-moon-metaprogramming.png) | **Metaprogramming (Mimas Moon)** | Cratered halftone/dithered moon disc with bowl-and-rim craters, dark maria, subtle starfield, crimson target reticle + angled callout leader lines (`Herschel`), crimson play-triangle cue (`▸`), stamped crimson badge (`std.Json`). |
| ![Model Checking](docs/design/ref-03-model-checking.png) | **Model Checking** | Stamped alert chips (`BOTH OPEN`, `false`), thin `2 px` crimson timeline with scaling active nodes (`1.6×`), crimson particle streams spraying toward a cratered moon, crimson action link (`replay`). |
| ![Native UI](docs/design/ref-04-native-ui.png) | **Native UI (`beat.wasm`)** | Elevated matte charcoal panel (`#141414`–`#191816`) with crisp `1 px` warm-slate hairline border (`#262626`–`#383531`), recessed dark wells, vertical spotlight band on active columns, crimson active square controls and `2 px` red active underlines. |
| ![Concurrency Beams](docs/design/ref-05-concurrency-beams.png) | **Concurrency (`race_ok`)** | Luminous stippled particle streams racing rightward, bright 4-point star flare at the winning frontier, crimson `×` flare on failed streams, thin vertical crimson dashed marker lines (`cancel` / `return`). |
| ![Tools Grid](docs/design/ref-06-tools-grid.png) | **Tools Drawer (`tools [5]`)** | Sharp editorial grid card (`1 px` internal hairline dividers `#262626`), crimson bracketed counter (`[5]`), muted ash metadata indices (`01`..`05`). |

### 1.2 Extracted Color & Shader Tokens from `blood-lang.org`

Inspected live from `blood-lang.org` stylesheets and `Home.js` WebGL shaders:

| Role | Token / Value | Usage on `blood-lang.org` |
|---|---|---|
| Primary Blood Ink | `#DC1F3A` (`rgb(220, 31, 58)`) | Stamped `<mark>` backgrounds, filled progress bars, active tab underline, primary links |
| Wet Tip / Luminous Highlight | `#F46876` (`rgb(244, 104, 118)`) | Moving bar leading edge ("ink catching light at a moving tip"), wet sheen |
| Electric Accent / Kick Ink | `#FF4258` / `#F4475F` | Strong emphasis (`early pre-alpha.`), kick-dot flare, warning callouts |
| Deep Bar Kick Flash | `#4B1A26` | Rhythmic bar flash (`rd-kick-ink`) |
| Stamp Foreground Ink | `#0A0A0A` (`rgb(10, 10, 10)`) | High-contrast dark ink text printed *inside* `#DC1F3A` stamped highlight blocks |
| Diagonal Hatch & Dim Track | `#242429` / `#303030` | Unfilled progress track (`--rd-bar-dim`) and 45° diagonal hatch (`HATCH = vec3(0.19)`) |
| Primary Paper-White Ink | `#F2F2F2` / `#EDECE7` | Headings, active tabs, primary copy |
| Muted Ash Ink | `#999999` / `#8F8C86` | Inactive tabs, secondary descriptions, metadata |
| Hairline Dividers | `#262626` / `#383531` | Sharp `1 px` rules separating panels, grids, and recessed boxes |

### 1.3 Signature Motion & Micro-Animation DNA from `blood-lang.org`

Every animation in `blood-lang.org` feels **tactile, inked, and kinetic** — never floaty generic web easing:

1. **Ink Stamp Slam (`bs-copied-in`):** Badges/stamps slam in from `scale(1.24)` with slight tilt (`+1.6°`), compress to `scale(0.95)`, and settle crisply at `scale(1.0)` over `~220 ms` (`cubic-bezier(0.22, 1, 0.36, 1)`).
2. **Organic Stamp Edges (`#bs-stamp-ink`):** Highlight chips have subtly jagged, hand-stamped edges instead of sterile pill rectangles.
3. **Gliding Crimson Tab Marker (`bs-mark`):** The active tab's crimson underline glides horizontally and morphs width smoothly (`240 ms`, `cubic-bezier(0.3, 0.7, 0.2, 1)`) rather than teleporting.
4. **Rhythmic Heartbeat Kicks (`bs-kick-drop`, `bs-kick-dot`, `rd-kick-ink`):** Subtle periodic or event-triggered kicks — drop scales `1.05×`, indicator dots flare `1.9×` in `#F4475F`, active bars flash `#4B1A26` with a brief vertical pulse.
5. **Particle & Ink Field (`ink-field`):** Ambient radial impulses, ember bursts, and drifting ink droplets across the background canvas.
6. **Concurrency Frontier Spark (`#concurrency`):** Bright 4-point star flare at active progress tips and red `×` flare on failed lanes.

---

## 2. Blood Moon Concept Target & Palette Morph

![Blood Moon Concept Moodboard](docs/design/ref-07-blood-moon-concept.jpg)

When the Easter egg completes, `blood-dm`'s solid pitch-black obsidian canvas dissolves into a **menacing dark greyish-slate nocturnal sky** illuminated by a looming **Blood Moon** behind translucent charcoal-slate UI chrome — combining the atmospheric gothic menace of a Blood Moon eclipse (moon, corona, drifting storm mist, flapping bats, diagonal blood rain, dripping crimson veins) with the crisp editorial craft of `blood-lang.org`.

### 2.1 Smoothly Interpolated Palette (`t = 0.0` Default Dark → `t = 1.0` Blood Moon)

All UI surfaces and inks must resolve through a `Palette` computed from `eclipse_t: f32` (`0.0..=1.0`) via `ui.Color.mix_srgb`, so the transformation sweeps across the UI smoothly without a jarring color pop.

| Semantic Token | Default Dark (`t = 0.0`) | Blood Moon (`t = 1.0`) | Notes |
|---|---|---|---|
| `ground` (window base) | `#0E0B0C` (`1.00`) | `#15161B` (`1.00`) | Shifts from obsidian black to dark greyish-slate night sky |
| `list_bg` (list viewport) | `#0E0B0C` (`1.00`) | `#15161B` (`0.00`) | Transparent in Blood Moon so the sky, Blood Moon, mist, and bats shine behind rows |
| `panel` (header, tabs, detail) | `#171314` (`1.00`) | `#1B1C22` (`0.84`) | Translucent dark-grey slate so crimson moon aura bleeds softly through |
| `row_idle` | transparent | `#1D1F26` (`0.68`) | Subtle floating charcoal-slate cards over the nocturnal sky |
| `row_hover` | `#171314` (`1.00`) | `#252730` (`0.84`) | Crisp slate lift with subtle crimson border hint |
| `selected` | `#2B161B` (`1.00`) | `#2E161E` (`0.88`) | Deep crimson-tinted slate + `2 px` `#DC1F3A` left spine |
| `raised` (buttons, fields) | `#221C1E` (`1.00`) | `#23252E` (`0.90`) | Cool charcoal-slate controls |
| `hover` | `#2C2427` (`1.00`) | `#2E303B` (`0.94`) | Subtle cool-grey hover |
| `line` (1px borders/rules) | `#3A2E32` (`1.00`) | `#383A45` (`0.90`) | Editorial hairline rules (`blood-lang.org` crispness) |
| `text` | `#F6F0F0` (`1.00`) | `#F2F0EC` (`1.00`) | Warm paper-white ink (`blood-lang.org`) |
| `quiet` | `#B3A6A9` (`1.00`) | `#9C9A96` (`1.00`) | Muted ash grey |
| `disabled` | `#85777B` (`1.00`) | `#6D6B68` (`1.00`) | Dimmed ash |
| `blood` (primary fill / stamp) | `#C81E3A` (`1.00`) | `#DC1F3A` (`1.00`) | Exact `blood-lang.org` `INK` crimson |
| `fresh` / `wet` (leading tip) | `#D8324C` (`1.00`) | `#F46876` (`1.00`) | Exact `blood-lang.org` `WET` crimson highlight |
| `dark` (deep crimson) | `#A5162F` (`1.00`) | `#8E1126` (`1.00`) | Deep blood shadow / moon rim |
| `lit` (focus, accents, sparks) | `#FF6176` (`1.00`) | `#FF4258` (`1.00`) | Exact `blood-lang.org` electric red |
| `track` (bar track) | `#3A151C` (`1.00`) | `#242429` (`0.92`) | Cool slate track (`--rd-bar-dim`) overlaid with 45° `#3A2830` diagonal hatches |
| `stamp_ink` (text on stamp) | `#FFFFFF` (`1.00`) | `#0A0A0A` (`1.00`) | Dark ink inside crimson highlight stamps (`blood-lang.org` signature!) |
| `good` | `#4DBD83` (`1.00`) | `#56C78A` (`1.00`) | Crisp emerald checkmark/complete glow |
| `wait` | `#E8A93E` (`1.00`) | `#E6A844` (`1.00`) | Warm amber warning |

---

## 3. Easter Egg Choreography — Four Acts of Animation

### 3.1 Act I: The 5-Second Hold Ritual (`0.0 s → 5.0 s`)

- **Trigger Target:** Both the **header Crimson Drop Arrow logo** (`22 pt`, always visible on Downloads & Settings) and the **empty-state welcome logo** (`44 pt`) accept a continuous left-button press via `View.on_input` (handling `.Down { button: .Left }`, cancelling cleanly on `.Up`, `.Cancel`, `.Leave`).
- **Zero-Discoverability Leak:** Before holding, the logo looks completely normal (no tooltip, no badge, no hint). A quick click does nothing disruptive.
- **Escalating 5-Second Buildup (`hold_p = elapsed / 5.0`):**
  1. **`0.0 s – 1.0 s` (Awakening):** Subtle crimson radial aura blooms behind the logo; a thin segmented crimson ritual ring begins drawing clockwise around the logo; logo gently swells (`1.00 → 1.06`) in a slow heartbeat (`70 BPM`).
  2. **`1.0 s – 2.5 s` (Tension):** Micro-tremor shakes the logo (`±0.5 → ±1.8 pt` deterministic high-frequency jitter); the ritual ring thickens and emits tiny orbiting `#F46876` embers; expanding crimson shockwave rings pulse outward from the logo center; a dark blood-red vignette begins breathing inward from all 4 window corners.
  3. **`2.5 s – 4.0 s` (Fracture & Omen):** Glowing `#FF4258` / `#F46876` fracture lines crack across the drop polygon; crimson droplets bead and drip off the tray bar downward into the UI; heartbeat accelerates (`100 → 145 BPM`); a brief crimson sky-flicker ripples across the header; **a lone scouting bat silhouette** darts diagonally across the upper-right corner!
  4. **`4.0 s – 5.0 s` (Critical Mass):** Violent jitter (`±3.0 pt`), incandescent `#F46876` → `#FFE0E4` core glow, concentric crimson target reticle (`ref-02` Mimas motif!) rotates and snaps tight around the drop, heavy crimson edge vignette surges inward, rapid double-heartbeat kicks leading straight into `t = 5.00 s`.
- **Early Release (`< 5.0 s`):** Cleanly cancels the ritual. The charge ring, tremor, and corner vignette smoothly decay back to `0.0` over `0.40 s`.
- **Re-holding After Unlock:**
  - Holding for 5 s while in **Default Dark** triggers the full **Act II Blood Rain Awakening** (`Default Dark → Blood Moon`).
  - Holding for 5 s while already in **Blood Moon** triggers a dramatic **Eclipse Banishment** (2.2 s reverse sequence: moon dims behind charcoal storm clouds, raindrops evaporate upward as crimson sparks, bats scatter off-screen, and the UI smoothly recedes back to Default Dark).

### 3.2 Act II: Logo Dispersion & Heavy Blood Rain Cataclysm (`5.0 s → 9.5 s`, ~4.5 s)

Rendered in a full-window non-blocking overlay (`overlay: true, blocks_input: false`) paired with the layered background sky behind the chrome:

1. **`T + 0.00 s` — Logo Shatter & Eclipse Shockwave:**
   - The Crimson Drop Arrow and tray **disperse completely** (header logo becomes hidden while dispersed) into **48–64 ballistic crimson shards & droplets** (`v.tri` sharp crimson wedges + `#F46876` glowing cores) exploding radially from the exact logo screen position with outward burst velocity, gravity, air drag, and per-shard spin.
   - An intense crimson-white eclipse flash (`#FF4258` @ `0.34` alpha → `0.0` over `0.35 s`) + two concentric expanding shockwave rings sweep across the entire window, plus a brief `0.25 s` subtle camera shake (`±4 pt` decaying exponentially).
2. **`T + 0.20 s – T + 3.20 s` — Torrential Heavy Blood Rain & Surface Splashes:**
   - **90–120 heavy diagonal blood rain streaks** (angled ~`17°`, varying lengths `28–95 pt`, widths `1.2–2.6 pt`, Gouraud-shaded from transparent tail → `#DC1F3A` body → `#F46876` glowing wet tip) pour across the ENTIRE UI window at high speed (`900–1,600 pt/s`).
   - **Collision Splash Crowns:** Whenever streaks cross key horizontal chrome lines (`y = HEADER_H`, `y = HEADER_H + TABS_H`, `y = window_h - 6`, or active panel top), spawn **2–4 tiny ballistic splash droplets + expanding flat elliptical ripple arcs** so the rain physically interacts with the UI!
   - **Top-to-Bottom Wet-Front Transformation Wave (`T + 0.40 s – T + 2.60 s`):**
     - A jagged, dripping crimson wet-frontier sweeps smoothly from top (`y = 0`) to bottom (`y = window_h`), trailing long oozing crimson drips and driving `eclipse_t: 0.0 → 1.0`.
     - As the wave passes, the solid black ground shifts into the dark greyish-slate Blood Moon sky, borders sharpen into editorial hairlines, tabs gain their glowing crimson underline, and progress bars morph into `blood-lang.org` diagonal-hatched crimson ink bars!
3. **`T + 1.00 s – T + 4.00 s` — Blood Moon Ascension & Bat Swarm:**
   - Behind the translucent slate UI, a **large menacing cratered Blood Moon** (`radius ≈ min(w, h) * 0.24`, anchored upper-right around `(w * 0.80, h * 0.30)`) rises up through drifting charcoal-crimson storm clouds!
   - **Gouraud-Shaded Blood Moon Construction (pure `v.tri`, zero external bitmaps!):**
     - Multi-ring atmospheric eclipse corona (soft crimson radial falloff `#DC1F3A` @ `0.28 → 0.0` out to `2.4×` radius).
     - Dark outer limb darkening (`#5A0A18` → `#B51B32` → `#E84A5F` lit upper-left terminator) across a 36–48-gon radial fan.
     - **6–8 procedural craters & dark maria patches** (`ref-02` + `ref-07` style: dark recessed bowl + subtle lit `#F46876` far rim!) with slow atmospheric shimmer.
     - Faint drifting ash-white starfield in the dark slate sky (`24–32` subtle twinkling diamond stars).
   - **Swarm of Animated Bats (8–12 bats during storm → 4–5 ambient patrols):**
     - Drawn with articulated **6–8 triangle silhouettes** per bat (pointed ears, tapered body, inner + outer articulated left/right wing segments that flap smoothly via `sin(phase)` with wingtip bend, vertical bobbing, and banking tilt along curved flight paths!).
     - **3 Parallax Depth Layers:**
       - *Far layer:* small dark-obsidian bats gliding directly across the glowing red Blood Moon face (maximum gothic silhouette contrast!).
       - *Mid layer:* medium charcoal-black bats cruising behind the translucent download list & mist.
       - *Near foreground pass:* 1–2 larger, swift silhouette bats swooping dramatically across the non-blocking overlay during the storm climax (and rare occasional ambient swoop)!
   - **Atmospheric Crimson Lightning:** 2 staggered soft storm-cloud illumination flickers (`T + 1.5 s` and `T + 2.7 s`) briefly highlighting the cloud ridges and moon craters.
4. **`T + 3.40 s – T + 4.50 s` — Re-Coalescence & Ambient Settle:**
   - Rain density smoothly eases from torrential deluge (`110` streaks) into hypnotic ambient Blood Moon rainfall (`28–40` lighter streaks + gentle periodic header-edge splashes & slow oozing crimson drips along the header/tab divider).
   - Swirling crimson droplets pull back into the header logo slot, **reforming the Crimson Drop Arrow** with a fresh crimson rim pulse and an ink-stamp slam (`scale 1.24 → 0.95 → 1.0`).
   - Persist `bloodmoon.unlocked = "on"` and `bloodmoon.active = "on"` via `queue.Order.Setting`.

### 3.3 Act III: Persistent Living Blood Moon Theme (`blood-lang.org` + Gothic Blood Moon UI)

While Blood Moon mode is active (`t == 1.0`):

1. **Living Nocturnal Backdrop:**
   - Dark greyish-slate vertical gradient sky (`#121318` top → `#1A1B22` mid → `#141319` bottom) with subtle crimson glow bleeding from the Blood Moon in the upper-right.
   - Breathing Blood Moon corona (`~0.25 Hz` slow ominous pulse), drifting layered charcoal-crimson cloud wisps, subtle twinkling stars, and **4–5 patrolling flapping bats** crossing the moon and sky.
   - Subtle ambient diagonal blood rain (`28–40` streaks) with occasional delicate splash arcs on the header bottom border, plus **4–6 slow-growing crimson blood drips** hanging along the header/tabs seam.
2. **`blood-lang.org`-Inspired UI Elements (Inter + Tabular Segoe UI kept!):**
   - **Header & Wordmark:** Subtle glowing crimson rim on the Drop Arrow logo; a subtle crimson heartbeat kick (`scale 1.04`) when downloads are actively transferring; bracketed crimson accent or subtle `BLOOD MOON` / eclipse glint without cluttering navigation.
   - **Gliding Tab Indicator (`bs-mark`):** The `All` / `Active` / `Completed` active tab underline (`2.5 px` `#DC1F3A` + `1 px` `#F46876` specular top edge) smoothly **glides in X and morphs width** via spring physics when switching tabs! Tab counts render in `blood-lang.org`'s crisp `[N]` bracket aesthetic (active count tinted `#FF4258`).
   - **Stamped Crimson Highlight Chips (`bs-stamp-ink`):**
     - Active status labels (e.g. `Downloading`, `Finishing`, or `Total speed` badge) and primary highlights can render on **organic jagged-edge crimson ink stamps** (`#DC1F3A` polygon built from 8–10 subtly displaced vertices via `v.tri`, with `#0A0A0A` dark ink text on top!) — slamming in subtly when an item transitions to active/complete.
     - Active selected download row gets a crisp `2 px` `#DC1F3A` vertical left accent bar and subtle `#383A45` hairline border.
   - **Hatched Crimson Progress Bars (`ref-01`, `ref-05`, `ref-07`):**
     - Unfilled bar track: cool dark slate (`#242429`) overlaid with **45° diagonal hatched stripes** (`v.tri` or clipped canvas lines at `6–8 pt` pitch in `#33343E`).
     - Filled progress bar: vibrant `#DC1F3A` crimson with subtle diagonal sheen bands + a bright `#F46876` **wet leading tip** + a **4-point star flare** (`v.tri` diamond cross) pulsing at the live download frontier!
   - **Detail Panel Chunk Map & Speed Graph:**
     - Chunk map uses dark-slate hatched empty cells, `#DC1F3A` completed spans, `#F46876` active worker frontiers, and tiny 4-point star flares where live strands touch down onto the map!
     - Speed graph fills under the curve with a **vertical Gouraud crimson gradient** (`#DC1F3A` @ `0.32` alpha at curve → `#DC1F3A` @ `0.02` alpha at floor) and a `#F46876` glowing stroke!
   - **Sharp Editorial Controls & Dialogs:**
     - Crisp `1 px` `#383A45` borders, `4 px` tighter editorial corner radii (`ref-04`, `ref-06`), subtle crimson corner ticks on modal dialogs, and crimson play-triangle cues (`▸`) on interactive hints.

### 3.4 Act IV: The Menacing "BLOOD MOON" Settings Menu

Once unlocked (`bloodmoon.unlocked == "on"`), a dedicated **menacing, bloody-scary section** permanently appears on the **Settings page** (`app/core/src/forms.blood`) — **regardless of whether the user is currently in Default Dark theme or Blood Moon theme!**

- **Never Shown Before Unlock:** Completely absent from Settings until the user discovers the 5-second logo hold ritual (keeping the Easter egg truly secret!).
- **Unmistakably Menacing Design (Even in Default Dark Mode — see `ref-07` inset!):**
  - Preceded by a subtle crimson-cracked hairline separator (`#5A1220` → `#DC1F3A` → `#5A1220`).
  - **Cursed Ritual Card Container:**
    - Dark ominous sunken surface (`#140C0F` in Default Dark; `#1A1116` @ `0.94` in Blood Moon), `1.5 px` crimson-lit border (`#B81B34` pulsing gently to `#FF4258`), sharp gothic corner brackets (`v.tri` / `paint_rect` L-ticks in `#FF4258`), subtle red bottom drop shadow.
    - **Animated Dripping Blood Curtain along Top Edge:** 7–11 organic crimson blood tendrils (`v.tri` tapered drips + rounded teardrop tips in `#8E1126` → `#DC1F3A` → `#F46876` specular dot) slowly oozing down from the card's top border, with occasional micro-drops detaching and falling inside the clipped card!
    - **Mini Glowing Blood Moon Emblem** (with tiny silhouetted bat wing!) beside the section title.
    - **Stamped Eyebrow Tag:** `FORBIDDEN` (or `ECLIPSE RITUAL`) in `#0A0A0A` ink on a jagged `#DC1F3A` ink stamp!
    - **Title:** **`Blood Moon`** in crisp bold `#F6E8EA` / `#FF4258`-accented text.
    - **Inviting Sinister Copy:**
      - When currently **OFF** (in Default Dark): *"The eclipse awaits your call. Turn on the Blood Moon theme and let the crimson storm descend?"*
      - When currently **ON** (in Blood Moon): *"The Blood Moon watches over every transfer. Keep the storm alive, or return to the quiet dark."*
    - **Controls Inside the Card:**
      1. **Menacing Crimson Switch (`Awaken Blood Moon`):** Clicking toggles Blood Moon ON (launching a snappy 2.4 s rain-wipe awakening!) or OFF (launching a clean 1.4 s eclipse banishment fade!), persisted immediately to `bloodmoon.active`.
      2. **Secondary Action Button (`Replay the ritual`):** When Blood Moon is ON (or unlocked), lets the user replay the full dramatic Act II Logo Shatter + Heavy Blood Rain + Bat Swarm transformation right on the Downloads screen (switches to `.Downloads` and triggers the full cataclysm!).

---

## 4. Technical Architecture & `pkg/ui` Grounding

### 4.1 Pure Safe Blood, Zero Schema Migrations, Zero Regressions

1. **Persistence (`app/core/src/model.blood`, `app/core/src/worker.blood`):**
   - Use the existing `settings` table in `bsqlite` via `store.Store.get_setting` / `queue.Order.Setting` — **zero DB schema version change**, 100% compatible with `v0.2.0` and `v0.3.0` databases!
   - Keys:
     - `"bloodmoon.unlocked"` (`""` or `"on"`)
     - `"bloodmoon.active"` (`""` or `"on"`)
   - Load them in `worker_open` and deliver via `Stored(values)` so the app reopens directly into Blood Moon mode if active, and always shows the menacing Settings card if unlocked.
2. **Rendering & GPU Budget (`pkg/ui` on D3D12):**
   - **Avoid `ui.canvas.Ctx` hard caps (`CTX_STROKES = 256`, `CTX_TRIS = 128`):** Draw multi-element effects (Blood Moon fan + craters + corona, bat flock, heavy blood rain streaks, splash droplets, logo shatter shards, dripping tendrils, hatched bars) primarily using **`View.tri(ui.engine.tri_inst(...))` and `View.paint_rect(...)`** directly on dedicated containers/overlays! `View.tri` has no 128-triangle cap and supports full per-vertex Gouraud color gradients on D3D12.
   - **Non-blocking Overlays:** Use `ui.Style { overlay: true, blocks_input: false, clip_children: true }` for the rain/shatter/foreground-bat overlay so downloads, tabs, search, and dialogs remain 100% interactive even mid-storm!
   - **Zero-Allocation Hot Loop:** Pre-size fixed-capacity particle pools (`Vec` reused in place, never allocated per frame) in a pure deterministic `Eclipse` state struct (`app/core/src/eclipse.blood`), stepped with fixed/clamped `dt_ms` using a fast deterministic PRNG (`xorshift64` / `splitmix64`) so every animation state is **100% unit-testable**!
3. **Zero-Idle Preservation & Accessibility (`app/core/src/desktop.blood`):**
   - Add a `16 ms` (~60 FPS) timer `sh.every("eclipse", std.time.millis(16), .EclipseBeat)` **ONLY** when `!d.model.away && d.model.eclipse.needs_beat()`.
   - When Blood Moon is **OFF** and the user is **not holding the logo**, `needs_beat()` is `false` (except when the user is viewing the Settings page with the unlocked dripping card!) → **0 extra frames, 0 extra idle CPU** on the default Downloads screen, preserving `v0.3.0`'s `0.3 Mcycles/s` idle benchmark!
   - When the window is **minimized** (`d.model.away == true`), pause `.EclipseBeat` completely (`1.3 Mcycles/s`).
   - When **Reduced Motion** (`d.model.still == true`) is enabled in Windows:
     - Holding the logo for 5 s still unlocks & toggles Blood Moon cleanly with a smooth static charge ring and gentle crossfade (no violent screen shake, no lightning strobe, no torrential rain).
     - Blood Moon theme renders the static Blood Moon, static silhouetted bats, static crimson drips, hatched bars, and stamped chips with calm elegance (`needs_beat()` becomes `false` once settled!).
4. **Module Structure (`app/core/src/`):**
   - `app/core/src/eclipse.blood` — Pure state machine (`Idle`, `Holding`, `Transforming`, `Active`, `Banishing`), deterministic particle systems (logo shards, blood raindrops, splash crowns, articulated bats, crimson drips, lightning envelope, sliding tab marker, stamp slam springs), and `Palette` interpolation (`Default Dark ↔ Blood Moon`).
   - `app/core/src/eclipse_draw.blood` — All D3D12 visual rendering: nocturnal sky + starfield + storm mist + Blood Moon (corona, limb-darkened disc, craters), articulated flapping bats, diagonal blood rain + surface splashes, logo charge ritual + shatter burst, dripping crimson curtains, jagged stamped highlight chips, diagonal-hatched progress bars with 4-point star flare, and the menacing Settings Ritual Card.
   - `app/core/src/eclipse_tests.blood` — Deterministic tests covering:
     - 5-second hold progression, early-release reset, and exact 5.0 s unlock trigger,
     - State transitions (`Idle → Holding → Transforming → Active → Holding → Banishing → Idle`),
     - Settings persistence (`bloodmoon.unlocked`, `bloodmoon.active`), Settings card visibility in BOTH Default Dark and Blood Moon once unlocked (and hidden before unlock),
     - Replay-ritual flow from Settings,
     - `needs_beat()` returning `false` when locked/off or minimized (`away == true`) or reduced-motion settled (`still == true`),
     - Particle pool bounds & non-NaN geometry invariants across 1,000+ simulated frames,
     - Live `ui.app` smoke/render verification ensuring zero layout lint warnings (`ui.lint_layout` / zero `Rec.dropped` canvas overflows!).

---

## 5. Verification & Quality Bar

Before completing the implementation, verify every gate in `AGENTS.md`:

```powershell
. .\tools\env.ps1
python tools/check-guardrails.py
blood check
blood lint
blood test
blood build app --release
```

Plus visually verify the live Windows D3D12 desktop app (`app.exe`) in:
1. **Default Dark** (unchanged clean look, zero idle CPU regression, Settings card hidden before unlock),
2. **Hold Ritual & Blood Rain Transformation** (5 s hold buildup → dramatic logo dispersion → torrential blood rain + splashes → rising Blood Moon + flapping bats → living Blood Moon UI),
3. **Blood Moon Theme** (dark greyish-slate sky, Blood Moon + bats visible behind translucent chrome, hatched crimson progress bars, stamped badges, gliding tab bar, Inter font preserved),
4. **Menacing Settings Card** (dripping bloody card visible and inviting in BOTH Default Dark and Blood Moon themes after unlock, toggles cleanly and persists across restart).

# `blood-dm` Design Specification — Blood Moon Easter Egg & `blood-lang.org` Theme

This document captures the visual and motion analysis of the official Blood programming language website (`https://blood-lang.org/`) and specifies the hidden **Blood Moon** Easter egg, transformation choreography, themed UI system, and menacing Settings unlock for `blood-dm`.

All visual references live under [`docs/design/`](docs/design/) so every design decision is grounded in captured imagery and verified Blood `0.0.30` `pkg/ui` (D3D12) primitives.

---

## 1. Visual & Motion Audit of `https://blood-lang.org/`

> **Typography:** Default Dark keeps `blood-dm`'s clean `InterVariable.ttf` (Medium/Semibold) + tabular `Segoe UI` digits. When **Blood Moon** is active (`p.inked()`), the UI switches exclusively to `blood-lang.org`'s SIL OFL 1.1 `OpenMono` faces (`OpenMono-Medium.ttf` for body and digits, `OpenMono-Bold.ttf` for headings/primary actions) in `app/core/src/look.blood`. Text up to 14 pt keeps its size; larger text is scaled `0.92×` to balance the wide monospace metrics. `pkg/ui` draws text with grayscale smoothing and without colour fringes, so thin strokes without hints look rough at 12–14 px. For that reason the thin `OpenMono Kinky` of the website is not used, and both bundled files carry TrueType hints from `tools/hint-fonts.py` (the originals without hints are in commit `7bb4424`).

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

### 2.0 Art Direction: Eerie, Never Cartoon

`ref-07` gives the idea, but its flat, thick shapes are **not** the target. The look comes from the real captures `ref-01` … `ref-06`:

- **The moon is a globe, not a disc.** A height map (seas, hills, 190 craters, 6 of them large) turns slowly under a low light from the left. The light is printed as a halftone in 7 shades, with a black far side, a ring of measuring ticks, and a reticle that follows the large crater in the light.
- **Thin, not thick.** Rain, drips, cracks and veins are hairlines. A drop of blood is a point of light at the end of a thread.
- **Gaunt, not cute.** Bats are thin 3D bodies with bent wing fingers and dark, backlit skin. They fly toward the viewer and lose their light with distance.
- **Matte, not glossy.** Slate surfaces, `1 px` lines, sharp corners, stippled and hatched fills. Red is only ink, light or damage.
- **Everything is drawn in code each frame.** No image file is in the feature.

### 2.1 Smoothly Interpolated Palette (`t = 0.0` Default Dark → `t = 1.0` Blood Moon)

All UI surfaces and inks must resolve through a `Palette` computed from `eclipse_t: f32` (`0.0..=1.0`) via `ui.Color.mix_srgb`, so the transformation sweeps across the UI smoothly without a jarring color pop.

| Token of `Palette` | Default Dark (`t = 0.0`) | Blood Moon (`t = 1.0`) | Notes |
|---|---|---|---|
| `ground` | `#0E0B0C` | `#141519` | The base of the window. In the Blood Moon the sky is over it |
| `panel` (header, tabs, detail) | `#171314` | `#1A1B20` @ `0.82` | The red light of the moon comes through |
| `row` | transparent | `#17181C` @ `0.66` | The moon and the bats are visible behind the rows |
| `row_hover` | `#171314` | `#24252C` @ `0.80` | |
| `selected` | `#2B161B` | `#26151B` @ `0.92` | With a `2 px` red spine at the left and a dark red hairline |
| `raised` (buttons, fields) | `#221C1E` | `#1F2026` @ `0.94` | |
| `hover` | `#2C2427` | `#282A32` @ `0.96` | |
| `line` | `#3A2E32` | `#2B2D35` | |
| `text` / `quiet` / `disabled` | `#F6F0F0` / `#B3A6A9` / `#85777B` | `#F2F0EC` / `#AEABA6` / `#6D6B68` | `quiet` is lighter than on the site, so that it is readable over the moon |
| `blood` / `fresh` | `#C81E3A` / `#D8324C` | `#DC1F3A` | `INK` of `blood-lang.org` |
| `wet` | `#D8324C` | `#F46876` | `WET` of `blood-lang.org` |
| `dark` | `#A5162F` | `#8E1126` | |
| `lit` | `#FF6176` | `#FF4258` | |
| `track` / `hatch` | `#3A151C` / none | `#17181C` / `#34363F` | Stripes at 45° over the empty part of a bar |
| `stamp_ink` | `#FFFFFF` | `#0A0A0A` | Dark ink in a red stamp |
| `good` / `wait` | `#4DBD83` / `#E8A93E` | `#56C78A` / `#E6A844` | |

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
   - **Up to 200 razor-thin diagonal blood rain streaks** (angled ~`17°`, hairlines that fade from nothing at the tail to `#DC1F3A` and a wet `#F46876` point at the tip) pour across the ENTIRE UI window at high speed (`900–1,600 pt/s`).
   - **Collision Splash Crowns:** Whenever streaks cross key horizontal chrome lines (`y = HEADER_H`, `y = HEADER_H + TABS_H`, `y = window_h - 6`, or active panel top), spawn **2–4 tiny ballistic splash droplets + short glints that run along the edge** so the rain physically interacts with the UI!
   - **Top-to-Bottom Wet-Front Transformation Wave (`T + 0.40 s – T + 2.60 s`):**
     - A jagged, dripping crimson wet-frontier sweeps smoothly from top (`y = 0`) to bottom (`y = window_h`), trailing long oozing crimson drips and driving `eclipse_t: 0.0 → 1.0`.
     - As the wave passes, the solid black ground shifts into the dark greyish-slate Blood Moon sky, borders sharpen into editorial hairlines, tabs gain their glowing crimson underline, and progress bars morph into `blood-lang.org` diagonal-hatched crimson ink bars!
3. **`T + 1.00 s – T + 4.00 s` — Blood Moon Ascension & Bat Swarm:**
   - Behind the translucent slate UI, a **large menacing cratered Blood Moon** (`radius ≈ min(w, h) * 0.24`, anchored upper-right around `(w * 0.80, h * 0.30)`) rises up through drifting charcoal-crimson storm clouds!
   - **Halftone Moon (`app/core/src/moon.blood`, no bitmap):** see 2.0. The height map is made in about 148 small steps while the logo is held, so no frame has to wait for it. A picture of the globe is a list of runs of dots; a new one is made in small steps too, about 7 times a second. The number of strokes per picture adapts to a goal, so the moon keeps the same cost in every size.
   - **15 bats in 3 depths** (8 far, 5 middle, 2 near): the far ones stay near the lit face of the moon, and the near ones cross the window in front of the content only now and then.
   - **Atmospheric Crimson Lightning:** 2 staggered soft storm-cloud illumination flickers (`T + 1.5 s` and `T + 2.7 s`) briefly highlighting the cloud ridges and moon craters.
4. **`T + 3.40 s – T + 4.50 s` — Re-Coalescence & Ambient Settle:**
   - Rain density smoothly eases from torrential deluge (`110` streaks) into hypnotic ambient Blood Moon rainfall (`28–40` lighter streaks + gentle periodic header-edge splashes & slow oozing crimson drips along the header/tab divider).
   - Swirling crimson droplets pull back into the header logo slot, **reforming the Crimson Drop Arrow** with a fresh crimson rim pulse and an ink-stamp slam (`scale 1.24 → 0.95 → 1.0`).
   - Persist `bloodmoon.unlocked = "on"` and `bloodmoon.active = "on"` via `queue.Order.Setting`.

### 3.3 Act III: Persistent Living Blood Moon Theme (`blood-lang.org` + Gothic Blood Moon UI)

While Blood Moon mode is active (`t == 1.0`):

1. **Living Nocturnal Backdrop:**
   - Dark slate sky with a fine grid of points, bands of mist, and a red glow around the moon in the upper-right.
   - Breathing Blood Moon corona (`~0.25 Hz` slow ominous pulse), drifting layered charcoal-crimson cloud wisps, subtle twinkling stars, and bats crossing the moon and sky.
   - Subtle ambient diagonal blood rain (about 42 streaks) with occasional delicate splash arcs on the header bottom border, plus **7 slow-growing threads of blood** hanging along the header/tabs seam.
2. **`blood-lang.org`-Inspired UI Elements (`OpenMono` active only in Blood Moon):**
   - **Header & Wordmark:** Subtle glowing crimson rim on the Drop Arrow logo; a subtle crimson heartbeat kick (`scale 1.04`) when downloads are actively transferring. No extra words.
   - **Gliding Tab Indicator (`bs-mark`):** The `All` / `Active` / `Completed` active tab underline (`3 px` `#DC1F3A` with a `1 px` `#F46876` top edge, and a stippled trail while it moves) smoothly **glides in X and morphs width** via spring physics when switching tabs! Tab counts render in `blood-lang.org`'s crisp `[N]` bracket aesthetic (active count tinted `#FF4258`).
   - **Stamped Crimson Highlight Chips (`bs-stamp-ink`):**
     - Active status labels (e.g. `Downloading`, `Finishing`, or `Total speed` badge) and primary highlights can render on **organic jagged-edge crimson ink stamps** (`#DC1F3A` polygon built from 8–10 subtly displaced vertices via `v.tri`, with `#0A0A0A` dark ink text on top!) — slamming in subtly when an item transitions to active/complete.
     - Active selected download row gets a crisp `2 px` `#DC1F3A` vertical left accent bar and subtle `#383A45` hairline border.
   - **Hatched Crimson Progress Bars (`ref-01`, `ref-05`, `ref-07`):**
     - Unfilled bar track: dark slate (`#17181C`) with **45° hatched stripes** in `#34363F`. A failed download keeps its bar in dark dried red, with a `×` at the place where it stopped.
     - Filled progress bar: vibrant `#DC1F3A` crimson with subtle diagonal sheen bands + a bright `#F46876` **wet leading tip** + a **4-point star flare** (`v.tri` diamond cross) pulsing at the live download frontier!
   - **Detail Panel Chunk Map & Speed Graph:**
     - Chunk map uses dark-slate hatched empty cells, `#DC1F3A` completed spans, `#F46876` active worker frontiers, and tiny 4-point star flares where live strands touch down onto the map!
     - The speed graph is a halftone: the dots under the curve get thinner toward the floor, and the curve is a wet `#F46876` line.
   - **Sharp Editorial Controls & Dialogs:**
     - The prompt window (a browser download or a link from outside) has the frame of Windows, the panel color to its edges, and the same crimson corner ticks.
     - Crisp `1 px` borders, `2 px` corners (`ref-04`, `ref-06`), crimson corner ticks on modal dialogs, and crimson play-triangle cues (`▸`) on interactive hints.
     - Switches (in both themes): a slim track of `40 × 18 pt` with a soft shade, and a wide knob of `24 × 16 pt` that fills the track up to its `1 px` edge.

### 3.4 Act IV: The Menacing "BLOOD MOON" Settings Menu

Once unlocked (`bloodmoon.unlocked == "on"`), a dedicated **menacing, bloody-scary section** permanently appears on the **Settings page** (`app/core/src/forms.blood`) — **regardless of whether the user is currently in Default Dark theme or Blood Moon theme!**

- **Never Shown Before Unlock:** Completely absent from Settings until the user discovers the 5-second logo hold ritual (keeping the Easter egg truly secret!).
- **Unmistakably Menacing Design (Even in Default Dark Mode — see `ref-07` inset!):**
  - **A tall slab (`300 pt`) beside the settings**, behind a cracked red line. In a window that is narrower than `1040 pt` or too low, the slab is at the end of the settings, below the crack.
  - **The slab:** cold stone (`#101013`) in both themes, a dark red hairline frame that beats slowly, and a cross on each corner as on a plate for a printer.
    - **Seepage along the top edge:** 10 hairline threads of blood that grow slowly, each with a bead at its end. Fine red roots grow up from the floor of the slab.
    - **A small halftone moon with a reticle.** It is pale grey while the storm sleeps, and the red shadow goes over it when the storm wakes.
    - **`FORBIDDEN`** in `#0A0A0A` ink on a torn `#DC1F3A` stamp, half on the moon, as on a photo in a file.
    - **Title:** **`Blood Moon`** in crisp bold `#F6E8EA` / `#FF4258`-accented text.
    - **Inviting Sinister Copy:**
      - When currently **OFF** (in Default Dark): *"The eclipse awaits your call. Turn on the Blood Moon theme and let the crimson storm descend?"*
      - When currently **ON** (in Blood Moon): *"The Blood Moon watches over every transfer. Keep the storm alive, or return to the quiet dark."*
    - **Controls Inside the Slab:**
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
   - **Limits:** a canvas takes 256 strokes and 128 triangles, and a frame takes 4096 boxes, 4096 triangles and 4096 strokes. Anything over that is dropped without an error. Hairlines and halftone rows are strokes in several canvases, solid bodies are `View.tri`, and flat parts are `View.paint_rect`. A test plays the whole storm at 820 × 480, 1920 × 1080 and 3840 × 2160 and counts what each frame needs.
   - **Dots:** a stroke needs `caps: ui.CAP_DASH`, or `ui` draws its dashes as a solid line. A dashed stroke of 1 pixel on the middle of a pixel row gives exact halftone dots.
   - **Non-blocking Overlays:** Use `ui.Style { overlay: true, blocks_input: false, clip_children: true }` for the rain/shatter/foreground-bat overlay so downloads, tabs, search, and dialogs remain 100% interactive even mid-storm!
   - **Zero-Allocation Hot Loop:** Pre-size fixed-capacity particle pools (`Vec` reused in place, never allocated per frame) in a pure deterministic `Eclipse` state struct (`app/core/src/eclipse.blood`), stepped with the real time since the last frame (never more than `100 ms`) using a fast deterministic PRNG (`xorshift64` / `splitmix64`) so every animation state is **100% unit-testable**!
3. **Zero-Idle Preservation & Accessibility (`app/core/src/desktop.blood`):**
   - The loop asks for a frame and does not wait **ONLY** when `!d.model.away && d.model.eclipse.needs_beat()`. `ui` ends each frame at the next refresh of the screen, so the theme is as fast as the screen (60, 144, 240 Hz). A timer of `16 ms` would beat against the screen.
   - When Blood Moon is **OFF** and the user is **not holding the logo**, `needs_beat()` is `false` (except when the user is viewing the Settings page with the unlocked dripping card!) → **0 extra frames, 0 extra idle CPU** on the default Downloads screen, preserving `v0.3.0`'s `0.3 Mcycles/s` idle benchmark!
   - When the window is **minimized** (`d.model.away == true`), there is no beat at all.
   - When **Reduced Motion** (`d.model.still == true`) is enabled in Windows:
     - Holding the logo for 5 s still unlocks & toggles Blood Moon cleanly with a smooth static charge ring and gentle crossfade (no violent screen shake, no lightning strobe, no torrential rain).
     - Blood Moon theme renders the static Blood Moon, static silhouetted bats, static crimson drips, hatched bars, and stamped chips with calm elegance (`needs_beat()` becomes `false` once settled!).
4. **Module Structure (`app/core/src/`):**
   - `app/core/src/eclipse.blood` — the state machine (`Idle`, `Holding`, `Transforming`, `Active`, `Banishing`), the particles, and `Palette`.
   - `app/core/src/moon.blood` — the height map of the moon, and its halftone picture for any size and turn.
   - `app/core/src/eclipse_draw.blood` — the sky, the moon with its reticle, bats, lightning, rain, the ritual on the logo and the wave of blood.
   - `app/core/src/moonlit.blood` — the parts of the window in the theme: tab marker, stamps, bars, stars, streams, and the slab in the settings.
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
blood lint --dead
blood test
blood build app --release
```

Plus visually verify the live Windows D3D12 desktop app (`app.exe`) in:
1. **Default Dark** (unchanged clean look, zero idle CPU regression, Settings card hidden before unlock),
2. **Hold Ritual & Blood Rain Transformation** (5 s hold buildup → dramatic logo dispersion → torrential blood rain + splashes → rising Blood Moon + flapping bats → living Blood Moon UI),
3. **Blood Moon Theme** (dark greyish-slate sky, Blood Moon + bats visible behind translucent chrome, hatched crimson progress bars, stamped badges, gliding tab bar, `blood-lang.org` `OpenMono` typography while Default Dark stays on `Inter`),
4. **Menacing Settings Card** (dripping bloody card visible and inviting in BOTH Default Dark and Blood Moon themes after unlock, toggles cleanly and persists across restart).

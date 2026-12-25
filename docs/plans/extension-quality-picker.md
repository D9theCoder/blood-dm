# Plan/Spec — Extension format picker: Video and Sound dropdowns

Status: v1 implemented; polish addendum implemented (section 10).
Branch: `ui-extension-quality-dropdowns` (off `blood-0.0.22`, commit `ab4b2b5`).
Date: 2026-12-25.

Supersedes `docs/plans/extension-quality-tabs.md` on branch `ui-extension-quality-tabs`
(commits `20862e6`, `7ad58b0`, `20ca746`). That branch is the old approach and stays as it is;
nothing from it is carried into this branch (no tabs, no `ipc.Quality.sound`, no
`film.Choice.silent`, no `s-…` rows, no silent-row loop).

## 1. Goal

Replace the flat quality list in the browser extension with a small picker that exposes every
format yt-dlp reports for a video page, as two native dropdowns plus one checkbox:

```
Video   [ 2160p60 · MP4 (AV1) · ~1.2 GB · video only        ▾ ]
Sound   [ WEBM · ~5 MB                                      ▾ ]
☑ Merge into one file
[ Download ]
```

- **Video** dropdown: `None` first, then every picture stream, best first.
- **Sound** dropdown: `None` first, then every sound stream, best first.
- **Merge into one file** checkbox, checked by default: join the chosen picture and the chosen
  sound into one file (needs ffmpeg). Unchecked: two files.
- When ffmpeg is missing: a short banner says so and offers the existing install action; the
  checkbox is unchecked and disabled; Download still works and produces two files.

Applies to every film the app answers from yt-dlp (YouTube and any other site), and to both
places the extension lists qualities:

- the toolbar **popup** (`extension/popup.js`, `extension/src/popup-view.js`, `extension/popup.css`);
- the in-page **overlay menu** under the floating button (`extension/src/overlay.js`).

## 2. Non-goals (v1)

- Per-video subtitle or language picking beyond the two dropdowns (subtitles stay as they are).
- The desktop Add dialog (`app/core/src/offer.blood`): it keeps its collapsed quality chips and
  its language list; the same dropdowns there are a later follow-up. Because `film.versions`
  stops collapsing (section 6.3), the dialog's own `qualities(videos)` and `languages(sounds)`
  dedupe by label must keep it showing one chip per resolution / language as today.
- Page files, download takeover, settings, extension palette/typography, app native UI.
- DRM, live streams, storyboards (`mhtml`) and unsupported protocols stay excluded as today.
- No new format metadata in labels beyond container, codec family (video only) and size.

## 3. What the app sends today (base branch)

For a YouTube film, `extract.look_up` runs `yt-dlp -J`; `extract/src/info.blood` keeps one
`media.Track` per usable yt-dlp format (video-only tracks get `audio_group = "sound"`, muxed
tracks an empty group, audio tracks `"sound"`). Then two collapses happen:

- `film.versions` (`film/src/choice.blood:157-198`) keeps one video per
  `(height, bandwidth, codecs)` and one sound per `(language, name)` — the best bitrate only.
- `film_answer` (`app/core/src/qualities.blood:49-81`) emits one `ipc.Quality` per label
  (`picture_label`, or `Audio` / `Audio, <Language>`), and skips picture rows that need joining
  when ffmpeg is missing.

Measured on `https://www.youtube.com/watch?v=LXb3EKWsInQ` (yt-dlp 2026.12.12, managed copy):
72 raw formats = 4 storyboards + 12 audio + 56 video; the 56 video formats are all distinct by
(height, fps, bitrate, codec, container) — 55 video-only and 1 muxed (format 18, 360p). The
current answer shows 13 collapsed rows. Formats `233`/`234` (audio-only HLS without codec or
bitrate fields) and the DRC pairs are the only near-duplicates.

## 4. Design

### 4.1 When the picker appears

The worker hands the popup and the overlay an answer that either has a `picker` object or not
(section 6.4). `picker` is present when the app sent at least one entry in `videos` or `sounds`.

- **`picker` present:** render the picker block (dropdowns, checkbox, banner, Download). The
  legacy flat `qualities` rows of the same answer are ignored.
- **No `picker`** (direct files, `.File` answers, page files, audio-only direct links, answers
  from an older app): render today's flat list and buttons byte-for-byte. Downloads there send
  only `format_id`, as today.

Everything around the picker stays: entry title/name, status/error line, `Choose folder in
blood-dm…`, `Open in blood-dm`, `Try again`, `Show N more videos`, foot.

### 4.2 The picker block

Markup, in order:

1. **Video field** (hidden when `videos` is empty): a `<label>` with the text `Video` and a
   native `<select>` (`aria-label="Video"`), options: `None` (value `""`) first, then one
   `<option>` per video format (value = its format id, text = the label from 4.4).
2. **Sound field** (hidden when `sounds` is empty): a `<label>` with the text `Sound` and a
   native `<select>` (`aria-label="Sound"`), options: `None` (value `""`) first, then one
   `<option>` per sound format.
3. **Merge checkbox** (hidden unless the conditions below hold):
   `<label><input type="checkbox"> Merge into one file</label>`.
4. **ffmpeg banner** (only when ffmpeg is missing, see 4.6): a short `<p>` plus the existing
   install action button.
5. **Download button** (`Download`): sends the pick; shows `Downloading…` then `Started` on
   success, errors in the status line, and allows a retry after an error (same `once` behaviour
   as today's rows). With both dropdowns on `None` it is disabled (`aria-disabled="true"`).

Native `<select>` and `<input type="checkbox">` on purpose: keyboard, screen readers, Escape and
the OS dropdown work without custom code. No new motion.

### 4.3 Initial state (every open, no memory across opens)

- Video: first format selected when `videos` is non-empty; `None` only when the user picks it.
- Sound: first format selected when `sounds` is non-empty, unless the initially selected video
  is muxed (`sound: true`): then Sound is disabled and shows `Included in video` (4.5).
- Checkbox: shown checked when it applies (4.5) and `canMerge` is true; unchecked and disabled
  when it applies and `canMerge` is false; hidden otherwise.
- Download: enabled (at least one of the two has a format selected).

The app sorts both lists best first, so "first" is the best picture and the best sound
(section 6.2): the default is best video + best sound + merge on — one click still downloads the
best quality, as today.

### 4.4 Option labels

Built in the worker (`extension/src/qualities.js` + helpers in `words.js`) from the structured
format, so both surfaces show identical text. Parts that are unknown are dropped with their
separator (` · `).

**Video:** `{picture} · {container} ({codec}) · {~size} · {tag}`

- `picture`: `{height}p`, plus the rounded frame rate when `frame_rate >= 45` (`2160p60`,
  `1080p`); `Video` when `height` is 0.
- `container`: `ext` upper-cased (`MP4`, `WEBM`); `codec`: family of the first codec token —
  `avc*` → `H.264`, `hvc*`/`hev*`/`dvh*`/`dva*` → `HEVC`, `vp9*`/`vp09*` → `VP9`, `vp8*` → `VP8`,
  `av01*` → `AV1`, `mp4v*` → `MPEG-4`; unknown → omitted. With both: `MP4 (AV1)`; with only one:
  `MP4` or `AV1`.
- `~size`: `~{sizeWords(size_bytes)}` when `size_bytes > 0`. Picture only — no sound added.
- `tag`: `video only` when `sound` is false, `with sound` when true — shown only when the Sound
  dropdown has options ("where it matters"). No Sound dropdown → no tag.

Examples: `2160p60 · MP4 (AV1) · ~1.2 GB · video only`,
`360p · MP4 (H.264) · ~15 MB · with sound`, `720p · WEBM (VP9) · ~48 MB · video only`.

**Sound:** `{Language} · {container} · {~size}`

- `Language`: the plain language name the app sends (`English`); shown only when the picker's
  sounds carry at least two distinct non-empty language names. Single-language pages omit it.
- `container`: `ext` upper-cased (`M4A`, `WEBM`); no codec in the label.
- `~size`: as above.

Examples: `M4A · ~5 MB`, `English · M4A · ~5 MB`, `German · WEBM · ~6 MB`.

The container is the stream's own container from yt-dlp. The finished file's container can still
be chosen by the app when it remuxes or joins (existing behaviour).

### 4.5 States and behaviour

| Situation | Video select | Sound select | Checkbox | Download |
|---|---|---|---|---|
| both lists present, video-only selected, sound selected | enabled | enabled | shown, checked (enabled if `canMerge`) | enabled, one file (merge) or two (no merge) |
| video-only selected, Sound = `None` | enabled | enabled (`None`) | hidden | enabled, video-only file |
| muxed video selected (`sound: true`) | enabled | **disabled**, shows `Included in video`; the last real sound choice is remembered | hidden | enabled, one file with its sound inside |
| Video = `None`, sound selected | enabled (`None`) | enabled | hidden | enabled, sound-only file |
| both `None` | enabled | enabled | hidden | **disabled** |
| only videos exist | enabled | hidden | hidden | enabled |
| only sounds exist | hidden | enabled | hidden | enabled |

- **Video change:** muxed → disable Sound and show `Included in video`, hide the checkbox;
  video-only → re-enable Sound with its remembered choice, recompute the checkbox; `None` →
  re-enable Sound if sounds exist, hide the checkbox.
- **Sound change:** to `None` → hide the checkbox; to a real sound → show it when the selected
  video is video-only.
- **Checkbox:** the user's check is kept while the menu stays open; when it is shown again after
  being hidden it comes back checked (if `canMerge`). With `canMerge` false it is never checked
  and cannot be changed.
- **What Download sends:** `video` = selected video format id or `""`; `sound` = selected sound
  format id, or `""` when `None` or when Sound shows `Included in video`; `merge` = true only when
  the checkbox is visible and checked. A pick with `video: ""` and `sound: ""` is never sent
  (button disabled). After `Started` the picker stays as it is (same as today's rows).
- **App rule for bad input:** a muxed video with a `sound_id` ignores the sound (section 6.3).

### 4.6 ffmpeg missing

`ipc.Probe.can_merge` is false when the app has no ffmpeg. The picker shows the banner when
`canMerge` is false **and** the picker has at least one video-only format and at least one sound
format (otherwise merging is not on offer and the banner would be noise):

- Text: `ffmpeg is not installed. Video and sound download as two files.`
- Action: `Install ffmpeg in blood-dm` — the existing install action (`actions.choose(entry)` in
  the popup, `overlay-choose` in the overlay), which opens the app's Add dialog where ffmpeg can
  be installed. No new install flow.
- Both dropdowns stay fully populated with all formats; the checkbox is unchecked and disabled
  whenever it would otherwise show; Download works and sends `merge: false`.
- A muxed video or a single stream needs no ffmpeg: the banner is still shown for the picker (it
  describes what the picker can do), and Download works as usual.
- In picker mode the legacy `Install ffmpeg for more qualities` line is not shown (the banner
  replaces it). `needs_tool` from the app may still be `"ffmpeg"` for older extensions
  (section 6.2); the picker ignores it.

If ffmpeg disappears between picking and finishing a merge, the job fails with the existing
message (`ffmpeg.exe is needed to join picture and sound and was not found`); downloaded parts
are checkpointed, so a retry after installing ffmpeg reuses them. The two-file path does not need
ffmpeg at all.

### 4.7 Surfaces

- **Popup** (`popup-view.js` `listedRow`): the picker block replaces the flat `.qualities`
  contents inside the same `li.row.listed`, above `Choose folder…` / `Install …` / `Try again`.
  The entry name and reason line stay. `popup.js` passes the pick object through:
  `download: (entry, pick) => about(entry, { type: "download", ...pick })` (legacy rows pass
  `{ format }`, picker rows pass `{ video, sound, merge }`).
- **Overlay** (`overlay.js` `Pill.#show`): `.title`, then the picker block (or the legacy rows),
  then files, status, actions, other videos, foot — current order preserved around it. The
  picker is plain DOM inside the existing closed shadow root and uses the same message types
  (`overlay-download` with `{ url, video, sound, merge }` or `{ url, format }`).
  Re-measure `MENU.height` (used only for the up/down heuristic) against the picker's typical
  height; `MENU.most` stays 420. Keep `MENU.width` 256 unless the fit check below shows clipping.
- **Fit check:** static render (popup 360 px, overlay 256 px) at the fallback font. The closed
  selects should show resolution, container (codec) and the `video only` / `with sound` tag
  without clipping in the popup; in the overlay the selected text may ellipsize at worst, and
  the opened list shows the full text. If the overlay clips the tag, widen `MENU.width` (e.g. to
  280) or tighten separators — do not drop information from the labels.

## 5. Data contract

All new fields have defaults, so old payloads decode and old clients ignore them.

### 5.1 `ipc.Format` and `ipc.Probe` (`ipc/src/ipc.blood`)

New struct:

```blood
/// One picture or sound stream that the browser offers as a choice.
@derive(Eq, Show, std.Json)
pub struct Format {
    /// What a Handoff sends back for this stream.
    pub id: str
    /// 0 for sound, or when nobody knows it.
    pub height: u32
    /// 0 when nobody knows it.
    pub frame_rate: f64
    /// The container from yt-dlp: mp4, webm, m4a, … Empty when unknown.
    pub ext: str
    /// Codec names as yt-dlp writes them; the picture codec first when both are in the stream.
    pub codecs: str
    /// Mostly a guess.
    pub size_bytes: Option<u64>
    /// A picture whose sound is inside the same stream.
    pub sound: bool
    /// Sound only: the plain language name ("English"), empty when unknown.
    pub language: str
    /// Bits per second; 0 when unknown. Added by the polish (section 10), defaults to 0.
    pub bandwidth: u64 = 0
}
```

`ipc.Probe` gains:

```blood
    /// Every picture stream, best first. Empty for a page without one.
    pub videos: Vec<Format> = []
    /// Every sound stream, best first.
    pub sounds: Vec<Format> = []
    /// Whether the app can join picture and sound (ffmpeg is there). Always sent by a new app.
    pub can_merge: bool = true
```

`ipc.Quality` and `Probe.qualities` stay as they are: they are the legacy collapsed list for
older extensions and for non-film answers.

### 5.2 `ipc.Handoff` and the wire (`ipc/src/ipc.blood`, `ipc/src/gate.blood`)

`Handoff` gains:

```blood
    /// New picker: the picture stream. Empty: none.
    pub video_id: str = ""
    /// New picker: the sound stream. Empty: none.
    pub sound_id: str = ""
    /// New picker: picture and sound into one file. false: two files.
    pub merge: bool = true
```

`WireHandoff` gets the same three fields with the same defaults; `gate_handoff` checks
`video_id.len() <= GATE_MAX_NAME` and `sound_id.len() <= GATE_MAX_NAME` (like `format_id`) and
copies them. Old bodies without them decode to `""`, `""`, `true`. `format_id` still wins when
non-empty (old extension).

### 5.3 App behaviour

**`extract` (`extract/src/info.blood`, `media/src/model.blood`):**
- `media.Track` gains `pub ext: str = ""`; `ext_format` sets it from yt-dlp's `ext` (cut to
  `EXT_MAX_TEXT`, lower-cased). HLS/DASH parsers leave it empty.
- Nothing else changes in extraction: one track per usable yt-dlp format already exists.

**`film.versions` (`film/src/choice.blood`):**
- `Version` gains `pub ext: str = ""` (from the track) and `pub has_sound: bool = false`
  (`!joins` and the codecs contain an audio token — a token whose lower-cased form does not
  start with `avc`, `hvc`, `hev`, `dvh`, `dva`, `vp0`, `vp8`, `vp9`, `av01`, `mp4v`).
- **Video:** keep every track; collapse only exact duplicates on
  `(height, frame_rate, bandwidth, codecs, ext)` (keep the later one in yt-dlp order). Sort by
  height desc, then bandwidth desc (stable), best first.
- **Sound:** keep every track (every bitrate, codec and container); collapse only exact
  duplicates on `(language, name, bandwidth, codecs, ext)` (keep the later one). Sort by
  `is_default` first, then bandwidth desc, then language, name, ext, codecs — best first.
- The old filter (skip audio tracks with an empty group when the film has a picture) and the
  `is_default` marking stay.
- `Version` size stays `size_guess(m, t)`.

**`film.Choice` (`film/src/choice.blood`):**
- New field `pub merge: bool = true` — picture and sound go into one file.
- `find_tracks`: the automatic "best sound when no audio is chosen" safety net runs only when
  `c.merge` is true (and the picture expects a separate sound group). Explicit `c.audio` picks
  are always honored. Persisted plans without `merge` decode to true (old behaviour); a plan
  with `merge: false` and a video pick gets the picture track only; an audio-only pick with
  `merge: false` gets the sound track only.

**`film_answer` (`app/core/src/qualities.blood`):**
- Builds `Probe.videos` from `videos` (every `Version`) and `Probe.sounds` from `sounds` (every
  `Version`): `id = format_name("v"/"a", v)`, `size_bytes = v.size` (picture only),
  `sound = v.has_sound`, `language` = plain name for sound (`language_text(language)` when the
  language tag is non-empty, else the track's trimmed `name`, else `""`), `frame_rate`,
  `height`, `ext`, `codecs`.
- `can_merge = tools.ffmpeg` on every final answer of `probe_answer` (film, file, page, needs
  tool, refused, failed). The transient `working` answer keeps the default true.
- Legacy `Probe.qualities` is computed exactly as before so an old extension sees the same
  answer: videos collapsed by `picture_label` (first of the sorted list per label, skipped with
  `needs_tool = "ffmpeg"` when `v.joins` and no ffmpeg, size plus the best sound's size when
  joined), sounds collapsed to the best bitrate per `(language, name)` and labelled with the
  existing `languages()` helper (`Audio`, `Audio, <Language>`), ids `$i`.
- `needs_tool = "ffmpeg"` is still set when ffmpeg is missing and at least one video joins
  (keeps old extensions on their current path). Status/empty rules unchanged: a film with no
  video and no sound is the existing "There is no video on this page." error.

**`quality_addition` (`app/core/src/qualities.blood`):**
- Returns `Vec<queue.Addition>` (0 = refused, 1 = one download, 2 = the two-file pick).
- **Legacy branch** (`format` non-empty): exactly today's behaviour — `v-…` → video pick (auto
  sound via `merge: true`), `a-…` → audio pick, `file` for `.File`; unknown → empty.
- **New pick** (`format` empty, `video_id` and/or `sound_id` non-empty): find the picks by
  `format_name` in `videos` / `sounds`; a non-empty id that matches nothing → empty (refused;
  the extension's `gone` retry handles it). Then:
  - muxed video (`!joins`): one addition, `Choice { video, audio: [], merge: false }`; a given
    sound is ignored.
  - video-only + sound + `merge: true`: one addition,
    `Choice { video, audio: [sound], merge: true }` (joined by ffmpeg).
  - video-only + sound + `merge: false`: **two additions** — video
    `Choice { video, audio: [], merge: false }` named `<base>.video`, and sound
    `Choice { video: None, audio: [sound], merge: false }` named `<base>.audio`. Neither needs
    ffmpeg; each is an ordinary single-track film job, so the finished files are
    `<base>.video.<ext>` and `<base>.audio.<ext>` (`mp4`/`webm`…, `m4a`/`webm`…).
  - video only (`sound_id` empty): one addition, `Choice { video, audio: [], merge: false }`
    named as today (no auto sound).
  - sound only (`video_id` empty): one addition, `Choice { video: None, audio: [sound], merge: false }`
    named as today.
  - `<base>` is the name the single-file rule would use (`what.name` when the link is the
    offer's own URL and has a name, else the offer's `name`); when that is empty the two files
    fall back to the existing automatic naming.
- URL, headers, `page_url` and the own-name rule are as today for each produced addition.
- `worker.blood` `grant`: `Wish.Add` carries `{ what, format, video, sound, merge }`; with any
  pick present it calls `quality_addition`, adds each addition with `add_placed`, and returns
  `.Done { id: first }` (empty → `.Refused`). No pick → today's plain add path.
- `listener.blood` passes `h.format_id`, `h.video_id`, `h.sound_id`, `h.merge` into `Wish.Add`.
- Unchanged: desktop Add-dialog choices (`offer.qualities`, `languages`, `film_of`),
  `lacks_ffmpeg`, `Probe.kind`, `status`, `error`.

### 5.4 Extension answer (`extension/src/qualities.js`)

`read()` keeps `qualities` (legacy flat rows via `shown()`) and adds:

```js
picker: {
  videos: [{ id, label, sound }],   // label from 4.4, tag included when sounds exist
  sounds: [{ id, label }],          // label from 4.4, language included when >1 language name
  canMerge: can_merge !== false,    // missing (old app) → true
} | null
```

- `picker` is null unless `videos` or `sounds` is a non-empty array. Old app answers (no
  `videos`/`sounds`) → null → today's flat list. New app answers for `.File`/pages have empty
  lists → null → today's flat list. Direct-file shortcuts in `requests.js` are untouched.
- `can_merge` missing → `canMerge: true` (old app: merge is offered; if the download then
  cannot join, the app answers with the existing "ffmpeg is needed to join picture and sound"
  error).
- `entry.isGood` counts picker options (`videos.length + sounds.length`) as well as legacy
  qualities, and still requires no `needsTool`: with ffmpeg missing the app sends
  `needs_tool: "ffmpeg"`, so the answer is cached for the short time only and installing ffmpeg
  shows up on the next open.
- `requests.js`:
  - `answer()` reads `video`, `sound`, `merge` next to `format` and passes the pick to
    `#download`.
  - Validation: `format`, `video`, `sound` are strings of at most `LONGEST_FORMAT` characters
    (absent/empty = none); `merge` counts only as `=== true`.
  - A pick exists when `format`, `video` or `sound` is a valid non-empty string. No pick: a
    `page` entry opens the page in the app, anything else is the plain add, as today.
  - Sending: legacy pick → `{ ...video, format_id: format, start_now: true, show_dialog: false }`
    (unchanged). New pick → `{ ...video, video_id, sound_id, merge, start_now: true,
    show_dialog: false }` and no `format_id`.
  - The `gone` retry (re-probe with `again: true`, resend once, drop the cache on a second
    failure) works for both shapes.
  - `overlay-download` / `download` messages carry the pick fields; `popup.js` spreads the pick
    object into the message.

## 6. Edge cases and decisions

1. **Defaults** — best video + best sound preselected, merge checked: one click downloads the
   best joined file as today. No memory across opens.
2. **Both `None`** — Download disabled.
3. **Muxed video** — Sound disabled showing `Included in video`; no checkbox; one file.
4. **Two-file pick** — two queue items `Name.video.ext` and `Name.audio.ext`, each its own job
   (chosen over one job that writes two files).
5. **Only one kind exists** — hide the other dropdown; no checkbox; no tag on video labels.
6. **ffmpeg missing** — banner + install action; checkbox disabled/unchecked; both dropdowns
   complete; Download makes two files; no ffmpeg needed for a single stream or a muxed video.
7. **ffmpeg removed after picking a merge** — the job fails with the existing ffmpeg message;
   parts are checkpointed and a retry after installing reuses them.
8. **Multi-language audio** — every sound format of every language is listed; labels carry the
   language name when there is more than one.
9. **Sites with only muxed formats** — Video dropdown only; no Sound, no checkbox.
10. **Audio-only pages (e.g. SoundCloud)** — Sound dropdown only; no Video, no checkbox.
11. **Old extension + new app** — the legacy `qualities` list and `needs_tool` are byte-for-byte
    today's; old extensions ignore the new fields and send `format_id`, which the new app still
    resolves (including the ffmpeg skip and the install line when ffmpeg is missing).
12. **New extension + old app** — answers have no `videos`/`sounds` → flat list as today;
    downloads send only `format_id`.
13. **Mixed sources / several entries in the popup** — each listed row owns its own picker and
    state.
14. **Overlay keyboard** — native Tab/arrows/Space inside the picker; Escape closes the menu as
    today and returns focus to the pill.
15. **Labels show the stream's own container/codec** from yt-dlp; the finished file's container
    is the app's choice when it remuxes or joins (unchanged).

## 7. Implementation plan

Branch `ui-extension-quality-dropdowns` off `blood-0.0.22`; `tools/env.ps1` and
`tools/setup-curl.ps1` stay local-only and uncommitted. Spec committed first; code in following
commits. No push, no PR until agreed.

### Part A — Blood app

1. `media/src/model.blood`: `Track.ext`; `extract/src/info.blood`: set it; `extract` tests.
2. `film/src/choice.blood`: `Version.ext`, `Version.has_sound`, `Choice.merge`; `versions` no
   longer collapses (exact duplicates only), new sound order, audio-token helper; `find_tracks`
   gates the auto sound on `merge`; `film/src/film_tests.blood` cases (all formats kept, order,
   exact-duplicate collapse, `has_sound`, merge false paths, plan JSON without `merge`).
3. `ipc/src/ipc.blood`: `Format`, `Probe.videos/sounds/can_merge`, `Handoff.video_id/sound_id/merge`;
   `ipc/src/gate.blood`: wire fields + validation; update `ipc/src/server_tests.blood` and gate
   tests.
4. `app/core/src/qualities.blood`: `film_answer` new lists + `can_merge` + legacy list kept;
   `quality_addition` new pick → 0/1/2 additions and naming; `app/core/src/qualities_tests.blood`
   updates and new cases (lists, sizes, sound flag, language, can_merge, legacy list unchanged,
   merged pick, two-file pick with names, video-only, audio-only, muxed, unknown ids, legacy ids).
5. `app/core/src/mailbox.blood`, `listener.blood`, `worker.blood`: `Wish.Add` fields, grant adds
   one or two items; update `mailbox_tests.blood`, `worker_tests.blood`, any `Wish.Add` literals
   in other tests.
6. Gate: `blood check film ipc app/core extract media`, `blood lint` (0 findings), full
   `blood test` (with `. .\tools\env.ps1`).

### Part B — Extension

7. `extension/src/words.js`: codec family, video/sound label builders, `pickerOf` (or in
   `qualities.js`); `extension/src/qualities.js`: `read()` builds `picker`, `isGood` counts it.
8. `extension/src/requests.js` + `popup.js`: pick fields in `answer`/`#download`, validation,
   send shape, `gone` retry; `popup-view.js`: picker block in `listedRow.show` (selects, checkbox,
   banner, Download, state logic from 4.3–4.6), legacy path unchanged.
9. `extension/src/overlay.js`: picker block in `Pill.#show` + mirrored helpers, styles in
   `STYLE`, re-measured `MENU.height`; legacy path unchanged.
10. `extension/popup.css`: picker, select, checkbox, notice, install styles.
11. Extension tests: extend DOM fakes for `select`/`option`/`input`; update `qualities.test.mjs`,
    `popup.test.mjs`, `overlay.test.mjs`, `menu.test.mjs` where answer shapes/expectations
    change; add cases listed in section 8. Gate: `node --test "test/*.test.mjs"` from
    `extension/` (all green).

### Part C — Build + manual verification

12. `pwsh -File tools\install.ps1 -Build` (app + native host + extension), reload the extension,
    run the real probe and the matrix in section 8.
13. Commit on `ui-extension-quality-dropdowns`; leave PR creation for later.

## 8. Test plan

Automated:

- `blood check`, `blood lint`, `blood test` — full workspace (existing + new cases above).
- `node --test "test/*.test.mjs"` — extension suites. New/updated cases:
  - `qualities.test.mjs`: new answer → `picker` with labels, `sound`, language, `canMerge`;
    `can_merge` missing → true; `can_merge: false` → false; old answer (no lists) → `picker:
    null`, flat qualities unchanged; download with `{ video, sound, merge }` sends `video_id`,
    `sound_id`, `merge`, no `format_id`, and retries after `gone`; legacy `format_id` download
    unchanged; empty pick on a page opens the page; `needs_tool: "ffmpeg"` with a picker stays a
    picker and is not cached long.
  - `popup.test.mjs` / `overlay.test.mjs`: two selects with `None` first and best preselected;
    Download disabled on `None`/`None`; muxed video disables Sound with `Included in video` and
    hides the checkbox, switching back restores the sound choice; unchecking merge sends
    `merge: false`; `merge: true` when checked; video-only + Sound `None` → no checkbox, no
    sound id; audio-only → Sound only; only videos → Video only, no tags; ffmpeg missing →
    banner text + install button (sends choose) + checkbox disabled/unchecked + `merge: false`
    on Download; ffmpeg missing without video-only formats → no banner; legacy answer renders
    the old rows and sends `format_id`; labels: `2160p60 · MP4 (AV1) · ~1.2 GB · video only`,
    `360p · MP4 (H.264) · ~15 MB · with sound`, `M4A · ~5 MB`, multi-language
    `English · M4A · ~5 MB`.
  - `menu.test.mjs`: cached picker answer served without a new question.

Manual matrix (popup and overlay; real app with yt-dlp 2026.12.12):

| Page / state | Expect |
|---|---|
| 4K YouTube video (`LXb3EKWsInQ`), ffmpeg + yt-dlp installed | Video lists all 56 formats (55 `video only` + 360p `with sound`), Sound lists all 10 audio formats; best video + best sound preselected, merge checked; Download → one file; unchecking → two queue items `Title.video.<ext>` and `Title.audio.<ext>` |
| same, ffmpeg removed/renamed | banner + `Install ffmpeg in blood-dm`; checkbox unchecked/disabled; dropdowns complete; Download → two files; install action opens the app dialog; re-probe after installing shows the checkbox enabled |
| 360p video with only muxed formats | Video dropdown only; no Sound, no checkbox; Download → one file |
| audio-only page (e.g. SoundCloud track) | Sound dropdown only; no Video, no checkbox |
| multi-language audio video | Sound labels start with `English`, `German`, … |
| `None` in both dropdowns | Download disabled |
| muxed video selected on a mixed page | Sound disabled showing `Included in video`; checkbox hidden; switching to a video-only format restores Sound and the checkbox |
| old extension build + new app | flat list as before; 1080p row joins picture + sound; with ffmpeg missing the old skip + install line still appear |
| new extension + old app (previous app build) | flat list as today; a click downloads the picked legacy row |
| yt-dlp missing / error page (live stream, refused) | unchanged states and actions |
| keyboard only | Tab through Video, Sound, merge switch, Download; arrows/Home/End/Enter/Space in an open dropdown; Escape closes an open dropdown first, then the overlay menu; choosing the current option again changes nothing |

## 9. Decisions already settled

- Two dropdowns with `None` first + `Merge into one file` checked by default; every yt-dlp format
  reachable (no collapsing by codec/container/bitrate).
- Merge off → two queue items `Name.video.ext` and `Name.audio.ext` (flagged earlier as the one
  open decision; no objection).
- ffmpeg missing → banner with the existing install action, checkbox disabled/unchecked, two
  files, dropdowns stay complete.
- Old `format_id`s keep working; new extension falls back to the flat list on an old app.
- Desktop Add dialog keeps its current chips in v1.

## 10. Addendum — polish (implemented)

Follow-up after trying v1 in the browser. It supersedes the native `<select>` pieces of Part B.

- **Custom dropdowns** replace both native `<select>` elements in the popup and overlay. Each field
  is a button (`role="combobox"`, `aria-haspopup="listbox"`, `aria-expanded`, `aria-controls`,
  `aria-activedescendant`) plus a `role="listbox"` list of `role="option"` rows in `role="group"`
  blocks. `None` is the first row; every group after it starts with a divider, and a divider runs
  between groups only (never between rows of one group). The popup widget lives in
  `extension/src/pick.js`; the overlay carries the same widget inline in `src/overlay.js` because
  content scripts are classic scripts and cannot import modules.
- **Groups:** Video by resolution tier (`height`, e.g. `2160p`, `1440p`, `1080p`; unknown height
  is its own group); Sound by trimmed language (empty language is one group). Items of one group
  stay together; groups follow the order in which they first appear and the items inside each
  group keep their original order, so the app's best format stays first.
- **Keyboard and focus:** ArrowUp/ArrowDown open and move with wrap, Home/End jump, Enter/Space
  open or pick, Escape closes only the dropdown (the overlay menu stays open), Tab closes and
  moves on. Only one dropdown is open at a time; clicking outside closes it, and a re-render
  closes an open dropdown. Rows use `aria-activedescendant` with focus kept on the trigger.
  Choosing the option that is already picked closes the list without counting as a change (so
  "Started" stays). A blocked Sound field keeps `aria-disabled="true"` only, not the native
  `disabled` attribute, so it stays focusable and "Included in video" can be heard.
- **Muted tag:** `video only` / `with sound` is a separate `.pick-tag` span (with the dot drawn by
  CSS) in both the closed field and the list, so it is lighter than the main label. Sound labels
  gain the stream bitrate from `ipc.Format.bandwidth` (bits per second): whole kbps for normal
  values (rounded; e.g. `129 kbps`), one decimal under 10 kbps, Mbps at 999.5 kbps and above,
  omitted when unknown. Example: `English · M4A · 129 kbps · ~5 MB`.
- **App data:** `ipc.Format.bandwidth: u64 = 0` (bits per second), filled from
  `film.Version.pick.bandwidth` for pictures and sounds. Old apps leave it 0 and the extension
  simply omits the bitrate.
- **Colours:** popup tokens `--pick-item` (dropdown option and trigger text; defaults to
  `--text`), `--tag` (muted tag), `--pick-hover`, `--pick-edge`, `--pick-list`, `--pick-active`,
  `--pick-selected`, `--pick-selected-active`. The overlay carries the same colours inline in
  `STYLE`.
- **Merge control:** `Merge into one file` is an `input[type="checkbox"][role="switch"]` drawn as
  the same pill switch as the popup footer options (popup CSS and overlay inline `STYLE`), so it
  matches the other switches and stays keyboard/Space operable. Switches are `40 × 24` with a
  `16`-unit knob so the pointer target clears the 24 px web floor. The disabled state dims it when
  ffmpeg is missing.
- **Popup layout (unslop-anything pass):** the picker list (`.qualities.picker`) spaces fields,
  merge switch, actions and the quiet folder choice 10 px apart while a label sits 4 px from its
  trigger; labels and "Found N files" are quiet 12 px semibold so the film name and controls lead.
  `Download` fills the popup width as the single primary action; the picker's `Install ffmpeg in
  blood-dm` is a full-width outlined secondary button (`.install.picker-install`), not a second
  red primary. Dropdown triggers and options are 14 px (tags 13 px). The popup dropdown list floats
  under its trigger (absolute, with shadow and dark thin scrollbar) instead of pushing the layout,
  and the file list no longer has its own scroll area, so an open dropdown adds only its own
  scrollbar when it has more options than fit; the page scrolls only if the popup itself grows past
  the browser limit.

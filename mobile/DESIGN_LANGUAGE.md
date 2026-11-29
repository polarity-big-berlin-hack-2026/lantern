# Lantern — Mobile Design Language & UI Agent Specification

> **Audience:** Frontend developers and AI coding/design agents extending `mobile/` (React Native / Expo Android & iOS app).
> **Goal:** Preserve a unified, calm, Apple-inspired emergency interface across every new screen, modal, and component.

---

## 1. Design Philosophy

Lantern is opened by someone in a high-stress emergency — often in a dark room, outdoors in bright daylight, with shaky hands, low phone battery, and zero cell or internet connectivity.

Every layout and visual decision follows five strict principles:

1. **Calm Precision Over Alarm Chaos:** Inspired by Apple Health & iOS System UI. Clean typography, generous breathing room (`20px` horizontal margins, `14–22px` vertical rhythm), and hairline borders reduce cognitive load instead of flashing sirens or stacking giant red banners.
2. **True OLED Black Default + Daylight Light Mode:** Dark mode (`#000000` background) conserves OLED battery during power outages and avoids blinding users at night. Light mode (`#F2F2F7` background, `#FFFFFF` cards) maintains outdoor legibility in direct sunlight. Both modes are first-class and switchable from the persistent header pill.
3. **Strict Semantic Color Discipline:** Monochrome neutral surfaces carry 90% of the interface. Saturated color is reserved strictly for meaning:
   - **Red** = Emergency calling (`112 / 911 / 999` Header pill, per-step inline `Call 112` chip when `node.call_emergency_prompt === true`, quiet Browse footer call pill, modal Dial CTA), calm tinted `redSoft` destructive decision options (`opt.style === "danger"`), and `Do Not` warning icons. **Never** spam full-width solid-red alert bars across cards or browse views.
   - **Blue** = Primary interactive action (voice hero, send CTA, primary next step, active category filter/tab, back navigation).
   - **Amber** = Lantern brand mark and slim left-accent non-fatal caution callouts (`node.warning`).
   - **Green** = Completed steps indicator and terminal completion badge (`Final Step`).
4. **One Question / One Action at a Time:** During an active emergency (`DecisionTreeScreen`), pin top navigation above the scroll view, keep completed steps collapsed into a single expandable summary row by default, and show **one focused hairline-bordered step card** with large stacked thumb buttons (`minHeight: 52–54`). Never dump multi-paragraph medical walls of text or noisy repeated chrome on the user.
5. **Zero Technical Friction:** No loading spinners blocking 112, no raw model JSON, no "LLM error" dialogs. Unknown or invalid routing silently transitions into `BrowseFallbackScreen` ("Pick what you need" Apple inset-grouped list with a quiet footer `Call 112` pill, while the persistent Header `112` pill stays 1 tap away).

---

## 2. Color Token System (`mobile/src/ui/theme.ts`)

Always consume colors from `LanternTheme` via `getTheme(profile.theme)`. **Never hardcode hex values in screen or component styles** (exception: pure white `#FFFFFF` foreground text on solid `theme.blue` / `theme.red` buttons).

| Token | `DARK_THEME` (OLED Default) | `LIGHT_THEME` (Daylight) | Semantic Role |
|---|---|---|---|
| `bg` | `#000000` | `#F2F2F7` | Screen canvas (true OLED black / iOS grouped background) |
| `surface` | `#1C1C1E` | `#FFFFFF` | Primary elevated card, step card, input pill, bottom sheet, inset-grouped list container |
| `surface2` | `#2C2C2E` | `#E5E5EA` | Secondary inset surface (secondary option buttons, pressed list rows, timer box, disabled send button, cancel CTA, active light segment) |
| `surface3` | `#3A3A3C` | `#D1D1D6` | Tertiary control fill (timer reset button, understated active dark pills/segments) |
| `border` | `rgba(255, 255, 255, 0.09)` | `rgba(0, 0, 0, 0.07)` | `1px` hairline borders (step cards, map preview card, inset-grouped containers) and `StyleSheet.hairlineWidth` inset list dividers |
| `text` | `#F5F5F7` | `#1C1C1E` | Primary headlines, titles, input text |
| `text2` | `#98989F` | `#6E6E73` | Body instructions, subtitles, radio roles, secondary metadata |
| `text3` | `#636366` | `#8E8E93` | Section headers (`UPPERCASE`), step eyebrow, DAB+ channels, placeholders, chevrons, inactive tab icons, source footer |
| `blue` | `#0A84FF` | `#007AFF` | Primary action fill, active tab, back chevron/text, active category filter pill, map preview `Open` CTA, dial pills |
| `red` | `#FF453A` | `#FF3B30` | Header `112` pill & inline `Call 112` chip text/icon, `112` row pill in `InfoScreen`, tinted `danger` option text, `Do Not` icon, modal Dial CTA |
| `redSoft` | `rgba(255, 69, 58, 0.16)` | `rgba(255, 59, 48, 0.11)` | Tinted Header `112` pill, per-step inline `Call 112` chip, `112` dial pill, calm `danger` option surface, quiet Browse footer call pill, call-modal icon halo |
| `amber` | `#FF9F0A` | `#FF9500` | Lantern flame brand icon, emergency radio FM frequency emphasis, & warning callout accent bar/icon |
| `amberSoft` | `rgba(255, 159, 10, 0.16)` | `rgba(255, 149, 0, 0.14)` | Caution callout (`node.warning`) left-accent surface fill & optional radio frequency pill |
| `green` | `#30D158` | `#34C759` | Offline map status dot, completed steps check icon & terminal completion badge text/icon |
| `greenSoft` | `rgba(48, 209, 88, 0.15)` | `rgba(52, 199, 89, 0.14)` | Terminal completion badge pill background |
| `tabBg` | `rgba(22, 22, 24, 0.94)` | `rgba(255, 255, 255, 0.95)` | Bottom 3-tab navigation bar surface (`Help | Guides | Info`) |
| `overlay` | `rgba(0, 0, 0, 0.65)` | `rgba(0, 0, 0, 0.45)` | Modal backdrop behind `EmergencyCallModal` |

---

## 3. Typography Scale

Uses native platform system fonts (Roboto on Android, SF Pro on iOS).

| Role | Size | Weight | Letter Spacing | Line Height | Usage |
|---|---|---|---|---|---|
| Hero Heading | `30px` (`28px` compact) | `700` | `-0.6` | `36px` (`34px`) | `HelpHomeScreen` ("How can I help?") |
| Screen Title | `28px` / `25px` | `700` | `-0.5` | `30px` | `InfoScreen` (`28`), `BrowseFallbackScreen` (`25`) |
| Step Headline | `22px` | `700` | `-0.45` | `28px` | Active decision-tree step headline |
| Countdown Timer | `28px` | `700` | `tabular-nums` | — | `DecisionTreeScreen` timer readout (`fontVariant: ["tabular-nums"]`) |
| Modal Title | `20px` | `700` | `-0.3` | — | `EmergencyCallModal` title |
| Step Instruction / CTA | `15.5–16px` | `400` / `600`–`700` | `0` | `23–24px` | Decision step body (`400`), option/dial button labels (`600`–`700`), map card title (`16`/`700`) |
| Brand Wordmark | `16px` | `600` | `-0.3` | — | Header "Lantern" wordmark |
| Body / Input / Nav / List Title | `14.5–15px` | `400`–`600` | `0` | `20px` | Text inputs, search bar, Back/Undo/Reset links, Browse list titles, Info number/station rows |
| Warning / Disclosure | `13.5–14px` | `500`–`600` | `0` | `19–20px` | Warning callout, `Do Not` & `On-device engine details` disclosures |
| Pill / Meta / Subtext | `12–13px` | `500`–`700` | `0` | `16–18px` | Header `112` pill (`13`/`700`), inline `Call 112` chips (`13`/`600`), `tabular-nums` phone/FM pills, category pills (`13`), 1-line summaries & subtitles (`12–13`) |
| Section Eyebrow / Tab / Sources | `11px` | `600` | `0.6–0.8` | — | Uppercase labels (`BLACKOUT & EMERGENCY NUMBERS`, `EMERGENCY & GOV RADIO`, `OFFLINE KNOWLEDGE PACK`, `STEP N`, `TIMER`), DAB+ labels, tab labels, single-line source footer |

---

## 4. Spacing, Shape & Touch Targets

### Spacing Rhythm
- **Screen horizontal gutter:** `20px` (`paddingHorizontal: 20`) across Header, Home, Browse, and Step cards so controls align flush vertically.
- **Vertical stack gaps:** `14px` on action/browse screens, `16–20px` between major sections, `10px` between stacked decision buttons or 2×2 quick-grid cards.
- **Card internal padding:** `20px` (step card, modal sheet), `13px × 16px` (map card footer, inset-grouped Browse list rows), `12px × 14px` (inset-grouped `InfoScreen` rows).
- **Inset dividers:** `height: StyleSheet.hairlineWidth`, `marginLeft: 14–16`, color `theme.border` (Apple Health inset-grouped style used in `BrowseFallbackScreen` and `InfoScreen`).

### Corner Radius Scale
| Radius | Applied To |
|---|---|
| `999` (full pill) | Theme segmented toggle, Header `112` pill, per-step inline `Call 112` chip, quiet Browse footer `Call 112` pill, map preview frosted status badge, tap-to-dial/FM pills, text input bar, category/multi-card switcher pills, terminal badge |
| `56` (circle `112×112`) | Hero voice trigger button (`100×100` on compact-height viewports) |
| `28` | Bottom-sheet confirmation modal (`EmergencyCallModal`) |
| `22` | Focused decision-tree step card (`DecisionTreeScreen`) |
| `20` | Clickable Offline Berlin Map hero preview card (`InfoScreen`) |
| `18` | Apple inset-grouped Browse list container (`BrowseFallbackScreen`), inset-grouped sections & disclosure cards (`InfoScreen`), `Do Not` disclosure card |
| `14–16` | Decision option buttons, modal action buttons, timer box, search bar |
| `12` | Compact timer `Start`/`Pause` and reset buttons, left-accent amber warning callout |

### Decluttered Card & Emergency 112 Rules
- **Zero full-width red SOS banner spam:** `DecisionTreeScreen` **never** renders a full-width solid-red `Call 112 immediately` banner above the card, and `BrowseFallbackScreen` **never** renders a giant solid-red bottom `Emergency · Call 112` CTA bar.
- **Always-reachable Header `112` pill + per-step inline chip:** The persistent `Header` top-right `112` pill (`theme.redSoft` + `theme.red`) stays 1 tap away on every screen. Inside `DecisionTreeScreen`, render a compact tinted inline `Call {emergencyNumber}` chip (`theme.redSoft` + `theme.red`, `borderRadius: 999`, `alignSelf: "flex-start"`) **only** on steps where `node.call_emergency_prompt === true` (via `isStepEmergencyCallRecommended(session)` — strictly per-step, not blanket-triggered by `card.call_emergency_immediately`).
- **Refined Step Card surfaces & option hierarchy:**
  - Active step cards use a crisp `1px` hairline `theme.border` (never a bright neon `theme.blue` outline).
  - Decision option buttons use clear semantic hierarchy without alarm chaos: `primary` = solid `theme.blue` with `#FFFFFF` text; `danger` = calm Apple-style destructive tint (`theme.redSoft` surface + `theme.red` bold text); `secondary` = clean `theme.surface2` with `theme.text`.
  - Caution callouts (`node.warning`) use a slim left-accent strip (`borderLeftWidth: 3`, `borderLeftColor: theme.amber`, `theme.amberSoft` background).
- **Pinned navigation & collapsible completed steps:**
  - `DecisionTreeScreen` pins its sub-navigation bar (`< Undo`/`< New`, compact Auto-voice icon toggle, `Reset`) above the `ScrollView`, omits noisy echoed query bubbles, scrolls cleanly to top on step transitions, and collapses completed steps into a single expandable summary row (`N previous step(s)`) by default so Step 3 is just as airy as Step 1.
  - `Do Not (N)` stays a lightweight low-chrome collapsible disclosure card; `Sources` renders as a quiet single-line muted footer.
- **Apple Health inset-grouped `Guides` tab:**
  - `BrowseFallbackScreen` renders directly inside the **`Guides`** bottom tab (`Help | Guides | Info`), pinning its `Guides` header + guide count, search bar, and horizontal category filter pills above the `ScrollView` so users can filter and scroll smoothly through all 50 guides, grouping matching cards inside a single `theme.surface` container (`borderRadius: 18`, `1px` `theme.border`, `overflow: "hidden"`) separated by `StyleSheet.hairlineWidth` inset dividers (`marginLeft: 16`), showing a scannable `15px` title + 1-line summary + subtle `chevron-forward`, providing a calm zero-result empty state (`Clear search` + subtle `Call 112` pill), and closing the list with a quiet centered footer (`Need urgent help?` + compact tinted `Call {emergencyNumber}` pill).
- **Minimal Home Screen (Zero Card Grid Clutter):**
  - `HelpHomeScreen` focuses purely on voice + text input (`How can I help?`, centered `112×112` voice trigger, single-line input pill), with all 50 offline guides reachable in one tap from the **`Guides`** tab and offline map/blackout resources from the **`Info`** tab.
- **Action-First `Info` Tab (`InfoScreen` + `blackoutInfo.ts`):**
  - Opens directly with the clickable **Offline Berlin Map** hero preview card (`borderRadius: 20`, bundled dark/light Berlin basemap, frosted `Offline · N places` pill, expand icon, and `Open >` footer) that launches `BerlinMapScreen` and returns cleanly to `Info` on back.
  - Followed by Apple Health inset-grouped cards for **Blackout & Emergency Numbers** (7 verified Berlin crisis & utility numbers with `tabular-nums` tap-to-dial pills; `112` opens `EmergencyCallModal`, others sanitize via `sanitizeTelNumber` before `tel:`), **Emergency & Gov Radio** (4 verified Berlin/BBK FM + DAB+ crisis stations), and **Offline Knowledge Pack** (`Saved emergency guides`, `Last updated`, and front-facing `Update Knowledge Pack`), plus a collapsed-by-default **On-device engine details** disclosure card.
  - Strictly omits personal Medical ID forms, `112/911/999` number-preset toggles, internal sync server URL inputs, raw backend status strings, queued log counts, and debug match strings.

### Accessibility & Panic-Ergonomic Targets
- **Hero mic button:** `112×112` centered with soft drop shadow (`elevation: 8`) and press scale (`0.96`).
- **Decision option buttons:** `minHeight: 52–54`, full width, centered text, `10px` gap so wet or trembling thumbs never mis-tap adjacent branches.
- **Hit slop:** Compact text/icon controls (`All 50`, `Back`, `Undo`, `Reset`, clear search `×`, quiet footer `Call 112` pill) always include `hitSlop={8}` or `hitSlop={10}`.

---

## 5. Information Architecture & Component Inventory

```text
App.tsx (SafeAreaProvider -> SafeAreaView + StatusBar)
├── Header.tsx                     # Persistent: [Moon|Sun pill]  [🔥 Lantern]  [📞 112]
├── Main Content Slot (tab === "help" | "guides" | "info")
│   ├── HelpHomeScreen.tsx         # tab === "help", helpView === "home": Heading + Centered Hero Mic + Input Pill
│   ├── DecisionTreeScreen.tsx     # tab === "help", helpView === "tree": Pinned Nav + Optional Switcher + Collapsible History + Hairline Step Card (with per-step inline Call 112 chip) + Quiet Do Not + Single-line Sources
│   ├── BrowseFallbackScreen.tsx   # tab === "guides": Pinned Guides Header + Pinned Search & Category Pills + Scrollable Inset-Grouped Card List (or Empty State) + Quiet Footer Call 112 Pill
│   ├── InfoScreen.tsx             # tab === "info": Clickable Offline Berlin Map Hero Card + Blackout & Emergency Numbers + Emergency & Gov Radio (FM/DAB+) + Offline Knowledge Pack + Collapsed On-Device Engine Details
│   └── BerlinMapScreen.tsx        # Full-screen interactive offline Berlin map (water pumps, Kat-Leuchttürme, shelters, 24/7 ERs) returning cleanly to origin tab
├── Minimal 3-Tab Bottom Bar       # [Help (shield)] | [Guides (book)] | [Info (information-circle)]
└── EmergencyCallModal.tsx         # Global bottom-sheet confirmation -> Linking.openURL("tel:" + emergencyNumber)
```

### Interaction & Haptics Map (`expo-haptics`)
- Send message / choose decision option: `Haptics.impactAsync(Light)`
- Tap hero mic button: `Haptics.impactAsync(Medium)`
- Tap browse row / step back / voice toggle: `Haptics.selectionAsync()`
- Countdown timer completes (`0:00`): `Haptics.notificationAsync(Success)`
- Always catch `.catch(() => {})` on Haptics calls so simulators/web previews never throw.

### Hardware Back Handling (Android)
Implemented in `mobile/App.tsx`:
1. If `EmergencyCallModal` is open → close modal.
2. Else if `BerlinMapScreen` is open → close map and return to its origin tab (`Info` or `Help`).
3. Else if on `Help` tab viewing a card (`tree`) → exit card (returning to `Guides` tab if opened from `Guides`, otherwise `Help` home).
4. Else if on `Guides` or `Info` tab → switch to `Help` tab.
5. Else allow system back.

### Icons
- Native app uses `@expo/vector-icons` (`Ionicons`) exclusively: `moon`, `sunny`, `flame`, `call`, `mic`, `stop`, `volume-high`, `volume-mute`, `arrow-up`, `chevron-back`, `chevron-forward`, `chevron-up`, `chevron-down`, `checkmark-circle`, `warning`, `refresh`, `ban`, `search`, `close-circle`, `expand-outline`, `map`, `shield`/`shield-outline`, `book`/`book-outline`, `information-circle`/`information-circle-outline`.

---

## 6. Agent Guardrails (DO / DO NOT)

### DO
- Use `LanternTheme` tokens from `mobile/src/ui/theme.ts` for every background, border, icon, and text color.
- Test and verify visual legibility in **both** `DARK_THEME` and `LIGHT_THEME`.
- Keep all emergency copy driven by `EmergencyPlanCard` objects from `OfflineCardStore` (matching `contracts/card.schema.json`).
- Keep `DecisionTreeScreen` driven by the immutable state machine in `mobile/src/engine/decisionTree.ts`.
- Keep `Header` (`112` pill) and `EmergencyCallModal` reachable in 1–2 taps from any new view, and reserve in-card `Call 112` chips strictly for steps with `node.call_emergency_prompt === true`.
- Support `node.timer_seconds`, `node.warning`, `node.call_emergency_prompt`, `card.do_not`, and `opt.style` (`primary` | `danger` | `secondary`) without altering contract field names.

### DO NOT
- **Never** add full-width solid-red `Call 112` banners across cards or browse screens (use the persistent Header `112` pill, per-step tinted inline chips, and quiet tinted footer pills instead).
- **Never** render raw unvalidated LLM output or free-form AI medical prose on screen.
- **Never** add a 4th bottom tab or heavy nested drawers that slow down panicked navigation (keep the 3-tab bar: `Help` | `Guides` | `Info`).
- **Never** add personal Medical ID forms, internal sync URLs, or debug counters back to the `Info` tab.
- **Never** add external CDN fonts, remote images, or network-dependent assets to `mobile/src/`.
- **Never** display scary technical errors (`JSON.parse failed`, `Model unavailable`) — route cleanly into `BrowseFallbackScreen`.
- **Never** edit `mobile/src/data/seedCards.json` by hand — edit `data/seed-cards/*.json`, run `python3 data/scripts/validate_cards.py`, then run `node mobile/scripts/bundle-cards.mjs`.

---

## 7. Copy-Paste System Prompts for Other Agents

### A. System Prompt for UI / Frontend Agents Working on Lantern
Give this prompt to any AI coding or design agent asked to add or refine screens in `mobile/`:

```text
You are building UI for Lantern, an offline-first React Native (Expo + TypeScript) emergency first-response mobile app.
Follow mobile/DESIGN_LANGUAGE.md and mobile/src/ui/theme.ts strictly:
- Visual language: Apple-clean, calm, zero-clutter panic-friendly UI supporting OLED Dark (#000000 bg, #1C1C1E surface) and Daylight Light (#F2F2F7 bg, #FFFFFF surface). Never hardcode theme colors; always use LanternTheme tokens and hairline theme.border surfaces.
- Semantic color restraint: Avoid giant full-width solid-red banners. Keep the persistent Header 112 pill always reachable, show a compact tinted inline Call 112 chip (theme.redSoft + theme.red) inside DecisionTreeScreen only when node.call_emergency_prompt === true, style danger options with tinted redSoft + red text, use Apple Health inset-grouped lists with a quiet footer Call 112 pill on Browse, Blue (#0A84FF/#007AFF) for primary actions & active navigation, Amber (#FF9F0A/#FF9500) for brand flame & slim left-accent cautions, and Green (#30D158/#34C759) for completed steps & terminal states.
- Ergonomics: 20px screen horizontal padding, pinned top sub-navigation bars, collapsible completed-steps summary, 52–54px min-height action buttons, Ionicons only, expo-haptics (with .catch(() => {})), tabular-nums for timers/numbers/frequencies, and 3-tab navigation (Help | Guides | Info).
- Info tab: Lead with the clickable Offline Berlin Map hero preview card, followed by verified Blackout & Emergency Numbers and Emergency & Gov Radio (FM/DAB+) from mobile/src/data/blackoutInfo.ts, front-facing Offline Knowledge Pack updates, and collapsed On-device engine details (no personal Medical ID forms or debug fields).
- Safety & Offline: Zero runtime network calls or remote CDNs. Never render free-form LLM medical text; render only validated EmergencyPlanCard decision trees from OfflineCardStore. Route unrecognized queries silently into BrowseFallbackScreen.
```

### B. Canonical On-Device Router System Prompt (LLM Runtime)
The on-device `SmolLM2-135M-Instruct` + LoRA model uses the exact prompt exported by:
- TypeScript: `LANTERN_ROUTER_SYSTEM_PROMPT` in [`mobile/src/engine/systemPrompt.ts`](src/engine/systemPrompt.ts)
- Python / Distil Labs: `ml/scripts/build_prompt.py` and `ml/distil/job_description.json`

Always pass `temperature: 0` and validate raw output through `parseAndValidateModelOutput(raw, store)` in `mobile/src/engine/appLogic.ts`.

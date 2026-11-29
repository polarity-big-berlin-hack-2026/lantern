# AGENTS.md — Lantern Context, Design Language & System Prompt Guide

> **Read this file first** before editing code, UI screens, prompts, or API contracts in the `lantern` monorepo.
> For the full visual specification, exact hex/rgba tokens, spacing/radius scales, and UI-agent prompt template, see [`mobile/DESIGN_LANGUAGE.md`](mobile/DESIGN_LANGUAGE.md).

---

## 1. What Lantern Is

**Lantern** is an **offline-first mobile emergency assistant** (React Native / Expo + TypeScript + SQLite + on-device small language model via `llama.rn`).

- **Core Loop:** A panicked user speaks or types free-form text → an on-device fine-tuned SLM (`SmolLM2-135M-Instruct` + hot-swappable LoRA `.gguf` adapter) routes the text to **1–3 canonical `card_id`s** → the app opens verified, deterministic, human-authored **first-response emergency plan cards** with interactive step-by-step **decision trees**, countdown timers, and one-tap **112 / 911 / 999** calling.
- **Zero-Internet Runtime:** When offline or in Airplane Mode, 100% of routing, search, card rendering, decision trees, and local profile storage run on-device.
- **Neuro-Symbolic Safety Rule:** The LLM **only** emits strict JSON (`{"card_ids": [...]}`). The UI **never** displays free-form generated medical advice — every headline, step, warning, and "Do Not" item comes verbatim from schema-validated cards in `data/seed-cards/` (bundled to `mobile/src/data/seedCards.json` and persisted via SQLite).

---

## 2. Monorepo Map & Parallel Ownership

| Folder | Purpose | Key Files |
|---|---|---|
| `contracts/` | **Frozen** JSON Schema, 50-card canonical taxonomy, OpenAPI sync spec, routing examples | `card.schema.json`, `taxonomy.json`, `sync.openapi.yaml`, `examples/routing-io.examples.jsonl` |
| `data/` | 50 validated English emergency plan cards + CI validator | `seed-cards/*.json`, `scripts/validate_cards.py` |
| `mobile/` | Expo React Native Android/iOS app, Apple-clean OLED Dark/Light UI, offline engine & SQLite store | `App.tsx`, `app.json`, `eas.json`, `DESIGN_LANGUAGE.md`, `src/ui/`, `src/engine/`, `src/storage/` |
| `ml/` | Distil Labs training config, canonical system prompt builder, baseline eval & LoRA-to-GGUF export | `distil/config.yaml`, `distil/job_description.json`, `scripts/build_prompt.py`, `scripts/export_lora_gguf.sh` |
| `server/` | FastAPI sync server, ClickHouse store, Tavily scanner, card updater & retrain trigger | `app/main.py`, `app/store.py`, `db/001_init.sql`, `workers/tavily_scanner.py`, `workers/pipeline.py` |
| `infra/` | Local Docker Compose stack (ClickHouse + FastAPI server) | `docker-compose.yml` |

---

## 3. Frontend UI & Design Language (Quick Reference for Agents)

All UI work in `mobile/` MUST follow [`mobile/DESIGN_LANGUAGE.md`](mobile/DESIGN_LANGUAGE.md) and consume tokens from [`mobile/src/ui/theme.ts`](mobile/src/ui/theme.ts).

### Core Principles
1. **Apple-Clean Calm Under Panic:** Minimal, high-clarity hierarchy inspired by Apple Health / iOS System Dark & Light. Zero cluttered dashboards, zero technical jargon, zero red alarm fatigue on non-critical states.
2. **True OLED Black Default + Daylight Light Parity:** Default `DARK_THEME` uses `#000000` canvas (saves OLED battery during blackouts) with `#1C1C1E` / `#2C2C2E` / `#3A3A3C` elevated surfaces; `LIGHT_THEME` uses `#F2F2F7` canvas with `#FFFFFF` surfaces. **Never hardcode light/dark hex colors in screens** — always read from `theme.*`.
3. **Color Strictly for Meaning:**
   - **Red (`#FF453A` dark / `#FF3B30` light):** Persistent Header `112` pill, per-step inline `Call 112` chip (strictly when `node.call_emergency_prompt === true`), quiet Browse footer call pill, `112` row pill on `Info`, modal Dial CTA, calm tinted `redSoft` `danger` decision buttons, and `Do Not` icon. Never spam full-width solid-red alert bars across cards or browse views.
   - **Blue (`#0A84FF` dark / `#007AFF` light):** Primary interactive actions (hero mic button, send button, `primary` decision options, active pills/tabs, map `Open` CTA, back links).
   - **Amber (`#FF9F0A` dark / `#FF9500` light):** Lantern flame mark, emergency radio FM frequency emphasis, and slim left-accent `warning` callouts inside decision steps.
   - **Green (`#30D158` dark / `#34C759` light):** Offline map status dot, completed step checks, and terminal completion badge (`Final Step`).
4. **Three Tabs (`Help`, `Guides`, and `Info`):** Clean 3-tab bottom bar (`Help` for voice/text triage and active `DecisionTreeScreen` cards, `Guides` for `BrowseFallbackScreen` across all 50 offline guides, and `Info` for `InfoScreen` with the clickable Offline Berlin Map hero card, Berlin blackout/emergency numbers, government emergency radio frequencies, and Offline Knowledge Pack sync — zero personal Medical ID forms or debug counters). Never add a 4th tab or heavy nested drawers.
5. **52–54px+ Thumb Targets & Haptics:** Decision-tree buttons use `minHeight: 52–54`, hero voice button is `112×112`, paired with subtle `expo-haptics` feedback for dark rooms and shaking hands.
6. **Zero-Error Graceful Fallback:** If the model outputs invalid JSON, unknown IDs, or no match, silently route to `BrowseFallbackScreen` ("Pick what you need" Apple inset-grouped list with a quiet footer `Call 112` pill). Never show raw stack traces or "AI failed" errors.
7. **Always-Reachable Emergency Call:** Persistent top-right `{emergencyNumber}` pill in `Header.tsx` opens `EmergencyCallModal` (`tel:112`) from every screen.

### UI Architecture & File Ownership
- Shell & navigation state: [`mobile/App.tsx`](mobile/App.tsx)
- Design tokens: [`mobile/src/ui/theme.ts`](mobile/src/ui/theme.ts)
- Offline crisis reference data: [`mobile/src/data/blackoutInfo.ts`](mobile/src/data/blackoutInfo.ts) (7 verified Berlin blackout/emergency numbers, 4 FM/DAB+ government crisis radio stations, `sanitizeTelNumber`)
- Shared chrome: [`mobile/src/ui/components/Header.tsx`](mobile/src/ui/components/Header.tsx), [`mobile/src/ui/components/EmergencyCallModal.tsx`](mobile/src/ui/components/EmergencyCallModal.tsx)
- Screens:
  - [`mobile/src/ui/screens/HelpHomeScreen.tsx`](mobile/src/ui/screens/HelpHomeScreen.tsx) — Minimal voice hero + single-line input pill (`Help` tab)
  - [`mobile/src/ui/screens/DecisionTreeScreen.tsx`](mobile/src/ui/screens/DecisionTreeScreen.tsx) — Pinned nav, collapsible completed-steps summary, hairline-bordered active step card, per-step inline `Call 112` chip (`node.call_emergency_prompt`), multi-card switcher, left-accent warning box, `tabular-nums` countdown timer, quiet collapsible `Do Not` list
  - [`mobile/src/ui/screens/BrowseFallbackScreen.tsx`](mobile/src/ui/screens/BrowseFallbackScreen.tsx) — Pinned header/search/category pills, Apple Health inset-grouped catalog list across all 50 guides, calm empty state, quiet footer `Call 112` pill (`Guides` tab)
  - [`mobile/src/ui/screens/InfoScreen.tsx`](mobile/src/ui/screens/InfoScreen.tsx) — Clickable Offline Berlin Map hero preview card at the top, Blackout & Emergency Numbers, Emergency & Gov Radio (FM + DAB+), Offline Knowledge Pack (`Update Knowledge Pack`), and collapsed On-device engine details (`Info` tab, `information-circle` icon; `ProfileSyncScreen.tsx` kept only as a backward-compatible re-export)
  - [`mobile/src/ui/screens/BerlinMapScreen.tsx`](mobile/src/ui/screens/BerlinMapScreen.tsx) — Interactive full-screen offline Berlin crisis map (water pumps, Kat-Leuchttürme / info hubs, shelters, 24/7 ERs)

---

## 4. Canonical On-Device Router System Prompt & Model Contract

**Critical Parity Rule:** Training (`ml/distil/job_description.json`), evaluation (`ml/scripts/eval_local_baseline.py`), server model releases (`model_releases.system_prompt`), and on-device inference (`mobile/src/engine/systemPrompt.ts`) **MUST** use the exact same system prompt and `temperature = 0`.

### Canonical System Prompt (Single Source of Truth)
Generated by `python3 ml/scripts/build_prompt.py` from `contracts/taxonomy.json` and mirrored in `mobile/src/engine/systemPrompt.ts` (`LANTERN_ROUTER_SYSTEM_PROMPT`):

```text
You are an offline first-response emergency router. Given a user's description of a situation, output ONLY a valid JSON object of the exact form {"card_ids": ["<id1>", ...]} containing 1 to 3 matching card_ids from the list below, ordered from most urgent/relevant to least. Return only 1 card when a single card covers the situation; add a 2nd or 3rd card ONLY when the user explicitly describes an additional distinct emergency. Use ONLY exact card_ids from this list. If the input is clearly not an emergency, return {"card_ids": []}.

Valid card_ids:
- cpr-adult-unresponsive
- cpr-child-infant
- choking-adult-child
- choking-infant
- heart-attack-chest-pain
- asthma-severe-breathing
- recovery-position-unconscious
- severe-bleeding-control
- penetrating-chest-wound
- amputation-first-aid
- head-injury-concussion
- spinal-neck-injury
- fracture-dislocation
- burns-thermal
- eye-injury-chemical-foreign
- nosebleed-severe
- shock-circulatory
- crush-injury-trapped-limb
- anaphylaxis-allergic-reaction
- stroke-fast-assessment
- seizure-first-aid
- diabetic-hypoglycemia
- fainting-syncope
- emergency-childbirth
- severe-dehydration-vomiting
- heatstroke-hyperthermia
- hypothermia-cold-exposure
- frostbite-cold-injury
- lightning-strike-injury
- altitude-sickness-severe
- opioid-overdose-naloxone
- poisoning-ingestion
- carbon-monoxide-poisoning
- chemical-skin-burn
- snakebite-venomous
- animal-bite-rabies-risk
- marine-sting-jellyfish
- venomous-spider-scorpion-sting
- building-fire-evacuation
- electrical-shock-electrocution
- gas-leak-explosion-risk
- hazmat-spill-shelter-in-place
- earthquake-drop-cover-hold
- wildfire-evacuation-smoke
- flash-flood-rising-water
- tornado-severe-wind
- drowning-water-rescue
- vehicle-crash-scene-safety
- active-threat-run-hide-fight
- acute-panic-mental-crisis
```

### Runtime Routing & Pluggable `ModelAdapter`
- **Interface:** [`mobile/src/engine/modelAdapter.ts`](mobile/src/engine/modelAdapter.ts) defines `ModelAdapter` (`name`, `adapterVersion`, `isReady()`, `predictRawJson(userMessage)`).
- **Current default:** `NoModelAdapter` (`isReady() === false`) → `routeUserMessage()` in [`mobile/src/engine/appLogic.ts`](mobile/src/engine/appLogic.ts) seamlessly routes via deterministic offline search (`OfflineCardStore.searchCards()` with emergency synonym expansion + stemming).
- **Wiring `llama.rn`:** Implement `LlamaRnModelAdapter implements ModelAdapter` using `LANTERN_ROUTER_SYSTEM_PROMPT` from `mobile/src/engine/systemPrompt.ts` at `temperature: 0`, then call `backend.setModelAdapter(adapter)`. **Zero UI changes are needed.**
- **Validation Guardrail:** `parseAndValidateModelOutput()` strips optional markdown fences, enforces `{"card_ids": string[]}`, drops any ID not present in `OfflineCardStore`, and falls back to `OfflineCardStore.searchCards()` or `BrowseFallbackScreen` on invalid/hallucinated output.

---

## 5. Non-Negotiable Engineering & Security Guardrails

1. **Never commit secrets or binary weights:** `.env` files, API keys, `.gguf`, `.tar`, and `.safetensors` are strictly excluded (`.gitignore`).
2. **Keep `seedCards.json` synchronized:** Whenever any file under `data/seed-cards/*.json` changes, run:
   ```bash
   node mobile/scripts/bundle-cards.mjs
   ```
3. **Keep `taxonomy.json`, `job_description.json`, and `systemPrompt.ts` synchronized:** If `contracts/taxonomy.json` changes, re-run `python3 ml/scripts/build_prompt.py --write-job-description` and update `mobile/src/engine/systemPrompt.ts`.
4. **Preserve offline-first integrity:** Do not add runtime network fetches or remote CDN assets to the React Native app (`mobile/src/`). Sync endpoints (`contracts/sync.openapi.yaml`) must remain optional background updates only.

---

## 6. Verification Commands

Run these before committing or opening a PR:

```bash
# 1. Validate all 50 emergency cards, JSON Schema & decision-tree graphs
python3 data/scripts/validate_cards.py

# 2. Re-bundle seed cards for mobile (if data/seed-cards changed)
node mobile/scripts/bundle-cards.mjs

# 3. Run end-to-end offline mobile engine verification (catalog, 20 benchmarks, JSON guard, tree, sync, profile)
cd mobile && npm run verify:backend

# 4. Check FastAPI server syntax
python3 -m compileall -q server/
```

# Offline Mobile App (`mobile/`) — Person 1

Offline-first emergency assistant built with **React Native (Expo) + TypeScript**, **`expo-sqlite`** persistence, a deterministic offline router + decision-tree engine, and a pluggable `ModelAdapter` ready for **`llama.rn`** (`SmolLM2-135M-Instruct` base GGUF + hot-swappable Distil Labs LoRA `.gguf` adapters).

> **For AI Agents & Contributors:** Read [`DESIGN_LANGUAGE.md`](DESIGN_LANGUAGE.md) and the root [`AGENTS.md`](../AGENTS.md) before modifying screens, tokens, or routing prompts.

---

## Architecture & Module Layout

```text
mobile/
├── App.tsx                                # Root shell: SQLite boot, 2-tab nav (Help | Profile), Android hardware back, SOS modal
├── app.json                               # Expo Android/iOS manifest (com.polarity.lantern, RECORD_AUDIO, expo-sqlite)
├── eas.json                               # EAS Android APK build profiles (development, preview, production)
├── DESIGN_LANGUAGE.md                     # Full Apple-clean OLED Dark/Light tokens, typography, ergonomics & agent prompts
├── scripts/
│   ├── bundle-cards.mjs                   # Bundles ../data/seed-cards/*.json -> src/data/seedCards.json
│   └── verify-offline-backend.ts          # End-to-end offline engine verification (50 cards, 20 benchmarks, JSON guard, trees)
└── src/
    ├── index.ts                           # LanternOfflineBackend facade (cards, profile, model adapter, routing)
    ├── data/seedCards.json                # 50 bundled validated emergency cards for zero-network startup
    ├── types/contracts.ts                 # Shared TS types mirroring contracts/card.schema.json & sync.openapi.yaml
    ├── storage/
    │   ├── cardStore.ts                   # OfflineCardStore + synonym/stemmed offline keyword search + delta sync
    │   ├── localProfile.ts                # On-device Medical ID, emergency number, theme preference & telemetry queue
    │   └── sqliteAdapter.ts               # expo-sqlite v15 async persistence adapter (cards + kv_store)
    ├── engine/
    │   ├── appLogic.ts                    # Strict JSON validator, immediate red-flag detector, router & safe fallback
    │   ├── decisionTree.ts                # Immutable decision-tree state machine (forward, back, restart, terminal, SOS)
    │   ├── modelAdapter.ts                # Pluggable ModelAdapter contract (NoModelAdapter, MockJsonModelAdapter, llama.rn)
    │   └── systemPrompt.ts                # Canonical LANTERN_ROUTER_SYSTEM_PROMPT synced with ml/distil/job_description.json
    └── ui/
        ├── theme.ts                       # OLED Dark (#000000) & Daylight Light (#F2F2F7) design tokens
        ├── components/
        │   ├── Header.tsx                 # Minimal 3-slot header: [Dark/Light pill] [Lantern] [112]
        │   └── EmergencyCallModal.tsx     # Bottom-sheet confirmation modal -> tel:112 / 911 / 999
        └── screens/
            ├── HelpHomeScreen.tsx         # "How can I help?" voice hero, pill input & 2x2 Quick Situations
            ├── DecisionTreeScreen.tsx     # One-step emergency stepper, SOS banner, timer, Do Not accordion & sources
            ├── BrowseFallbackScreen.tsx   # Zero-error fallback & full 50-card searchable category catalog
            └── ProfileSyncScreen.tsx      # 112/911/999 presets, local Medical ID & Offline Knowledge Pack status
```

---

## Quickstart

```bash
cd mobile
npm install

# Re-bundle validated emergency cards from ../data/seed-cards/*.json
npm run bundle:cards

# Verify offline engine end-to-end (catalog, 20 routing benchmarks, strict JSON guard, decision tree, sync, profile)
npm run verify:backend

# Start Expo dev server or build native Android / iOS app
npm start
npm run web
npx expo run:android
npx expo run:ios
```

### Connecting to the Hosted Cloud Run Backend & Local Distil Labs LoRA Model
1. **Zero-config Cloud Run sync:** The app defaults to our hosted HTTPS backend (`DEFAULT_SYNC_SERVER_URL` in `src/storage/localProfile.ts`) with **no API keys required**. On startup, it automatically syncs live emergency cards, backend DB health (`/health`), and latest LoRA metadata (`/api/models/latest`) while caching everything offline.
   - To point at a different backend URL, copy `.env.example` to `.env` (gitignored) and set `EXPO_PUBLIC_API_BASE_URL`.
2. **Run in browser or on phone:**
   - Desktop browser: `npm run web` → open `http://localhost:8081`
   - Phone (Expo Go on private Wi-Fi): `npm start`
   - Phone (Expo Go on guest/public Wi-Fi): `npx expo start --tunnel`
3. *(Optional)* To run the fine-tuned **Distil Labs `SmolLM2-135M + adapter-v1.gguf`** model locally on your laptop:
   - Download `SmolLM2-135M-Instruct-Q4_K_M.gguf` and `<API_BASE_URL>/api/models/1/adapter` into `../ml/artifacts/` (gitignored).
   - Start `llama-server` on port `8089`:
     ```bash
     llama-server -m ../ml/artifacts/SmolLM2-135M-Instruct-Q4_K_M.gguf \
       --lora ../ml/artifacts/adapter-v1.gguf --host 127.0.0.1 --port 8089 -c 2048 --alias smollm2-135m-lora
     ```
   - Create `mobile/.env` with `EXPO_PUBLIC_LOCAL_LLM_URL=http://127.0.0.1:8089` and restart `npm run web -- --clear`.
   - Open the **Profile** tab to confirm live backend sync (`postgres_connected`, `94.2% · 7.0 MB`) and **Last match** (`<card_id> · model · <ms>`).

---

## Plugging in On-Device `llama.rn` Inference

1. Install `llama.rn` and run `npx expo prebuild` (native C++ bindings require an Expo Dev Build via `npx expo run:android` / `npx expo run:ios`, not Expo Go).
2. Implement `ModelAdapter` (`src/engine/modelAdapter.ts`) calling `initLlama({ model: baseGgufPath, lora: adapterGgufPath })` with:
   - `system_prompt`: `LANTERN_ROUTER_SYSTEM_PROMPT` from `src/engine/systemPrompt.ts` (exact parity with `ml/distil/job_description.json`)
   - `temperature: 0`
3. Attach it via `backend.setModelAdapter(adapter)` in `App.tsx` — zero UI changes required.

# Offline Mobile App (`mobile/`) — Person 1

Offline-first emergency assistant built with **React Native (Expo) + TypeScript**, **`expo-sqlite`** persistence, a deterministic offline router + decision-tree engine, and a pluggable `ModelAdapter` ready for **`llama.rn`** (`SmolLM2-135M-Instruct` base GGUF + hot-swappable Distil Labs LoRA `.gguf` adapters).

> **For AI Agents & Contributors:** Read [`DESIGN_LANGUAGE.md`](DESIGN_LANGUAGE.md) and the root [`AGENTS.md`](../AGENTS.md) before modifying screens, tokens, or routing prompts.

---

## Architecture & Module Layout

```text
mobile/
├── App.tsx                                # Root shell: SQLite boot, STT/TTS + native LLM wiring, 2-tab nav, hardware back, SOS modal
├── app.json                               # Expo Android/iOS manifest (com.polarity.lantern, llama.rn, expo-speech-recognition, expo-sqlite)
├── eas.json                               # EAS Android APK profiles (Node 22.12.0, arm64-v8a, prebuilt llama.rn linking)
├── DESIGN_LANGUAGE.md                     # Full Apple-clean OLED Dark/Light tokens, typography, ergonomics & agent prompts
├── scripts/
│   ├── bundle-cards.mjs                   # Bundles ../data/seed-cards/*.json -> src/data/seedCards.json
│   └── verify-offline-backend.ts          # End-to-end offline engine verification (50 cards, benchmarks, grammar, SHA-256, voice helpers)
└── src/
    ├── index.ts                           # LanternOfflineBackend facade (cards, profile, model adapter, routing)
    ├── data/seedCards.json                # 50 bundled validated emergency cards for zero-network startup
    ├── types/contracts.ts                 # Shared TS types mirroring contracts/card.schema.json & sync.openapi.yaml
    ├── storage/
    │   ├── cardStore.ts                   # OfflineCardStore + synonym/stemmed offline keyword search + delta sync
    │   ├── hash.ts                        # Streaming FIPS 180-4 Sha256Hasher, HMAC-SHA256 & constant-time comparison
    │   ├── localProfile.ts                # On-device Medical ID, emergency number, theme preference & telemetry queue
    │   └── sqliteAdapter.ts               # expo-sqlite v15 async persistence adapter (cards + kv_store)
    ├── speech/
    │   ├── sttAdapter.ts                  # Pluggable STT: expo-speech-recognition (on-device) -> Web Speech -> keyboard fallback
    │   ├── voiceHelpers.ts                # Pure-TS transcript normalization, emergency biasing terms & calm error mapping
    │   └── ttsAdapter.ts                  # Offline Gradium Phonon 31M TTS + native expo-speech fallback
    ├── engine/
    │   ├── appLogic.ts                    # Strict JSON validator, hybrid lexical guardrail, router & safe fallback
    │   ├── decisionTree.ts                # Immutable decision-tree state machine (forward, back, restart, terminal, SOS)
    │   ├── llamaRnAdapter.ts              # Hardened native Android/iOS llama.rn adapter (GBNF, KV cache, LoRA hot-swap)
    │   ├── modelAdapter.ts                # Pluggable ModelAdapter contract (NoModelAdapter, MockJsonModelAdapter, HTTP)
    │   ├── nativeModelManager.ts          # Offline GGUF + LoRA downloader with 256 KB streaming SHA-256 & magic verification
    │   ├── routerGrammar.ts               # Pure-TS GBNF taxonomy grammar, URI/URL guards, GGUF magic & prompt validation
    │   └── systemPrompt.ts                # Canonical LANTERN_ROUTER_SYSTEM_PROMPT synced with ml/distil/job_description.json
    └── ui/
        ├── theme.ts                       # OLED Dark (#000000) & Daylight Light (#F2F2F7) design tokens
        ├── components/
        │   ├── Header.tsx                 # Minimal 3-slot header: [Dark/Light pill] [Lantern] [112]
        │   └── EmergencyCallModal.tsx     # Bottom-sheet confirmation modal -> tel:112 / 911 / 999
        └── screens/
            ├── HelpHomeScreen.tsx         # "How can I help?" offline voice hero, live transcript pill, input & 2x2 Quick Situations
            ├── DecisionTreeScreen.tsx     # One-step emergency stepper, per-step inline 112 chip, timer, Do Not accordion & sources
            ├── BrowseFallbackScreen.tsx   # Zero-error fallback & full 50-card searchable category catalog
            └── ProfileSyncScreen.tsx      # 112/911/999 presets, local Medical ID, Offline Voice & On-Device AI model management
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

## 2-Stage Offline Voice-to-LLM Pipeline & Hardened Native Android LLM

Lantern runs end-to-end offline in **Airplane Mode** across two tightly coupled on-device stages:

### Stage 1 — Offline Voice Input (`src/speech/sttAdapter.ts`, `voiceHelpers.ts`)
- **Runtime priority:** `expo-speech-recognition` (on-device Android 13+/iOS with `requiresOnDeviceRecognition: true` and 30 emergency biasing terms) → **Web Speech API** (Chrome/Edge/Safari) → calm **keyboard dictation fallback** (Expo Go / unsupported browsers).
- **Emergency safety ergonomics:** Live transcript pill on `HelpHomeScreen` auto-routes on speech finalize, stops TTS before mic start, and immediately aborts recording when opening the `112` call modal, switching tabs, or pressing Android hardware Back.
- **Offline Voice Pack management:** **Profile → Offline Knowledge Pack** displays live `Voice input` status and offers **Download Offline Voice Pack (en-US)** on Android when on-device speech is supported but not yet installed.

### Stage 2 — Hardened Native Android LLM (`llama.rn`) & Decision Trees
- **Model & LoRA runtime (`src/engine/llamaRnAdapter.ts`):** Runs `SmolLM2-135M-Instruct-Q4_K_M.gguf` (~105 MB, downloaded once) + hot-swappable `adapter-v1.gguf` LoRA (~7.4 MB) CPU-only on `arm64-v8a` (`n_threads: 4`, `n_ctx: 1024`, `n_batch: 512`, `no_gpu_devices: true`, `n_gpu_layers: 0`, `flash_attn_type: "off"`, `use_mmap: true`, `ctx_shift: false`) via a serialized inference queue.
- **GBNF strict taxonomy grammar & hybrid guardrail (`src/engine/routerGrammar.ts`, `appLogic.ts`):** `buildLanternRouterGbnf(...)` constrains sampling strictly to `{"card_ids": [...]}` over live catalog IDs (re-synced automatically whenever cards update), paired with deterministic hybrid lexical grounding so only verified `EmergencyPlanCard` trees ever open, followed by **Gradium Phonon 31M** offline TTS readout.
- **Persistent KV prefix caching:** Keeps the ~569-token system prompt warm across queries via a non-fatal 1-token startup warmup and explicitly clears KV tensors (`clearCache(false)`) whenever a LoRA adapter is hot-swapped.
- **Integrity & storage hardening (`src/engine/nativeModelManager.ts`, `src/storage/hash.ts`):** Checks free storage (`>= 160 MiB`), validates `content-length`, verifies the 4-byte `"GGUF"` magic header, and computes chunked **streaming 256 KB SHA-256** (`Sha256Hasher`) on `.tmp` downloads before replacing cached artifacts. Users can download, retry, or remove cached weights from **Profile → On-device AI model**.
- **EAS Build configuration (`eas.json`, `app.json`):** Pins Node **`22.12.0`**, sets `ORG_GRADLE_PROJECT_rnllamaBuildFromSource=false` for prebuilt `llama.rn` linking (`arm64-v8a` in `preview`/`production`), disables OpenCL/Hexagon (`enableOpenCLAndHexagon: false`), and configures `expo-speech-recognition` permissions and Android speech service queries.

To build and test the native Android APK on a real phone:
```bash
cd mobile
# Cloud APK build (recommended — no local Android SDK required):
npx eas-cli build --platform android --profile preview

# Or local Android Studio / SDK build:
npx expo prebuild --platform android
npx expo run:android
```
On first launch while online, the APK automatically downloads the base model + `adapter-v1.gguf` (watch progress in **Profile → On-device AI model**), loads `SmolLM2-135M · On-Device (v1)`, and continues working 100% offline in **Airplane Mode**.

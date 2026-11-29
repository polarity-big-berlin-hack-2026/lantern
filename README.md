# Lantern — Offline Emergency Assistant

**Lantern** is an offline-first mobile emergency assistant that maps panicked, free-form speech or text from a user to structured **first-response emergency plan cards** with interactive **decision trees**, **offline voice readout**, and an **84-location offline Berlin blackout map** — powered by an on-device fine-tuned small language model (`SmolLM2-135M-Instruct` + hot-swappable `7.0 MB` Distil Labs LoRA adapters).

When online, the phone downloads the quantized base model **once** (~105 MB) and periodically syncs only **updated emergency cards** and **tiny fine-tuned LoRA adapters** (~7 MB, SHA-256 verified) from the backend. When offline (or in Airplane Mode), everything runs 100% locally on the phone.

> **For Judges & Testers — Ready-to-Use Android APK & Complete Guide:**
> - **Download Android APK (`arm64-v8a`, zero API keys needed):** [**Latest GitHub Release**](https://github.com/polarity-big-berlin-hack-2026/lantern/releases/latest) ([Direct APK Download](https://github.com/polarity-big-berlin-hack-2026/lantern/releases/latest/download/Lantern-android-arm64.apk))
> - **Step-by-Step Setup, Airplane-Mode Test & Evaluation Walkthrough:** [**Complete Judge & User Guide (`docs/JUDGE_GUIDE.md`)**](docs/JUDGE_GUIDE.md)

> **Safety Disclaimer:** This is a hackathon prototype for first-response guidance and decision support. It is not a substitute for professional medical care or emergency services. Always call local emergency services (112 / 911 / 999) immediately in life-threatening situations.

---

## App Preview (100% Offline)

| Home · Voice & Text Input | Routed Decision Tree Card | Live CPR Countdown Timer | 84-POI Offline Berlin Map |
|:---:|:---:|:---:|:---:|
| <img src="docs/screenshots/01-home.png" alt="Lantern Home Screen" width="210" /> | <img src="docs/screenshots/02-decision-tree.png" alt="Emergency Decision Tree Card" width="210" /> | <img src="docs/screenshots/03-cpr-timer.png" alt="CPR Step with Live Countdown Timer" width="210" /> | <img src="docs/screenshots/04-offline-map.png" alt="Offline Berlin Blackout Map" width="210" /> |
| Speak or type panicked input offline | Deterministic clinical tree + offline Gradium TTS | Step timeline + built-in 2:00 CPR timer | Water pumps, Kat-Leuchttürme, shelters & 24/7 ERs |

---

## Partner Technologies, APIs & Frameworks Used

Lantern integrates **6 hackathon partner technologies** end-to-end across on-device AI, voice, storage, cloud infrastructure, continuous knowledge ingestion, and application security:

| Category | Technology / API | Role in Lantern |
|---|---|---|
| **Partner · Model Distillation** | **Distil Labs** (`distil` CLI) | Synthetic dataset generation (`D6b`, 5,836 rows), teacher benchmarking (`zai.glm-5.3-low-thinking`), and LoRA fine-tuning of `SmolLM2-135M-Instruct` (`SLM4` → `95.27%` primary-card hit, `0.9018` Macro Set F1, `7.1 MB` GGUF adapter) |
| **Partner · Offline Voice** | **Gradium** (`Phonon 31M` offline `q8` TTS) | 100% offline hands-free voice readout of emergency decision-tree steps directly on-device (WASM + native Android module, zero API keys in the client) |
| **Partner · Managed Database** | **ClickHouse Managed Postgres** | Production relational store (`Lantern` DB) holding all 50 canonical emergency cards + live breaking-news cards, incremental `sync_log` revisions, SHA-256 verified LoRA binaries (`model_artifacts`), and privacy-preserving hashed telemetry |
| **Partner · Cloud & News Synthesis** | **Google Cloud** (Cloud Run, Cloud Build, Cloud Scheduler, Secret Manager) & **Gemini (`gemini-4-neon`)** | Auto-deployed serverless FastAPI backend (`europe-west3`), 6-hour scheduled knowledge pipeline, secret management, and schema-validated breaking-news emergency alert card synthesis (7-day auto-expiry TTL, max 5 active alerts) |
| **Partner · Web Intelligence** | **Tavily API** | Continuous crawl of authoritative first-aid/disaster guidelines (Red Cross, WHO, FEMA, NHS, BBK) and real-time breaking emergency advisories |
| **Partner · Security** | **Aikido Security** | Automated SAST, SCA, secret scanning, and AI Pentesting across code, dependencies, and containers (**0 open issues** across Critical/High/Medium/Low) |
| **On-Device Inference** | `SmolLM2-135M-Instruct` (`Q4_K_M`), `llama.rn`, `llama.cpp`, GBNF grammar | Quantized base-once (~100.6 MB) + hot-swappable `7.1 MB` LoRA execution on mobile CPU (`~300 ms`), schema-constrained to valid canonical `card_id`s |
| **Mobile & Offline Storage** | Expo, React Native, TypeScript, `expo-sqlite`, `expo-speech-recognition` | Cross-platform offline-first mobile & web app, local SQLite card cache, offline speech-to-text, interactive decision trees, CPR timers, and 84-POI offline Berlin blackout map |
| **Backend & CI/CD** | FastAPI, Python 3.12, `psycopg`, Pydantic, Docker, GitHub Actions | Incremental delta sync API, Ed25519/HMAC manifest signing, automated CI validation & signed Android APK release pipeline (`v1.0.0`) |

---

## Try Lantern in 60 Seconds (No API Keys Needed)

Lantern works **100% offline** out of the box with all **50 curated emergency decision trees**, an **84-POI offline Berlin blackout map** (water hand pumps, *Kat-Leuchttürme*, shelters, 24/7 hospital ERs, emergency power hubs), **Berlin crisis phone numbers & FM/DAB+ radio frequencies**, and automatically syncs live card updates and **Distil Labs LoRA v2 (`95.27%` eval accuracy, `7.0 MB`)** from our hosted Google Cloud Run backend (`https://lantern-api-373656533660.europe-west3.run.app`) whenever online.

> For detailed install steps, ready-to-paste test prompts, Airplane-Mode verification, and troubleshooting, see [**`docs/JUDGE_GUIDE.md`**](docs/JUDGE_GUIDE.md).

### Option A — Install Ready-to-Use Android APK (Recommended — Full On-Device 135M AI + Offline Voice)
1. Download [**`Lantern-android-arm64.apk`**](https://github.com/polarity-big-berlin-hack-2026/lantern/releases/latest/download/Lantern-android-arm64.apk) on any 64-bit Android phone and install it (enable *Install unknown apps* if prompted).
2. Open **Lantern** once while online (~15–30s) so it automatically caches the one-time ~105 MB base GGUF + **7.0 MB Distil Labs LoRA v2** (`95.27%` accuracy, SHA-256 verified). Check **Info → On-device engine details** until it shows **`On-device AI ready · LoRA v2 (Airplane-Mode ready)`**.
3. Turn **Airplane Mode ON** and test voice/text emergency routing (**Help**), all 50 guides (**Guides**), and the 84-POI offline Berlin map & blackout numbers/radio (**Info**).

### Option B — Run in Your Browser (60 Seconds, No Phone Needed)
- **Prerequisites:** **Node.js 18+** (Node 22 recommended) and `npm` *(optional: [`llama.cpp` (`llama-server`)](https://github.com/ggml-org/llama.cpp/releases) for local 135M LLM routing)*
```bash
git clone https://github.com/polarity-big-berlin-hack-2026/lantern.git
cd lantern/mobile
npm install
npm run web
```
Open **`http://localhost:8081`** in Chrome/Edge/Safari:
1. **Help tab:** Speak or type any emergency (e.g., *"spilled boiling spaghetti water on myself"*, *"my dad's face is drooping and his speech is slurred"*, *"friend ate peanuts and throat is swelling"*) to walk through the interactive step-by-step decision tree — tap **Listen** or the top-right **Auto-voice** speaker icon to hear instructions streamed locally by **Gradium Phonon 31M (WASM)** with zero API key!
2. **Guides tab:** Browse and search all **50 offline emergency guides** across 9 categories.
3. **Info tab:** Open the interactive **Offline Berlin Map** (84 POIs across 12 districts / 18 selectable areas, dark & light basemaps), view **Berlin blackout numbers & FM/DAB+ crisis radio frequencies**, and expand **On-device engine details** to inspect live Cloud Run sync (`50 guides`, `95.3% · 7.0 MB` LoRA v2, **Gradium Phonon 31M** readiness) with **zero API keys in the app**.

### Option C — Run on Your Phone (Expo Go)
```bash
cd lantern/mobile
npm install

# Same private Wi-Fi:
npm start

# Guest / hackathon Wi-Fi (bypasses local LAN client isolation):
npx expo start --tunnel
```
Scan the QR code in **Expo Go** (iOS/Android).

### Option D — Build the Android APK Yourself
The APK is built automatically via [`.github/workflows/release-android-apk.yml`](.github/workflows/release-android-apk.yml) on every version tag (`v*`), or you can build via EAS Cloud Build:
```bash
cd lantern/mobile
npx eas-cli build --platform android --profile preview
```

---

## Run With the Live Fine-Tuned Distil Labs AI Model (100% Local Offline)

By default on desktop web, without a local LLM running, the app uses fast deterministic offline keyword routing over all 50 cards (on the compiled Android APK, native `llama.rn` runs on-device automatically). To route browser queries through our **live fine-tuned Distil Labs `SmolLM2-135M-Instruct` + `adapter-v2.gguf` LoRA model (`95.27%` platform held-out eval accuracy, ~250–320 ms on CPU)**:

### 1. Download the Base Model (~105 MB) & Live Fine-Tuned LoRA Adapter v2 (7.0 MB)
*(Saved into `ml/artifacts/`, which is gitignored.)*

**macOS / Linux:**
```bash
mkdir -p ml/artifacts
curl -fsSL -o ml/artifacts/SmolLM2-135M-Instruct-Q4_K_M.gguf \
  https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/main/SmolLM2-135M-Instruct-Q4_K_M.gguf
curl -fsSL -o ml/artifacts/adapter-v2.gguf \
  https://lantern-api-373656533660.europe-west3.run.app/api/models/2/adapter
```

**Windows (PowerShell):**
```powershell
New-Item -ItemType Directory -Force -Path ml\artifacts | Out-Null
curl.exe -fsSL -o ml\artifacts\SmolLM2-135M-Instruct-Q4_K_M.gguf `
  https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/main/SmolLM2-135M-Instruct-Q4_K_M.gguf
curl.exe -fsSL -o ml\artifacts\adapter-v2.gguf `
  https://lantern-api-373656533660.europe-west3.run.app/api/models/2/adapter
```

### 2. Start `llama-server` Locally (100% Offline on `127.0.0.1:8089`)
```bash
llama-server \
  -m ml/artifacts/SmolLM2-135M-Instruct-Q4_K_M.gguf \
  --lora ml/artifacts/adapter-v2.gguf \
  --host 127.0.0.1 --port 8089 -c 2048 --alias smollm2-135m-lora
```

### 3. Point the Browser App to the Local Model & Verify
Create a gitignored `mobile/.env` file (see [`mobile/.env.example`](mobile/.env.example)):
```env
EXPO_PUBLIC_LOCAL_LLM_URL=http://127.0.0.1:8089
```
Restart `npm run web -- --clear` in `mobile/`, submit a query in **Help**, and check **Info → On-device engine details** to confirm live local LLM routing!

---

## Benchmark Results: Untuned Base vs. Lantern `SLM4` (Live `v2`) vs. Frontier Teacher

### Full 275-Row Held-Out Evaluation (`Base` vs. `SLM4` vs. `GLM-5.3`)

Evaluated on our **275-row held-out test set** ([`ml/data/test.jsonl`](ml/data/test.jsonl), 49/50 canonical emergency cards + 8 out-of-scope queries, blind-reviewed 40/40 = 0% label error). Full breakdown and `SLM1`–`SLM6` ablation history in [`docs/model-benchmark.md`](docs/model-benchmark.md).

| Metric (Held-Out `n = 275`) | Untuned Base<br>(`SmolLM2-135M-Instruct`) | **Lantern `SLM4` (Live `v2`)**<br>(`+ 7.1 MB Distil Labs LoRA`, `T=0` / vLLM) | Frontier Teacher<br>(`zai.glm-5.3-low-thinking`, TE2–TE3 mean) | `SLM4` vs. Frontier |
|---|---:|---:|---:|---|
| **Valid JSON Rate** | `0.0%` | **`100.0%`** / `100.0%` | `100.0%` | **Parity** |
| **Valid Taxonomy IDs Only** | `0.0%` | **`99.27%`** / `97.09%` | `99.64%` | `-0.37 pts` |
| **Primary-Card Hit Rate** | `0.0%` (`0/275`) | **`95.27%`** (`262/275`) / `93.09%` | `99.45%` (`273.5/275`) | **95.8% of frontier** |
| **Top-1 Exact Match** | `0.0%` | **`90.91%`** / `88.73%` | `93.82%` | `-2.91 pts` |
| **Macro Set F1** | `0.0000` | **`0.9018`** / `0.8813` | `0.9028 ± 0.0014` | **99.9% parity** |
| **Exact Card-Set Match** | `0.0%` | **`79.64%`** / `77.09%` | `72.00%` | **`+7.64 pts` higher** |
| **Distil `binary` Exact String** | `0.0%` | **`75.27%`** (vLLM) | `67.82%` | **`+7.45 pts` higher** |
| **ROUGE (Distil vLLM)** | `0.0561` | **`0.9173`** | `0.9205` | **99.7% parity** |
| **LLM-as-a-Judge (ref-free, vLLM)** | `0.0%` | **`85.82%`** | `98.36%` | `-12.54 pts` |
| **Out-of-Scope Rejection (`[]`)** | `0/8` (`0%`) | **`8/8` (`100%`)** | `8/8` (`100%`) | **Parity** |
| **Works 100% Offline** | Yes (unusable) | **Yes (`100.6 MB` base + `7.1 MB` LoRA)** | **No (cloud-only)** | **Offline-ready** |
| **Latency / Per-Query Cost** | ~960–1,117 ms / `$0` | **`~300 ms` / `$0`** | ~1.5–4s / API cost | **Zero cloud cost** |

- **Zero to near-frontier in `7.1 MB`:** Untuned `SmolLM2-135M-Instruct` scores `0%` valid JSON (and outputs a tomato sauce recipe for boiling spaghetti water). A `$0.24` Distil Labs LoRA run (`SLM4`, trained on 5,836 GLM-5.3 distilled rows) reaches **`95.27%` Primary-Card Hit** and **`0.9018` Macro Set F1** (**99.9% of the frontier teacher's `0.9028` F1**), while beating the teacher by **`+7.64 pts`** on exact card-set match (`79.64%` vs `72.00%`).

### Local CPU GGUF Latency Benchmark (`n = 20`, `Q4_K_M` via `llama-server`)

Quantitative offline latency evaluation comparing the untuned quantized base model (`SmolLM2-135M-Instruct-Q4_K_M.gguf`, 134.5M params) against the same base weights hot-swapped with our Distil Labs fine-tuned LoRA adapter via `llama-server` on CPU.

- **Evaluation set:** [`contracts/examples/routing-io.examples.jsonl`](contracts/examples/routing-io.examples.jsonl) (`20` held-out examples: `19` emergencies across 9 categories + `1` out-of-scope query, routed across all `50` canonical `card_id`s)
- **Inference settings:** Exact canonical system prompt (`1,821` chars from [`ml/scripts/build_prompt.py`](ml/scripts/build_prompt.py)), `temperature = 0.0`, `max_tokens = 96`, `n_ctx = 2048`, `1` unmeasured warmup request per server
- **On-device footprint:** `105 MB` one-time base GGUF (`SmolLM2-135M-Instruct-Q4_K_M.gguf`) + `7.0 MB` (`7.38 MB` decimal) OTA LoRA delta (`adapter-v1.gguf`)
- **Distil Labs platform held-out judge score:** **`94.18%`** (`eval_score: 0.9418`)
- **Raw reproducible artifact:** [`ml/eval_results.json`](ml/eval_results.json) (generated by [`ml/scripts/eval_gguf_comparison.py`](ml/scripts/eval_gguf_comparison.py))

| Metric (Held-Out `n = 20`, `Q4_K_M` CPU) | Untuned Base (`SmolLM2-135M-Instruct`) | Distil Labs LoRA v1 (`+ adapter-v1.gguf`) | Delta (Tuned − Base) |
|---|---:|---:|---:|
| **Valid JSON %** | `0.0%` (0/20) | **`100.0%`** (20/20) | **+100.0 pp** |
| **Valid Taxonomy IDs Only %** | `0.0%` (0/20) | **`100.0%`** (20/20) | **+100.0 pp** |
| **Primary Card Hit %** | `0.0%` (0/20) | **`95.0%`** (19/20) | **+95.0 pp** |
| **Top-1 Exact %** | `0.0%` (0/20) | **`90.0%`** (18/20) | **+90.0 pp** |
| **Exact Set Match %** | `0.0%` (0/20) | **`75.0%`** (15/20) | **+75.0 pp** |
| **Macro Set F1 %** | `0.0%` | **`87.5%`** | **+87.5 pp** |
| **Mean Latency (ms)** | `959.7 ms` | **`324.6 ms`** | **-635.1 ms** |
| **Median Latency (ms)** | `1116.5 ms` | **`316.6 ms`** | **-799.9 ms** |
| **P95 Latency (ms)** | `1302.3 ms` | **`424.7 ms`** | **-877.6 ms** |
| **Distil Labs Held-Out Judge Score** | — | **`94.18%`** (`0.9418`) | Platform held-out eval |

**Why fine-tuning matters at 135M parameters:**
- **Zero-shot base failure:** Without Distil Labs fine-tuning, `SmolLM2-135M-Instruct-Q4_K_M` ignores the strict JSON schema on every query (`0/20` valid JSON), emitting conversational prose, prompt echoes, or repetition loops that hit the 96-token limit (`1116.5 ms` median latency).
- **Fine-tuned LoRA v1 reliability & speed:** Adding the `7.0 MB` LoRA adapter brings schema compliance and taxonomy grounding to **`100.0%`** (`0` hallucinated `card_id`s), **`95.0%`** Primary Card Hit (`19/20`), **`87.5%`** Macro Set F1, clean out-of-scope rejection (`"what is a good recipe for tomato soup"` → `{"card_ids": []}` in `154.4 ms`), and **3.5x faster median CPU latency** (`316.6 ms` vs `1116.5 ms`) because outputs stop cleanly in 8–27 tokens.

### Reproduce This Benchmark Locally
`ml/eval_results.json` records our held-out CPU comparison for **LoRA v1** (`94.18%`), while live Cloud Run currently serves **LoRA v2** (`95.27%`). With `llama-server` running on `127.0.0.1:8089` (using `adapter-v1.gguf` for exact v1 parity, or `adapter-v2.gguf` from step 2 above to benchmark live v2), launch an untuned base server on `127.0.0.1:8091` (no `--lora`) and run the comparison script:

```bash
# Terminal 1 (temporary untuned base server — stop when done)
llama-server \
  -m ml/artifacts/SmolLM2-135M-Instruct-Q4_K_M.gguf \
  --host 127.0.0.1 --port 8091 -c 2048 --alias smollm2-135m-base

# Terminal 2 (run evaluation and regenerate ml/eval_results.json)
python ml/scripts/eval_gguf_comparison.py \
  --base-url http://127.0.0.1:8091 \
  --tuned-url http://127.0.0.1:8089 \
  --out ml/eval_results.json
```

---

## Hosted Backend API (Public Read Endpoints)

The FastAPI backend is deployed on Google Cloud Run (`https://lantern-api-373656533660.europe-west3.run.app`). All sensitive partner/admin keys stay strictly on Cloud Run — the mobile app only calls public read-only sync routes:

```bash
# Backend + database health
curl https://lantern-api-373656533660.europe-west3.run.app/health

# Incremental card & model delta sync (what the app calls)
curl "https://lantern-api-373656533660.europe-west3.run.app/api/sync?cards_version=0&adapter_version=0"

# Latest fine-tuned Distil Labs LoRA release metadata
curl https://lantern-api-373656533660.europe-west3.run.app/api/models/latest
```

---

## System Architecture

Lantern separates **continuous cloud knowledge & model training** (left), **lightweight delta sync when online** (middle), and **100% offline emergency execution on the phone** (right). During an emergency or blackout, the right-hand zone runs completely standalone with zero network calls.

```mermaid
flowchart LR
    subgraph cloud["1. Cloud Backend & Training (Continuous)"]
        direction TB
        Cron["Cloud Scheduler (every 6h)\n+ Tavily Web Scanner"] -->|"Authoritative guidelines\n& breaking hazards"| Gemini["Gemini 4 Neon\nNews Alert Card Synthesis\n(7-day auto-expiry TTL)"]
        Gemini -->|"Schema-validated cards"| PG[("ClickHouse Managed Postgres\n50 Core + Live News Cards,\nSync Log & LoRA Binaries")]
        Distil["Distil Labs\nGLM-5.3 Distillation ->\nSmolLM2-135M LoRA (SLM4)"] -->|"7.1 MB F16 GGUF\n(95.27% primary hit)"| PG
        PG <--> API["Google Cloud Run (FastAPI)\nAuto-deployed via Cloud Build"]
        Aikido["Aikido Security (0 open issues)\nSAST, SCA, Secrets & AI Pentest"] -.->|"Hardens API, repo & container"| API
    end

    subgraph sync["2. Online Sync (Only When Signal Exists)"]
        direction TB
        Delta["Incremental Sync\nGET /api/sync\nCard Deltas + 7.1 MB LoRA\n(SHA-256 verified)"]
        BaseCDN["One-Time Base Download\nSmolLM2-135M Q4_K_M\n(~100.6 MB cached once)"]
    end

    subgraph offline["3. On-Device Execution (100% Offline / Airplane Mode)"]
        direction TB
        Input["Voice or Text Input\n(On-device STT / Keyboard)"] --> Router["llama.rn On-Device Router\n135M Base + 7.1 MB LoRA\n+ GBNF Grammar (~300 ms)"]
        Router -->|"Strict JSON card_ids\n(Zero AI hallucination)"| Trees["SQLite Knowledge Pack\n50+ Deterministic Decision Trees,\nCPR Timers & 84-POI Berlin Map"]
        Trees --> Voice["Gradium Phonon 31M\nOffline Voice Readout\n+ 112 / 911 Emergency Call"]
    end

    API -->|"HTTPS (zero keys in app)"| Delta
    Delta -->|"Updates cards & hot-swaps LoRA"| Trees
    Delta -->|"Hot-swaps LoRA adapter"| Router
    BaseCDN -->|"Cached once on device"| Router
```

### On-Device Offline Voice-to-LLM Pipeline (`mobile/`)

Lantern runs a 2-stage, 100% offline **Voice-to-LLM-to-Tree** pipeline in Airplane Mode with zero runtime network dependencies:

1. **Offline Voice Input (`src/speech/sttAdapter.ts`):** Uses `expo-speech-recognition` with on-device recognition on Android 13+/iOS (biased with 30 emergency medical/hazard terms via `voiceHelpers.ts`), falls back cleanly to the Web Speech API in desktop browsers and calm keyboard dictation in Expo Go, streams a live transcript pill on `HelpHomeScreen`, and aborts immediately when opening the `112` call modal, switching tabs, or pressing Android hardware Back.
2. **Hardened Native Android LLM (`src/engine/llamaRnAdapter.ts`, `nativeModelManager.ts`, `routerGrammar.ts`):**
   - Runs `SmolLM2-135M-Instruct-Q4_K_M.gguf` + hot-swappable `adapter-v2.gguf` LoRA (`adapter-vN.gguf` OTA) on CPU-only `arm64-v8a` (`n_threads: 4`, `n_ctx: 1024`, `no_gpu_devices: true`, `use_mmap: true`, `ctx_shift: false`).
   - Enforces valid catalog JSON at token-sampling time via a dynamic **GBNF strict taxonomy grammar** (`buildLanternRouterGbnf`, synchronized automatically when cards update) paired with our **hybrid lexical guardrail** (`appLogic.ts`).
   - Keeps the ~569-token system prompt warm with **persistent KV prefix caching** (1-token startup warmup and `clearCache(false)` invalidation on LoRA hot-swap).
   - Verifies downloads before swapping into place using **streaming 256 KB SHA-256** (`Sha256Hasher`), **4-byte `"GGUF"` magic checks**, and free-storage checks, with **Node 22.12.0** + `ORG_GRADLE_PROJECT_rnllamaBuildFromSource=false` prebuilt native linking in `mobile/eas.json`.
3. **Verified Decision Tree & Voice Readout:** Opens only schema-validated `EmergencyPlanCard` trees from SQLite (`DecisionTreeScreen`) with optional offline voice readout (**Gradium Phonon 31M** WASM in desktop browsers; offline device speech via `expo-speech` in the Android APK and Expo Go).

---

## Directory Setup & Architectural Decisions

This repository is structured as a **single contract-first monorepo** designed for **4 teammates working in parallel during a 48-hour hackathon** with minimal merge conflicts.

```text
lantern/
├── contracts/                  # Frozen shared schemas, canonical taxonomy & OpenAPI spec
│   ├── card.schema.json        # JSON Schema (Draft 2020-12) for cards & decision trees
│   ├── taxonomy.json           # Canonical list of 50 English first-response card_ids
│   ├── sync.openapi.yaml       # REST API contract for incremental sync & admin endpoints
│   └── examples/               # Sample sync, model-release, Tavily, telemetry & routing fixtures
├── data/                       # Curated English emergency cards & validator
│   ├── seed-cards/             # One JSON file per canonical card_id
│   └── scripts/validate_cards.py
├── ml/                         # Distil Labs training pipeline + LoRA-to-GGUF export
│   ├── distil/                 # config.yaml & job_description.json
│   └── scripts/export_lora_gguf.sh
├── server/                     # FastAPI backend, ClickHouse DDL & continuous update worker
│   ├── app/                    # main.py (API), auth.py (X-Admin-Key), store.py (ClickHouse + fallback)
│   ├── db/001_init.sql         # ClickHouse schema (cards, releases, ingest, telemetry, devices, runs)
│   ├── workers/                # 4-stage pipeline: tavily_scanner -> card_updater -> retrain_trigger -> notifier
│   └── Dockerfile              # Hardened non-root container (Aikido-friendly & Cloud Run ready)
├── AGENTS.md                   # Agent context: architecture, canonical router system prompt & UI guardrails
├── mobile/                     # React Native (Expo) Android/iOS OLED Dark/Light app + offline engine + SQLite + llama.rn hook
│   ├── App.tsx                 # Root shell (3-tab Help / Guides / Info nav, Offline Berlin Map, Android hardware back, EmergencyCallModal)
│   ├── DESIGN_LANGUAGE.md      # Full design system tokens, typography, ergonomics & UI-agent prompt
│   └── src/                    # ui/ (theme, screens, components), engine/ (router, decisionTree, systemPrompt), storage/, types/
├── infra/                      # Local Docker Compose (ClickHouse + Server)
└── .github/workflows/ci.yml    # Automated contract/card validation + Aikido CI hook
```

### Why These Directory & Stack Decisions Were Made

1. **Single Monorepo with Strict Folder Ownership (not multi-repo)**
   - In a 2-day hackathon, multi-repo coordination wastes hours on version drift and broken API shapes.
   - Each teammate owns a separate top-level folder (`mobile/`, `ml/`, `server/`, `data/`+`contracts/`+`.github/`), so everyone can work on parallel branches without stepping on each other's files.

2. **Contract-First `contracts/` Folder Frozen in Hours 0–2**
   - `contracts/taxonomy.json` fixes the canonical kebab-case `card_id` slugs upfront (50 core English first-response situations across 9 categories). This lets **ML** start Distil Labs synthetic data generation immediately without waiting for all 50 decision trees to be authored.
   - `contracts/card.schema.json` enforces a strict decision-tree graph structure (`root_node_id`, typed `question`/`action`/`terminal` nodes, `warning`, `timer_seconds`, `call_emergency_prompt`) so **Mobile** can build the interactive stepper against real seed cards on Hour 1.
   - `contracts/sync.openapi.yaml` locks the incremental sync protocol (`GET /api/sync?cards_version=X&adapter_version=Y`) so **Backend** and **Mobile** integrate cleanly.

3. **Why `data/` Is Separated From `server/` and `mobile/`**
   - Emergency card content is shared by three consumers: the **validator in CI**, the **FastAPI server / ClickHouse loader** (including automatic local fallback when ClickHouse isn't running), and **Mobile** (as Day-1 mock fixtures). Keeping `data/seed-cards/` at the top level avoids duplicating JSON files across folders.

4. **Why Base-Once + LoRA Sync Fits Distil Labs & `ml/`**
   - Distil Labs natively supports `SmolLM2-135M-Instruct` and always outputs a **LoRA adapter** (`model-adapter/` inside `model.tar`), never duplicating the base model weights.
   - Converting the Distil Labs LoRA adapter (`ml/scripts/export_lora_gguf.sh` via `llama.cpp`'s `convert_lora_to_gguf.py`, `lora_r: 64`) keeps each OTA update to **`7.0 MB`** (`7.38 MB` decimal), enabling fast incremental over-the-air model upgrades while the `~105 MB` `SmolLM2-135M-Instruct-Q4_K_M.gguf` base model stays cached on the phone.
   - Binary model weights (`*.gguf`, `*.tar`, `*.safetensors`) are excluded via `.gitignore` so the git repo stays lightweight.
   - *Built-in fallback plan:* If 135M plateaus on 50 classes, Distil Labs supports drop-in small upgrades (`gemma-3-270m-it`, `LFM2.5-350M`, `Qwen3-0.6B`) with zero architectural change.

5. **Why Python + FastAPI for `server/`**
   - Matches `ml/` and `data/scripts/` in one language (Python 3.12), with first-party SDKs for ClickHouse (`clickhouse-connect`), Tavily (`tavily-python`), and JSON Schema validation (`jsonschema`).
   - Includes a seed-file fallback mode so Mobile can run `uvicorn app.main:app` locally even before ClickHouse is provisioned.

6. **Why ClickHouse for `server/db/`**
   - `ReplacingMergeTree(version)` on `cards` makes incremental mobile sync trivial (`WHERE version > client_version`).
   - `model_releases` tracks every Distil Labs LoRA release, its evaluation score, compatible card version, system prompt, and SHA-256 checksum.
   - `knowledge_ingest` stores Tavily scan discoveries and review status, while `triage_telemetry` captures anonymized offline triage logs synced back when online to close the Distil Labs retraining loop.

7. **Why React Native (Expo Dev Build) + `llama.rn` for `mobile/`**
   - `llama.rn` wraps `llama.cpp` natively on iOS and Android and supports loading a base `.gguf` model together with a dynamically hot-swapped LoRA `.gguf` adapter completely offline.
   - `expo-sqlite` caches synced cards locally and provides an **FTS5 keyword fallback** alongside the LLM so responders never hit a dead end if the model outputs an unknown ID.

8. **Why Hardened Docker + `.github/workflows/ci.yml` for Aikido Security**
   - Emergency guidance must be tamper-resistant: `server/Dockerfile` runs as a dedicated non-root user on a minimal `python:3.12-slim` image, SHA-256 checksums verify synced adapters, and `.github/workflows/ci.yml` validates schemas/trees on every PR alongside **Aikido Security** (SAST, SCA dependency scanning, secret scanning, and Dockerfile/container checks).

---

## 4-Person Hackathon Ownership

| Teammate | Role | Primary Folders | Day-1 Unblocked Start |
|---|---|---|---|
| **Person 1** | Mobile & On-Device Inference | `mobile/` | Load stock `SmolLM2-135M-Instruct-Q4_K_M.gguf` + `data/seed-cards/` |
| **Person 2** | ML & Distil Labs Pipeline | `ml/` | Start Distil Labs synthgen & training from `contracts/taxonomy.json` |
| **Person 3** | Backend, ClickHouse & Tavily | `server/`, `infra/` | Build ClickHouse queries + Tavily scanner against `contracts/sync.openapi.yaml` |
| **Person 4** | Emergency Cards, Aikido & Demo | `data/`, `contracts/`, `.github/` | Author remaining 45 cards, connect Aikido Security, build demo flow |

---

## Quickstart

### 1. Environment Setup
```bash
cp .env.example .env
# Fill in CLICKHOUSE_*, TAVILY_API_KEY, and DISTIL_API_KEY
```

### 2. Validate Contracts & Emergency Cards
```bash
python3 data/scripts/validate_cards.py
```

### 3. Run Backend + ClickHouse Locally
```bash
# Option A: Full stack with local ClickHouse
docker compose -f infra/docker-compose.yml up --build

# Option B: FastAPI standalone (auto-falls back to data/seed-cards/*.json)
cd server
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Verify:
- Health: `curl http://localhost:8000/health`
- Delta sync: `curl "http://localhost:8000/api/sync?cards_version=0&adapter_version=0"`
- Trigger Tavily scan: `curl -X POST http://localhost:8000/api/tavily/scan -H "Content-Type: application/json" -H "X-Admin-Key: $ADMIN_API_KEY" -d '{"topic":"updated CPR guidelines"}'`

### 4. Bootstrap Mobile App (Person 1)
See [`mobile/README.md`](mobile/README.md) for Expo Dev Build + `llama.rn` setup.

### 5. Train & Export LoRA Adapter (Person 2)
See [`ml/README.md`](ml/README.md) for Distil Labs workflow and `ml/scripts/export_lora_gguf.sh`.

### 6. Connect Aikido Security (Person 4)
1. Link this GitHub repo in the Aikido Security dashboard (enables SAST, SCA, secrets, IaC, and Dockerfile scanning on every PR).
2. Enable PR gating on `master` and resolve all findings before demo freeze.

---

## 48-Hour Hackathon Milestones

- **Hours 0–2:** Freeze `contracts/`, provision ClickHouse Cloud (or Docker), connect repo to Aikido.
- **Hours 2–8:** Parallel build across all 4 tracks (offline base model on phone, Distil Labs v1 run, ClickHouse + Tavily API live, 50 validated cards).
- **Hours 8–12 (Checkpoint #1):** Convert Distil Labs `model.tar` -> `adapter-v1.gguf`, sync to phone, turn on **Airplane Mode**, verify end-to-end routing -> decision tree.
- **Hours 12–20:** Distil Labs v2 iteration (`adapter-v2.gguf` hot-swap demo), live Tavily discovery -> new card v2 -> phone delta sync, green Aikido dashboard.
- **Hours 20–24:** Code freeze, pre-cache demo devices, rehearse Airplane Mode stage demo.

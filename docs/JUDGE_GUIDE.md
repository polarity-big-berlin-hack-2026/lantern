# Lantern — Complete Judge & User Guide

Welcome! This guide gives judges and testers **zero-friction access** to **Lantern** — our offline-first mobile emergency assistant powered by a fine-tuned **Distil Labs** small language model (`SmolLM2-135M-Instruct` + `7.0 MB` hot-swappable LoRA adapter) and **50 human-authored, deterministic clinical decision trees**.

> **Zero API keys, zero accounts, and zero login screens are required.** Everything works out of the box, and once initialized on Android, the entire experience runs **100% offline in Airplane Mode**.

> **Safety Disclaimer:** Lantern is a hackathon prototype built for first-response decision support. It is not a substitute for professional medical care or emergency services. Always call **112 / 911 / 999** in life-threatening emergencies.

---

## 1. Choose How to Run Lantern (3 Zero-Friction Options)

| Option | Best For | Time to Start | On-Device 135M Distil Labs LLM? | Works in Airplane Mode? |
|---|---|---:|---|---|
| **Option 1: Android APK (Recommended)** | Judges with any 64-bit Android phone | ~2 min | **Yes — Native C++ `llama.rn` on phone** | **Yes (100% offline)** |
| **Option 2: Web Browser (Laptop)** | Instant evaluation on macOS / Windows / Linux (no phone needed) | ~60 sec | Optional via local `llama-server` (built-in offline search otherwise) | **Yes** (incl. Gradium Phonon 31M WASM voice) |
| **Option 3: Expo Go (iOS / Android)** | Quick preview on iPhone without compiling native iOS | ~2 min | Deterministic offline search fallback *(Expo Go lacks native `llama.rn` C++)* | **Yes** (after initial JS load) |

---

## 2. Option 1 (Recommended): Install & Test the Ready-to-Use Android APK

### Step A — Download the APK
Open this link on your Android phone (or download on your computer and transfer to Android):

- **Direct 1-Tap APK Download:**  
  **https://github.com/polarity-big-berlin-hack-2026/lantern/releases/latest/download/Lantern-android-arm64.apk**
- **GitHub Releases Page (with SHA-256 checksum):**  
  **https://github.com/polarity-big-berlin-hack-2026/lantern/releases/latest**

*(Compact `~30–35 MB` `arm64-v8a` release APK, R8-optimized and digitally signed.)*

### Step B — Sideload on Android (Takes ~30 Seconds)
1. Tap the downloaded **`Lantern-android-arm64.apk`** file in your notification shade or **Files / Downloads** app.
2. If Android says *"For your security, your phone currently isn't allowed to install unknown apps from this source"*:
   - Tap **Settings** → toggle **Allow from this source** ON → tap **Back** → tap **Install**.
3. If **Google Play Protect** displays *"Unsafe app blocked"* or *"Unrecognized app developer"* (standard Android warning for any sideloaded hackathon APK not published on the Google Play Store):
   - Tap **More details** → **Install anyway**.
4. Tap **Open** once installation completes.

### Step C — One-Time First-Launch Setup (While Online, ~15–30 Seconds)
When you open Lantern for the first time with Wi-Fi or mobile data ON:
1. All **50 emergency guides**, **84 Berlin offline blackout map locations**, **emergency numbers**, and **FM radio frequencies** are already bundled inside the APK and usable immediately.
2. In the background, Lantern automatically connects to our hosted Google Cloud Run backend (`https://lantern-api-373656533660.europe-west3.run.app`) and downloads:
   - **Base Model (downloaded once):** `SmolLM2-135M-Instruct-Q4_K_M.gguf` (`~105 MB`)
   - **Distil Labs Fine-Tuned LoRA Adapter (OTA):** `adapter-v2.gguf` (`7.0 MB`, **`95.27%`** held-out eval accuracy, streaming SHA-256 + GGUF header verified)
3. **Verify download completion:**
   - Tap the **`Info`** tab (bottom right).
   - Scroll down and tap **`On-device engine details`** to expand it.
   - Watch the progress bar until the status turns green:  
     **`On-device AI ready · LoRA v2 (Airplane-Mode ready)`**  
     and **`Routing engine`** shows **`SmolLM2-135M · On-Device (v2)`**.
4. *(Optional — Recommended for Offline Voice Input on Android 13+)*:
   - Inside **`Info → On-device engine details`**, if you see **`Download Offline Voice Pack (en-US)`**, tap it once while online so Android downloads Google's on-device speech recognition pack.
   - Once installed, **`Voice input`** updates to **`On-Device Offline (Android)`** and the home screen shows **`Tap to speak · Offline`**.

### Step D — Turn ON Airplane Mode!
Pull down Android Quick Settings and enable **Airplane Mode** (ensure **Wi-Fi is OFF** and **Mobile Data is OFF**).  
Everything in Section 5 below now runs **100% locally on your phone with zero network access**.

---

## 3. Option 2: Run in Any Desktop Browser in 60 Seconds (No Android Phone Needed)

Lantern renders inside an interactive portrait phone frame (`AndroidSimulatorFrame`) on desktop browsers and runs **Gradium Phonon 31M** text-to-speech 100% locally in WebAssembly with zero API keys.

### Prerequisites
- **Node.js 18+** (Node 22 recommended) and `npm`

### Launch Commands
```bash
git clone https://github.com/polarity-big-berlin-hack-2026/lantern.git
cd lantern/mobile
npm install
npm run web
```
Open **`http://localhost:8081`** in **Chrome, Edge, or Safari**.

- **Gradium Phonon 31M Offline Voice:** Automatically preloads the quantized `q8` Phonon 31M model in a Web Worker and caches it in the browser Cache API. Open any emergency guide and tap **Listen** (or the speaker icon for **Auto-read**) to hear local streaming voice synthesis.
- **Simulate Offline / Airplane Mode in Browser:** Open Chrome DevTools (`F12`) → **Network** tab → switch throttling to **Offline**. Lantern continues routing, rendering all 50 guides, speaking steps via cached Phonon 31M, and navigating the 84-POI Berlin offline map!

### *(Optional)* Attach the Live Fine-Tuned Distil Labs 135M LoRA Model to the Browser App
By default, the web app uses fast deterministic offline routing. To route browser queries through the live fine-tuned **Distil Labs `SmolLM2-135M-Instruct` + `adapter-v2.gguf`** (`95.27%` eval score) locally via [`llama.cpp` (`llama-server`)](https://github.com/ggml-org/llama.cpp/releases):

1. Download the base model (~105 MB) and live LoRA v2 adapter (7.0 MB) into `ml/artifacts/` (gitignored):
   ```bash
   # macOS / Linux (run from repo root)
   mkdir -p ml/artifacts
   curl -fsSL -o ml/artifacts/SmolLM2-135M-Instruct-Q4_K_M.gguf \
     https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/main/SmolLM2-135M-Instruct-Q4_K_M.gguf
   curl -fsSL -o ml/artifacts/adapter-v2.gguf \
     https://lantern-api-373656533660.europe-west3.run.app/api/models/2/adapter
   ```
   ```powershell
   # Windows PowerShell (run from repo root)
   New-Item -ItemType Directory -Force -Path ml\artifacts | Out-Null
   curl.exe -fsSL -o ml\artifacts\SmolLM2-135M-Instruct-Q4_K_M.gguf `
     https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/main/SmolLM2-135M-Instruct-Q4_K_M.gguf
   curl.exe -fsSL -o ml\artifacts\adapter-v2.gguf `
     https://lantern-api-373656533660.europe-west3.run.app/api/models/2/adapter
   ```
2. Start `llama-server` locally on port `8089` (100% offline):
   ```bash
   llama-server \
     -m ml/artifacts/SmolLM2-135M-Instruct-Q4_K_M.gguf \
     --lora ml/artifacts/adapter-v2.gguf \
     --host 127.0.0.1 --port 8089 -c 2048 --alias smollm2-135m-lora
   ```
3. Create `mobile/.env` with:
   ```env
   EXPO_PUBLIC_LOCAL_LLM_URL=http://127.0.0.1:8089
   ```
4. Restart the web app with `npm run web -- --clear` inside `mobile/`.

---

## 4. Option 3: Quick Preview on iPhone or Android via Expo Go

```bash
cd lantern/mobile
npm install

# Private Wi-Fi:
npm start

# Conference / hackathon Wi-Fi (bypasses client isolation):
npx expo start --tunnel
```
Scan the QR code with **Expo Go** (App Store / Google Play).  
*Note: Expo Go does not include custom C++ native modules (`llama.rn` or on-device `expo-speech-recognition`), so it gracefully uses Lantern's deterministic offline search, keyboard dictation, and OS voice readout. For the full native on-device 135M LLM + offline voice experience, use **Option 1 (Android APK)**.*

---

## 5. 3-Minute Judge Walkthrough (What to Test!)

Use this checklist to evaluate every core capability of Lantern — ideally **with Airplane Mode ON** after Step 1!

### Walkthrough 1 — Voice & Text Emergency Triage (`Help` Tab)
On the **`Help`** tab, either tap the **large blue microphone button** and speak, or type into **`Describe your situation…`** and tap the blue arrow:

| Test Scenario | Exact Prompt to Speak or Type | Expected Result |
|---|---|---|
| **1. Cardiac Arrest (CPR + Timer)** | `my dad just collapsed on the kitchen floor he isnt waking up and hes only making weird gasping noises` | Routes to **Unresponsive Adult / Cardiac Arrest (CPR & AED)** → shows inline red **Call 112** pill, interactive decision branches, and a live **2:00 CPR countdown timer**. |
| **2. Thermal Burns (Demo Hook)** | `spilled boiling spaghetti water on myself` | Routes to **Thermal Burns & Scalds** in ~300 ms *(whereas untuned `SmolLM2-135M` fails with 0% JSON and rambles into recipes/loops)*. |
| **3. Severe Allergy (Anaphylaxis)** | `friend stung by wasp throat feels tight hives all over chest dizzy` | Routes to **Anaphylaxis / Severe Allergic Reaction** with EpiPen/epinephrine decision steps and safety warnings. |
| **4. Multi-Emergency Routing** | `found roommate passed out on couch blue lips barely breathing tiny pupils needle nearby` | Matches **2 cards simultaneously** (**Suspected Opioid Overdose (Naloxone / Narcan)** + **Unresponsive Adult / Cardiac Arrest (CPR & AED)** on the on-device LLM; desktop offline search pairs Opioid Overdose with **Unconscious but Breathing (Recovery Position)**) with horizontal **multi-card switcher pills** at the top! |
| **5. Stroke (FAST Assessment)** | `grandmas left side of face is drooping she cant lift her arm and her words make no sense` | Routes to **Suspected Stroke (FAST)** with clear step-by-step triage. |
| **6. Non-Emergency Safety Guard** | `what is a good recipe for tomato soup` | Model returns `{"card_ids": []}` → zero hallucination, zero error message, cleanly opens the **Guides** browse screen. |

### Walkthrough 2 — Interactive Decision Trees, Voice Readout & Safety Controls
Once inside any emergency card (e.g., **Unresponsive Adult / Cardiac Arrest (CPR & AED)**):
1. **Voice Readout:** Tap **`Listen`** on the step card to hear the step read aloud offline, or toggle the **speaker icon** in the top-right bar to enable **Auto-read** for hands-free progression.
2. **Branching & Timeline:** Tap a large thumb-sized decision option (`52–54 px` height with haptics). Notice the green **`1 previous step`** collapsible bar appears at the top — expand it and tap any completed step to jump directly back, or use **`Undo`** / **`Reset`**.
3. **Built-In Timer:** Advance to a timed step (e.g., CPR compressions or burn cooling) and tap **`Start`** / **`Pause`** / **`Restart`** (or the circular refresh icon to reset) on the `tabular-nums` countdown timer.
4. **Safety Guardrails:**
   - Expand **`Do Not`** at the bottom of the card to view critical contraindications.
   - Check the **`Source:`** citation line (AHA, ERC, Red Cross, BBK, WHO, etc.).
   - Notice the **Neuro-Symbolic Guarantee:** the LLM *only* outputs JSON `card_ids` constrained by a GBNF grammar — it **never** generates free-form medical advice.
5. **Always-Reachable `112` Modal:** Tap the red **`112`** pill in the persistent top-right header (or any per-step inline **`Call 112`** pill). A calm confirmation sheet appears (`Dial 112 Now` / `Cancel`) so accidental taps never place unintended calls.
6. **OLED Dark / Daylight Light Toggle:** Tap the **moon / sun pill** in the top-left header. Default `#000000` true OLED black conserves battery during blackouts; Daylight Light ensures readability outdoors.

### Walkthrough 3 — Search & Filter All 50 Offline Guides (`Guides` Tab)
1. Tap the **`Guides`** tab (bottom center).
2. Browse all **50 curated guides** or filter using the horizontal category pills across **9 emergency domains**:  
   *Cardiac & Breathing · Trauma & Bleeding · Medical Emergencies · Heat & Cold · Poison & Bites · Fire, Gas & Electrical · Natural Disasters · Water Rescue · Safety & Crisis*
3. Try messy or partial offline search terms (e.g., `bleed`, `epipen`, `choking`, `frost`, `gas`) — powered by local synonym expansion and stemming with zero network calls.

### Walkthrough 4 — Offline Berlin Blackout Map, Crisis Numbers & Radio (`Info` Tab)
1. Tap the **`Info`** tab (bottom right).
2. **Offline Berlin Blackout Map:** Tap the top **`Offline Map`** hero preview card (`Offline · 84 places`):
   - **Bundled Dual-Theme Basemap:** Pan and pinch/zoom across Berlin completely offline (switches automatically between dark and light maps when you toggle the header theme!).
   - **Filter 5 Life-Safety Categories (84 Verified POIs):**
     - **26 Manual Groundwater Street Pumps** (*Notwasserbrunnen / Straßenbrunnen* — work with zero grid power)
     - **20 Info Hubs** (*Katastrophenschutz-Leuchttürme* & 24/7 *Berliner Feuerwehr* stations for BOS 112 radio relay)
     - **13 Warming & Emergency Shelters** (*Kältehilfe / Wärmestuben / Notunterkünfte*)
     - **14 24/7 Hospital Emergency Rooms** (diesel backup generators — Charité, Vivantes, Bundeswehrkrankenhaus, etc.)
     - **11 Power & Pharmacies** (extended-hours station pharmacies for insulin/cold-chain aid & backup-power rail hubs)
   - **Switch Area or Use GPS:** Tap **`Near: Neukölln · Delta Campus / CODE · Change`** to pick from **18 Berlin areas** (across all **12 districts**) or tap **`Use GPS (Offline)`**.
   - **Nearest-to-You Quick Cards & List View:** Tap the **Map / List** toggle in the top right, or tap any pin / nearest card to see walking minutes, compass bearing, services, blackout notes, and a direct **`Open guide`** link into the matching first-aid decision tree!
3. **Blackout & Emergency Numbers:** Back on **`Info`**, inspect the 7 verified Berlin numbers (`112` Fire/Ambulance, `110` Police, `116 117` Medical On-Call, `030 19240` Charité Poison Control, `0800 211 25 25` Stromnetz Berlin, `030 7872 72` GASAG Gas Leak, `0800 292 75 87` Berliner Wasserbetriebe).
4. **Emergency & Gov Radio:** View official generator-backed FM & DAB+ crisis frequencies (`rbb24 Inforadio 93.1 MHz`, `rbb 88.8`, `Deutschlandfunk 97.7 MHz`, `Deutschlandfunk Kultur 89.6 MHz`).
5. **Knowledge Pack Sync & On-Device Engine Details:**
   - Tap **`Update Knowledge Pack`** (when online) to verify live HTTPS delta sync from Google Cloud Run + ClickHouse Managed Postgres.
   - Expand **`On-device engine details`** to inspect the active routing engine, adapter accuracy & size (`95.3% · 7.0 MB`), voice readout engine, offline voice input status, and cached model controls (`Download offline AI` / `Retry download` / `Remove cached AI`).

---

## 6. Verifying Live Backend, Benchmarks & Security (Technical Judges)

### Live Public Read Endpoints (Zero API Keys Needed)
```bash
# 1. Backend & managed database health
curl -s https://lantern-api-373656533660.europe-west3.run.app/health

# 2. Latest fine-tuned Distil Labs LoRA release metadata (adapter v2 · 95.27%)
curl -s https://lantern-api-373656533660.europe-west3.run.app/api/models/latest

# 3. Incremental mobile Knowledge Pack delta sync (cards + tombstones + model release)
curl -s "https://lantern-api-373656533660.europe-west3.run.app/api/sync?cards_version=0&adapter_version=0" | head -c 500
```

### Automated Verification Suites (Run Locally in < 10 Seconds)
```bash
# Mobile offline backend, 20 routing benchmarks, GBNF grammar, SHA-256, voice & 84-POI map checks (10/10)
cd mobile && npm run typecheck && npm run verify:backend

# Emergency card JSON Schema & decision-tree graph integrity (all 50 cards)
python3 data/scripts/validate_cards.py

# ML routing dataset validation
python3 ml/scripts/validate_dataset.py
```

### Quantitative Benchmark Summary (Distil Labs Fine-Tuning Proof)
Full reproducible raw artifact: [`ml/eval_results.json`](../ml/eval_results.json) (generated by [`ml/scripts/eval_gguf_comparison.py`](../ml/scripts/eval_gguf_comparison.py)).

| Metric (`SmolLM2-135M-Instruct-Q4_K_M`, CPU, `n = 20` held-out) | Untuned Base | + 7 MB Distil Labs LoRA (v1 bench) | Improvement |
|---|---:|---:|---:|
| **Valid JSON %** | `0.0%` (0/20) | **`100.0%`** (20/20) | **+100.0 pp** |
| **Valid Taxonomy IDs Only %** | `0.0%` (0/20) | **`100.0%`** (20/20) | **+100.0 pp** |
| **Primary Card Hit %** | `0.0%` (0/20) | **`95.0%`** (19/20) | **+95.0 pp** |
| **Median CPU Latency** | `1,116.5 ms` | **`316.6 ms`** | **3.5× faster** |
| **Distil Labs Held-Out Judge Score (v1 → live v2)** | — | **`94.18%` → `95.27%`** | Continuous OTA LoRA upgrade |

### Privacy & Security Highlights (Aikido-Hardened)
- **Zero raw user health text leaves the device:** Optional anonymized telemetry hashes queries locally with FIPS 180-4 SHA-256 (`query_sha256` only) and enforces a strict 6-field allowlist.
- **Cryptographic model verification:** Base and LoRA `.gguf` downloads verify HTTPS-only origins, `content-length`, 4-byte `"GGUF"` magic headers, and chunked 256 KB streaming SHA-256 checksums on `.tmp` files before atomic swap.
- **Zero client secrets:** All partner credentials (Tavily, Distil Labs, Gemini, database) stay strictly server-side on Google Cloud Run.

---

## 7. Troubleshooting FAQ

| Issue | Fix |
|---|---|
| **Android blocks APK install ("Unknown apps")** | Tap **Settings** in the prompt → enable **Allow from this source** for Chrome or Files → go back and tap **Install**. |
| **Google Play Protect says "Unrecognized developer / Unsafe app"** | Standard warning for sideloaded hackathon APKs not distributed via Play Store. Tap **More details → Install anyway**. You can also verify the file against `Lantern-android-arm64.apk.sha256` on the GitHub Release page. |
| **Android says "App not installed / not compatible with your phone"** | The release APK targets **`arm64-v8a`** (64-bit ARM) to stay compact (~30–35 MB). Use any modern 64-bit Android phone, or run **Option 2 (Desktop Browser)** / **Option 3 (Expo Go)** on 32-bit devices or x86 emulators. |
| **Updating an older APK says "package conflicts with an existing package"** | Uninstall any previously installed Lantern APK first, then install the new release APK cleanly. |
| **On-device AI download fails on venue/captive Wi-Fi** | Ensure your browser has completed any Wi-Fi captive-portal login, verify you have at least `160 MB` free storage, then open **Info → On-device engine details** and tap **Retry download**. Note: all 50 emergency guides and the 84-POI offline map still work immediately even before the LLM downloads! |
| **Voice button says offline speech pack needed in Airplane Mode** | Go online briefly → open **Info → On-device engine details** → tap **Download Offline Voice Pack (en-US)**. Once Android finishes installing English (US), voice input works 100% offline. You can always type or use your keyboard's built-in mic too. |
| **Browser Phonon 31M voice or mic in DevTools Offline mode** | Wait while online (in a normal non-Incognito tab so the Cache API persists) until **Info → On-device engine details → Voice readout** shows **`Gradium Phonon 31M (Offline · q8 · ...)`** before toggling DevTools Offline; browsers also require a click/tap before playing Web Audio and fall back cleanly to `Device Voice (Phonon fallback)` if WASM/Cache API is blocked. Note that Chrome/Edge Web Speech mic needs internet — type into `Describe your situation…` in DevTools Offline mode (native offline voice runs in Airplane Mode on the Android APK). |
| **App shows `Offline search` instead of `SmolLM2-135M · On-Device`** | If you are running in **Expo Go** or a **desktop browser**, native C++ `llama.rn` is unavailable and Lantern intentionally uses its deterministic offline router (or optional local `llama-server` on desktop). Install the **Android APK** for native on-device LLM inference. |
| **Want to test a clean re-download of the AI model** | Open **Info → On-device engine details** → tap **Remove cached AI**, then tap **Download offline AI** while online to watch the verified download and LoRA load live. |

# Lantern — 2-Minute Hackathon Demo Video Script & Shot List

**Target duration:** `2:00` (120 seconds, ~225 spoken words at calm clear pace)
**Core message:** *Zero signal. Zero hallucinated medical advice. A 7 MB Distil Labs LoRA turns a 135M phone model into a 94.2%-accurate offline emergency router backed by deterministic clinical decision trees, a dedicated offline emergency map, Gradium Phonon offline voice, ClickHouse Managed Postgres, Tavily, Google Cloud Run, and Aikido Security.*

---

## Beat-by-Beat Storyboard & Voiceover

### 0:00–0:16 · The Problem & Airplane Mode *(16s)*
- **Visuals:**
  - `0:00–0:05`: Dark screen, then a phone switches into **Airplane Mode ON** (`No Signal`) with a subtle footnote on cardiac arrest statistics.
  - `0:05–0:16`: Cut to phone screen with chat window, switch to the **offline status badge**, and start entering by typing *"spilled boiling spaghetti water on myself"*.
- **Voiceover (~45 words):**
  > "About 130,000 people in Germany suffer cardiac arrest outside hospitals each year. Almost half get no CPR: no knowledge, or fear of doing it wrong. In any emergency, we reach for our phone first—but without internet, cloud AI goes silent, exactly when we need it most."

---

### 0:16–0:35 · The Hook & Split-Screen Proof *(19s)*
- **Visuals:**
  - `0:16–0:29`: Split-screen comparison on the exact same `SmolLM2-135M-Instruct-Q4_K_M` base model:
    - **Left (Untuned Base · `0%` JSON · `1,117 ms`):** Prompt *"spilled boiling spaghetti water on myself"* → base model outputs a **tomato sauce recipe / enters a repetition loop** (highlight the recipe/loop visually without needing extra voiceover).
    - **Right (+ 7 MB Distil Labs LoRA · `100%` JSON · `254 ms`):** Immediately outputs `{"card_ids": ["burns-thermal"]}` → opens the reviewed **Thermal Burns** decision tree.
  - `0:29–0:35`: Snap full-screen into the Lantern app.
- **Voiceover (~41 words):**
  > "Running an untuned tiny LLM on your phone is even worse: it rambles or loops. So we built Lantern. With our 7-megabyte Distil Labs adapter on the exact same 135-million-parameter model, it routes straight to the reviewed guide in 250 milliseconds—completely offline."

---

### 0:35–1:05 · Live Airplane-Mode Demo *(30s)*
- **Visuals (1080p zoomed screen recording of Lantern app in Airplane Mode / `AndroidSimulatorFrame`):**
  - `0:35–0:43`: Type *"my dad just collapsed, not waking up, weird gasping"* → routes in ~300 ms to the **step-by-step interactive decision tree** + red **Call 112** banner.
  - `0:43–0:51`: Tap **Listen** → let **Gradium Phonon 31M** read one full step aloud completely offline *(leave a 4–5 second pause without voiceover so judges clearly hear the voice)*.
  - `0:51–0:59`: Tap through 2 decision branches → show the **step timeline** and **2:00 CPR timer**, then switch to the separate **Offline Map** screen showing nearby emergency services (hospitals, pharmacies, shelters, drinking water points) plotted locally with distance/status badges.
  - `0:59–1:05`: Quick cut to **multi-card switcher pills** and **fallback** opening all 50 offline guides cleanly.
- **Voiceover (~56 words):**
  > "Completely offline, the user speaks or types what is happening. An open-weights base model, fine-tuned with a LoRA created on Distil Labs, maps messy text to fifty curated, deterministic first-response decision trees in about three hundred milliseconds. Cards contain useful next steps like CPR timers, Gradium Phonon can read them aloud, and a dedicated offline map shows nearby emergency services."

---

### 1:05–1:28 · Evaluation & Architecture Breakthrough *(23s)*
- **Visuals:**
  - Reproducible GGUF benchmark table (`ml/eval_results.json`, shown for at least 6 seconds):
    - **Untuned `SmolLM2-135M-Q4_K_M`:** `0%` valid JSON · `0%` primary hit · `1,117 ms` median CPU
    - **+ 7 MB Distil Labs LoRA (`adapter-v1.gguf`):** **`100%` valid JSON · `94.2%` accuracy on 275 held-out · `317 ms` median (3.5× faster)**
    - **Frontier Cloud Model:** `[X]%` reference benchmark
  - Simple 2-box graphic: **105 MB Base Model (download once)** + **7 MB LoRA Adapter (hot-swappable OTA, SHA-256)**.
- **Voiceover (~44 words):**
  > "On 275 held-out messages, our fine-tuned adapter reaches 94.2% accuracy with 100% valid JSON, cutting CPU latency by 3.5×. We distilled a frontier teacher on Distil Labs so phones download the 105-megabyte base once, while future updates are just a 7-megabyte adapter."

---

### 1:28–1:49 · Live Sync, Continuous Knowledge & Security *(21s)*
- **Visuals:**
  - `1:28–1:36`: Quick architecture diagram (`Tavily → Google Cloud Run → ClickHouse Managed Postgres → Phone`).
  - `1:36–1:43`: Open **Profile tab** in Lantern → tap **Update Knowledge Pack** → show live `postgres_connected`, `50 guides`, `SmolLM2-135M-Instruct · LoRA v1 (94.2% · 7.0 MB)` synced over HTTPS with zero API keys in the client.
  - `1:43–1:49`: Quick cut of **Aikido Security** + GitHub Actions CI + Cloud Build auto-deploy green checks.
- **Voiceover (~43 words):**
  > "When back online, Lantern syncs card updates and LoRA adapters from Google Cloud Run and ClickHouse Managed Postgres. Tavily tracks official guidelines, Gemini drafts cards for human review, and Aikido Security scans our code and pipeline, while personal health data never leaves the device."

---

### 1:49–2:00 · Closing Punch *(11s)*
- **Visuals:** Lantern home screen + summary card:
  - **100% Offline** · **50 Decision Trees** · **Offline Map** · **105 MB Base + 7 MB LoRA** · **Gradium Phonon 31M**
- **Voiceover (~20 words):**
  > "Zero signal. Zero hallucinated medical advice. 100% private. Lantern—life-saving guidance in your pocket when the internet goes dark."

---

## Pre-Recording Checklist
- [ ] Record at **1080p (16:9)** with the phone / `AndroidSimulatorFrame` zoomed large so headlines & buttons are crisp.
- [ ] Capture system audio so judges actually hear **Gradium Phonon 31M** speaking a step aloud.
- [ ] Pre-stage the live local `llama-server` (`EXPO_PUBLIC_LOCAL_LLM_URL=http://127.0.0.1:8089`) so **Profile → Last match** shows `<card_id> · model · <ms>`.
- [ ] Verify live backend health before hitting record: `curl https://lantern-api-373656533660.europe-west3.run.app/health`.
- [ ] Fill in `[X]%` for the Frontier Cloud Model benchmark on the evaluation slide.
- [ ] Keep total runtime strictly **`≤ 2:00`**.
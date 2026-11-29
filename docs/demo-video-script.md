# Lantern — 2-Minute Hackathon Demo Video Script & Shot List

**Target duration:** `2:00` (120 seconds, ~260–280 spoken words at calm clear pace)
**Core message:** *Zero signal. Zero hallucinated medical advice. A 7 MB Distil Labs LoRA turns a 135M phone model into a 94%-accurate offline emergency router backed by deterministic clinical decision trees, Gradium Phonon offline voice, ClickHouse Managed Postgres, Tavily, Google Cloud Run, and Aikido Security.*

---

## Beat-by-Beat Storyboard & Voiceover

### 0:00–0:20 · Hook — The Boiling Spaghetti Water Disaster *(20s)*
- **Visuals:**
  - `0:00–0:04`: Phone toggles **Airplane Mode ON** (`No Signal`).
  - `0:04–0:13`: Split-screen comparison on the exact same `SmolLM2-135M-Instruct-Q4_K_M` base model:
    - **Left (Untuned Base · `0%` JSON · `1,117 ms`):** Prompt *"spilled boiling spaghetti water on myself"* (or benchmark #8 *"toddler pulled boiling pasta pot onto chest"*) → base model melts down into a **tomato sauce recipe / infinite repetition loop** (`"We need to get the emergency response team to the scene ASAP..."`).
    - **Right (+ 7 MB Distil Labs LoRA · `100%` JSON · `254 ms`):** Instantly outputs `{"card_ids": ["burns-thermal"]}` → opens the crisp **Thermal Burns** decision tree.
  - `0:13–0:20`: Snap full-screen into the Lantern app.
- **Voiceover (~48 words):**
  > "In a subway tunnel, a basement, or a disaster zone, cell signal disappears—and cloud AI fails. Running a tiny untuned LLM on your phone is even worse: tell it you spilled boiling spaghetti water on yourself, and it might hand you a tomato sauce recipe or loop forever. Meet **Lantern**—an offline-first emergency assistant that never lets an AI invent medical advice."

---

### 0:20–0:55 · Live Airplane-Mode Demo *(35s)*
- **Visuals (1080p zoomed screen recording of Lantern app in Airplane Mode / `AndroidSimulatorFrame`):**
  1. **Help tab:** Type or dictate *"my dad just collapsed, not waking up, weird gasping noises"* (or *"friend ate peanuts and throat is swelling"*).
  2. Instant route (~300 ms) into the **step-by-step interactive decision tree** (highlight crisp action headline, warning callout, and red **Call 112** banner).
  3. Tap **Listen / Auto voice** → let **Gradium Phonon 31M** speak one full step aloud completely offline!
  4. Tap through 2 decision branches → show the **green collapsed step timeline** + **countdown timer** (e.g., 2:00 CPR cycle).
  5. Quick 4-second cut showing a **multi-card emergency** (top switcher pills) and an **out-of-scope / fallback** query opening all 50 offline guides cleanly.
- **Voiceover (~75 words):**
  > "Completely offline in Airplane Mode, a panicked bystander types or speaks what's happening. Instead of generating risky prose, our 135-million-parameter model acts strictly as a **router**—mapping messy text to 1 to 3 of **50 curated, deterministic first-response decision trees** in about 300 milliseconds. Every step is short, tappable, and timed, while **Gradium Phonon 31M** reads instructions aloud locally—hands-free—with one-tap emergency dialing always one thumb away."

---

### 0:55–1:25 · The AI Breakthrough — Distil Labs Base-Once + 7 MB LoRA *(30s)*
- **Visuals:**
  - Clean slide / screen capture of the reproducible GGUF benchmark table (`ml/eval_results.json`):
    - **Untuned `SmolLM2-135M-Q4_K_M`:** `0%` valid JSON · `0%` primary hit · `1,117 ms` median CPU
    - **+ 7 MB Distil Labs LoRA (`adapter-v1.gguf`):** **`100%` valid JSON · `95%` primary hit (`94.2%` on 275 held-out) · `317 ms` median (3.5× faster)**
  - Simple 2-box graphic: **105 MB Base Model (download once)** + **7 MB LoRA Adapter (hot-swappable OTA)**.
- **Voiceover (~65 words):**
  > "How does a 135-million-parameter model hit **94.2% accuracy** across 50 emergencies? We distilled a frontier teacher into a **7-megabyte LoRA adapter** on **Distil Labs**—taking valid JSON from **0% to 100%** and cutting CPU latency by **3.5×**. Phones download the 105-megabyte base model once; every future AI upgrade is just a 7-megabyte hot-swappable LoRA verified by SHA-256."

---

### 1:25–1:48 · Live Sync, Continuous Knowledge & Security *(23s)*
- **Visuals:**
  - `1:25–1:34`: Quick architecture diagram (`Tavily → Google Cloud Run → ClickHouse Managed Postgres → Phone`).
  - `1:34–1:42`: Open **Profile tab** in Lantern → tap **Update Knowledge Pack** → show live `postgres_connected`, `50 guides`, `SmolLM2-135M-Instruct · LoRA v1 (94.2% · 7.0 MB)` synced over HTTPS with zero API keys in the client.
  - `1:42–1:48`: Quick 5-second cut of **Aikido Security** + GitHub Actions CI + Cloud Build auto-deploy green checks.
- **Voiceover (~55 words):**
  > "When back online, Lantern syncs incremental card deltas and new LoRA adapters from **Google Cloud Run** backed by **ClickHouse Managed Postgres**. **Tavily** continuously scans authoritative emergency guidelines to keep cards current, and **Aikido Security** hardened our API, clinical safety checks, container build, and CI/CD pipeline—while zero raw health queries ever leave the device."

---

### 1:48–2:00 · Closing Punch *(12s)*
- **Visuals:** Lantern home screen + summary card:
  - **100% Offline** · **50 Emergency Decision Trees** · **105 MB Base + 7 MB Distil Labs LoRA** · **Gradium Phonon 31M Offline Voice** · **Open Source**
- **Voiceover (~22 words):**
  > "Zero signal. Zero hallucinated medical advice. 100% private. **Lantern**—life-saving guidance in your pocket when the internet goes dark."

---

## Pre-Recording Checklist
- [ ] Record at **1080p (16:9)** with the phone / `AndroidSimulatorFrame` zoomed large so headlines & buttons are crisp.
- [ ] Capture system audio so judges actually hear **Gradium Phonon 31M** speaking a step aloud.
- [ ] Pre-stage the live local `llama-server` (`EXPO_PUBLIC_LOCAL_LLM_URL=http://127.0.0.1:8089`) so **Profile → Last match** shows `<card_id> · model · <ms>`.
- [ ] Verify live backend health before hitting record: `curl https://lantern-api-373656533660.europe-west3.run.app/health`.
- [ ] Keep total runtime strictly **`≤ 2:00`**.

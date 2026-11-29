# Lantern Model Benchmark: Base 135M vs. Distil Labs `SLM4` vs. Frontier Teacher

This report summarizes the full quantitative evaluation of Lantern's on-device emergency routing model (**`SLM4`**, live in production as `adapter-v2.gguf`, `7.1 MB` F16 GGUF LoRA on `SmolLM2-135M-Instruct`) against both the **untuned 135M base model** and the **frontier cloud teacher (`zai.glm-5.3-low-thinking`)**.

All three models were evaluated on the exact same **275-row held-out test set** (`D3`, Distil Labs ID `46e0e09f-fd6f-42fb-a64a-a917a6abb062`, stored in [`ml/data/test.jsonl`](../ml/data/test.jsonl)):
- **Composition:** 20 hand-authored seed scenarios + 255 generated realistic emergency & out-of-scope scenarios across 49/50 canonical emergency cards (48/50 primary cards + 8 out-of-scope queries).
- **Label quality:** Blind-reviewed 40/40 primary-card agreement (`0%` label error).
- **Task:** Map panicked, messy free-form English input to strict JSON `{"card_ids": ["<id1>", ...]}` referencing ONLY canonical slugs from [`contracts/taxonomy.json`](../contracts/taxonomy.json) (or `[]` for non-emergencies).

---

## 1. Accuracy & Routing Quality (275-Row Held-Out Test Set)

| Metric | Untuned Base<br>(`SmolLM2-135M-Instruct`) | **Lantern `SLM4` (Live `v2`)**<br>(`+ 7.1 MB Distil Labs LoRA`, `T=0` / vLLM) | Frontier Teacher<br>(`zai.glm-5.3-low-thinking`, TE2–TE3 mean) | `SLM4` vs. Frontier |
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

> **Greeting, gibberish & terse stress test (18 edge cases):** `SLM4` scores **`17/18`** — cleanly returning `{"card_ids": []}` for `"Hey"`, `"hi"`, `"hello"`, `"yo"`, `"ok"`, `"thanks"`, `"test"`, `"1234"`, `"asdf"`, `"qwerty"`, `"help"`, and `"paper cut on my finger"`, while accurately routing `"spilled boiling spaghetti water on myself"` → `burns-thermal`, `"bleach spilled on my hands"` → `chemical-skin-burn`, `"dog bit my hand"` → `animal-bite-rabies-risk`, and `"i cut my finger off"` → `amputation-first-aid`.

---

## 2. Deployment, Latency, Privacy & Cost

| Dimension | Untuned `SmolLM2-135M` | **Lantern `SLM4` (On-Device)** | Frontier Cloud Model (`GLM-5.3`) |
|---|---|---|---|
| **Works 100% Offline (blackout / tunnel)** | Yes (unusable output) | **Yes — 100% offline** | **No** (fails with zero signal) |
| **Model Footprint** | `135M` (`~100.6 MB` Q4_K_M) | **`135M` (`~100.6 MB` base + `7.1 MB` LoRA)** | Cloud GPU cluster (hundreds of billions) |
| **On-Device Latency** | ~960–1,117 ms (ramps to max tokens) | **`~300 ms`** (`llama.rn` + GBNF) | ~1,500–4,000 ms (+ network RTT) |
| **Per-Query Inference Cost** | `$0` | **`$0`** | Ongoing cloud API cost |
| **Privacy** | On-device | **100% on-device (no raw emergency text leaves phone)** | Raw medical/emergency text sent to cloud |
| **Over-the-Air Updates** | Full model re-download | **`7.1 MB` hot-swappable LoRA** via Postgres/Cloud Run | Cloud-managed |
| **Training Cost (Distil Labs)** | — | **`$0.24`** for final `SLM4` run (`~$33.8` total R&D incl. synthgen + evals) | — |

---

## 3. Why `SLM4` Wins — Key Takeaways

1. **Zero to near-frontier in a 7.1 MB adapter:** Untuned `SmolLM2-135M-Instruct` produces `0%` valid routing JSON on the 275-row benchmark (for example, responding with a tomato sauce recipe when asked about spilling boiling spaghetti water). Fine-tuning with a **`7.1 MB` (`lora_r=64`, `alpha=128`)** Distil Labs LoRA adapter takes it to **`95.27%` Primary-Card Hit** and **`0.9018` Macro Set F1** — **99.9% of the frontier teacher's `0.9028` F1**.
2. **Higher exact-set precision than the frontier teacher (`79.64%` vs `72.00%`):** The frontier teacher occasionally over-pads extra secondary cards, whereas `SLM4` stays concise and hits the exact target card set `+7.64 pts` more often (`+7.45 pts` higher on Distil's strict `binary` metric).
3. **Zero AI hallucination in user-facing advice:** Because `SLM4` outputs *only* structured `card_id`s (constrained on-device with GBNF grammar), the user always lands on curated, deterministic clinical decision trees rather than free-form generated medical text.

---

## 4. Distil Labs Iteration History (`SLM1` → `SLM6`)

All runs use `HuggingFaceTB/SmolLM2-135M-Instruct` evaluated on the same 275-row `D3` test set:

| Iteration | Distil Labs SLM ID | Training Data | Primary Hit (`T=0`) | Macro Set F1 | Edge Cases | Train Cost | Promoted |
|---|---|---|---:|---:|---:|---:|---|
| Base (zero-shot) | — | None | `0.00%` | `0.0000` | — | `$0.00` | No |
| `SLM1` | `32ce2642-5d44-4394-9ff8-c292d27e3812` | `D4b` (2,109 rows, `r=32`, 4 ep) | `48.73%` (vLLM) | `0.4632` | — | `$0.05` | No |
| `SLM2` | `af92e1c9-42e5-4b02-8c96-064fc405b0d1` | `D4b` (2,109 rows, `r=64`, 8 ep) | `85.09%` | `0.8170` | — | `$0.09` | No |
| `SLM3` (`v1`) | `2d108b80-3084-4a53-954f-d012488c9c5b` | `D5b` (4,198 rows, 18 weak cards 2.5×) | `94.18%` | `0.8893` | 6/18 | `$0.19` | Former `v1` |
| **`SLM4` (`v2`, live)** | **`68080309-051f-420e-8644-e6b006a6f036`** | **`D6b` (5,836 pure GLM-5.3 rows, +1,638 terse/OOS)** | **`95.27%`** | **`0.9018`** | `17/18` | **`$0.24`** | **Yes (Production `v2`)** |
| `SLM5` (ablation) | `2485d657-4e95-4df6-8065-d0f0887f3805` | `D7` (7,947 rows: `D6b` + raw external `+2,111`) | `93.45%` | `0.8888` | `17/18` | `$0.30` | No (skew + dupes) |
| `SLM6` (ablation) | `692c035e-3210-4871-9ea5-7d250f0c3b6e` | `D8` (6,247 rows: `D6b` + curated external `+411`) | `92.36%` | `0.8858` | **`18/18`** | `$0.25` | No (multi-teacher drift) |

**Ablation lesson:** At 135M parameters, **single-teacher consistency (`D6b` pure GLM-5.3 distillation)** outperforms larger mixed-annotator datasets (`D7`/`D8`), keeping `SLM4` (`adapter-v2.gguf`, `sha256: b47c4a48cf8d97c477ee4dd8c34f4efd23e1143ffba4583902973b577b5053fd`) as our production champion.

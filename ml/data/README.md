# Lantern Routing Datasets (`ml/data/`)

This folder holds the shared text-only routing datasets for fine-tuning `SmolLM2-135M-Instruct` on Distil Labs (zero PII, zero binary model weights).

| File | Rows | Purpose |
|---|---|---|
| `train.jsonl` | 4,198 | Clean Distil Labs `D5b` training split used for `SLM3` (`adapter-v1.gguf`, 94.2% T=0 accuracy) |
| `test.jsonl` | 275 | Locked benchmark eval split (`D3`, 20 seed + 255 Kimi K3 rows) — **do not leak test rows into train** |
| `team-feedback.jsonl` | *(editable!)* | Real failure cases & edge phrasings spotted by the team while testing the app |

---

## How to Report a Misrouted Query (10 Seconds)

Open [`ml/data/team-feedback.jsonl`](team-feedback.jsonl) (you can edit it directly in the GitHub web UI) and append **one JSON line per case**:

```jsonl
{"input": "my toddler drank dishwasher detergent", "card_ids": ["poisoning-ingestion"], "got": ["chemical-skin-burn"], "note": "ingestion vs skin burn"}
{"input": "heavy smoke coming under apartment door", "card_ids": ["building-fire-evacuation"], "got": ["wildfire-evacuation-smoke"]}
{"input": "asdfghjkl what is the weather in berlin", "card_ids": [], "note": "out-of-scope / gibberish must return empty list"}
```

### Field rules (auto-checked by GitHub Actions CI)
- **`input`** *(required, string)*: The exact user message that failed.
- **`card_ids`** *(required, array of 0–3 strings)*: Expected canonical `card_id`(s) from [`contracts/taxonomy.json`](../../contracts/taxonomy.json), ordered **most urgent first**. Use `[]` for non-emergencies or gibberish.
- **`got`** *(optional, array of strings)*: What the current model wrongly predicted (helps us target confusion pairs).
- **`note`** *(optional, string)*: Short context for retraining.

### Local validation
```bash
python3 ml/scripts/validate_dataset.py
```

### How we turn `team-feedback.jsonl` into `adapter-v2.gguf`
1. Every entry in `team-feedback.jsonl` is validated by CI against all 50 canonical slugs.
2. Before retraining, we feed the reported failure patterns into a targeted **Distil Labs `synthgen` top-up** (expanding each confused scenario into diverse phrasings on top of `train.jsonl`), keep a regression check on the team cases, train `SLM4`, export `adapter-v2.gguf`, and publish to ClickHouse Managed Postgres so every phone hot-swaps to `v2`.

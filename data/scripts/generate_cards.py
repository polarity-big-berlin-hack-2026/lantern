#!/usr/bin/env python3
"""
Generate emergency decision-tree cards from public guidelines (Tavily + Gemini).

Output follows the team's card contract (see validate script): one file per card,
data/seed-cards/<card_id>.json, with decision_tree, sources [{name, url}], etc.
card_id, category and severity come from contracts/taxonomy.json, so they always
match the registered taxonomy. All step texts are kept extremely short.

Pipeline per card:
  1. Tavily Search (trusted domains) + Tavily Extract fetch guideline text.
  2. Gemini rewrites it as a short decision tree, using ONLY those sources.
  3. The script runs the same checks as the validator (plus length limits),
     asks Gemini to shorten/fix on violations, then writes the card file.

Setup:
    pip install tavily-python google-genai truststore
    export TAVILY_API_KEY=tvly-...   GEMINI_API_KEY=...   # never commit keys
    export GEMINI_MODEL=gemini-4-neon                      # optional

Run from the repo root:
    python generate_cards.py --list-models
    python generate_cards.py --only gas-leak               # one card first
    python generate_cards.py                               # all taxonomy cards
    python <path>/validate_cards.py                        # then validate

Existing card files are skipped unless you pass --overwrite.
IMPORTANT: review every card by hand (especially first aid) before use.
"""
import argparse
import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

try:  # use the OS certificate store (helps on WiFi that intercepts HTTPS)
    import truststore
    truststore.inject_into_ssl()
except ImportError:
    pass

DEFAULT_DOMAINS = [
    "redcross.org", "redcross.org.uk", "nhs.uk", "who.int", "cdc.gov",
    "ready.gov", "heart.org", "resus.org.uk", "cprguidelines.eu",
    "drk.de", "bbk.bund.de", "thw.de", "gov.uk", "dhs.gov",
]
QUERY_OVERRIDES = {}  # optional: {"card-id": ["query 1", "query 2"]}
CACHE_DIR = Path("cache_sources")
UPDATED_AT_FORMAT = "%Y-%m-%dT%H:%M:%SZ"  # change if card.schema.json expects another format

# Contract constants (mirrors the validator)
CARD_ID_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
NODE_ID_RE = re.compile(r"^[a-z0-9_]+$")
CATEGORIES = {
    "cardiac_respiratory", "trauma_bleeding", "medical_acute", "environmental_exposure",
    "toxicology_bites", "fire_hazmat_electrical", "natural_disaster", "water_rescue",
    "safety_crisis",
}
SEVERITIES = {"critical", "high", "moderate"}
NODE_TYPES = {"question", "action", "terminal"}
STYLES = {"primary", "danger", "secondary"}

# Readers are in an emergency: keep texts extremely short (max words).
LIMITS = {"summary": 12, "headline": 4, "instruction": 10, "warning": 10,
          "label": 3, "do_not": 8}
MIN_NODES, MAX_NODES = 4, 6
MAX_ATTEMPTS = 3


def words(text):
    return len(str(text).split())


# ----------------------------------------------------------------------------
# Helpers
# ----------------------------------------------------------------------------
def with_retry(fn, tries=3):
    for i in range(tries):
        try:
            return fn()
        except Exception as exc:
            msg = str(exc)
            if "CERTIFICATE_VERIFY_FAILED" in msg:
                sys.exit("SSL certificate error: try 'pip install truststore', a phone "
                         "hotspot, or (macOS) 'Install Certificates.command'.")
            if "NOT_FOUND" in msg and "model" in msg.lower():
                sys.exit(f"Model not available: {msg}\nSet GEMINI_MODEL or use --model.")
            if i == tries - 1:
                raise
            print(f"  retry after error: {exc}", file=sys.stderr)
            time.sleep(2 * (i + 1))


def parse_json(text):
    text = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.MULTILINE).strip()
    return json.loads(text)


def find_repo_root():
    """Find the folder that contains contracts/taxonomy.json (cwd, script dir, or parents)."""
    starts = [Path.cwd(), Path(__file__).resolve().parent]
    for start in starts:
        for base in [start, *start.parents]:
            if (base / "contracts" / "taxonomy.json").exists():
                return base
    return None


def load_taxonomy(path):
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    return data["cards"]


# ----------------------------------------------------------------------------
# Tavily
# ----------------------------------------------------------------------------
def gather_sources(tv, card_id, topic, args):
    cache = CACHE_DIR / f"{card_id}.json"
    if cache.exists() and not args.refresh:
        return json.loads(cache.read_text(encoding="utf-8"))

    queries = QUERY_OVERRIDES.get(card_id) or [
        f"{topic} first aid what to do steps",
        f"{topic} emergency guidance what not to do",
    ]
    titles = {}
    for q in queries:
        kwargs = dict(query=q, search_depth="advanced", max_results=args.max_results)
        if not args.open_web:
            kwargs["include_domains"] = args.domains
        res = with_retry(lambda: tv.search(**kwargs))
        for r in res.get("results", []):
            titles.setdefault(r["url"], r.get("title") or r["url"])

    urls = list(titles)[: args.max_pages]
    sources = []
    if urls:
        ext = with_retry(lambda: tv.extract(urls=urls))
        for r in ext.get("results", []):
            text = (r.get("raw_content") or "").strip()
            if text:
                sources.append({"name": titles.get(r["url"], r["url"]),
                                "url": r["url"], "text": text[: args.max_chars]})
    CACHE_DIR.mkdir(exist_ok=True)
    cache.write_text(json.dumps(sources, ensure_ascii=False, indent=2), encoding="utf-8")
    return sources


# ----------------------------------------------------------------------------
# Gemini
# ----------------------------------------------------------------------------
def build_prompt(entry, topic, number, sources, feedback=None):
    src_block = "\n\n".join(
        f"[{i}] {s['name']} ({s['url']})\n{s['text']}" for i, s in enumerate(sources, 1))
    retry = ""
    if feedback:
        retry = (f"\nYour previous answer had these problems: {feedback}.\n"
                 "Fix them and keep ALL limits.\n")
    return f"""You write offline emergency decision-tree cards for a mobile app. Readers are in
panic and have only seconds. Telegram style: short imperative sentences, no filler,
no explanations.

Card topic: {topic}
Registered taxonomy entry: {json.dumps(entry, ensure_ascii=False)[:600]}
Emergency number to use in texts: {number}

Content rules:
- Use ONLY information stated in the numbered sources. If a point is not covered or
  the sources disagree, leave it out. Never add facts from memory.
- Paraphrase; do not copy sentences. Keep exact numbers from the sources. No markdown.
- used_sources: numbers of the sources you actually used.

ESSENTIALS ONLY: keep only the few actions that matter most in the first minutes.
One action per node. Drop background, explanations, alternatives and rare cases.
Fewer words is always better than more detail.

Decision tree rules:
- {MIN_NODES} to {MAX_NODES} nodes. Node types: "question" (asks about the situation,
  2 options, e.g. Yes / No), "action" (one thing to do, one option "Next"),
  "terminal" (final node, NO options).
- node id: lowercase snake_case. root_node_id must be one of the node ids.
- Every non-terminal node has options: {{"label", "next_node_id", "style"}} where style
  is "primary", "danger" (urgent/negative branch) or "secondary". next_node_id must be
  an existing node id. Every node must be reachable from the root. End every path in
  a terminal node.
- Mention calling {number} in the node where calling for help is appropriate and set
  "call_emergency_prompt": true on that node (omit the key on other nodes).
- "call_emergency_immediately": true only if the very FIRST thing to do is to call
  emergency services; false if the person must first get safe or act (e.g. run, stop
  bleeding, leave the building).

HARD length limits (count the words):
- summary: ONE sentence, max {LIMITS['summary']} words.
- headline: max {LIMITS['headline']} words.
- instruction: ONE sentence, max {LIMITS['instruction']} words. Only the key action.
- warning (optional, only if a source states a key warning): max {LIMITS['warning']} words.
- option label: max {LIMITS['label']} words.
- do_not: 0 to 3 items, each starts with "Do not", max {LIMITS['do_not']} words.
- keywords: 5 to 8 short lowercase terms people might use to describe this situation.

Return ONLY JSON in exactly this form:
{{"title": "...", "summary": "...", "keywords": ["..."], "do_not": ["Do not ..."],
  "call_emergency_immediately": false,
  "root_node_id": "check_breathing",
  "nodes": [
    {{"id": "check_breathing", "type": "question", "headline": "Check breathing",
      "instruction": "Look and listen for normal breathing.", "warning": "",
      "options": [{{"label": "Yes", "next_node_id": "stay", "style": "primary"}},
                  {{"label": "No", "next_node_id": "call_help", "style": "danger"}}]}},
    {{"id": "call_help", "type": "action", "headline": "Call for help",
      "instruction": "Call {number} and give your location.", "call_emergency_prompt": true,
      "options": [{{"label": "Next", "next_node_id": "stay", "style": "primary"}}]}},
    {{"id": "stay", "type": "terminal", "headline": "Stay with them",
      "instruction": "Stay until help arrives."}}],
  "used_sources": [1]}}
(The example above only shows the format; do not reuse its content.)
{retry}
SOURCES:
{src_block}
"""


def call_llm(client, model, prompt):
    from google.genai import types
    resp = with_retry(lambda: client.models.generate_content(
        model=model, contents=prompt,
        config=types.GenerateContentConfig(response_mime_type="application/json",
                                           temperature=0.2)))
    return parse_json(resp.text)


# ----------------------------------------------------------------------------
# Assembly + validation (mirrors the team's validator, plus short-text limits)
# ----------------------------------------------------------------------------
def assemble(entry, generated, sources, default_call):
    nodes = {}
    for n in generated.get("nodes") or []:
        node = {"id": n.get("id", ""), "type": n.get("type"),
                "headline": (n.get("headline") or "").strip(),
                "instruction": (n.get("instruction") or "").strip()}
        if (n.get("warning") or "").strip():
            node["warning"] = n["warning"].strip()
        if n.get("call_emergency_prompt") is True:
            node["call_emergency_prompt"] = True
        node["options"] = [] if n.get("type") == "terminal" else [
            {"label": (o.get("label") or "").strip(),
             "next_node_id": o.get("next_node_id"),
             "style": o.get("style") or "primary"}
            for o in (n.get("options") or [])]
        nodes[node["id"]] = node

    used = sorted({i for i in generated.get("used_sources", [])
                   if isinstance(i, int) and 1 <= i <= len(sources)})
    now = datetime.now(timezone.utc).strftime(UPDATED_AT_FORMAT)
    cited = [{"name": sources[i - 1]["name"], "url": sources[i - 1]["url"],
              "retrieved_at": now} for i in used]

    llm_call = generated.get("call_emergency_immediately")
    if "call_emergency_immediately" in entry:
        call_immediately = bool(entry["call_emergency_immediately"])  # taxonomy wins
    elif isinstance(llm_call, bool):
        call_immediately = llm_call
    else:
        call_immediately = default_call

    card = {
        "card_id": entry["card_id"],
        "version": 1,
        "title": (generated.get("title") or "").strip(),
        "category": entry["category"],
        "severity": entry["severity"],
        "summary": (generated.get("summary") or "").strip(),
        "call_emergency_immediately": call_immediately,
        "keywords": [k.strip().lower() for k in generated.get("keywords") or [] if k.strip()],
    }
    do_not = [d.strip() for d in generated.get("do_not") or [] if d.strip()]
    if do_not:
        card["do_not"] = do_not
    card["decision_tree"] = {"root_node_id": generated.get("root_node_id"), "nodes": nodes}
    card["sources"] = cited
    card["updated_at"] = now
    return card


def check_card(card):
    err = []
    if not CARD_ID_RE.match(card["card_id"]):
        err.append("card_id must be lowercase kebab-case")
    if card["category"] not in CATEGORIES:
        err.append(f"invalid category {card['category']}")
    if card["severity"] not in SEVERITIES:
        err.append(f"invalid severity {card['severity']}")
    if not 3 <= len(card["title"]) <= 100:
        err.append("title must be 3..100 chars")
    if not 10 <= len(card["summary"]) <= 280:
        err.append("summary must be 10..280 chars")
    if words(card["summary"]) > LIMITS["summary"]:
        err.append(f"summary over {LIMITS['summary']} words")
    if len(card["keywords"]) < 2:
        err.append("need at least 2 keywords")
    if not card["sources"]:
        err.append("no valid sources cited")
    for i, d in enumerate(card.get("do_not", []), 1):
        if words(d) > LIMITS["do_not"]:
            err.append(f"do_not {i} over {LIMITS['do_not']} words")

    tree = card["decision_tree"]
    nodes, root = tree["nodes"], tree["root_node_id"]
    if not MIN_NODES <= len(nodes) <= MAX_NODES:
        err.append(f"need {MIN_NODES}-{MAX_NODES} nodes, got {len(nodes)}")
    if root not in nodes:
        err.append(f"root_node_id '{root}' is not a node")
        return err
    for nid, n in nodes.items():
        if not NODE_ID_RE.match(nid):
            err.append(f"node id '{nid}' must be lowercase snake_case")
        if n["type"] not in NODE_TYPES:
            err.append(f"node '{nid}' invalid type {n['type']}")
        if not 3 <= len(n["headline"]) <= 100 or words(n["headline"]) > LIMITS["headline"]:
            err.append(f"node '{nid}' headline must be 3+ chars, max {LIMITS['headline']} words")
        if not 5 <= len(n["instruction"]) <= 600 or words(n["instruction"]) > LIMITS["instruction"]:
            err.append(f"node '{nid}' instruction must be 5+ chars, max {LIMITS['instruction']} words")
        if "warning" in n and (len(n["warning"]) > 240 or words(n["warning"]) > LIMITS["warning"]):
            err.append(f"node '{nid}' warning over {LIMITS['warning']} words")
        opts = n.get("options", [])
        if n["type"] == "terminal" and opts:
            err.append(f"terminal node '{nid}' must not have options")
        if n["type"] in ("question", "action") and not opts:
            err.append(f"node '{nid}' needs at least one option")
        for o in opts:
            if not 1 <= len(o["label"]) <= 80 or words(o["label"]) > LIMITS["label"]:
                err.append(f"node '{nid}' option label max {LIMITS['label']} words")
            if o["style"] not in STYLES:
                err.append(f"node '{nid}' invalid style {o['style']}")
            if o["next_node_id"] not in nodes:
                err.append(f"node '{nid}' points to missing node {o['next_node_id']}")
    seen, stack = set(), [root]
    while stack:
        cur = stack.pop()
        if cur in seen or cur not in nodes:
            continue
        seen.add(cur)
        stack += [o["next_node_id"] for o in nodes[cur].get("options", [])]
    if set(nodes) - seen:
        err.append(f"unreachable nodes: {sorted(set(nodes) - seen)}")
    return err


# ----------------------------------------------------------------------------
# Main
# ----------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--taxonomy", help="path to taxonomy.json (default: auto-detect contracts/taxonomy.json)")
    ap.add_argument("--out-dir", help="output folder (default: <repo>/data/seed-cards)")
    ap.add_argument("--only", nargs="*", help="only these card_ids")
    ap.add_argument("--overwrite", action="store_true", help="replace existing card files")
    ap.add_argument("--refresh", action="store_true", help="ignore cached sources")
    ap.add_argument("--open-web", action="store_true", help="do not restrict to trusted domains")
    ap.add_argument("--domains", nargs="*", default=DEFAULT_DOMAINS)
    ap.add_argument("--emergency-number", default="112")
    ap.add_argument("--model", default=os.getenv("GEMINI_MODEL", "gemini-4-neon"))
    ap.add_argument("--list-models", action="store_true")
    ap.add_argument("--max-results", type=int, default=5)
    ap.add_argument("--max-pages", type=int, default=4)
    ap.add_argument("--max-chars", type=int, default=6000)
    args = ap.parse_args()

    required = ("GEMINI_API_KEY",) if args.list_models else ("TAVILY_API_KEY", "GEMINI_API_KEY")
    for var in required:
        if not os.getenv(var):
            sys.exit(f"Missing environment variable: {var}")
    from google import genai
    llm = genai.Client(api_key=os.environ["GEMINI_API_KEY"])
    if args.list_models:
        for m in llm.models.list():
            print(m.name)
        return
    from tavily import TavilyClient
    tv = TavilyClient(api_key=os.environ["TAVILY_API_KEY"])

    root = find_repo_root()
    taxonomy_path = Path(args.taxonomy) if args.taxonomy else (
        root / "contracts" / "taxonomy.json" if root else None)
    if not taxonomy_path or not taxonomy_path.exists():
        sys.exit(
            "Could not find contracts/taxonomy.json.\n"
            "Run the script from the repo root folder, or pass the path, e.g.:\n"
            '  python generate_cards.py --taxonomy "C:\\path\\to\\repo\\contracts\\taxonomy.json"')
    entries = load_taxonomy(taxonomy_path)
    todo = [e for e in entries if not args.only or e["card_id"] in args.only]
    if not todo:
        known = ", ".join(e["card_id"] for e in entries[:10])
        sys.exit(f"No card matches --only {args.only}. "
                 f"card_ids in the taxonomy start with: {known} ...")
    out_dir = Path(args.out_dir) if args.out_dir else (
        taxonomy_path.parent.parent / "data" / "seed-cards")
    out_dir.mkdir(parents=True, exist_ok=True)
    done, failed, skipped = [], {}, []

    for n, entry in enumerate(todo, 1):
        cid = entry["card_id"]
        target = out_dir / f"{cid}.json"
        print(f"[{n}/{len(todo)}] {cid}")
        if target.exists() and not args.overwrite:
            print("  skipped (file exists, use --overwrite)")
            skipped.append(cid)
            continue
        topic = entry.get("title") or entry.get("name") or cid.replace("-", " ")
        call_now = entry["severity"] == "critical"  # fallback only
        try:
            sources = gather_sources(tv, cid, topic, args)
            if not sources:
                raise RuntimeError("no sources found (try --open-web or QUERY_OVERRIDES)")
            feedback = None
            for attempt in range(1, MAX_ATTEMPTS + 1):
                generated = call_llm(llm, args.model, build_prompt(
                    entry, topic, args.emergency_number, sources, feedback))
                card = assemble(entry, generated, sources, call_now)
                problems = check_card(card)
                if not problems:
                    break
                feedback = "; ".join(problems)
                print(f"  attempt {attempt}: {feedback}")
            if problems:
                raise RuntimeError("; ".join(problems))
            target.write_text(json.dumps(card, ensure_ascii=False, indent=2) + "\n",
                              encoding="utf-8")
            done.append(cid)
            print(f"  ok, {len(card['decision_tree']['nodes'])} nodes, "
                  f"{len(card['sources'])} source(s)")
        except Exception as exc:
            failed[cid] = str(exc)
            print(f"  FAILED: {exc}")

    print(f"\nWrote {len(done)} card(s) to {out_dir}; "
          f"skipped {len(skipped)} (already exist); failed {len(failed)}")
    if skipped and not done and not failed:
        print("Nothing was generated because the card files already exist. "
              "Use --overwrite to replace them.")
    for cid, why in failed.items():
        print(f"  FAILED {cid}: {why}")
    print("Next: run the validator, then review every card by hand.")


if __name__ == "__main__":
    main()

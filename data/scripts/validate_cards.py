#!/usr/bin/env python3
"""Validate all emergency plan cards and contract examples against schemas, taxonomy, tree integrity, and clinical safety semantics."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCHEMA_PATH = ROOT / "contracts" / "card.schema.json"
TAXONOMY_PATH = ROOT / "contracts" / "taxonomy.json"
EXAMPLES_DIR = ROOT / "contracts" / "examples"
CARDS_DIR = ROOT / "data" / "seed-cards"

CARD_ID_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
NODE_ID_RE = re.compile(r"^[a-z0-9_]+$")

ALLOWED_CARD_KEYS = {
    "card_id",
    "version",
    "title",
    "category",
    "severity",
    "summary",
    "call_emergency_immediately",
    "keywords",
    "do_not",
    "decision_tree",
    "sources",
    "updated_at",
}
REQUIRED_CARD_KEYS = ALLOWED_CARD_KEYS - {"do_not"}
ALLOWED_CATEGORIES = {
    "cardiac_respiratory",
    "trauma_bleeding",
    "medical_acute",
    "environmental_exposure",
    "toxicology_bites",
    "fire_hazmat_electrical",
    "natural_disaster",
    "water_rescue",
    "safety_crisis",
}
ALLOWED_SEVERITIES = {"critical", "high", "moderate"}
ALLOWED_NODE_KEYS = {
    "id",
    "type",
    "headline",
    "instruction",
    "warning",
    "timer_seconds",
    "call_emergency_prompt",
    "options",
}
ALLOWED_OPTION_KEYS = {"label", "next_node_id", "style"}
ALLOWED_STYLES = {"primary", "danger", "secondary"}

# --- Clinical semantic safety constants ---

EXCLUSION_CONCEPTS: dict[str, re.Pattern[str]] = {
    "head": re.compile(r"\bhead\b", re.IGNORECASE),
    "neck": re.compile(r"\bneck\b", re.IGNORECASE),
    "spine_back": re.compile(r"\b(?:back|spin(?:e|al))\b", re.IGNORECASE),
    "pelvis_hip": re.compile(r"\b(?:pelvi(?:c|s)|hip)\b", re.IGNORECASE),
    "leg": re.compile(r"\bleg(?:s)?\b", re.IGNORECASE),
    "breathing": re.compile(r"\b(?:breath(?:ing|e)?|airway|labored|gasping)\b", re.IGNORECASE),
    "allergy": re.compile(r"\ballerg(?:y|ic)\b", re.IGNORECASE),
    "bleeding_ulcer": re.compile(r"\b(?:bleeding|ulcer)\b", re.IGNORECASE),
    "downed_wire": re.compile(r"\b(?:power\s+line|wire(?:s)?|live\s+current|electric(?:ity|al)?)\b", re.IGNORECASE),
    "fire_fuel": re.compile(r"\b(?:fire|fuel|flame(?:s)?)\b", re.IGNORECASE),
    "traffic": re.compile(r"\btraffic\b", re.IGNORECASE),
}

LEG_ELEVATION_REQUIRED_EXCLUSIONS = {"head", "neck", "spine_back", "pelvis_hip", "leg", "breathing"}

LEG_ELEVATION_ACTION_RE = re.compile(r"\b(?:raise|elevate)\s+(?:the\s+)?legs?\b", re.IGNORECASE)
LEG_ELEVATION_NEGATED_RE = re.compile(
    r"\b(?:do\s+not|don't|never|avoid|before\s+deciding\s+whether\s+to)\s+(?:raise|elevate)\s+(?:the\s+)?legs?\b",
    re.IGNORECASE,
)
UNCERTAIN_TERM_RE = re.compile(r"\b(?:unsure|uncertain|unknown|possible|cannot\s+rule\s+out|may\s+be)\b", re.IGNORECASE)
SAFE_NEGATION_RE = re.compile(r"\b(?:no|not|confirmed\s+safe|clear|ok|okay|comfortable|normal)\b", re.IGNORECASE)

# Categories whose emergencies inherently involve external scene/environmental hazards at root.
SCENE_HAZARD_CATEGORIES = {
    "fire_hazmat_electrical",
    "water_rescue",
    "natural_disaster",
    "safety_crisis",
}

# Cards where approaching a victim physically without confirming scene safety can injure/kill the responder.
VICTIM_APPROACH_SAFETY_CARDS = {
    "amputation-first-aid",
    "severe-bleeding-control",
    "penetrating-chest-wound",
    "spinal-neck-injury",
    "shock-circulatory",
    "crush-injury-trapped-limb",
    "burns-thermal",
    "cpr-adult-unresponsive",
    "cpr-child-infant",
    "electrical-shock-electrocution",
    "vehicle-crash-scene-safety",
    "chemical-skin-burn",
}

# Additional environmental/toxicology hazard cards whose root must confirm responder/environmental safety.
ENVIRONMENTAL_HAZARD_CARDS = {
    "carbon-monoxide-poisoning",
    "snakebite-venomous",
    "lightning-strike-injury",
    "hypothermia-cold-exposure",
}

SCENE_SAFETY_SIGNAL_RE = re.compile(
    r"\b(?:scene|safe|safety|hazard|hazards|threat|escape|evacuat|power|spark|water|shelter|"
    r"shaking|tornado|flood|fire|fresh\s+air|upwind|spill|gloves|barrier|striking\s+range|"
    r"move\s+away|exit|protect\s+yourself|isolated|locked\s+out|wires|traffic|debris)\b",
    re.IGNORECASE,
)

UNSAFE_SCENE_OPTION_RE = re.compile(
    r"\b(?:unsafe|hazard|threat|active|unsure|unknown|still\s+live|still\s+in\s+the\s+water|"
    r"downed\s+power|on\s+fire|fuel\s+leak|fumes|spill|live\s+power|power\s+line|outlet|cord)\b",
    re.IGNORECASE,
)

# Direct hands-on victim wound/resuscitation interventions that must not appear in a victim-approach
# scene-safety root instruction before the responder confirms the scene is clear.
PREMATURE_PHYSICAL_CARE_RE = re.compile(
    r"\b(?:press\s+(?:firmly|clean)|apply\s+(?:a\s+)?(?:tourniquet|direct\s+pressure)|pack\s+gauze|"
    r"expose\s+the\s+wound|tap\s+(?:shoulders|the\s+foot)|start\s+cpr|chest\s+compressions|"
    r"flush\s+(?:with\s+water|continuously)|remove\s+rings|stop-drop-roll)\b",
    re.IGNORECASE,
)

CONSERVATIVE_HOLD_RE = re.compile(
    r"\b(?:do\s+not\s+(?:raise|elevate|roll|approach|enter|touch|give)|never\s+(?:raise|elevate|roll|approach|enter|touch)|"
    r"stay\s+(?:back|clear|at\s+least|on\s+shore|outside)|keep\s+(?:still|spine\s+still|flat)|"
    r"move\s+(?:to\s+safety|upwind)|evacuate|call\s+911)\b",
    re.IGNORECASE,
)


def load_json(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def validate_structural(card: dict, errors: list[str]) -> None:
    keys = set(card.keys())
    missing = REQUIRED_CARD_KEYS - keys
    extra = keys - ALLOWED_CARD_KEYS
    if missing:
        errors.append(f"missing required fields: {sorted(missing)}")
    if extra:
        errors.append(f"unexpected extra fields: {sorted(extra)}")

    cid = card.get("card_id", "")
    if not isinstance(cid, str) or not CARD_ID_RE.match(cid):
        errors.append(f"invalid card_id '{cid}'")
    if not isinstance(card.get("version"), int) or card["version"] < 1:
        errors.append("version must be integer >= 1")
    if card.get("category") not in ALLOWED_CATEGORIES:
        errors.append(f"invalid category '{card.get('category')}'")
    if card.get("severity") not in ALLOWED_SEVERITIES:
        errors.append(f"invalid severity '{card.get('severity')}'")
    if not isinstance(card.get("call_emergency_immediately"), bool):
        errors.append("call_emergency_immediately must be boolean")

    title = card.get("title", "")
    if not isinstance(title, str) or not (3 <= len(title) <= 100):
        errors.append("title must be 3..100 chars")
    summary = card.get("summary", "")
    if not isinstance(summary, str) or not (10 <= len(summary) <= 280):
        errors.append(f"summary must be 10..280 chars (got {len(summary) if isinstance(summary, str) else 'non-str'})")

    keywords = card.get("keywords", [])
    if not isinstance(keywords, list) or len(keywords) < 2:
        errors.append("keywords must be array with >= 2 items")

    sources = card.get("sources", [])
    if not isinstance(sources, list) or len(sources) < 1:
        errors.append("sources must be array with >= 1 item")
    else:
        for src in sources:
            if not isinstance(src, dict) or not src.get("name") or not str(src.get("url", "")).startswith("http"):
                errors.append(f"invalid source entry: {src}")


def validate_tree(card: dict, errors: list[str]) -> None:
    tree = card.get("decision_tree", {})
    if not isinstance(tree, dict) or set(tree.keys()) != {"root_node_id", "nodes"}:
        errors.append("decision_tree must have exact keys {'root_node_id', 'nodes'}")
        return

    root_id = tree.get("root_node_id")
    nodes = tree.get("nodes", {})

    if not root_id or root_id not in nodes:
        errors.append(f"root_node_id '{root_id}' is missing from decision_tree.nodes")
        return

    reachable: set[str] = set()
    stack = [root_id]
    while stack:
        node_id = stack.pop()
        if node_id in reachable:
            continue
        reachable.add(node_id)
        node = nodes[node_id]

        extra_n = set(node.keys()) - ALLOWED_NODE_KEYS
        if extra_n:
            errors.append(f"node '{node_id}' has unexpected fields: {sorted(extra_n)}")
        if not NODE_ID_RE.match(node_id) or node.get("id") != node_id:
            errors.append(f"node key '{node_id}' invalid or mismatches node.id '{node.get('id')}'")

        headline = node.get("headline", "")
        if not isinstance(headline, str) or not (3 <= len(headline) <= 100):
            errors.append(f"node '{node_id}' headline must be 3..100 chars")
        instruction = node.get("instruction", "")
        if not isinstance(instruction, str) or not (5 <= len(instruction) <= 600):
            errors.append(f"node '{node_id}' instruction must be 5..600 chars")
        warning = node.get("warning")
        if warning is not None and (not isinstance(warning, str) or len(warning) > 240):
            errors.append(f"node '{node_id}' warning exceeds 240 chars")

        node_type = node.get("type")
        if node_type not in {"question", "action", "terminal"}:
            errors.append(f"node '{node_id}' has invalid type '{node_type}'")

        options = node.get("options", [])
        if node_type == "terminal" and options:
            errors.append(f"terminal node '{node_id}' should not define outgoing options")
        if node_type in {"question", "action"} and not options:
            errors.append(f"non-terminal node '{node_id}' must define at least one option")

        for opt in options:
            extra_o = set(opt.keys()) - ALLOWED_OPTION_KEYS
            if extra_o:
                errors.append(f"node '{node_id}' option has unexpected fields: {sorted(extra_o)}")
            label = opt.get("label", "")
            if not isinstance(label, str) or not (1 <= len(label) <= 80):
                errors.append(f"node '{node_id}' option label must be 1..80 chars")
            style = opt.get("style", "primary")
            if style not in ALLOWED_STYLES:
                errors.append(f"node '{node_id}' option has invalid style '{style}'")
            nxt = opt.get("next_node_id")
            if nxt not in nodes:
                errors.append(f"node '{node_id}' option '{label}' points to missing node '{nxt}'")
            else:
                stack.append(nxt)

    unreachable = set(nodes.keys()) - reachable
    if unreachable:
        errors.append(f"unreachable nodes in decision tree: {sorted(unreachable)}")


def _extract_concepts(text: str) -> set[str]:
    # Strip the intervention phrase ("elevate/raise legs") so "Never elevate legs if head/neck injury"
    # doesn't falsely require "leg" unless leg injury itself is named as a contraindication.
    cleaned = re.sub(r"\b(?:elevat(?:e|ing|ion)|rais(?:e|ing))\s+(?:the\s+)?legs?\b", "", text, flags=re.IGNORECASE)
    cleaned = re.sub(r"\bleg\s+elevation\b", "", cleaned, flags=re.IGNORECASE)
    return {name for name, pat in EXCLUSION_CONCEPTS.items() if pat.search(cleaned)}


LEG_GATE_NODE_RE = re.compile(
    r"(?:elevat(?:e|ing|ion)\s+(?:the\s+)?legs?|leg\s+elevation|rais(?:e|ing)\s+(?:the\s+)?legs?|"
    r"any\s+suspected\s+.*injury|confirm\s+comfortable\s+breathing)",
    re.IGNORECASE,
)


def _is_affirmative_leg_elevation(instruction: str) -> bool:
    if not LEG_ELEVATION_ACTION_RE.search(instruction):
        return False
    cleaned = LEG_ELEVATION_NEGATED_RE.sub("", instruction)
    return bool(LEG_ELEVATION_ACTION_RE.search(cleaned))


def _all_simple_paths(nodes: dict, start_id: str, target_id: str) -> list[list[tuple[str, dict | None]]]:
    """Return all simple paths from start_id to target_id as lists of (node_id, chosen_option)."""
    results: list[list[tuple[str, dict | None]]] = []

    def dfs(curr_id: str, visited: set[str], trail: list[tuple[str, dict | None]]) -> None:
        if curr_id == target_id:
            results.append(trail + [(curr_id, None)])
            return
        node = nodes.get(curr_id)
        if not node:
            return
        for opt in node.get("options", []):
            nxt = opt.get("next_node_id")
            if nxt in nodes and nxt not in visited:
                dfs(nxt, visited | {nxt}, trail + [(curr_id, opt)])

    dfs(start_id, {start_id}, [])
    return results


def validate_exclusion_predicates(card: dict, errors: list[str]) -> None:
    """Semantic check: every contraindication/exclusion in warnings or preconditions must appear in safe predicates."""
    tree = card.get("decision_tree", {})
    root_id = tree.get("root_node_id")
    nodes = tree.get("nodes", {})
    if not root_id or root_id not in nodes:
        return

    card_id = card.get("card_id", "")
    do_not_text = " ".join(card.get("do_not", []))

    # 1. Leg-elevation clinical safety invariant across ALL cards
    leg_elev_nodes = [
        nid for nid, node in nodes.items() if _is_affirmative_leg_elevation(node.get("instruction", ""))
    ]
    for elev_id in leg_elev_nodes:
        do_not_concepts = _extract_concepts(do_not_text)
        missing_do_not = sorted(LEG_ELEVATION_REQUIRED_EXCLUSIONS - do_not_concepts)
        if missing_do_not:
            errors.append(
                f"semantic(safety-predicate): card directs leg elevation in '{elev_id}' but do_not omits exclusions: {missing_do_not}"
            )

        paths = _all_simple_paths(nodes, root_id, elev_id)
        if not paths:
            continue

        for path in paths:
            gate_steps = [
                (nid, opt)
                for nid, opt in path[:-1]
                if opt is not None and nodes[nid].get("type") == "question"
            ]
            # Collect exclusions explicitly covered by safe-branch option labels along the path
            covered_concepts: set[str] = set()
            leg_gate_nodes: list[str] = []
            for nid, opt in gate_steps:
                node = nodes[nid]
                node_txt = f"{node.get('headline', '')} {node.get('instruction', '')} {node.get('warning', '')}"
                if not LEG_GATE_NODE_RE.search(node_txt):
                    continue
                node_concepts = _extract_concepts(node_txt) & LEG_ELEVATION_REQUIRED_EXCLUSIONS
                if not node_concepts:
                    continue
                leg_gate_nodes.append(nid)
                label = opt.get("label", "")
                label_concepts = _extract_concepts(label) & LEG_ELEVATION_REQUIRED_EXCLUSIONS
                covered_concepts |= label_concepts

                # Every concept mentioned in THIS gate's warning/instruction must be excluded in its safe option
                missing_here = sorted(node_concepts - label_concepts)
                if missing_here:
                    errors.append(
                        f"semantic(safety-predicate): node '{nid}' safe branch '{label}' -> '{opt.get('next_node_id')}' "
                        f"omits exclusions named in node instruction/warning: {missing_here}"
                    )
                if not SAFE_NEGATION_RE.search(label):
                    errors.append(
                        f"semantic(safety-predicate): node '{nid}' safe branch '{label}' lacks explicit affirmative exclusion"
                    )

                # Must route unsure/unsafe answers away from leg elevation to a conservative non-elevation node
                alt_opts = [o for o in node.get("options", []) if o is not opt]
                has_unsure_route = False
                for alt in alt_opts:
                    alt_label = alt.get("label", "")
                    alt_target = nodes.get(alt.get("next_node_id", ""), {})
                    alt_instr = alt_target.get("instruction", "")
                    if UNCERTAIN_TERM_RE.search(alt_label):
                        has_unsure_route = True
                        if _is_affirmative_leg_elevation(alt_instr):
                            errors.append(
                                f"semantic(safety-predicate): node '{nid}' routes uncertain option '{alt_label}' to leg elevation"
                            )
                        if not LEG_ELEVATION_NEGATED_RE.search(alt_instr):
                            errors.append(
                                f"semantic(safety-predicate): node '{nid}' uncertain branch target '{alt.get('next_node_id')}' "
                                "must explicitly forbid raising/elevating legs"
                            )
                if not has_unsure_route:
                    errors.append(
                        f"semantic(safety-predicate): leg-elevation gate '{nid}' must route unknown/unsure answers to a conservative hold node"
                    )

            missing_path_exclusions = sorted(LEG_ELEVATION_REQUIRED_EXCLUSIONS - covered_concepts)
            if missing_path_exclusions:
                errors.append(
                    f"semantic(safety-predicate): path to leg-elevation node '{elev_id}' omits required exclusions in safe branch predicates: {missing_path_exclusions}"
                )

            if card_id == "shock-circulatory":
                if len(leg_gate_nodes) < 2:
                    errors.append(
                        "semantic(safety-predicate): shock-circulatory must screen high-risk leg-elevation conditions "
                        "across separate explicit safety questions"
                    )
                # Confirm every uncertain option on leg-elevation gates routes to keep_still_position
                for gid in leg_gate_nodes:
                    gnode = nodes[gid]
                    unsure_targets = [
                        o.get("next_node_id")
                        for o in gnode.get("options", [])
                        if UNCERTAIN_TERM_RE.search(o.get("label", ""))
                    ]
                    if not unsure_targets or any(t != "keep_still_position" for t in unsure_targets):
                        errors.append(
                            f"semantic(safety-predicate): shock-circulatory gate '{gid}' must route uncertain/unknown answers to 'keep_still_position'"
                        )

    # 2. General contraindication / warning predicate check across ALL question nodes
    contraindication_trigger_re = re.compile(
        r"(?:never\s+(?:elevate|raise|roll|give|move|splint)\b|"
        r"do\s+not\s+(?:elevate|raise|roll|give)\b.*\bif\b|"
        r"confirm\s+no\b|safe\s+to\s+chew\s+aspirin\b|"
        r"downed\s+power\s+line\s+touches)",
        re.IGNORECASE,
    )
    for nid, node in nodes.items():
        if node.get("type") != "question":
            continue
        instr = node.get("instruction", "")
        warn = node.get("warning") or ""
        combined = f"{instr} {warn}"
        if not contraindication_trigger_re.search(combined):
            continue

        # Extract exclusion concepts specifically from warning (if triggered) or explicit precondition clauses
        source_text = warn if warn and contraindication_trigger_re.search(warn) else combined
        required = _extract_concepts(source_text)
        # Ignore breathing if only mentioned as an exception ("unless fluid threatens airway")
        if re.search(r"unless\s+[^.]*\bairway\b", source_text, re.IGNORECASE):
            required.discard("breathing")
        if not required:
            continue

        primary_opts = [o for o in node.get("options", []) if o.get("style", "primary") == "primary"]
        non_primary_opts = [o for o in node.get("options", []) if o.get("style", "primary") != "primary"]
        if not primary_opts:
            continue

        for popt in primary_opts:
            plabel = popt.get("label", "")
            # Check primary option represents a safe affirmative gate (skip if primary itself is a hold/monitor node)
            target_node = nodes.get(popt.get("next_node_id", ""), {})
            if CONSERVATIVE_HOLD_RE.search(target_node.get("instruction", "")) and not _is_affirmative_leg_elevation(
                target_node.get("instruction", "")
            ):
                continue

            plabel_concepts = _extract_concepts(plabel)
            missing = sorted(required - plabel_concepts)
            if missing:
                errors.append(
                    f"semantic(safety-predicate): node '{nid}' safe option '{plabel}' omits contraindication(s) "
                    f"from precondition/warning: {missing}"
                )

        if UNCERTAIN_TERM_RE.search(combined):
            if not any(UNCERTAIN_TERM_RE.search(o.get("label", "")) for o in non_primary_opts):
                errors.append(
                    f"semantic(safety-predicate): node '{nid}' mentions uncertainty in precondition/warning "
                    "but has no non-primary option routing uncertain answers safely"
                )


def validate_scene_safety_ordering(card: dict, errors: list[str]) -> None:
    """Semantic check: life-threatening hazard & victim-approach trauma cards must confirm scene safety at root."""
    tree = card.get("decision_tree", {})
    root_id = tree.get("root_node_id")
    nodes = tree.get("nodes", {})
    if not root_id or root_id not in nodes:
        return

    card_id = card.get("card_id", "")
    category = card.get("category", "")
    severity = card.get("severity", "")

    requires_victim_approach_gate = (
        card_id in VICTIM_APPROACH_SAFETY_CARDS
        or (category == "trauma_bleeding" and severity == "critical")
    )
    requires_root_scene_safety = (
        requires_victim_approach_gate
        or category in SCENE_HAZARD_CATEGORIES
        or card_id in ENVIRONMENTAL_HAZARD_CARDS
    )
    if not requires_root_scene_safety:
        return

    root = nodes[root_id]
    root_text = f"{root_id} {root.get('headline', '')} {root.get('instruction', '')} {root.get('warning', '')}"
    if not SCENE_SAFETY_SIGNAL_RE.search(root_text):
        errors.append(
            f"semantic(scene-safety): root node '{root_id}' of hazard/trauma card '{card_id}' "
            "must address scene safety or hazard isolation first"
        )

    if not requires_victim_approach_gate:
        return

    if root.get("type") != "question":
        errors.append(
            f"semantic(scene-safety): root node '{root_id}' of victim-approach card '{card_id}' "
            "must be type 'question' so responders can branch when the scene is unsafe"
        )

    root_instr = root.get("instruction", "")
    if PREMATURE_PHYSICAL_CARE_RE.search(root_instr):
        errors.append(
            f"semantic(scene-safety): root node '{root_id}' of '{card_id}' directs physical intervention "
            "before confirming scene safety"
        )

    options = root.get("options", [])
    danger_unsafe_opts = [
        o
        for o in options
        if o.get("style") == "danger" and UNSAFE_SCENE_OPTION_RE.search(o.get("label", ""))
    ]
    if not danger_unsafe_opts:
        errors.append(
            f"semantic(scene-safety): root node '{root_id}' of '{card_id}' must include a 'danger' option "
            "for an active hazard or uncertain scene safety"
        )
    else:
        for opt in danger_unsafe_opts:
            target = nodes.get(opt.get("next_node_id", ""), {})
            # Unsafe/stand-back branch must either be a conservative hold/evacuate node or a dedicated hazard-isolation step
            target_text = f"{target.get('headline', '')} {target.get('instruction', '')} {target.get('warning', '')}"
            if not (CONSERVATIVE_HOLD_RE.search(target_text) or SCENE_SAFETY_SIGNAL_RE.search(target_text)):
                errors.append(
                    f"semantic(scene-safety): root unsafe option '{opt.get('label')}' in '{card_id}' "
                    f"routes to '{opt.get('next_node_id')}' which does not instruct staying clear or isolating the hazard"
                )

    if card.get("call_emergency_immediately"):
        has_root_call = bool(root.get("call_emergency_prompt")) or bool(re.search(r"\b(?:911|112)\b", root_instr))
        has_unsafe_branch_call = any(
            bool(nodes.get(o.get("next_node_id", ""), {}).get("call_emergency_prompt"))
            for o in danger_unsafe_opts
        )
        if not (has_root_call or has_unsafe_branch_call):
            errors.append(
                f"semantic(scene-safety): critical emergency card '{card_id}' must prompt calling emergency services "
                "at root or on its unsafe-scene branch"
            )


def validate_card(
    card: dict,
    taxonomy_map: dict[str, dict],
    validator=None,
    filename_stem: str | None = None,
) -> list[str]:
    """Run structural, schema, taxonomy, graph, and semantic clinical-safety checks on a single card."""
    errors: list[str] = []
    validate_structural(card, errors)

    if validator is not None:
        for err in sorted(validator.iter_errors(card), key=str):
            errors.append(f"schema: {err.message} (path: {list(err.path)})")

    card_id = card.get("card_id", "")
    if filename_stem is not None and filename_stem != card_id:
        errors.append(f"filename '{filename_stem}.json' must match card_id '{card_id}.json'")
    if card_id not in taxonomy_map:
        errors.append(f"card_id '{card_id}' is not registered in contracts/taxonomy.json")
    else:
        tax_entry = taxonomy_map[card_id]
        if card.get("category") != tax_entry["category"]:
            errors.append(f"category '{card.get('category')}' != taxonomy '{tax_entry['category']}'")
        if card.get("severity") != tax_entry["severity"]:
            errors.append(f"severity '{card.get('severity')}' != taxonomy '{tax_entry['severity']}'")

    validate_tree(card, errors)
    validate_exclusion_predicates(card, errors)
    validate_scene_safety_ordering(card, errors)
    return errors


def validate_examples(taxonomy_ids: set[str]) -> int:
    if not EXAMPLES_DIR.exists():
        return 0
    example_errors = 0
    for path in sorted(EXAMPLES_DIR.glob("*.json")):
        try:
            load_json(path)
            print(f"[ OK ] example {path.name}")
        except json.JSONDecodeError as exc:
            print(f"[FAIL] example {path.name}: invalid JSON ({exc})")
            example_errors += 1

    routing_path = EXAMPLES_DIR / "routing-io.examples.jsonl"
    if routing_path.exists():
        with routing_path.open("r", encoding="utf-8") as fh:
            for lineno, line in enumerate(fh, start=1):
                if not line.strip():
                    continue
                row = json.loads(line)
                cids = row.get("output", {}).get("card_ids", [])
                unknown = [c for c in cids if c not in taxonomy_ids]
                if unknown:
                    print(f"[FAIL] {routing_path.name}:{lineno} references unknown card_ids: {unknown}")
                    example_errors += 1
        if example_errors == 0:
            print(f"[ OK ] example {routing_path.name}")
    return example_errors


def main() -> int:
    schema = load_json(SCHEMA_PATH)
    taxonomy = load_json(TAXONOMY_PATH)
    taxonomy_map = {item["card_id"]: item for item in taxonomy["cards"]}
    taxonomy_ids = set(taxonomy_map.keys())

    try:
        import jsonschema  # type: ignore

        validator = jsonschema.Draft202012Validator(schema)
    except ImportError:
        validator = None
        print("[info] jsonschema not installed; running built-in strict schema + graph + semantic safety checks.")

    card_files = sorted(CARDS_DIR.glob("*.json"))
    if not card_files:
        print(f"[error] No card JSON files found in {CARDS_DIR}")
        return 1

    total_errors = 0
    seen_ids: set[str] = set()

    for card_path in card_files:
        try:
            card = load_json(card_path)
        except json.JSONDecodeError as exc:
            print(f"[FAIL] {card_path.name}: invalid JSON ({exc})")
            total_errors += 1
            continue

        errors = validate_card(card, taxonomy_map, validator=validator, filename_stem=card_path.stem)
        card_id = card.get("card_id", "")
        if card_id in seen_ids:
            errors.append(f"duplicate card_id '{card_id}'")
        seen_ids.add(card_id)

        if errors:
            total_errors += len(errors)
            print(f"[FAIL] {card_path.name}")
            for msg in errors:
                print(f"       - {msg}")
        else:
            node_count = len(card["decision_tree"]["nodes"])
            print(f"[ OK ] {card_path.name} (v{card['version']}, {node_count} nodes)")

    total_errors += validate_examples(taxonomy_ids)

    missing_from_seed = sorted(taxonomy_ids - seen_ids)
    print(f"\nValidated {len(card_files)} card file(s); taxonomy coverage: {len(seen_ids)}/{len(taxonomy_ids)} cards.")
    if missing_from_seed:
        print(f"Missing cards ({len(missing_from_seed)}): {missing_from_seed}")
    return 1 if total_errors else 0


if __name__ == "__main__":
    sys.exit(main())

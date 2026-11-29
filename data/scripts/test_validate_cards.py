#!/usr/bin/env python3
"""Unit and negative regression tests for clinical semantic safety validation in validate_cards.py."""

from __future__ import annotations

import copy
import sys
import unittest
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import validate_cards as vc  # noqa: E402


class TestValidateCardsSemantics(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        taxonomy = vc.load_json(vc.TAXONOMY_PATH)
        cls.taxonomy_map = {item["card_id"]: item for item in taxonomy["cards"]}

    def _load_card(self, card_id: str) -> dict:
        return vc.load_json(vc.CARDS_DIR / f"{card_id}.json")

    def test_all_50_seed_cards_pass(self) -> None:
        card_files = sorted(vc.CARDS_DIR.glob("*.json"))
        self.assertEqual(len(card_files), 50)
        for path in card_files:
            card = vc.load_json(path)
            errors = vc.validate_card(card, self.taxonomy_map, filename_stem=path.stem)
            self.assertEqual(errors, [], f"{path.name} failed validation: {errors}")

    def test_shock_incomplete_predicate_omitting_head_or_pelvis_is_rejected(self) -> None:
        card = self._load_card("shock-circulatory")
        bad = copy.deepcopy(card)
        bad["decision_tree"]["nodes"]["check_breathing_safety"]["options"][0]["label"] = (
            "No neck/back/leg injury & breathing OK"
        )
        errors = vc.validate_card(bad, self.taxonomy_map, filename_stem="shock-circulatory")
        self.assertTrue(
            any("semantic(safety-predicate)" in e and ("head" in e or "pelvis_hip" in e) for e in errors),
            f"Expected head/pelvis exclusion error, got: {errors}",
        )

    def test_shock_single_gate_without_separate_questions_is_rejected(self) -> None:
        card = self._load_card("shock-circulatory")
        bad = copy.deepcopy(card)
        # Bypass separate questions directly to check_breathing_safety
        bad["decision_tree"]["nodes"]["call_and_treat_cause"]["options"][0]["next_node_id"] = (
            "check_breathing_safety"
        )
        del bad["decision_tree"]["nodes"]["check_head_spine_safety"]
        del bad["decision_tree"]["nodes"]["check_pelvic_leg_safety"]
        errors = vc.validate_card(bad, self.taxonomy_map, filename_stem="shock-circulatory")
        self.assertTrue(
            any("separate explicit safety questions" in e for e in errors),
            f"Expected separate-questions error, got: {errors}",
        )

    def test_shock_uncertain_branch_not_routing_to_keep_still_is_rejected(self) -> None:
        card = self._load_card("shock-circulatory")
        bad = copy.deepcopy(card)
        # Misroute unsure option to lay_flat_elevate
        bad["decision_tree"]["nodes"]["check_head_spine_safety"]["options"][2]["next_node_id"] = (
            "lay_flat_elevate"
        )
        errors = vc.validate_card(bad, self.taxonomy_map, filename_stem="shock-circulatory")
        self.assertTrue(
            any("semantic(safety-predicate)" in e for e in errors),
            f"Expected uncertain-route error, got: {errors}",
        )

    def test_amputation_directing_bleeding_control_at_root_is_rejected(self) -> None:
        card = self._load_card("amputation-first-aid")
        bad = copy.deepcopy(card)
        bad["decision_tree"]["root_node_id"] = "control_bleeding_first"
        del bad["decision_tree"]["nodes"]["scene_safety"]
        del bad["decision_tree"]["nodes"]["stay_back_call"]
        errors = vc.validate_card(bad, self.taxonomy_map, filename_stem="amputation-first-aid")
        self.assertTrue(
            any("semantic(scene-safety)" in e for e in errors),
            f"Expected scene-safety ordering error, got: {errors}",
        )

    def test_severe_bleeding_missing_unsafe_branch_is_rejected(self) -> None:
        card = self._load_card("severe-bleeding-control")
        bad = copy.deepcopy(card)
        bad["decision_tree"]["nodes"]["scene_safety"]["options"] = [
            bad["decision_tree"]["nodes"]["scene_safety"]["options"][0]
        ]
        del bad["decision_tree"]["nodes"]["stay_back_call"]
        errors = vc.validate_card(bad, self.taxonomy_map, filename_stem="severe-bleeding-control")
        self.assertTrue(
            any("semantic(scene-safety)" in e for e in errors),
            f"Expected missing unsafe-branch error, got: {errors}",
        )

    def test_vehicle_crash_omitting_wires_from_safe_predicate_is_rejected(self) -> None:
        card = self._load_card("vehicle-crash-scene-safety")
        bad = copy.deepcopy(card)
        bad["decision_tree"]["nodes"]["secure_scene"]["options"][0]["label"] = "Scene is safe to approach"
        errors = vc.validate_card(bad, self.taxonomy_map, filename_stem="vehicle-crash-scene-safety")
        self.assertTrue(
            any("semantic(safety-predicate)" in e and "downed_wire" in e for e in errors),
            f"Expected downed_wire predicate error, got: {errors}",
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)

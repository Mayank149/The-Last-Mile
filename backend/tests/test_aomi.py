"""AOMI chatbot tests: operational queries, map marking, routing, and decision critique."""

from __future__ import annotations

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.main import aomi_chat, reset_scenario  # noqa: E402
from app.modules.aomi import AomiChatRequest  # noqa: E402


def test_aomi_marks_location_and_finds_optimal_route() -> None:
    reset_scenario()
    mark_res = aomi_chat(AomiChatRequest(message="where is Sony World Junction on the map"))
    assert mark_res["map_focus"] is not None
    assert "Sony World" in mark_res["map_focus"]["label"]

    route_res = aomi_chat(AomiChatRequest(message="find optimal path from Bravo to INC-101"))
    assert route_res["map_route"] is not None
    assert len(route_res["map_route"]["path_coords"]) >= 2
    assert route_res["map_route"]["travel_time_sec"] > 0


def test_aomi_criticizes_suboptimal_team_assignment_and_suggests_better() -> None:
    reset_scenario()
    # INC-102 requires medical_aid; Delta lacks medical_aid while Bravo has it
    res = aomi_chat(AomiChatRequest(message="assign Delta to INC-102"))
    assert res["critique"] is not None
    assert res["suggested_alternative"] is not None
    assert "Bravo" in res["suggested_alternative"]["label"]
    assert res["state_changed"] is False

    # Operator can force override if desired
    forced = aomi_chat(AomiChatRequest(message="assign Delta to INC-102", force=True))
    assert forced["state_changed"] is True
    assert forced["map_route"] is not None


def test_aomi_can_mark_shelter_unavailable_and_available() -> None:
    reset_scenario()
    res1 = aomi_chat(AomiChatRequest(message="close shelter 2"))
    assert res1["state_changed"] is True
    assert "UNAVAILABLE" in res1["reply"].upper()

    res2 = aomi_chat(AomiChatRequest(message="open Ejipura shelter"))
    assert res2["state_changed"] is True
    assert "AVAILABLE" in res2["reply"].upper()


def test_aomi_dispatch_asks_target_when_unset_and_declines_unsupported() -> None:
    reset_scenario()
    # Dispatching Alpha without target incident asks operator where to send it
    ask_res = aomi_chat(AomiChatRequest(message="dispatch Alpha"))
    assert ask_res["state_changed"] is False
    assert "INC-" in ask_res["reply"].upper()

    # Unsupported request is declined honestly without mutating state
    unsup = aomi_chat(AomiChatRequest(message="order a pizza for the team"))
    assert unsup["state_changed"] is False
    assert any(w in unsup["reply"].lower() for w in ["cannot", "can't", "don't have", "do not have", "capability", "unable"])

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

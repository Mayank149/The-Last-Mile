"""Phase 5 tests: OR-Tools resource allocation and baseline comparison."""

from __future__ import annotations

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.main import (  # noqa: E402
    activate_dispatched_routes,
    reset_scenario,
    resolve_incidents,
    run_resource_allocation,
)
from app.models.domain import (  # noqa: E402
    Coordinates,
    DispatchActivateRequest,
    DispatchAssignmentRef,
    Incident,
    IncidentStatus,
    IncidentType,
    NeedType,
    RescueTeam,
    ResolveIncidentsRequest,
    UrgencyLevel,
    VerificationStatus,
)
from app.modules.allocation import run_allocation  # noqa: E402
from app.state import get_state  # noqa: E402


def test_allocation_respects_verification_capability_and_compares_baseline() -> None:
    reset_scenario()
    res = run_resource_allocation()
    assert "human_review_note" in res
    opt = res["optimised"]
    base = res["baseline"]

    # Verified incidents (inc-101..105) should be assigned; inc-106 (unverified) must remain unassigned
    assigned_ids = {a["incident_id"] for a in opt["assignments"]}
    assert "inc-106" not in assigned_ids
    unassigned_ids = {u["incident_id"] for u in opt["unassigned"]}
    assert "inc-106" in unassigned_ids
    assert opt["total_assigned"] == 5
    assert base["total_assigned"] >= 1
    assert opt["total_priority_covered"] >= base["total_priority_covered"]
    # Realistic 15-30 min simulated ETAs
    for a in opt["assignments"]:
        assert 15 * 60 <= a["travel_time_sec"] <= 30 * 60


def test_engaged_team_assigned_only_when_faster_by_more_than_15_min(monkeypatch) -> None:
    reset_scenario()
    s = get_state()
    assert s.network is not None

    inc = Incident(
        id="inc-test",
        original_message="Test incident",
        incident_type=IncidentType.FLOODING,
        need_type=NeedType.MEDICAL_AID,
        urgency=UrgencyLevel.CRITICAL,
        priority_score=10,
        required_capability="medical_aid",
        estimated_demand=1,
        coordinates=Coordinates(lat=12.9362, lon=77.6268),
        confidence=0.95,
        verification=VerificationStatus.VERIFIED,
    )
    free_team = RescueTeam(
        id="team-free",
        name="Free Medical",
        coordinates=Coordinates(lat=12.9296, lon=77.6202),
        availability="available",
        capacity=2,
        capabilities=["medical_aid"],
    )
    engaged_team = RescueTeam(
        id="team-engaged",
        name="Engaged Medical",
        coordinates=Coordinates(lat=12.9412, lon=77.6195),
        availability="busy",
        busy_remaining_sec=15 * 60,  # 15 min until free
        buffer_sec=15 * 60,          # 15 min buffer
        capacity=2,
        capabilities=["medical_aid"],
    )

    # Case 1: Free team is 60 min away; engaged team is 15 + 15 + 10 = 40 min total (diff = 20 min > 15 min)
    def fake_shortest_path_case1(_dg, _net, origin, _dest):
        if origin.lat == free_team.coordinates.lat:
            return (60 * 60.0, 4000.0, [[origin.lat, origin.lon], [inc.coordinates.lat, inc.coordinates.lon]], ["e1"])
        return (10 * 60.0, 700.0, [[origin.lat, origin.lon], [inc.coordinates.lat, inc.coordinates.lon]], ["e2"])

    monkeypatch.setattr("app.modules.allocation.shortest_path_between", fake_shortest_path_case1)
    res1 = run_allocation(s.network, [free_team, engaged_team], [inc])
    assert res1["optimised"]["assignments"][0]["team_id"] == "team-engaged"
    assert res1["optimised"]["assignments"][0]["travel_time_sec"] == 40 * 60.0

    # Case 2: Free team is 50 min away; engaged team is 40 min total (diff = 10 min <= 15 min) -> free team wins
    def fake_shortest_path_case2(_dg, _net, origin, _dest):
        if origin.lat == free_team.coordinates.lat:
            return (50 * 60.0, 3200.0, [[origin.lat, origin.lon], [inc.coordinates.lat, inc.coordinates.lon]], ["e1"])
        return (10 * 60.0, 700.0, [[origin.lat, origin.lon], [inc.coordinates.lat, inc.coordinates.lon]], ["e2"])

    monkeypatch.setattr("app.modules.allocation.shortest_path_between", fake_shortest_path_case2)
    res2 = run_allocation(s.network, [free_team, engaged_team], [inc])
    assert res2["optimised"]["assignments"][0]["team_id"] == "team-free"


def test_resolve_incident_returns_to_base_or_dispatches_closer_freed_team() -> None:
    reset_scenario()
    s = get_state()

    # Verify inc-106 near Ejipura/Vivek Nagar (closer to inc-101/team-3 than inc-104/team-4,
    # using team-1 and team-2 both having "assessment" capability!)
    s.incidents["inc-106"].coordinates = Coordinates(lat=12.9368, lon=77.6260)
    s.incidents["inc-106"].verification = VerificationStatus.VERIFIED

    # Mark inc-101, inc-103, inc-105 as already resolved so only inc-106 is open when team-2 and team-4 free up
    for iid in ("inc-101", "inc-103", "inc-105"):
        s.incidents[iid].status = IncidentStatus.RESOLVED
    # Set team-1 and team-3 busy so only team-2 and team-4 compete when freed simultaneously
    s.teams["team-1"].availability = "busy"
    s.teams["team-3"].availability = "busy"

    # Dispatch team-2 -> inc-102 (closer to inc-106) and team-4 -> inc-104 (farther from inc-106)
    activate_dispatched_routes(
        DispatchActivateRequest(
            assignments=[
                DispatchAssignmentRef(team_id="team-2", incident_id="inc-102"),
                DispatchAssignmentRef(team_id="team-4", incident_id="inc-104"),
            ]
        )
    )

    # Resolve both inc-102 and inc-104 at the same time; team-2 and team-4 both become free.
    # Both support "assessment", so the closer team (team-2) must go to inc-106 while team-4 returns to base!
    res = resolve_incidents(ResolveIncidentsRequest(incident_ids=["inc-102", "inc-104"]))
    assert set(res["resolved_incident_ids"]) == {"inc-102", "inc-104"}
    assert len(res["reassigned"]) == 1
    assert res["reassigned"][0]["team_id"] == "team-2"
    assert res["reassigned"][0]["incident_id"] == "inc-106"
    assert len(res["returning_to_base"]) == 1
    assert res["returning_to_base"][0]["team_id"] == "team-4"

    # Now resolve inc-106 with no remaining open incidents -> team-2 returns to base
    res2 = resolve_incidents(ResolveIncidentsRequest(incident_ids=["inc-106"]))
    assert len(res2["reassigned"]) == 0
    assert len(res2["returning_to_base"]) == 1
    assert res2["returning_to_base"][0]["team_id"] == "team-2"
    assert s.incidents["inc-106"].status == IncidentStatus.RESOLVED

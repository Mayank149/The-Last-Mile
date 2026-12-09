"""AOMI — Advanced Operational Management Intelligence.

Self-contained agentic conversational operations assistant module.
Uses Gemini function-calling with live scenario tools (with deterministic local fallback
when Gemini is unavailable) to answer operational queries, mark locations/routes on the map,
execute road/team/shelter/dispatch/resolution commands, ask for missing targets, decline
unsupported requests honestly, and critique suboptimal or risky decisions.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.config import settings
from app.models.domain import (
    Coordinates,
    DispatchAssignmentRef,
    IncidentStatus,
    RoadStatus,
    VerificationStatus,
)
from app.modules.coverage import compute_zone_gaps
from app.modules.dispatch import activate_dispatch, resolve_incidents_and_dispatch
from app.modules.incidents import KORAMANGALA_LANDMARKS
from app.modules.simulation import (
    apply_road_disruptions,
    shortest_path_between,
    shortest_path_for_team,
    straight_line_air_route,
)
from app.state import ScenarioState

logger = logging.getLogger(__name__)

PROJECT_KNOWLEDGE = (
    "**THE LAST MILE** is an AI-assisted urban flood emergency response & dispatch platform for **Koramangala & Ejipura, Bengaluru**:\n"
    "- **Real OSM Road Graph:** Uses OpenStreetMap road segments with realistic flood speeds (`trunk` 14 km/h down to `living_street` 6 km/h), 480s dispatch mobilization overhead, and 18s junction delays.\n"
    "- **AI Incident Intake (FR-02/FR-03):** Extracts urgency, need type, capability, and landmarks from raw citizen messages using Gemini (with local fallback); ambiguous locations stay `UNVERIFIED` until pinned by an operator.\n"
    "- **Road Disruption Simulator:** Supports marking roads **Blocked** or **Degraded (3× travel time)** and simulates reachability/detours from teams' live positions.\n"
    "- **Coverage Gap Detector (FR-04):** Scores all 6 Koramangala & Ejipura zones using coverage deficit (35%), road accessibility (30%), reporting uncertainty (20%), and nearby team capacity (15%).\n"
    "- **OR-Tools MILP Allocation (FR-05):** Optimally assigns rescue units (`Alpha` & `Charlie` Rafts, `Bravo` Ambulance, `Delta` Rescue Truck, `Echo` Rapid Assessment) vs a nearest-eligible baseline.\n"
    "- **Aerial High-Priority Units:** `Falcon Aerial Drone` (60 km/h) and `Garuda Rescue Helicopter` (110 km/h) fly straight-line paths bypassing road closures, under AOMI's strict control—only deployed if roads are completely blocked, all ground teams are busy, or AOMI grants permission.\n"
    "- **3D Sector Scanner & AOMI:** Interactive 3D spatial radar (with red triangles for unavailable shelters) and **AOMI**, your agentic operations copilot."
)


class AomiChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class AomiChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)
    history: list[AomiChatMessage] = Field(default_factory=list)
    force: bool = False  # True when operator explicitly overrides AOMI's critique
    team_positions: dict[str, Coordinates] | None = None


@dataclass
class _TurnSideEffects:
    intent: str = "agentic"
    state_changed: bool = False
    critique: dict[str, Any] | None = None
    suggested_alternative: dict[str, Any] | None = None
    map_focus: dict[str, Any] | None = None
    map_route: dict[str, Any] | None = None
    dispatch_action: dict[str, Any] | None = None
    resolve_action: dict[str, Any] | None = None
    return_to_base_action: dict[str, Any] | None = None


# ---------------------------------------------------------------------------
# Entity resolution helpers
# ---------------------------------------------------------------------------


def _resolve_place_coords(
    query: str, state: ScenarioState
) -> tuple[Coordinates | None, str]:
    """Resolve an incident ID, team name/ID, shelter name/ID, or Koramangala landmark to Coordinates."""
    q = query.strip().lower()
    if not q:
        return None, ""

    # 1. Incident ID (e.g. inc-101)
    for inc in state.incidents.values():
        if inc.id.lower() in q or (inc.location_hint and inc.location_hint.lower() in q):
            if inc.coordinates is not None:
                return inc.coordinates, f"{inc.id.upper()} ({inc.location_hint})"

    # 2. Team ID or name (e.g. alpha, team-1)
    for team in state.teams.values():
        short = team.name.split(" ")[0].lower()
        if team.id.lower() in q or short in q or team.name.lower() in q:
            return team.coordinates, team.name

    # 3. Shelter ID or name
    sid = _match_shelter_id(q, state)
    if sid and sid in state.shelters:
        sh = state.shelters[sid]
        return sh.coordinates, sh.name.replace(" (Simulated)", "")

    # 4. Known Koramangala & Ejipura landmarks
    for aliases, canonical, lat, lon in KORAMANGALA_LANDMARKS:
        if any(alias in q for alias in aliases):
            return Coordinates(lat=lat, lon=lon), canonical

    return None, ""


def _match_shelter_id(text: str, state: ScenarioState) -> str:
    """Match a shelter ID or neighborhood/name keyword from natural language."""
    lower = text.lower().strip()
    if not lower:
        return ""
    for s in state.shelters.values():
        sid_num = s.id.split("-")[-1]
        if s.id.lower() in lower or f"shelter {sid_num}" in lower or f"shelter-{sid_num}" in lower:
            return s.id
        clean_name = (
            s.name.lower()
            .replace("(simulated)", "")
            .replace("relief camp", "")
            .replace("shelter", "")
            .strip()
        )
        tokens = [w for w in re.split(r"[\s/]+", clean_name) if len(w) > 2]
        if any(tok in lower for tok in tokens):
            return s.id
    return ""


def _match_team_id(text: str, state: ScenarioState) -> str:
    lower = text.lower().strip()
    if not lower:
        return ""
    for t in state.teams.values():
        short = t.name.split(" ")[0].lower()
        if t.id.lower() in lower or short in lower or t.name.lower() in lower:
            return t.id
        if t.is_aerial:
            if "drone" in t.name.lower() and "drone" in lower:
                return t.id
            if "helicopter" in t.name.lower() and any(k in lower for k in ["helicopter", "heli", "chopper"]):
                return t.id
    return ""


def _match_incident_id(text: str, state: ScenarioState) -> str:
    lower = text.lower().strip()
    if not lower:
        return ""
    for inc in state.incidents.values():
        if inc.id.lower() in lower:
            return inc.id
    return ""


def _find_matching_edges(road_query: str, state: ScenarioState) -> list[str]:
    """Find road edge IDs matching a road name substring."""
    assert state.network is not None
    q = road_query.strip().lower()
    if not q:
        return []
    matches = [
        e.id
        for e in state.network.edges.values()
        if e.name and q in e.name.lower()
    ]
    return matches[:12]


def _find_best_team_for_incident(inc: Any, state: ScenarioState) -> Any | None:
    assert state.network is not None
    if inc.coordinates is None:
        return None
    active_dg = state.network.active_digraph()
    best_team = None
    best_time = float("inf")
    for t in state.teams.values():
        if t.is_aerial and not t.aomi_authorized:
            continue
        if t.availability != "available" or inc.required_capability not in t.capabilities:
            continue
        res = shortest_path_between(active_dg, state.network, t.coordinates, inc.coordinates)
        if res and res[0] < best_time:
            best_time = res[0]
            best_team = t
    return best_team


def _build_context_snapshot(state: ScenarioState) -> dict[str, Any]:
    """Summarize current live operational state for Gemini reasoning."""
    assert state.network is not None
    blocked = sorted({e.name for e in state.network.edges.values() if e.status == RoadStatus.BLOCKED})
    degraded = sorted({e.name for e in state.network.edges.values() if e.status == RoadStatus.DEGRADED})

    return {
        "area": state.get_metadata().area_name,
        "roads": {
            "total_edges": len(state.network.edges),
            "blocked_road_names": blocked,
            "degraded_road_names": degraded,
        },
        "incidents": [
            {
                "id": i.id,
                "urgency": i.urgency.value,
                "priority": i.priority_score,
                "need": i.need_type.value,
                "required_capability": i.required_capability,
                "status": i.status.value,
                "verification": i.verification.value,
                "location": i.location_hint,
            }
            for i in state.incidents.values()
        ],
        "teams": [
            {
                "id": t.id,
                "name": t.name,
                "availability": t.availability,
                "capacity": t.capacity,
                "capabilities": t.capabilities,
                "assigned_incident_ids": t.assigned_incident_ids,
            }
            for t in state.teams.values()
        ],
        "shelters": [
            {
                "id": s.id,
                "name": s.name.replace(" (Simulated)", ""),
                "occupancy": f"{s.simulated_occupancy}/{s.capacity}",
                "availability": s.availability,
            }
            for s in state.shelters.values()
        ],
    }


# ---------------------------------------------------------------------------
# Agentic Tool Implementations (shared by Gemini function calling & fallback)
# ---------------------------------------------------------------------------


def _tool_get_operational_overview(state: ScenarioState, fx: _TurnSideEffects) -> dict[str, Any]:
    fx.intent = "status_overview"
    return _build_context_snapshot(state)


def _tool_list_roads(
    state: ScenarioState, fx: _TurnSideEffects, status_filter: str = "all"
) -> dict[str, Any]:
    assert state.network is not None
    fx.intent = "list_roads"
    blocked = sorted({e.name for e in state.network.edges.values() if e.status == RoadStatus.BLOCKED})
    degraded = sorted({e.name for e in state.network.edges.values() if e.status == RoadStatus.DEGRADED})
    return {
        "total_edges": len(state.network.edges),
        "blocked_roads": blocked if status_filter in ("all", "blocked") else [],
        "degraded_roads": degraded if status_filter in ("all", "degraded") else [],
    }


def _tool_list_incidents(
    state: ScenarioState, fx: _TurnSideEffects, status_filter: str = "all"
) -> dict[str, Any]:
    fx.intent = "list_incidents"
    items = []
    for inc in sorted(state.incidents.values(), key=lambda x: x.priority_score, reverse=True):
        if status_filter == "active" and inc.status == IncidentStatus.RESOLVED:
            continue
        if status_filter == "resolved" and inc.status != IncidentStatus.RESOLVED:
            continue
        items.append(
            {
                "id": inc.id,
                "urgency": inc.urgency.value,
                "priority_score": inc.priority_score,
                "need_type": inc.need_type.value,
                "required_capability": inc.required_capability,
                "status": inc.status.value,
                "verification": inc.verification.value,
                "location_hint": inc.location_hint,
            }
        )
    return {"count": len(items), "incidents": items}


def _tool_list_teams(state: ScenarioState, fx: _TurnSideEffects) -> dict[str, Any]:
    fx.intent = "list_teams"
    return {
        "teams": [
            {
                "id": t.id,
                "name": t.name,
                "availability": t.availability,
                "capacity": t.capacity,
                "capabilities": t.capabilities,
                "assigned_incident_ids": t.assigned_incident_ids,
            }
            for t in state.teams.values()
        ]
    }


def _tool_list_shelters(state: ScenarioState, fx: _TurnSideEffects) -> dict[str, Any]:
    fx.intent = "list_shelters"
    return {
        "shelters": [
            {
                "id": s.id,
                "name": s.name.replace(" (Simulated)", ""),
                "occupancy": s.simulated_occupancy,
                "capacity": s.capacity,
                "availability": s.availability,
            }
            for s in state.shelters.values()
        ]
    }


def _tool_analyze_coverage_gaps(state: ScenarioState, fx: _TurnSideEffects) -> dict[str, Any]:
    assert state.network is not None
    fx.intent = "coverage_gaps"
    gaps = compute_zone_gaps(
        network=state.network,
        zones=state.zones,
        teams=list(state.teams.values()),
        incidents=list(state.incidents.values()),
    )
    return {"zones": gaps["zones"][:4], "note": gaps["note"]}


def _tool_mark_location_on_map(
    state: ScenarioState, fx: _TurnSideEffects, query: str
) -> dict[str, Any]:
    fx.intent = "mark_location"
    coords, label = _resolve_place_coords(query, state)
    if coords is None:
        return {
            "ok": False,
            "error": f"Could not resolve '{query}' to a known landmark, incident, team, or shelter in Koramangala & Ejipura.",
        }
    fx.map_focus = {"lat": coords.lat, "lon": coords.lon, "label": label}
    return {"ok": True, "label": label, "lat": coords.lat, "lon": coords.lon}


def _tool_find_optimal_route(
    state: ScenarioState, fx: _TurnSideEffects, origin: str, destination: str
) -> dict[str, Any]:
    assert state.network is not None
    fx.intent = "find_route"
    orig_coords, orig_label = _resolve_place_coords(origin, state)
    dest_coords, dest_label = _resolve_place_coords(destination, state)
    if not orig_coords or not dest_coords:
        return {
            "ok": False,
            "error": "Could not resolve both origin and destination to known locations in Koramangala & Ejipura.",
        }
    active_dg = state.network.active_digraph()
    orig_tid = _match_team_id(origin, state)
    orig_team = state.teams.get(orig_tid) if orig_tid else None
    if orig_team and orig_team.is_aerial:
        res = straight_line_air_route(orig_coords, dest_coords, orig_team.air_speed_kmh or 60.0)
    else:
        res = shortest_path_between(active_dg, state.network, orig_coords, dest_coords)
    if res is None:
        return {
            "ok": False,
            "error": f"No open road path currently exists between {orig_label} and {dest_label} due to road closures.",
        }
    t_sec, dist_m, path_coords, _ = res
    fx.map_route = {
        "origin_label": orig_label,
        "destination_label": dest_label,
        "travel_time_sec": t_sec,
        "distance_m": dist_m,
        "path_coords": path_coords,
    }
    return {
        "ok": True,
        "origin": orig_label,
        "destination": dest_label,
        "travel_time_sec": round(t_sec),
        "travel_time_min": max(1, round(t_sec / 60)),
        "distance_m": round(dist_m),
    }


def _tool_update_road_status(
    state: ScenarioState,
    fx: _TurnSideEffects,
    road_name: str,
    status: str,
    force: bool = False,
) -> dict[str, Any]:
    assert state.network is not None
    fx.intent = "disrupt_road"
    edge_ids = _find_matching_edges(road_name, state)
    if not edge_ids:
        return {
            "ok": False,
            "error": f"No OSM road segments matched '{road_name}' in Koramangala & Ejipura.",
        }
    try:
        target_status = RoadStatus(status.lower())
    except ValueError:
        return {"ok": False, "error": f"Invalid road status '{status}'. Use open, degraded, or blocked."}

    sample_edge = state.network.edges[edge_ids[0]]
    if (
        target_status == RoadStatus.BLOCKED
        and not force
        and sample_edge.road_type in ("primary", "secondary", "trunk")
    ):
        fx.critique = {
            "severity": "warning",
            "title": f"Operational Risk: Blocking Major Arterial ({sample_edge.name})",
            "reason": (
                f"'{sample_edge.name}' is a {sample_edge.road_type} corridor ({len(edge_ids)} segments). "
                "Blocking it may isolate nearby blocks or significantly increase rescue travel times."
            ),
            "recommendation": "Consider marking it Degraded (3x slowdown) instead if partial floodwater is passable, or confirm to force full closure.",
        }
        fx.suggested_alternative = {
            "label": f"Degrade {sample_edge.name} (3×) Instead",
            "message": f"degrade {sample_edge.name}",
        }
        return {
            "ok": False,
            "blocked_by_critique": True,
            "critique": fx.critique,
            "road_name": sample_edge.name,
        }

    updated = apply_road_disruptions(
        network=state.network,
        edge_ids=edge_ids,
        status=target_status,
        apply_reverse=True,
    )
    fx.state_changed = True
    return {
        "ok": True,
        "road_name": sample_edge.name,
        "updated_segments": len(updated),
        "new_status": target_status.value.upper(),
    }


def _tool_set_shelter_availability(
    state: ScenarioState,
    fx: _TurnSideEffects,
    shelter_query: str,
    availability: str,
) -> dict[str, Any]:
    fx.intent = "toggle_shelter"
    sid = _match_shelter_id(shelter_query, state)
    sh = state.shelters.get(sid)
    if not sh:
        available_list = [
            {"id": s.id, "name": s.name.replace(" (Simulated)", ""), "availability": s.availability}
            for s in state.shelters.values()
        ]
        return {
            "ok": False,
            "needs_clarification": True,
            "error": f"Could not identify shelter from '{shelter_query}'.",
            "shelters": available_list,
        }
    norm_avail = availability.lower().strip()
    if norm_avail not in ("available", "unavailable"):
        norm_avail = "unavailable" if sh.availability == "available" else "available"
    sh.availability = norm_avail  # type: ignore[assignment]
    fx.state_changed = True
    return {
        "ok": True,
        "shelter_id": sh.id,
        "shelter_name": sh.name.replace(" (Simulated)", ""),
        "availability": sh.availability.upper(),
    }


def _tool_dispatch_team(
    state: ScenarioState,
    fx: _TurnSideEffects,
    team_query: str,
    target_incident_query: str = "",
    force: bool = False,
    dispatch_now: bool = False,
    team_positions: dict[str, Coordinates] | None = None,
) -> dict[str, Any]:
    assert state.network is not None
    fx.intent = "assign_team"
    tid = _match_team_id(team_query, state)
    team = state.teams.get(tid)
    if not team:
        return {
            "ok": False,
            "needs_clarification": True,
            "error": f"Could not identify rescue team from '{team_query}'.",
            "teams": [{"id": t.id, "name": t.name, "availability": t.availability} for t in state.teams.values()],
        }

    inc_id = _match_incident_id(target_incident_query, state) if target_incident_query else ""
    if not inc_id:
        # Check if the team already has a target incident assigned!
        existing_open = [
            iid
            for iid in team.assigned_incident_ids
            if iid in state.incidents and state.incidents[iid].status != IncidentStatus.RESOLVED
        ]
        if existing_open:
            inc_id = existing_open[0]
        else:
            open_verified = [
                {
                    "id": i.id.upper(),
                    "urgency": i.urgency.value,
                    "location": i.location_hint,
                    "required_capability": i.required_capability,
                }
                for i in sorted(state.incidents.values(), key=lambda x: x.priority_score, reverse=True)
                if i.status != IncidentStatus.RESOLVED and i.verification == VerificationStatus.VERIFIED
            ]
            return {
                "ok": False,
                "needs_clarification": True,
                "team_name": team.name,
                "message": f"{team.name} does not have a target incident set yet. Ask the operator which incident to dispatch {team.name} to.",
                "verified_open_incidents": open_verified,
            }

    inc = state.incidents.get(inc_id)
    if not inc:
        return {"ok": False, "error": f"Incident '{inc_id}' not found."}

    if inc.coordinates is None or inc.verification != VerificationStatus.VERIFIED:
        fx.critique = {
            "severity": "critical",
            "title": f"Blocked: {inc.id.upper()} Location Unverified",
            "reason": f"{inc.id.upper()} has unverified coordinates. Dispatching without operator verification violates safety rules.",
            "recommendation": "Pin and verify the incident location on the map first.",
        }
        return {"ok": False, "blocked_by_critique": True, "critique": fx.critique}

    if team.availability != "available" and inc.id not in team.assigned_incident_ids and not force:
        better = _find_best_team_for_incident(inc, state)
        fx.critique = {
            "severity": "warning",
            "title": f"{team.name} is Currently {team.availability.upper()}",
            "reason": f"{team.name} is currently {team.availability} and unavailable for immediate dispatch.",
            "recommendation": (
                f"Assign {better.name} instead (available & supports {inc.required_capability})."
                if better
                else "Wait until the team becomes available or override."
            ),
        }
        if better:
            fx.suggested_alternative = {
                "label": f"Assign {better.name.split(' ')[0]} Instead",
                "message": f"assign {better.id} to {inc.id}",
            }
        return {"ok": False, "blocked_by_critique": True, "critique": fx.critique}

    if inc.required_capability not in team.capabilities and not force:
        better = _find_best_team_for_incident(inc, state)
        fx.critique = {
            "severity": "warning",
            "title": f"Capability Mismatch for {inc.id.upper()}",
            "reason": (
                f"{inc.id.upper()} is a {inc.urgency.value.upper()} incident requiring {inc.required_capability}, "
                f"but {team.name} only has {', '.join(team.capabilities)}."
            ),
            "recommendation": (
                f"Dispatch {better.name} instead — it is available and equipped for {inc.required_capability}."
                if better
                else "No primary-capability unit is free; you may force this alternate assignment if urgent."
            ),
        }
        if better:
            fx.suggested_alternative = {
                "label": f"Assign {better.name.split(' ')[0]} Instead",
                "message": f"assign {better.id} to {inc.id}",
            }
        return {"ok": False, "blocked_by_critique": True, "critique": fx.critique}

    active_dg = state.network.active_digraph()
    origin_coords = (team_positions or {}).get(team.id) or team.coordinates
    if team.is_aerial:
        # AOMI explicitly authorizes aerial deployment and uses straight-line flight path
        team.aomi_authorized = True
        res = shortest_path_for_team(
            active_dg,
            state.network,
            team.model_copy(update={"coordinates": origin_coords}),
            inc.coordinates,
        )
    else:
        res = shortest_path_between(active_dg, state.network, origin_coords, inc.coordinates)
    if res is None:
        return {
            "ok": False,
            "error": f"{inc.id.upper()} is currently unreachable from {team.name} due to blocked roads.",
        }

    activate_dispatch(
        teams=state.teams,
        incidents=state.incidents,
        assignments=[DispatchAssignmentRef(team_id=team.id, incident_id=inc.id)],
    )
    t_sec, dist_m, path_coords, _ = res
    fx.state_changed = True
    fx.map_route = {
        "origin_label": team.name,
        "destination_label": f"{inc.id.upper()} ({inc.location_hint})",
        "travel_time_sec": t_sec,
        "distance_m": dist_m,
        "path_coords": path_coords,
    }
    if dispatch_now:
        fx.dispatch_action = {
            "team_id": team.id,
            "team_name": team.name,
            "incident_id": inc.id,
            "incident_label": f"{inc.id.upper()} · {inc.location_hint}",
            "path_coords": path_coords,
            "travel_time_sec": t_sec,
            "busy_wait_sec": team.busy_remaining_sec if team.availability == "busy" else 0.0,
            "buffer_sec": team.buffer_sec if team.availability == "busy" else 0.0,
        }
    return {
        "ok": True,
        "mode": "dispatched" if dispatch_now else "assigned_awaiting_dispatch",
        "team_name": team.name,
        "incident_id": inc.id.upper(),
        "location": inc.location_hint,
        "eta_sec": round(t_sec),
        "distance_m": round(dist_m),
    }


def _tool_resolve_incident(
    state: ScenarioState, fx: _TurnSideEffects, incident_query: str
) -> dict[str, Any]:
    assert state.network is not None
    fx.intent = "resolve_incident"
    inc_id = _match_incident_id(incident_query, state)
    if not inc_id or inc_id not in state.incidents:
        return {"ok": False, "error": f"Could not find incident '{incident_query}'."}
    result = resolve_incidents_and_dispatch(
        network=state.network,
        teams=state.teams,
        incidents=state.incidents,
        incident_ids=[inc_id],
    )
    fx.state_changed = True
    fx.resolve_action = {
        "resolved_incident_ids": result["resolved_incident_ids"],
        "reassigned": result.get("reassigned", []),
        "returning_to_base": result.get("returning_to_base", []),
        "incidents": result.get("incidents", []),
        "teams": result.get("teams", []),
    }
    return {
        "ok": True,
        "resolved_ids": result.get("resolved_incident_ids", [inc_id]),
        "reassigned": result.get("reassigned", []),
        "returning_to_base": result.get("returning_to_base", []),
    }


def _tool_set_team_availability(
    state: ScenarioState, fx: _TurnSideEffects, team_query: str, availability: str
) -> dict[str, Any]:
    fx.intent = "toggle_team"
    tid = _match_team_id(team_query, state)
    team = state.teams.get(tid)
    if not team:
        return {"ok": False, "error": f"Could not identify team '{team_query}'."}
    avail = availability.lower().strip()
    if avail not in ("available", "busy"):
        return {"ok": False, "error": "Availability must be 'available' or 'busy'."}
    team.availability = avail  # type: ignore[assignment]
    if avail == "available":
        team.busy_remaining_sec = 0.0
        team.buffer_sec = 0.0
    fx.state_changed = True
    return {"ok": True, "team_name": team.name, "availability": team.availability.upper()}


def _tool_return_to_base(
    state: ScenarioState,
    fx: _TurnSideEffects,
    team_query: str,
    team_positions: dict[str, Coordinates] | None = None,
) -> dict[str, Any]:
    assert state.network is not None
    fx.intent = "return_to_base"
    tid = _match_team_id(team_query, state)
    team = state.teams.get(tid)
    if not team:
        return {"ok": False, "error": f"Could not identify team '{team_query}'."}

    base_coords = team.base_coordinates or team.coordinates
    origin_coords = (team_positions or {}).get(team.id) or team.coordinates
    active_dg = state.network.active_digraph()

    res = shortest_path_for_team(
        active_dg,
        state.network,
        team.model_copy(update={"coordinates": origin_coords}),
        base_coords,
    )
    if res is not None:
        t_sec, dist_m, path_coords, _ = res
    else:
        t_sec, dist_m = 60.0, 0.0
        path_coords = [[origin_coords.lat, origin_coords.lon], [base_coords.lat, base_coords.lon]]

    if len(path_coords) < 2:
        path_coords = [[origin_coords.lat, origin_coords.lon], [base_coords.lat, base_coords.lon]]

    # Release any assigned open incidents back to OPEN if no other team holds them
    for iid in list(team.assigned_incident_ids):
        inc = state.incidents.get(iid)
        if inc and inc.status == IncidentStatus.ASSIGNED:
            other_holding = any(
                other.id != team.id and iid in other.assigned_incident_ids
                for other in state.teams.values()
            )
            if not other_holding:
                inc.status = IncidentStatus.OPEN

    team.assigned_incident_ids = []
    team.availability = "available"
    team.busy_remaining_sec = 0.0
    team.buffer_sec = 0.0
    if team.is_aerial:
        team.aomi_authorized = False
    team.coordinates = base_coords.model_copy()

    fx.state_changed = True
    fx.map_route = {
        "origin_label": team.name,
        "destination_label": f"{team.name} Base",
        "travel_time_sec": max(t_sec, 60.0),
        "distance_m": dist_m,
        "path_coords": path_coords,
    }
    fx.return_to_base_action = {
        "team_id": team.id,
        "team_name": team.name,
        "travel_time_sec": max(t_sec, 60.0),
        "distance_m": dist_m,
        "path_coords": path_coords,
        "is_aerial": team.is_aerial,
    }
    return {
        "ok": True,
        "team_name": team.name,
        "mode": "straight_line_flight" if team.is_aerial else "osm_road_route",
        "eta_sec": round(max(t_sec, 60.0)),
        "distance_m": round(dist_m),
    }


# ---------------------------------------------------------------------------
# Gemini Agentic Tool-Calling Loop
# ---------------------------------------------------------------------------


def _run_gemini_agentic_loop(
    req: AomiChatRequest, state: ScenarioState, fx: _TurnSideEffects
) -> str | None:
    """Run Gemini with function-calling tools and conversation history."""
    if not settings.gemini_api_key.strip():
        return None
    try:
        from google import genai
        from google.genai import types
    except Exception as exc:
        logger.warning("google-genai unavailable: %s", exc)
        return None

    client = genai.Client(
        api_key=settings.gemini_api_key,
        http_options=types.HttpOptions(api_version="v1beta"),
    )

    # Define tool declarations cleanly
    tool_decls = [
        types.FunctionDeclaration(
            name="get_operational_overview",
            description="Get a full live snapshot of roads, incidents, teams, and shelters.",
            parameters=types.Schema(type=types.Type.OBJECT, properties={}),
        ),
        types.FunctionDeclaration(
            name="list_roads",
            description="List blocked and/or degraded OSM road names.",
            parameters=types.Schema(
                type=types.Type.OBJECT,
                properties={
                    "status_filter": types.Schema(
                        type=types.Type.STRING,
                        description="Filter: 'all', 'blocked', or 'degraded'",
                    )
                },
            ),
        ),
        types.FunctionDeclaration(
            name="list_incidents",
            description="List incidents with urgency, priority, verification, status, and assigned teams.",
            parameters=types.Schema(
                type=types.Type.OBJECT,
                properties={
                    "status_filter": types.Schema(
                        type=types.Type.STRING,
                        description="Filter: 'all', 'active', or 'resolved'",
                    )
                },
            ),
        ),
        types.FunctionDeclaration(
            name="list_teams",
            description="List all 5 rescue teams, their availability, capabilities, capacity, and assigned incidents.",
            parameters=types.Schema(type=types.Type.OBJECT, properties={}),
        ),
        types.FunctionDeclaration(
            name="list_shelters",
            description="List all relief shelters, their occupancy, capacity, and availability status.",
            parameters=types.Schema(type=types.Type.OBJECT, properties={}),
        ),
        types.FunctionDeclaration(
            name="analyze_coverage_gaps",
            description="Compute FR-04 response coverage gap scores across Koramangala & Ejipura zones.",
            parameters=types.Schema(type=types.Type.OBJECT, properties={}),
        ),
        types.FunctionDeclaration(
            name="mark_location_on_map",
            description="Pin/mark a landmark, incident, team, or shelter on the tactical map.",
            parameters=types.Schema(
                type=types.Type.OBJECT,
                properties={
                    "query": types.Schema(type=types.Type.STRING, description="Place, landmark, incident ID, team, or shelter name")
                },
                required=["query"],
            ),
        ),
        types.FunctionDeclaration(
            name="find_optimal_route",
            description="Compute the shortest open OSM road path between two locations/entities and draw it on the map.",
            parameters=types.Schema(
                type=types.Type.OBJECT,
                properties={
                    "origin": types.Schema(type=types.Type.STRING, description="Starting team, landmark, or incident"),
                    "destination": types.Schema(type=types.Type.STRING, description="Destination incident, shelter, or landmark"),
                },
                required=["origin", "destination"],
            ),
        ),
        types.FunctionDeclaration(
            name="update_road_status",
            description="Block, degrade (3x slowdown), or reopen an OSM road by name.",
            parameters=types.Schema(
                type=types.Type.OBJECT,
                properties={
                    "road_name": types.Schema(type=types.Type.STRING, description="Road name e.g. '80 Feet Road', 'Ejipura Main Road'"),
                    "status": types.Schema(type=types.Type.STRING, description="'blocked', 'degraded', or 'open'"),
                },
                required=["road_name", "status"],
            ),
        ),
        types.FunctionDeclaration(
            name="set_shelter_availability",
            description="Mark a relief shelter as 'available' or 'unavailable'.",
            parameters=types.Schema(
                type=types.Type.OBJECT,
                properties={
                    "shelter_query": types.Schema(type=types.Type.STRING, description="Shelter ID or neighborhood/name e.g. 'shelter 2', 'Ejipura', '8th Block'"),
                    "availability": types.Schema(type=types.Type.STRING, description="'available' or 'unavailable'"),
                },
                required=["shelter_query", "availability"],
            ),
        ),
        types.FunctionDeclaration(
            name="dispatch_team",
            description=(
                "Assign or dispatch a rescue team to an incident. "
                "Set dispatch_now=false when the operator says 'assign' (plans assignment on map; vehicle moves only when Dispatch button is clicked). "
                "Set dispatch_now=true when the operator says 'dispatch', 'send', or 'deploy' (immediately moves the vehicle to the incident). "
                "If target_incident_query is omitted, uses the team's already-assigned incident or returns verified open incidents so you can ask."
            ),
            parameters=types.Schema(
                type=types.Type.OBJECT,
                properties={
                    "team_query": types.Schema(type=types.Type.STRING, description="Team name or ID e.g. 'Alpha', 'Bravo', 'Delta', 'team-1'"),
                    "target_incident_query": types.Schema(type=types.Type.STRING, description="Optional target incident ID e.g. 'INC-101'"),
                    "dispatch_now": types.Schema(type=types.Type.BOOLEAN, description="True to immediately dispatch/move the team; False to only assign until Dispatch is clicked."),
                },
                required=["team_query"],
            ),
        ),
        types.FunctionDeclaration(
            name="resolve_incident",
            description="Mark a verified incident as resolved and free/reassign its teams.",
            parameters=types.Schema(
                type=types.Type.OBJECT,
                properties={
                    "incident_query": types.Schema(type=types.Type.STRING, description="Incident ID e.g. 'INC-101'")
                },
                required=["incident_query"],
            ),
        ),
        types.FunctionDeclaration(
            name="return_team_to_base",
            description="Recall or send a rescue team (ground or aerial Drone/Helicopter) back to its base. Ground teams follow roads; Falcon Drone and Garuda Helicopter fly straight-line back to base.",
            parameters=types.Schema(
                type=types.Type.OBJECT,
                properties={
                    "team_query": types.Schema(type=types.Type.STRING, description="Team name or ID e.g. 'Alpha', 'Garuda', 'Falcon', 'team-7'")
                },
                required=["team_query"],
            ),
        ),
        types.FunctionDeclaration(
            name="set_team_availability",
            description="Set a rescue team's availability to 'available' or 'busy'.",
            parameters=types.Schema(
                type=types.Type.OBJECT,
                properties={
                    "team_query": types.Schema(type=types.Type.STRING, description="Team name or ID"),
                    "availability": types.Schema(type=types.Type.STRING, description="'available' or 'busy'"),
                },
                required=["team_query", "availability"],
            ),
        ),
    ]

    def dispatch_tool_call(name: str, args: dict[str, Any]) -> dict[str, Any]:
        if name == "get_operational_overview":
            return _tool_get_operational_overview(state, fx)
        if name == "list_roads":
            return _tool_list_roads(state, fx, str(args.get("status_filter", "all")))
        if name == "list_incidents":
            return _tool_list_incidents(state, fx, str(args.get("status_filter", "all")))
        if name == "list_teams":
            return _tool_list_teams(state, fx)
        if name == "list_shelters":
            return _tool_list_shelters(state, fx)
        if name == "analyze_coverage_gaps":
            return _tool_analyze_coverage_gaps(state, fx)
        if name == "mark_location_on_map":
            return _tool_mark_location_on_map(state, fx, str(args.get("query", "")))
        if name == "find_optimal_route":
            return _tool_find_optimal_route(
                state, fx, str(args.get("origin", "")), str(args.get("destination", ""))
            )
        if name == "update_road_status":
            return _tool_update_road_status(
                state,
                fx,
                str(args.get("road_name", "")),
                str(args.get("status", "blocked")),
                force=req.force,
            )
        if name == "set_shelter_availability":
            return _tool_set_shelter_availability(
                state,
                fx,
                str(args.get("shelter_query", "")),
                str(args.get("availability", "")),
            )
        if name == "dispatch_team":
            return _tool_dispatch_team(
                state,
                fx,
                str(args.get("team_query", "")),
                str(args.get("target_incident_query", "")),
                force=req.force,
                dispatch_now=bool(args.get("dispatch_now", False)),
                team_positions=req.team_positions,
            )
        if name == "resolve_incident":
            return _tool_resolve_incident(state, fx, str(args.get("incident_query", "")))
        if name == "return_team_to_base":
            return _tool_return_to_base(
                state, fx, str(args.get("team_query", "")), team_positions=req.team_positions
            )
        if name == "set_team_availability":
            return _tool_set_team_availability(
                state,
                fx,
                str(args.get("team_query", "")),
                str(args.get("availability", "")),
            )
        return {"ok": False, "error": f"Unknown tool '{name}'."}

    snapshot_json = json.dumps(_build_context_snapshot(state))
    system_instruction = (
        "You are AOMI (Advanced Operational Management Intelligence), an intelligent, conversational AI copilot "
        "for urban flood emergency management in Koramangala & Ejipura, Bengaluru.\n\n"
        f"PROJECT KNOWLEDGE:\n{PROJECT_KNOWLEDGE}\n\n"
        f"LIVE STATE SNAPSHOT:\n{snapshot_json}\n\n"
        "RULES:\n"
        "1. Answer questions about how THE LAST MILE works, its features, OR-Tools optimization, Echo's busy policy, or the Drone/Helicopter aerial units using PROJECT KNOWLEDGE.\n"
        "2. For read-only questions about current roads, incidents, teams, or shelters, answer directly from the LIVE STATE SNAPSHOT above in 1 fast turn.\n"
        "3. For actions (marking locations, finding routes, updating roads, toggling shelters, assigning/dispatching teams, resolving incidents), call the appropriate tool. Never invent ETAs or coordinates.\n"
        "4. Distinguish ASSIGN vs DISPATCH: if the operator says 'assign Alpha to INC-101', call `dispatch_team(..., dispatch_now=false)` (assigns without moving until Dispatch is clicked). If they say 'dispatch Alpha' / 'send Alpha' / 'deploy Alpha', call `dispatch_team(..., dispatch_now=true)`.\n"
        "5. Aerial units (`Falcon Aerial Drone` and `Garuda Rescue Helicopter`) fly straight-line paths bypassing road closures and are under your strict control—only deploy them when roads are blocked, all ground teams are busy, or the operator asks AOMI to authorize/dispatch them.\n"
        "6. Be natural, flexible, clear, and concise. Format key names/IDs with **bold** and use short bullet points when listing items.\n"
        "7. If the operator asks you to do something you CANNOT do with your tools (e.g., call 112/911, send SMS/emails, delete incidents, modify weather), clearly and honestly state that you do NOT have the capability/tool to do that.\n"
        "8. If `dispatch_team` returns `needs_clarification`, ask the operator clearly which incident to dispatch that team to.\n"
        "9. If a tool returns `blocked_by_critique`, explain the operational risk and recommendation clearly so the operator can choose the alternative or override."
    )

    contents: list[types.Content] = []
    for h in req.history[-8:]:
        role = "user" if h.role == "user" else "model"
        contents.append(types.Content(role=role, parts=[types.Part.from_text(text=h.content)]))
    contents.append(types.Content(role="user", parts=[types.Part.from_text(text=req.message)]))

    for model_name in dict.fromkeys([settings.gemini_model, "gemini-2.5-flash"]):
        try:
            convo = list(contents)
            gen_config_kwargs: dict[str, Any] = {
                "system_instruction": system_instruction,
                "tools": [types.Tool(function_declarations=tool_decls)],
                "temperature": 0.35,
            }
            if hasattr(types, "ThinkingConfig"):
                gen_config_kwargs["thinking_config"] = types.ThinkingConfig(thinking_budget=0)

            for _ in range(4):
                resp = client.models.generate_content(
                    model=model_name,
                    contents=convo,
                    config=types.GenerateContentConfig(**gen_config_kwargs),
                )
                if not resp.candidates:
                    break
                candidate = resp.candidates[0]
                parts = candidate.content.parts if candidate.content and candidate.content.parts else []
                fn_calls = [p.function_call for p in parts if p.function_call is not None]

                if not fn_calls:
                    text = resp.text or ""
                    if text.strip():
                        return text.strip()
                    break

                convo.append(candidate.content)
                fn_response_parts = []
                for fc in fn_calls:
                    result = dispatch_tool_call(fc.name, dict(fc.args or {}))
                    fn_response_parts.append(
                        types.Part.from_function_response(
                            name=fc.name,
                            response={"result": result},
                        )
                    )
                convo.append(types.Content(role="user", parts=fn_response_parts))
        except Exception as exc:
            logger.warning("AOMI Gemini agentic %s failed: %s", model_name, exc)

    return None


# ---------------------------------------------------------------------------
# Deterministic Local Fallback (used when Gemini API key is unset/offline)
# ---------------------------------------------------------------------------


def _run_local_fallback(
    req: AomiChatRequest, state: ScenarioState, fx: _TurnSideEffects
) -> str:
    lower = req.message.lower().strip()
    matched_team = _match_team_id(lower, state)
    matched_inc = _match_incident_id(lower, state)
    matched_shelter = _match_shelter_id(lower, state)

    # 0. Explicitly decline clearly unsupported / out-of-scope requests
    if any(
        k in lower
        for k in [
            "pizza",
            "order ",
            "call 911",
            "call 112",
            "phone ",
            "send sms",
            "send email",
            "delete incident",
            "weather forecast",
            "play music",
        ]
    ):
        fx.intent = "unsupported"
        return (
            "I don't have the capability or tool to perform that action. "
            "Within **Koramangala & Ejipura** operations, I can inspect live status, mark locations on the map, "
            "calculate optimal routes, block/degrade/reopen roads, mark shelters available/unavailable, "
            "dispatch rescue teams, and resolve incidents."
        )

    # 1. Shelter availability updates FIRST (before road close/open!)
    if (any(k in lower for k in ["shelter", "camp"]) or matched_shelter) and any(
        k in lower for k in ["unavailable", "close", "closed", "available", "open", "full", "reopen"]
    ):
        action = (
            "unavailable"
            if any(k in lower for k in ["unavailable", "close", "closed", "full"])
            else "available"
        )
        res = _tool_set_shelter_availability(state, fx, matched_shelter or req.message, action)
        if not res["ok"]:
            opts = ", ".join(f"{s['name']} (`{s['id']}`)" for s in res.get("shelters", []))
            return f"Please specify which shelter to update: {opts}."
        return f"Updated **{res['shelter_name']}** (`{res['shelter_id']}`) to **`{res['availability']}`**."

    # 2. Resolve incident
    if any(k in lower for k in ["resolve", "complete", "clear incident"]) and matched_inc:
        res = _tool_resolve_incident(state, fx, matched_inc)
        if not res["ok"]:
            return res["error"]
        return f"Marked **{matched_inc.upper()}** as **`RESOLVED`** and updated fleet assignments."

    # 2b. Recall / return team to base (must run BEFORE dispatch/send!)
    if any(k in lower for k in ["back to base", "return to base", "to base", "recall"]) and matched_team:
        res = _tool_return_to_base(state, fx, matched_team, team_positions=req.team_positions)
        if not res["ok"]:
            return res["error"]
        mode_note = "flying straight-line" if res["mode"] == "straight_line_flight" else "via open OSM roads"
        return (
            f"Recalled **{res['team_name']}** back to base ({mode_note}).\n"
            f"- **Modelled ETA:** `{res['eta_sec']}s` ({res['distance_m']} m)"
        )

    # 3. Dispatch / assign team (with or without target incident)
    if any(k in lower for k in ["assign", "dispatch", "send", "deploy"]) and matched_team:
        dispatch_now = any(k in lower for k in ["dispatch", "send", "deploy"])
        res = _tool_dispatch_team(
            state,
            fx,
            matched_team,
            matched_inc,
            force=req.force,
            dispatch_now=dispatch_now,
            team_positions=req.team_positions,
        )
        if res.get("needs_clarification"):
            opts = "\n".join(
                f"- **{o['id']}** ({o['urgency'].upper()}) — {o['location']} (needs `{o['required_capability']}`)"
                for o in res.get("verified_open_incidents", [])
            )
            return f"**{res['team_name']}** does not have a target incident set yet. Where should I dispatch it?\n{opts}"
        if res.get("blocked_by_critique"):
            c = res["critique"]
            return f"**Decision Critique ({c['title']}):** {c['reason']}\n**Recommendation:** {c['recommendation']}"
        if not res["ok"]:
            return res["error"]
        verb = "Dispatched" if dispatch_now else "Assigned"
        note = "" if dispatch_now else "\n- Click **Dispatch** (or tell me to dispatch) to move the unit."
        return (
            f"{verb} **{res['team_name']}** to **{res['incident_id']}** (*{res['location']}*).\n"
            f"- **Modelled ETA:** `{res['eta_sec']}s` ({res['distance_m']} m){note}"
        )

    # 4. Road disruption
    if any(k in lower for k in ["block ", "close ", "degrade ", "open ", "unblock "]):
        status = (
            "open"
            if any(k in lower for k in ["open ", "unblock ", "reopen "])
            else "degraded"
            if "degrade" in lower
            else "blocked"
        )
        road_name = re.sub(
            r".*?\b(block|close|degrade|open|unblock|reopen)\s+(?:the\s+)?", "", lower
        ).strip(" .?!")
        res = _tool_update_road_status(state, fx, road_name, status, force=req.force)
        if res.get("blocked_by_critique"):
            c = res["critique"]
            return f"**Critique before blocking `{res['road_name']}`:** {c['reason']}\n\n**Recommendation:** {c['recommendation']}"
        if not res["ok"]:
            return (
                f"No OSM road segments matched `{road_name}` in Koramangala & Ejipura. "
                "Try e.g. `80 Feet Road`, `100 Feet Road`, `Ejipura Main Road`, or `Inner Ring Road`."
            )
        return f"Updated **{res['updated_segments']}** road segment(s) matching **{res['road_name']}** to **`{res['new_status']}`**."

    # 5. Optimal route
    m_route = re.search(r"from\s+(.+?)\s+to\s+(.+)", lower)
    if m_route or any(k in lower for k in ["path", "route", "fastest way", "how to get"]):
        orig = m_route.group(1).strip(" .?!") if m_route else (matched_team or "")
        dest = m_route.group(2).strip(" .?!") if m_route else (matched_inc or "")
        if not orig or not dest:
            return "Please specify both an origin and destination (e.g., *'Find optimal path from Bravo to INC-101'*)."
        res = _tool_find_optimal_route(state, fx, orig, dest)
        if not res["ok"]:
            return res["error"]
        return (
            f"**Optimal Route Calculated:** **{res['origin']}** → **{res['destination']}**\n"
            f"- **Modelled Travel Time:** `{res['travel_time_sec']}s` (~{res['travel_time_min']} min)\n"
            f"- **Distance:** `{res['distance_m']} m` on current open OSM road graph"
        )

    # 6. Mark / locate on map
    if any(k in lower for k in ["where is", "mark ", "locate ", "show on map", "pin "]):
        loc_q = re.sub(r".*?\b(where is|mark|locate|show on map|pin)\s+", "", lower).strip(" .?!")
        res = _tool_mark_location_on_map(state, fx, loc_q or req.message)
        if not res["ok"]:
            return res["error"]
        return f"Marked **{res['label']}** on the map at `({res['lat']}, {res['lon']})`."

    # 7. Queries
    if any(k in lower for k in ["blocked", "degraded", "road", "disrupt"]):
        res = _tool_list_roads(state, fx)
        if not res["blocked_roads"] and not res["degraded_roads"]:
            return f"All {res['total_edges']} OSM road segments in Koramangala & Ejipura are currently **OPEN**."
        parts = []
        if res["blocked_roads"]:
            parts.append(f"**Blocked Roads ({len(res['blocked_roads'])}):** {', '.join(res['blocked_roads'])}")
        if res["degraded_roads"]:
            parts.append(f"**Degraded Roads ({len(res['degraded_roads'])}, 3× travel time):** {', '.join(res['degraded_roads'])}")
        return "\n".join(parts)

    if any(k in lower for k in ["gap", "underserved", "blindspot", "zone"]):
        res = _tool_analyze_coverage_gaps(state, fx)
        lines = ["**Top Potential Response-Gap Zones (FR-04):**"]
        for z in res["zones"][:3]:
            lines.append(f"- **{z['name']}**: Gap Score `{z['gap_score']}` (**{z['gap_level'].upper()}**) — {z['contributing_factors'][0]}")
        return "\n".join(lines)

    if any(k in lower for k in ["shelter", "camp", "occupancy"]):
        res = _tool_list_shelters(state, fx)
        lines = [f"**Relief Shelters ({len(res['shelters'])}):**"]
        for s in res["shelters"]:
            pct = round((s["occupancy"] / s["capacity"]) * 100) if s["capacity"] else 0
            lines.append(f"- **{s['name']}** (`{s['id']}`): **{s['availability'].upper()}** · Occupancy `{s['occupancy']}/{s['capacity']}` ({pct}%)")
        return "\n".join(lines)

    if any(
        k in lower
        for k in [
            "explain the project",
            "about this project",
            "how does this work",
            "what is the last mile",
            "how does aomi",
            "how do drone",
            "how do helicopter",
            "architecture",
            "features",
        ]
    ):
        fx.intent = "project_info"
        return PROJECT_KNOWLEDGE

    if any(k in lower for k in ["team", "fleet", "alpha", "bravo", "charlie", "delta", "echo", "drone", "helicopter", "falcon", "garuda"]):
        res = _tool_list_teams(state, fx)
        lines = [f"**Rescue Fleet Status ({len(res['teams'])} units):**"]
        for t in res["teams"]:
            assigned = ", ".join(i.upper() for i in t["assigned_incident_ids"]) if t["assigned_incident_ids"] else "None"
            lines.append(f"- **{t['name']}** (`{t['id']}`): **{t['availability'].upper()}** · Cap `{t['capacity']}` · Assigned: `{assigned}`")
        return "\n".join(lines)

    if any(k in lower for k in ["incident", "emergency", "report", "critical"]):
        res = _tool_list_incidents(state, fx)
        lines = [f"**Active & Logged Incidents ({res['count']}):**"]
        for inc in res["incidents"]:
            lines.append(
                f"- **{inc['id'].upper()}** [{inc['urgency'].upper()} · P{inc['priority_score']}] "
                f"at *{inc['location_hint']}* — Status: `{inc['status']}`"
            )
        return "\n".join(lines)

    if any(k in lower for k in ["status", "overview", "brief", "summary", "hello", "hi", "help", "what can you do"]):
        ov = _tool_get_operational_overview(state, fx)
        open_crit = sum(1 for i in ov["incidents"] if i["status"] != "resolved" and i["urgency"] == "critical")
        avail_teams = sum(1 for t in ov["teams"] if t["availability"] == "available")
        avail_shelters = sum(1 for s in ov["shelters"] if s["availability"] == "available")
        return (
            f"**AOMI Operational Briefing — {ov['area']}**\n"
            f"- **Incidents:** `{len(ov['incidents'])}` total (`{open_crit}` active critical)\n"
            f"- **Rescue Fleet:** `{avail_teams}/{len(ov['teams'])}` teams available\n"
            f"- **Road Network:** `{len(ov['roads']['blocked_road_names'])}` blocked, `{len(ov['roads']['degraded_road_names'])}` degraded\n"
            f"- **Shelters:** `{avail_shelters}/{len(ov['shelters'])}` available"
        )

    # Unsupported / out-of-scope request
    fx.intent = "unsupported"
    return (
        "I don't have the capability or tool to perform that action. "
        "Within **Koramangala & Ejipura** operations, I can inspect live status, mark locations on the map, "
        "calculate optimal routes, block/degrade/reopen roads, mark shelters available/unavailable, "
        "dispatch rescue teams, and resolve incidents."
    )


def process_aomi_chat(req: AomiChatRequest, state: ScenarioState) -> dict[str, Any]:
    """Process an operator message using Gemini agentic tool-calling with deterministic fallback."""
    assert state.network is not None
    fx = _TurnSideEffects()

    reply = _run_gemini_agentic_loop(req, state, fx)
    if not reply:
        reply = _run_local_fallback(req, state, fx)

    return {
        "reply": reply,
        "intent": fx.intent,
        "state_changed": fx.state_changed,
        "critique": fx.critique,
        "suggested_alternative": fx.suggested_alternative,
        "map_focus": fx.map_focus,
        "map_route": fx.map_route,
        "dispatch_action": fx.dispatch_action,
        "resolve_action": fx.resolve_action,
        "return_to_base_action": fx.return_to_base_action,
    }

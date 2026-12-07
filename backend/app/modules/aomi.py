"""AOMI — Advanced Operational Management Intelligence.

Self-contained conversational operations assistant module.
Reads live scenario state, answers operational queries, marks locations/routes on the map,
executes road/team/shelter commands, and critically evaluates suboptimal or risky decisions.
"""

from __future__ import annotations

import json
import logging
import re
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
from app.modules.dispatch import activate_dispatch
from app.modules.incidents import KORAMANGALA_LANDMARKS
from app.modules.simulation import apply_road_disruptions, shortest_path_between
from app.state import ScenarioState

logger = logging.getLogger(__name__)


class AomiChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class AomiChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)
    history: list[AomiChatMessage] = Field(default_factory=list)
    force: bool = False  # True when operator explicitly overrides AOMI's critique


class _AomiGeminiPlan(BaseModel):
    intent: Literal[
        "status_overview",
        "list_roads",
        "list_incidents",
        "list_teams",
        "list_shelters",
        "coverage_gaps",
        "find_route",
        "mark_location",
        "disrupt_road",
        "assign_team",
        "toggle_shelter",
        "general_advice",
    ]
    target_road_name: str = ""
    road_action: Literal["blocked", "degraded", "open", ""] = ""
    target_team_id: str = ""
    target_incident_id: str = ""
    target_shelter_id: str = ""
    shelter_action: Literal["available", "unavailable", ""] = ""
    origin_query: str = ""
    destination_query: str = ""
    location_query: str = ""
    reply_preamble: str = ""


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
    for sh in state.shelters.values():
        if sh.id.lower() in q or any(
            w in q for w in sh.name.lower().replace("(simulated)", "").split() if len(w) > 3
        ):
            return sh.coordinates, sh.name.replace(" (Simulated)", "")

    # 4. Known Koramangala & Ejipura landmarks
    for aliases, canonical, lat, lon in KORAMANGALA_LANDMARKS:
        if any(alias in q for alias in aliases):
            return Coordinates(lat=lat, lon=lon), canonical

    return None, ""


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
    return matches[:12]  # Cap to avoid blocking an entire arterial network accidentally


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
                "assigned": t.assigned_incident_ids,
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


def _parse_plan_with_gemini(
    message: str, state: ScenarioState
) -> _AomiGeminiPlan | None:
    """Use Gemini to classify operational intent & extract targets."""
    if not settings.gemini_api_key.strip():
        return None
    try:
        from google import genai
        from google.genai import types

        client = genai.Client(
            api_key=settings.gemini_api_key,
            http_options=types.HttpOptions(api_version="v1beta"),
        )
        ctx = _build_context_snapshot(state)
        prompt = (
            "You are AOMI (Advanced Operational Management Intelligence) for urban flood response in Koramangala & Ejipura.\n"
            "Given the live operational state JSON and the operator's message, extract the structured intent and target entities.\n"
            "Available intents: status_overview, list_roads, list_incidents, list_teams, list_shelters, coverage_gaps, "
            "find_route, mark_location, disrupt_road, assign_team, toggle_shelter, general_advice.\n"
            f"Live State:\n{json.dumps(ctx)}\n\n"
            f"Operator Message: {message}"
        )
        for model_name in dict.fromkeys([settings.gemini_model, "gemini-3.5-flash-lite"]):
            try:
                resp = client.models.generate_content(
                    model=model_name,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        response_mime_type="application/json",
                        response_schema=_AomiGeminiPlan,
                        temperature=0.1,
                    ),
                )
                if resp and resp.text:
                    return _AomiGeminiPlan.model_validate(json.loads(resp.text))
            except Exception as exc:
                logger.warning("AOMI Gemini %s failed: %s", model_name, exc)
    except Exception as exc:
        logger.warning("AOMI Gemini setup failed: %s", exc)
    return None


def _parse_plan_locally(message: str, state: ScenarioState) -> _AomiGeminiPlan:
    """Deterministic fallback intent parser when Gemini is unavailable."""
    lower = message.lower()

    # Check team assignment
    matched_team = next(
        (
            t.id
            for t in state.teams.values()
            if t.id.lower() in lower or t.name.split(" ")[0].lower() in lower
        ),
        "",
    )
    matched_inc = next(
        (i.id for i in state.incidents.values() if i.id.lower() in lower),
        "",
    )
    matched_shelter = next(
        (
            s.id
            for s in state.shelters.values()
            if s.id.lower() in lower or s.name.split(" ")[0].lower() in lower
        ),
        "",
    )

    if any(k in lower for k in ["assign", "dispatch", "send"]) and matched_team and matched_inc:
        return _AomiGeminiPlan(
            intent="assign_team",
            target_team_id=matched_team,
            target_incident_id=matched_inc,
        )

    if any(k in lower for k in ["block ", "close ", "degrade ", "open ", "unblock "]):
        action: Literal["blocked", "degraded", "open"] = (
            "open"
            if any(k in lower for k in ["open ", "unblock ", "clear "])
            else "degraded"
            if "degrade" in lower
            else "blocked"
        )
        road_name = re.sub(
            r".*?\b(block|close|degrade|open|unblock)\s+(?:the\s+)?", "", lower
        ).strip(" .?!")
        return _AomiGeminiPlan(
            intent="disrupt_road",
            target_road_name=road_name,
            road_action=action,
        )

    if any(k in lower for k in ["shelter", "camp"]) and any(
        k in lower for k in ["unavailable", "close", "available", "open"]
    ):
        s_action: Literal["available", "unavailable"] = (
            "unavailable" if any(k in lower for k in ["unavailable", "close"]) else "available"
        )
        return _AomiGeminiPlan(
            intent="toggle_shelter",
            target_shelter_id=matched_shelter or "shelter-1",
            shelter_action=s_action,
        )

    m_route = re.search(r"from\s+(.+?)\s+to\s+(.+)", lower)
    if m_route or any(k in lower for k in ["path", "route", "fastest way", "how to get"]):
        orig = m_route.group(1).strip(" .?!") if m_route else (matched_team or "")
        dest = m_route.group(2).strip(" .?!") if m_route else (matched_inc or "")
        return _AomiGeminiPlan(
            intent="find_route",
            origin_query=orig,
            destination_query=dest,
        )

    if any(k in lower for k in ["where is", "mark ", "locate ", "show on map", "pin "]):
        loc_q = re.sub(
            r".*?\b(where is|mark|locate|show on map|pin)\s+", "", lower
        ).strip(" .?!")
        return _AomiGeminiPlan(intent="mark_location", location_query=loc_q or message)

    if any(k in lower for k in ["blocked", "degraded", "road", "disrupt"]):
        return _AomiGeminiPlan(intent="list_roads")
    if any(k in lower for k in ["gap", "underserved", "blindspot", "zone"]):
        return _AomiGeminiPlan(intent="coverage_gaps")
    if any(k in lower for k in ["shelter", "camp", "occupancy"]):
        return _AomiGeminiPlan(intent="list_shelters")
    if any(k in lower for k in ["team", "fleet", "alpha", "bravo", "charlie", "delta", "echo"]):
        return _AomiGeminiPlan(intent="list_teams")
    if any(k in lower for k in ["incident", "emergency", "report", "critical"]):
        return _AomiGeminiPlan(intent="list_incidents")

    return _AomiGeminiPlan(intent="status_overview")


def process_aomi_chat(req: AomiChatRequest, state: ScenarioState) -> dict[str, Any]:
    """Process an operator message, optionally execute or critique an action, and return structured map/UI updates."""
    assert state.network is not None
    plan = _parse_plan_with_gemini(req.message, state) or _parse_plan_locally(req.message, state)

    response: dict[str, Any] = {
        "reply": "",
        "intent": plan.intent,
        "state_changed": False,
        "critique": None,
        "suggested_alternative": None,
        "map_focus": None,
        "map_route": None,
    }

    if plan.intent == "list_roads":
        blocked = sorted({e.name for e in state.network.edges.values() if e.status == RoadStatus.BLOCKED})
        degraded = sorted({e.name for e in state.network.edges.values() if e.status == RoadStatus.DEGRADED})
        if not blocked and not degraded:
            response["reply"] = (
                f"All {len(state.network.edges)} OSM road segments in Koramangala & Ejipura are currently **OPEN** with no simulated closures or flood slowdowns."
            )
        else:
            parts = []
            if blocked:
                parts.append(f"**Blocked Roads ({len(blocked)}):** {', '.join(blocked)}")
            if degraded:
                parts.append(f"**Degraded Roads ({len(degraded)}, 3× travel time):** {', '.join(degraded)}")
            response["reply"] = "\n".join(parts)
        return response

    if plan.intent == "list_incidents":
        lines = [f"**Active & Logged Incidents ({len(state.incidents)}):**"]
        for inc in sorted(state.incidents.values(), key=lambda x: x.priority_score, reverse=True):
            lines.append(
                f"- **{inc.id.upper()}** [{inc.urgency.value.upper()} · P{inc.priority_score}] "
                f"at *{inc.location_hint}* — Needs `{inc.need_type.value}` · Status: `{inc.status.value}` ({inc.verification.value})"
            )
        response["reply"] = "\n".join(lines)
        return response

    if plan.intent == "list_teams":
        lines = [f"**Rescue Fleet Status ({len(state.teams)} units):**"]
        for t in state.teams.values():
            assigned = ", ".join(i.upper() for i in t.assigned_incident_ids) if t.assigned_incident_ids else "None"
            lines.append(
                f"- **{t.name}** (`{t.id}`): **{t.availability.upper()}** · Cap `{t.capacity}` · "
                f"Capabilities: `{', '.join(t.capabilities)}` · Assigned: `{assigned}`"
            )
        response["reply"] = "\n".join(lines)
        return response

    if plan.intent == "list_shelters":
        lines = [f"**Relief Shelters ({len(state.shelters)}):**"]
        for s in state.shelters.values():
            pct = round((s.simulated_occupancy / s.capacity) * 100) if s.capacity else 0
            lines.append(
                f"- **{s.name.replace(' (Simulated)', '')}** (`{s.id}`): **{s.availability.upper()}** · "
                f"Occupancy `{s.simulated_occupancy}/{s.capacity}` ({pct}%)"
            )
        response["reply"] = "\n".join(lines)
        return response

    if plan.intent == "coverage_gaps":
        gaps = compute_zone_gaps(
            network=state.network,
            zones=state.zones,
            teams=list(state.teams.values()),
            incidents=list(state.incidents.values()),
        )
        top = gaps["zones"][:3]
        lines = ["**Top Potential Response-Gap Zones (FR-04):**"]
        for z in top:
            lines.append(
                f"- **{z['name']}**: Gap Score `{z['gap_score']}` (**{z['gap_level'].upper()}**) — {z['contributing_factors'][0]}"
            )
        lines.append(f"\n*{gaps['note']}*")
        response["reply"] = "\n".join(lines)
        return response

    if plan.intent == "mark_location":
        coords, label = _resolve_place_coords(plan.location_query or req.message, state)
        if coords is None:
            response["reply"] = (
                f"I couldn't pinpoint `{plan.location_query}` to a verified landmark or entity inside Koramangala & Ejipura. "
                "Try naming an incident (`INC-102`), team (`Alpha`), shelter, or landmark (`Sony World`, `Ejipura Main Road`, `80 Feet Road`)."
            )
            return response
        response["map_focus"] = {"lat": coords.lat, "lon": coords.lon, "label": label}
        response["reply"] = f"Marked **{label}** on the map at `({coords.lat}, {coords.lon})`."
        return response

    if plan.intent == "find_route":
        orig_coords, orig_label = _resolve_place_coords(plan.origin_query, state)
        dest_coords, dest_label = _resolve_place_coords(plan.destination_query, state)
        if not orig_coords or not dest_coords:
            response["reply"] = (
                "Please specify both a clear origin and destination (e.g., *'Find optimal path from Bravo to INC-101'* or *'Route from Sony World to Indoor Stadium'*)."
            )
            return response

        active_dg = state.network.active_digraph()
        res = shortest_path_between(active_dg, state.network, orig_coords, dest_coords)
        if res is None:
            response["reply"] = (
                f"No open road path currently exists between **{orig_label}** and **{dest_label}** due to road closures."
            )
            return response
        t_sec, dist_m, path_coords, _ = res
        response["map_route"] = {
            "origin_label": orig_label,
            "destination_label": dest_label,
            "travel_time_sec": t_sec,
            "distance_m": dist_m,
            "path_coords": path_coords,
        }
        response["reply"] = (
            f"**Optimal Route Calculated:** **{orig_label}** → **{dest_label}**\n"
            f"- **Modelled Travel Time:** `{round(t_sec)}s` (~{max(1, round(t_sec / 60))} min)\n"
            f"- **Distance:** `{dist_m:.0f} m` on current open OSM road graph\n"
            "I have highlighted this path on the map."
        )
        return response

    if plan.intent == "disrupt_road":
        road_query = plan.target_road_name or req.message
        edge_ids = _find_matching_edges(road_query, state)
        if not edge_ids:
            response["reply"] = (
                f"No OSM road segments matched `{road_query}` in Koramangala & Ejipura. Try e.g. `80 Feet Road`, `100 Feet Road`, `Ejipura Main Road`, or `Inner Ring Road`."
            )
            return response

        target_status = RoadStatus(plan.road_action or "blocked")
        # Critique if blocking a major road when active incidents depend on it
        sample_edge = state.network.edges[edge_ids[0]]
        if target_status == RoadStatus.BLOCKED and not req.force and sample_edge.road_type in ("primary", "secondary", "trunk"):
            response["critique"] = {
                "severity": "warning",
                "title": f"Operational Risk: Blocking Major Arterial ({sample_edge.name})",
                "reason": (
                    f"'{sample_edge.name}' is a `{sample_edge.road_type}` corridor ({len(edge_ids)} segments). "
                    "Blocking it may isolate nearby blocks or significantly increase rescue travel times."
                ),
                "recommendation": "Consider marking it **Degraded (3× slowdown)** instead if partial floodwater is passable, or confirm to force full closure.",
            }
            response["suggested_alternative"] = {
                "label": f"Degrade {sample_edge.name} (3×) Instead",
                "message": f"degrade {sample_edge.name}",
            }
            response["reply"] = (
                f"**Critique before blocking `{sample_edge.name}`:**\n"
                f"{response['critique']['reason']}\n\n"
                f"**Recommendation:** {response['critique']['recommendation']}"
            )
            return response

        updated = apply_road_disruptions(
            network=state.network,
            edge_ids=edge_ids,
            status=target_status,
            apply_reverse=True,
        )
        response["state_changed"] = True
        response["reply"] = (
            f"Updated **{len(updated)}** road segment(s) matching **{sample_edge.name}** to **`{target_status.value.upper()}`**."
        )
        return response

    if plan.intent == "assign_team":
        team = state.teams.get(plan.target_team_id)
        inc = state.incidents.get(plan.target_incident_id)
        if not team or not inc:
            response["reply"] = (
                "Please specify a valid team (`Alpha`, `Bravo`, `Charlie`, `Delta`, `Echo`) and incident (`INC-101`–`INC-106`)."
            )
            return response

        if inc.coordinates is None or inc.verification != VerificationStatus.VERIFIED:
            response["critique"] = {
                "severity": "critical",
                "title": f"Blocked: {inc.id.upper()} Location Unverified",
                "reason": f"{inc.id.upper()} has unverified coordinates. Dispatching without operator verification violates safety rules.",
                "recommendation": "Pin and verify the incident location on the map first.",
            }
            response["reply"] = (
                f"**Cannot assign {team.name} to {inc.id.upper()}:** {inc.id.upper()} has an unverified location. Please pin its location on the map first."
            )
            return response

        # Critique 1: Team busy
        if team.availability != "available" and not req.force:
            better = _find_best_team_for_incident(inc, state)
            response["critique"] = {
                "severity": "warning",
                "title": f"{team.name} is Currently {team.availability.upper()}",
                "reason": f"{team.name} is currently `{team.availability}` and unavailable for immediate dispatch.",
                "recommendation": (
                    f"Assign **{better.name}** instead (available & supports `{inc.required_capability}`)."
                    if better
                    else "Wait until the team becomes available or override."
                ),
            }
            if better:
                response["suggested_alternative"] = {
                    "label": f"Assign {better.name.split(' ')[0]} Instead",
                    "message": f"assign {better.id} to {inc.id}",
                }
            response["reply"] = (
                f"**Decision Critique:** {team.name} is currently **{team.availability.upper()}**.\n"
                f"{response['critique']['recommendation']}"
            )
            return response

        # Critique 2: Capability mismatch
        if inc.required_capability not in team.capabilities and not req.force:
            better = _find_best_team_for_incident(inc, state)
            response["critique"] = {
                "severity": "warning",
                "title": f"Capability Mismatch for {inc.id.upper()}",
                "reason": (
                    f"**{inc.id.upper()}** is a `{inc.urgency.value.upper()}` incident requiring **`{inc.required_capability}`**, "
                    f"but **{team.name}** only has `{', '.join(team.capabilities)}`."
                ),
                "recommendation": (
                    f"Dispatch **{better.name}** instead — it is available and equipped for `{inc.required_capability}`."
                    if better
                    else "No primary-capability unit is free; you may force this alternate assignment if urgent."
                ),
            }
            if better:
                response["suggested_alternative"] = {
                    "label": f"Assign {better.name.split(' ')[0]} Instead",
                    "message": f"assign {better.id} to {inc.id}",
                }
            response["reply"] = (
                f"**Decision Critique:** Assigning **{team.name}** to **{inc.id.upper()}** is suboptimal.\n"
                f"- {response['critique']['reason']}\n"
                f"- **Better Option:** {response['critique']['recommendation']}"
            )
            return response

        # Execute assignment
        active_dg = state.network.active_digraph()
        res = shortest_path_between(active_dg, state.network, team.coordinates, inc.coordinates)
        if res is None:
            response["reply"] = f"**{inc.id.upper()}** is currently unreachable from **{team.name}** due to blocked roads."
            return response

        activate_dispatch(
            teams=state.teams,
            incidents=state.incidents,
            assignments=[DispatchAssignmentRef(team_id=team.id, incident_id=inc.id)],
        )
        t_sec, dist_m, path_coords, _ = res
        response["state_changed"] = True
        response["map_route"] = {
            "origin_label": team.name,
            "destination_label": f"{inc.id.upper()} ({inc.location_hint})",
            "travel_time_sec": t_sec,
            "distance_m": dist_m,
            "path_coords": path_coords,
        }
        response["reply"] = (
            f"Assigned **{team.name}** to **{inc.id.upper()}** (*{inc.location_hint}*).\n"
            f"- **Modelled ETA:** `{round(t_sec)}s` ({dist_m:.0f} m)"
        )
        return response

    if plan.intent == "toggle_shelter":
        sh = state.shelters.get(plan.target_shelter_id)
        if not sh:
            response["reply"] = "Shelter not found. Available IDs: `shelter-1` to `shelter-4`."
            return response
        next_avail = plan.shelter_action or ("unavailable" if sh.availability == "available" else "available")
        sh.availability = next_avail  # type: ignore[assignment]
        response["state_changed"] = True
        response["reply"] = f"Updated **{sh.name.replace(' (Simulated)', '')}** (`{sh.id}`) to **`{next_avail.upper()}`**."
        return response

    # Default: status_overview / general_advice
    open_crit = [i for i in state.incidents.values() if i.status != IncidentStatus.RESOLVED and i.urgency.value == "critical"]
    avail_teams = [t for t in state.teams.values() if t.availability == "available"]
    blocked_cnt = sum(1 for e in state.network.edges.values() if e.status == RoadStatus.BLOCKED)
    degraded_cnt = sum(1 for e in state.network.edges.values() if e.status == RoadStatus.DEGRADED)

    response["reply"] = (
        f"**AOMI Operational Briefing — Koramangala & Ejipura**\n"
        f"- **Incidents:** `{len(state.incidents)}` total (`{len(open_crit)}` active critical)\n"
        f"- **Rescue Fleet:** `{len(avail_teams)}/{len(state.teams)}` teams available\n"
        f"- **Road Network:** `{blocked_cnt}` blocked edges, `{degraded_cnt}` degraded edges\n"
        f"- **Shelters:** `{sum(1 for s in state.shelters.values() if s.availability == 'available')}/{len(state.shelters)}` available\n\n"
        "Ask me to locate landmarks, find optimal routes, block/degrade roads, or assign teams—I'll also flag any suboptimal or risky decisions."
    )
    return response


def _find_best_team_for_incident(inc: Any, state: ScenarioState) -> Any | None:
    assert state.network is not None
    if inc.coordinates is None:
        return None
    active_dg = state.network.active_digraph()
    best_team = None
    best_time = float("inf")
    for t in state.teams.values():
        if t.availability != "available" or inc.required_capability not in t.capabilities:
            continue
        res = shortest_path_between(active_dg, state.network, t.coordinates, inc.coordinates)
        if res and res[0] < best_time:
            best_time = res[0]
            best_team = t
    return best_team

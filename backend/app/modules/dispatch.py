"""Dispatch lifecycle module: activating allocations, resolving incidents, closer-team reassignment, and return-to-base."""

from __future__ import annotations

from app.models.domain import (
    DispatchAssignmentRef,
    Incident,
    IncidentStatus,
    RescueTeam,
    VerificationStatus,
)
from app.modules.geospatial import RoadNetwork
from app.modules.simulation import shortest_path_between, shortest_path_for_team


def activate_dispatch(
    teams: dict[str, RescueTeam],
    incidents: dict[str, Incident],
    assignments: list[DispatchAssignmentRef],
) -> dict:
    """Commit dispatched assignments onto active scenario state."""
    for team in teams.values():
        team.assigned_incident_ids = []

    for ref in assignments:
        team = teams.get(ref.team_id)
        inc = incidents.get(ref.incident_id)
        if team is None or inc is None:
            continue
        inc.status = IncidentStatus.ASSIGNED
        if inc.id not in team.assigned_incident_ids:
            team.assigned_incident_ids.append(inc.id)
        if inc.coordinates is not None:
            # Update team coordinates to the scene where it is heading/arriving
            team.coordinates = inc.coordinates.model_copy()

    return {
        "status": "dispatched",
        "assigned_count": len(assignments),
    }


def resolve_incidents_and_dispatch(
    network: RoadNetwork,
    teams: dict[str, RescueTeam],
    incidents: dict[str, Incident],
    incident_ids: list[str],
) -> dict:
    """Resolve one or more incidents, reassign freed teams to closer available incidents, or return them to base.

    When multiple teams become free at the same time and an open verified incident is available,
    the closer team (shortest travel time on the open road network) is dispatched to that incident,
    while remaining freed teams return to base.
    """
    active_dg = network.active_digraph()
    resolved_ids: list[str] = []
    freed_team_ids: list[str] = []

    for iid in incident_ids:
        inc = incidents.get(iid)
        if inc is None:
            continue
        inc.status = IncidentStatus.RESOLVED
        resolved_ids.append(iid)

        for team in teams.values():
            if iid in team.assigned_incident_ids:
                team.assigned_incident_ids = [x for x in team.assigned_incident_ids if x != iid]
                if inc.coordinates is not None:
                    team.coordinates = inc.coordinates.model_copy()
                if not team.assigned_incident_ids and team.id not in freed_team_ids:
                    team.availability = "available"
                    team.busy_remaining_sec = 0.0
                    if team.is_aerial:
                        team.aomi_authorized = False
                    freed_team_ids.append(team.id)

    # Also allow any already-idle available team (not currently holding assignments) to participate if closer,
    # prioritizing teams freed right now when tied.
    idle_available_teams = [
        t
        for t in teams.values()
        if t.availability == "available" and len(t.assigned_incident_ids) == 0
    ]

    # Find remaining open, verified incidents ready for dispatch (highest priority first)
    pending_incidents = sorted(
        [
            inc
            for inc in incidents.values()
            if inc.status == IncidentStatus.OPEN
            and inc.verification == VerificationStatus.VERIFIED
            and inc.coordinates is not None
        ],
        key=lambda i: i.priority_score,
        reverse=True,
    )

    reassigned_routes: list[dict] = []
    assigned_in_pass: set[str] = set()

    for inc in pending_incidents:
        assert inc.coordinates is not None
        best_team: RescueTeam | None = None
        best_res: tuple[float, float, list[list[float]], list[str]] | None = None

        for team in idle_available_teams:
            if team.id in assigned_in_pass:
                continue
            if team.is_aerial and not team.aomi_authorized:
                continue
            if inc.required_capability not in team.capabilities:
                continue
            if team.capacity < inc.estimated_demand:
                continue
            res = shortest_path_for_team(active_dg, network, team, inc.coordinates)
            if res is None:
                continue
            if best_res is None or res[0] < best_res[0]:
                best_res = res
                best_team = team

        if best_team is not None and best_res is not None:
            travel_time_sec, dist_m, path_coords, _ = best_res
            inc.status = IncidentStatus.ASSIGNED
            best_team.assigned_incident_ids.append(inc.id)
            origin_coords = best_team.coordinates.model_copy()
            best_team.coordinates = inc.coordinates.model_copy()
            assigned_in_pass.add(best_team.id)

            if len(path_coords) < 2:
                path_coords = [
                    [origin_coords.lat, origin_coords.lon],
                    [inc.coordinates.lat, inc.coordinates.lon],
                ]

            reassigned_routes.append(
                {
                    "action": "reassigned_to_incident",
                    "team_id": best_team.id,
                    "team_name": best_team.name,
                    "incident_id": inc.id,
                    "incident_label": inc.location_hint or inc.id,
                    "priority_score": inc.priority_score,
                    "urgency": inc.urgency.value,
                    "travel_time_sec": travel_time_sec,
                    "distance_m": dist_m,
                    "path_coords": path_coords,
                    "rationale": (
                        f"Closest freed unit ({best_team.name}, {round(travel_time_sec / 60)} min) "
                        f"automatically dispatched to open incident {inc.id.upper()}."
                    ),
                }
            )

    # Freed teams that did not receive a new incident return to base
    return_to_base_routes: list[dict] = []
    for tid in freed_team_ids:
        if tid in assigned_in_pass:
            continue
        team = teams[tid]
        base_coords = team.base_coordinates or team.coordinates
        origin_coords = team.coordinates.model_copy()

        res = shortest_path_for_team(
            active_dg,
            network,
            team.model_copy(update={"coordinates": origin_coords}),
            base_coords,
        )
        if res is not None:
            travel_time_sec, dist_m, path_coords, _ = res
        else:
            travel_time_sec, dist_m = 60.0, 0.0
            path_coords = [
                [origin_coords.lat, origin_coords.lon],
                [base_coords.lat, base_coords.lon],
            ]

        if len(path_coords) < 2:
            path_coords = [
                [origin_coords.lat, origin_coords.lon],
                [base_coords.lat, base_coords.lon],
            ]

        team.coordinates = base_coords.model_copy()
        return_to_base_routes.append(
            {
                "action": "return_to_base",
                "team_id": team.id,
                "team_name": team.name,
                "travel_time_sec": max(travel_time_sec, 60.0),
                "distance_m": dist_m,
                "path_coords": path_coords,
            }
        )

    return {
        "resolved_incident_ids": resolved_ids,
        "reassigned": reassigned_routes,
        "returning_to_base": return_to_base_routes,
        "incidents": [inc.model_dump() for inc in incidents.values()],
        "teams": [t.model_dump() for t in teams.values()],
    }

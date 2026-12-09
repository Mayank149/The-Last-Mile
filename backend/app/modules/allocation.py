"""Resource allocation module: OR-Tools optimisation vs nearest-eligible-team baseline (FR-05)."""

from __future__ import annotations

from dataclasses import dataclass

try:
    from ortools.linear_solver import pywraplp
except ImportError:
    from ortools.linear_solver.python import pywraplp

from app.config import ENGAGED_ADVANTAGE_THRESHOLD_SEC, ENGAGED_TEAM_BUFFER_SEC
from app.models.domain import Incident, IncidentStatus, RescueTeam, UrgencyLevel, VerificationStatus
from app.modules.geospatial import RoadNetwork
from app.modules.simulation import shortest_path_between, shortest_path_for_team

HUMAN_REVIEW_NOTE = (
    "Recommendations require human coordinator approval; no autonomous dispatch is performed."
)
PRIORITY_WEIGHT_SEC = 100000.0
ALTERNATE_CAPABILITY_PENALTY_SEC = 600.0


@dataclass
class TravelOption:
    total_eta_sec: float
    solver_cost_sec: float
    route_travel_time_sec: float
    busy_wait_sec: float
    buffer_sec: float
    distance_m: float
    path_coords: list[list[float]]
    is_engaged: bool
    is_alternate_fallback: bool = False


def _team_timing_overhead(team: RescueTeam) -> tuple[bool, float, float]:
    """Return (is_engaged, busy_wait_sec, buffer_sec) for an eligible team."""
    if team.availability == "busy":
        wait_sec = max(0.0, team.busy_remaining_sec)
        buf_sec = team.buffer_sec if team.buffer_sec > 0 else ENGAGED_TEAM_BUFFER_SEC
        return True, wait_sec, buf_sec
    return False, 0.0, 0.0


def run_allocation(
    network: RoadNetwork,
    teams: list[RescueTeam],
    incidents: list[Incident],
) -> dict:
    """Compute OR-Tools constrained team-to-incident allocation and compare with greedy baseline."""
    active_dg = network.active_digraph()
    eligible_teams = [t for t in teams if t.availability != "offline"]
    ground_teams = [t for t in eligible_teams if not t.is_aerial]
    aerial_teams = [t for t in eligible_teams if t.is_aerial]
    all_ground_busy = all(gt.availability != "available" for gt in ground_teams)

    # Precompute reachable travel costs for eligible (team, incident) pairs
    travel_matrix: dict[tuple[str, str], TravelOption] = {}
    ineligible_reasons: dict[str, str] = {}
    eligible_incidents: list[Incident] = []

    for inc in incidents:
        if inc.status == IncidentStatus.RESOLVED:
            continue
        if inc.coordinates is None or inc.verification != VerificationStatus.VERIFIED:
            ineligible_reasons[inc.id] = (
                "Location unverified; requires operator verification before assignment."
            )
            continue

        capable_ground = [t for t in ground_teams if inc.required_capability in t.capabilities]
        any_ground_reachable = False
        for team in capable_ground:
            if team.capacity < inc.estimated_demand:
                continue
            res = shortest_path_between(active_dg, network, team.coordinates, inc.coordinates)
            if res is not None:
                route_time_sec, dist_m, path_coords, _ = res
                is_engaged, wait_sec, buf_sec = _team_timing_overhead(team)
                total_eta_sec = round(wait_sec + buf_sec + route_time_sec, 2)
                solver_cost_sec = round(
                    total_eta_sec + (ENGAGED_ADVANTAGE_THRESHOLD_SEC if is_engaged else 0.0), 2
                )
                travel_matrix[(team.id, inc.id)] = TravelOption(
                    total_eta_sec=total_eta_sec,
                    solver_cost_sec=solver_cost_sec,
                    route_travel_time_sec=route_time_sec,
                    busy_wait_sec=wait_sec,
                    buffer_sec=buf_sec,
                    distance_m=dist_m,
                    path_coords=path_coords,
                    is_engaged=is_engaged,
                    is_alternate_fallback=False,
                )
                any_ground_reachable = True

        # Emergency AI fallback: if CRITICAL/HIGH and no capable ground team is available/reachable, allow alternate ground team
        if not any_ground_reachable and inc.urgency in (UrgencyLevel.CRITICAL, UrgencyLevel.HIGH):
            for team in ground_teams:
                if team.capacity < inc.estimated_demand:
                    continue
                res = shortest_path_between(active_dg, network, team.coordinates, inc.coordinates)
                if res is not None:
                    route_time_sec, dist_m, path_coords, _ = res
                    is_engaged, wait_sec, buf_sec = _team_timing_overhead(team)
                    total_eta_sec = round(wait_sec + buf_sec + route_time_sec, 2)
                    solver_cost_sec = round(
                        total_eta_sec
                        + ALTERNATE_CAPABILITY_PENALTY_SEC
                        + (ENGAGED_ADVANTAGE_THRESHOLD_SEC if is_engaged else 0.0),
                        2,
                    )
                    travel_matrix[(team.id, inc.id)] = TravelOption(
                        total_eta_sec=total_eta_sec,
                        solver_cost_sec=solver_cost_sec,
                        route_travel_time_sec=route_time_sec,
                        busy_wait_sec=wait_sec,
                        buffer_sec=buf_sec,
                        distance_m=dist_m,
                        path_coords=path_coords,
                        is_engaged=is_engaged,
                        is_alternate_fallback=True,
                    )
                    any_ground_reachable = True

        # High-priority Aerial Units (Drone / Helicopter):
        # Deployed ONLY when ground roads are completely blocked, all ground teams are busy, or AOMI authorized.
        any_aerial_reachable = False
        for team in aerial_teams:
            if team.capacity < inc.estimated_demand:
                continue
            aerial_allowed = team.aomi_authorized or (not any_ground_reachable) or all_ground_busy
            if not aerial_allowed:
                continue
            capable_match = inc.required_capability in team.capabilities
            if not capable_match and any_ground_reachable and not team.aomi_authorized:
                continue
            res = shortest_path_for_team(active_dg, network, team, inc.coordinates)
            if res is not None:
                route_time_sec, dist_m, path_coords, _ = res
                is_engaged, wait_sec, buf_sec = _team_timing_overhead(team)
                total_eta_sec = round(wait_sec + buf_sec + route_time_sec, 2)
                aerial_priority_bias = 0.0 if (team.aomi_authorized or not any_ground_reachable) else 1800.0
                solver_cost_sec = round(total_eta_sec + aerial_priority_bias, 2)
                travel_matrix[(team.id, inc.id)] = TravelOption(
                    total_eta_sec=total_eta_sec,
                    solver_cost_sec=solver_cost_sec,
                    route_travel_time_sec=route_time_sec,
                    busy_wait_sec=wait_sec,
                    buffer_sec=buf_sec,
                    distance_m=dist_m,
                    path_coords=path_coords,
                    is_engaged=is_engaged,
                    is_alternate_fallback=not capable_match,
                )
                any_aerial_reachable = True

        if not any_ground_reachable and not any_aerial_reachable:
            ineligible_reasons[inc.id] = (
                f"No active team supports '{inc.required_capability}' or incident is unreachable on open roads."
            )
            continue

        eligible_incidents.append(inc)

    optimised = _solve_ortools(
        eligible_teams, eligible_incidents, incidents, travel_matrix, ineligible_reasons
    )
    baseline = _solve_nearest_baseline(
        eligible_teams, eligible_incidents, incidents, travel_matrix, ineligible_reasons
    )

    time_saved_sec = round(
        baseline["total_travel_time_sec"] - optimised["total_travel_time_sec"], 2
    )
    priority_gain = optimised["total_priority_covered"] - baseline["total_priority_covered"]

    return {
        "human_review_note": HUMAN_REVIEW_NOTE,
        "optimised": optimised,
        "baseline": baseline,
        "comparison": {
            "travel_time_saved_sec": time_saved_sec,
            "priority_gain": priority_gain,
            "summary": (
                f"OR-Tools covered priority {optimised['total_priority_covered']} "
                f"in {round(optimised['total_travel_time_sec'] / 60)} min vs baseline priority "
                f"{baseline['total_priority_covered']} in {round(baseline['total_travel_time_sec'] / 60)} min."
            ),
        },
    }


def _build_assignment_payload(team: RescueTeam, inc: Incident, opt: TravelOption) -> dict:
    if opt.is_alternate_fallback:
        rationale = (
            f"Emergency alternate unit {team.name} selected by AI (primary '{inc.required_capability}' "
            f"unavailable; ETA {round(opt.total_eta_sec / 60)} min) for priority-{inc.priority_score} incident."
        )
    elif opt.is_engaged:
        rationale = (
            f"Assigned {team.name} (engaged: free in {round(opt.busy_wait_sec / 60)} min + "
            f"{round(opt.buffer_sec / 60)} min buffer + {round(opt.route_travel_time_sec / 60)} min travel; "
            f">15 min faster than free alternatives) to priority-{inc.priority_score} incident."
        )
    else:
        rationale = (
            f"Assigned {team.name} (supports {inc.required_capability}, "
            f"capacity {team.capacity}) to priority-{inc.priority_score} incident."
        )
    return {
        "incident_id": inc.id,
        "incident_label": inc.location_hint or inc.id,
        "priority_score": inc.priority_score,
        "urgency": inc.urgency.value,
        "team_id": team.id,
        "team_name": team.name,
        "team_status_at_assign": "engaged" if opt.is_engaged else "available",
        "busy_wait_sec": opt.busy_wait_sec,
        "buffer_sec": opt.buffer_sec,
        "route_travel_time_sec": opt.route_travel_time_sec,
        "travel_time_sec": opt.total_eta_sec,
        "distance_m": opt.distance_m,
        "path_coords": opt.path_coords,
        "is_alternate_fallback": opt.is_alternate_fallback,
        "rationale": rationale,
    }


def _solve_ortools(
    teams: list[RescueTeam],
    eligible_incidents: list[Incident],
    all_incidents: list[Incident],
    travel_matrix: dict[tuple[str, str], TravelOption],
    ineligible_reasons: dict[str, str],
) -> dict:
    solver = pywraplp.Solver.CreateSolver("SCIP")
    if solver is None:
        solver = pywraplp.Solver.CreateSolver("CBC")
    assert solver is not None, "No MILP solver available in OR-Tools."

    x: dict[tuple[str, str], pywraplp.Variable] = {}
    for team in teams:
        for inc in eligible_incidents:
            if (team.id, inc.id) in travel_matrix:
                x[(team.id, inc.id)] = solver.BoolVar(f"x_{team.id}_{inc.id}")

    # Each incident assigned to at most 1 team
    for inc in eligible_incidents:
        vars_for_inc = [x[(t.id, inc.id)] for t in teams if (t.id, inc.id) in x]
        if vars_for_inc:
            solver.Add(sum(vars_for_inc) <= 1)

    # Team capacity constraint
    for team in teams:
        vars_for_team = [
            inc.estimated_demand * x[(team.id, inc.id)]
            for inc in eligible_incidents
            if (team.id, inc.id) in x
        ]
        if vars_for_team:
            solver.Add(sum(vars_for_team) <= team.capacity)

    # Minimize solver cost (applies >15 min threshold for engaged teams vs free teams) - priority reward
    objective = solver.Objective()
    for (tid, iid), var in x.items():
        opt = travel_matrix[(tid, iid)]
        inc = next(i for i in eligible_incidents if i.id == iid)
        cost = opt.solver_cost_sec - PRIORITY_WEIGHT_SEC * inc.priority_score
        objective.SetCoefficient(var, cost)
    objective.SetMinimization()

    status = solver.Solve()
    assignments: list[dict] = []
    assigned_inc_ids: set[str] = set()

    if status in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE):
        for (tid, iid), var in x.items():
            if var.solution_value() > 0.5:
                team = next(t for t in teams if t.id == tid)
                inc = next(i for i in eligible_incidents if i.id == iid)
                opt = travel_matrix[(tid, iid)]
                assigned_inc_ids.add(iid)
                assignments.append(_build_assignment_payload(team, inc, opt))

    unassigned: list[dict] = []
    for inc in all_incidents:
        if inc.status == IncidentStatus.RESOLVED or inc.id in assigned_inc_ids:
            continue
        reason = ineligible_reasons.get(
            inc.id,
            "All eligible teams reached capacity constraints for higher-priority incidents.",
        )
        unassigned.append(
            {
                "incident_id": inc.id,
                "incident_label": inc.location_hint or inc.id,
                "urgency": inc.urgency.value,
                "priority_score": inc.priority_score,
                "reason": reason,
            }
        )

    return {
        "method": "or_tools_milp",
        "assignments": sorted(assignments, key=lambda a: a["priority_score"], reverse=True),
        "unassigned": unassigned,
        "total_assigned": len(assignments),
        "total_unassigned": len(unassigned),
        "total_travel_time_sec": round(sum(a["travel_time_sec"] for a in assignments), 2),
        "total_priority_covered": sum(a["priority_score"] for a in assignments),
    }


def _solve_nearest_baseline(
    teams: list[RescueTeam],
    eligible_incidents: list[Incident],
    all_incidents: list[Incident],
    travel_matrix: dict[tuple[str, str], TravelOption],
    ineligible_reasons: dict[str, str],
) -> dict:
    """Greedy nearest-eligible-team baseline (FIFO incident order)."""
    remaining_cap = {t.id: t.capacity for t in teams}
    assignments: list[dict] = []
    assigned_inc_ids: set[str] = set()

    for inc in eligible_incidents:
        best_team: RescueTeam | None = None
        best_opt: TravelOption | None = None

        for team in teams:
            if remaining_cap[team.id] < inc.estimated_demand:
                continue
            opt = travel_matrix.get((team.id, inc.id))
            if opt is None:
                continue
            if best_opt is None or opt.solver_cost_sec < best_opt.solver_cost_sec:
                best_opt = opt
                best_team = team

        if best_team is not None and best_opt is not None:
            remaining_cap[best_team.id] -= inc.estimated_demand
            assigned_inc_ids.add(inc.id)
            payload = _build_assignment_payload(best_team, inc, best_opt)
            payload["rationale"] = f"Greedy nearest eligible team ({round(best_opt.total_eta_sec / 60)} min)."
            assignments.append(payload)

    unassigned: list[dict] = []
    for inc in all_incidents:
        if inc.status == IncidentStatus.RESOLVED or inc.id in assigned_inc_ids:
            continue
        reason = ineligible_reasons.get(
            inc.id, "No remaining capacity on eligible teams in greedy baseline."
        )
        unassigned.append(
            {
                "incident_id": inc.id,
                "incident_label": inc.location_hint or inc.id,
                "urgency": inc.urgency.value,
                "priority_score": inc.priority_score,
                "reason": reason,
            }
        )

    return {
        "method": "nearest_eligible_baseline",
        "assignments": assignments,
        "unassigned": unassigned,
        "total_assigned": len(assignments),
        "total_unassigned": len(unassigned),
        "total_travel_time_sec": round(sum(a["travel_time_sec"] for a in assignments), 2),
        "total_priority_covered": sum(a["priority_score"] for a in assignments),
    }

"""FastAPI entrypoint for THE LAST MILE modular monolith."""

from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.config import settings
from app.models.domain import (
    AllocationRunRequest,
    Coordinates,
    DispatchActivateRequest,
    IncidentCreateRequest,
    IncidentExtractRequest,
    ResolveIncidentsRequest,
    RoadDisruptionRequest,
    SimulationRunRequest,
    VerificationStatus,
)
from app.modules.allocation import run_allocation
from app.modules.aomi import AomiChatRequest, process_aomi_chat
from app.modules.coverage import compute_zone_gaps
from app.modules.dispatch import activate_dispatch, resolve_incidents_and_dispatch
from app.modules.incidents import create_incident_record, extract_incident_from_text
from app.modules.simulation import apply_road_disruptions, run_simulation, shortest_path_between
from app.state import get_state

app = FastAPI(
    title="THE LAST MILE API",
    description="AI-assisted emergency response intelligence and resource allocation prototype (Synthetic Demo).",
    version="0.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health_check() -> dict:
    return {"status": "ok", "service": "the-last-mile"}


@app.get("/api/scenario")
def get_scenario() -> dict:
    s = get_state()
    return {
        "metadata": s.get_metadata().model_dump(),
        "teams": [t.model_dump() for t in s.teams.values()],
        "shelters": [sh.model_dump() for sh in s.shelters.values()],
        "incidents": [inc.model_dump() for inc in s.incidents.values()],
        "zones": [z.model_dump() for z in s.zones],
    }


# Serve built React frontend in production (e.g. Render single-service deployment)
FRONTEND_DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if FRONTEND_DIST.exists():
    assets_dir = FRONTEND_DIST / "assets"
    icons_dir = FRONTEND_DIST / "icons"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")
    if icons_dir.exists():
        app.mount("/icons", StaticFiles(directory=str(icons_dir)), name="icons")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found.")
        candidate = (FRONTEND_DIST / full_path).resolve()
        if full_path and candidate.is_file() and FRONTEND_DIST in candidate.parents:
            return FileResponse(str(candidate))
        return FileResponse(str(FRONTEND_DIST / "index.html"))


@app.get("/api/map/roads")
def get_map_roads() -> dict:
    s = get_state()
    assert s.network is not None
    return {
        "metadata": s.network.metadata,
        "edges": [e.model_dump() for e in s.network.edges.values()],
    }


@app.get("/api/incidents")
def list_incidents() -> dict:
    s = get_state()
    return {"incidents": [inc.model_dump() for inc in s.incidents.values()]}


@app.post("/api/incidents/extract")
def extract_incident(req: IncidentExtractRequest) -> dict:
    result = extract_incident_from_text(req.message)
    return result.model_dump()


@app.post("/api/incidents")
def create_incident(req: IncidentCreateRequest) -> dict:
    s = get_state()
    inc = create_incident_record(req)
    s.incidents[inc.id] = inc
    return inc.model_dump()


@app.patch("/api/incidents/{incident_id}/verify")
def verify_incident_location(incident_id: str, coords: Coordinates) -> dict:
    s = get_state()
    inc = s.incidents.get(incident_id)
    if inc is None:
        raise HTTPException(status_code=404, detail="Incident not found.")
    inc.coordinates = coords
    inc.verification = VerificationStatus.VERIFIED
    return inc.model_dump()


@app.post("/api/roads/disruptions")
def update_road_disruptions(req: RoadDisruptionRequest) -> dict:
    s = get_state()
    assert s.network is not None
    updated = apply_road_disruptions(
        network=s.network,
        edge_ids=req.edge_ids,
        status=req.status,
        apply_reverse=req.apply_reverse,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="No matching road edges found.")
    return {
        "updated_edges": [e.model_dump() for e in updated],
        "disrupted_edge_count": s.network.disrupted_count(),
    }


@app.post("/api/simulation/run")
def run_route_simulation(req: SimulationRunRequest | None = None) -> dict:
    s = get_state()
    assert s.network is not None
    team_positions = req.team_positions if req and req.team_positions else {}
    teams_for_run = [
        t.model_copy(update={"coordinates": team_positions[t.id]})
        if t.id in team_positions
        else t
        for t in s.teams.values()
    ]
    result = run_simulation(
        network=s.network,
        teams=teams_for_run,
        incidents=list(s.incidents.values()),
        travel_time_note=s.travel_time_note,
        team_id=req.team_id if req else None,
        incident_id=req.incident_id if req else None,
    )
    return result.model_dump()


class RerouteRequest(BaseModel):
    origin: Coordinates
    destination: Coordinates


@app.post("/api/simulation/reroute")
def reroute_active_leg(req: RerouteRequest) -> dict:
    """Compute a live shortest path on the current disrupted graph from an arbitrary origin to destination."""
    s = get_state()
    assert s.network is not None
    active_dg = s.network.active_digraph()
    res = shortest_path_between(active_dg, s.network, req.origin, req.destination)
    if res is None:
        return {"reachable": False, "travel_time_sec": None, "distance_m": None, "path_coords": []}
    travel_time_sec, dist_m, path_coords, _ = res
    return {
        "reachable": True,
        "travel_time_sec": travel_time_sec,
        "distance_m": dist_m,
        "path_coords": path_coords,
    }


@app.get("/api/coverage/gaps")
def get_coverage_gaps() -> dict:
    s = get_state()
    assert s.network is not None
    return compute_zone_gaps(
        network=s.network,
        zones=s.zones,
        teams=list(s.teams.values()),
        incidents=list(s.incidents.values()),
    )


@app.post("/api/allocation/run")
def run_resource_allocation(req: AllocationRunRequest | None = None) -> dict:
    s = get_state()
    assert s.network is not None
    team_positions = req.team_positions if req and req.team_positions else {}
    teams_for_run = [
        t.model_copy(update={"coordinates": team_positions[t.id]})
        if t.id in team_positions
        else t
        for t in s.teams.values()
    ]
    return run_allocation(
        network=s.network,
        teams=teams_for_run,
        incidents=list(s.incidents.values()),
    )


@app.post("/api/dispatch/activate")
def activate_dispatched_routes(req: DispatchActivateRequest) -> dict:
    s = get_state()
    return activate_dispatch(
        teams=s.teams,
        incidents=s.incidents,
        assignments=req.assignments,
    )


@app.post("/api/incidents/resolve")
def resolve_incidents(req: ResolveIncidentsRequest) -> dict:
    s = get_state()
    assert s.network is not None
    missing = [iid for iid in req.incident_ids if iid not in s.incidents]
    if missing:
        raise HTTPException(status_code=404, detail=f"Incidents not found: {', '.join(missing)}")
    return resolve_incidents_and_dispatch(
        network=s.network,
        teams=s.teams,
        incidents=s.incidents,
        incident_ids=req.incident_ids,
    )


class ShelterAvailabilityRequest(BaseModel):
    availability: str


@app.patch("/api/shelters/{shelter_id}/availability")
def update_shelter_availability(shelter_id: str, req: ShelterAvailabilityRequest) -> dict:
    s = get_state()
    sh = s.shelters.get(shelter_id)
    if sh is None:
        raise HTTPException(status_code=404, detail="Shelter not found.")
    if req.availability not in ("available", "unavailable"):
        raise HTTPException(status_code=400, detail="Invalid availability value.")
    sh.availability = req.availability  # type: ignore[assignment]
    return sh.model_dump()


class TeamAvailabilityRequest(BaseModel):
    availability: str


@app.patch("/api/teams/{team_id}/availability")
def update_team_availability(team_id: str, req: TeamAvailabilityRequest) -> dict:
    s = get_state()
    team = s.teams.get(team_id)
    if team is None:
        raise HTTPException(status_code=404, detail="Team not found.")
    if req.availability not in ("available", "busy", "offline"):
        raise HTTPException(status_code=400, detail="Invalid availability value.")
    team.availability = req.availability  # type: ignore[assignment]
    if req.availability == "available":
        team.busy_remaining_sec = 0.0
        team.buffer_sec = 0.0
    return team.model_dump()


@app.post("/api/aomi/chat")
def aomi_chat(req: AomiChatRequest) -> dict:
    s = get_state()
    return process_aomi_chat(req, s)


@app.post("/api/scenario/reset")
def reset_scenario() -> dict:
    s = get_state()
    s.reset()
    return {
        "status": "reset_complete",
        "metadata": s.get_metadata().model_dump(),
        "teams": [t.model_dump() for t in s.teams.values()],
        "shelters": [sh.model_dump() for sh in s.shelters.values()],
        "incidents": [inc.model_dump() for inc in s.incidents.values()],
        "zones": [z.model_dump() for z in s.zones],
    }


# Serve built React frontend in production (e.g. Render single-service deployment)
FRONTEND_DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if FRONTEND_DIST.exists():
    assets_dir = FRONTEND_DIST / "assets"
    icons_dir = FRONTEND_DIST / "icons"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")
    if icons_dir.exists():
        app.mount("/icons", StaticFiles(directory=str(icons_dir)), name="icons")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found.")
        candidate = (FRONTEND_DIST / full_path).resolve()
        if full_path and candidate.is_file() and FRONTEND_DIST in candidate.parents:
            return FileResponse(str(candidate))
        return FileResponse(str(FRONTEND_DIST / "index.html"))

import type {
  AllocationResponse,
  AomiChatResponse,
  Coordinates,
  CoverageGapsResponse,
  Incident,
  IncidentExtractionResult,
  RescueTeam,
  ResolveIncidentsResponse,
  RoadEdge,
  RoadStatus,
  ScenarioResponse,
  Shelter,
  SimulationResult,
  UrgencyLevel,
} from "../types/domain";

const BASE = "/api";

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`API ${res.status}: ${text}`);
  }
  return res.json() as Promise<T>;
}

export function fetchScenario(): Promise<ScenarioResponse> {
  return requestJson<ScenarioResponse>("/scenario");
}

export function fetchMapRoads(): Promise<{ metadata: Record<string, unknown>; edges: RoadEdge[] }> {
  return requestJson<{ metadata: Record<string, unknown>; edges: RoadEdge[] }>("/map/roads");
}

export function resetScenario(): Promise<ScenarioResponse> {
  return requestJson<ScenarioResponse>("/scenario/reset", { method: "POST" });
}

export function applyRoadDisruption(
  edgeIds: string[],
  status: RoadStatus
): Promise<{ updated_edges: RoadEdge[]; disrupted_edge_count: number }> {
  return requestJson<{ updated_edges: RoadEdge[]; disrupted_edge_count: number }>(
    "/roads/disruptions",
    {
      method: "POST",
      body: JSON.stringify({ edge_ids: edgeIds, status, apply_reverse: true }),
    }
  );
}

export function runSimulation(
  teamId?: string,
  incidentId?: string,
  teamPositions?: Record<string, Coordinates>
): Promise<SimulationResult> {
  return requestJson<SimulationResult>("/simulation/run", {
    method: "POST",
    body: JSON.stringify({
      team_id: teamId ?? null,
      incident_id: incidentId ?? null,
      team_positions: teamPositions ?? null,
    }),
  });
}

export function rerouteActiveLeg(
  origin: Coordinates,
  destination: Coordinates
): Promise<{
  reachable: boolean;
  travel_time_sec: number | null;
  distance_m: number | null;
  path_coords: [number, number][];
}> {
  return requestJson("/simulation/reroute", {
    method: "POST",
    body: JSON.stringify({ origin, destination }),
  });
}

export function extractIncident(message: string): Promise<IncidentExtractionResult> {
  return requestJson<IncidentExtractionResult>("/incidents/extract", {
    method: "POST",
    body: JSON.stringify({ message }),
  });
}

export function createIncident(payload: {
  original_message: string;
  incident_type: string;
  need_type: string;
  urgency: UrgencyLevel;
  priority_score: number;
  required_capability?: string;
  location_hint: string;
  uncertainty_notes: string;
  vulnerable_indicators: string[];
  coordinates: Coordinates | null;
  confidence: number;
  operator_confirmed: boolean;
  extraction_source: "gemini" | "local_fallback" | "manual";
  ai_summary?: string;
  recommended_actions?: string[];
  recommended_team_tag?: string;
  location_auto_marked?: boolean;
}): Promise<Incident> {
  return requestJson<Incident>("/incidents", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function verifyIncidentLocation(
  incidentId: string,
  coords: Coordinates
): Promise<Incident> {
  return requestJson<Incident>(`/incidents/${incidentId}/verify`, {
    method: "PATCH",
    body: JSON.stringify(coords),
  });
}

export function fetchCoverageGaps(): Promise<CoverageGapsResponse> {
  return requestJson<CoverageGapsResponse>("/coverage/gaps");
}

export function runAllocation(
  teamPositions?: Record<string, Coordinates>
): Promise<AllocationResponse> {
  return requestJson<AllocationResponse>("/allocation/run", {
    method: "POST",
    body: JSON.stringify({ team_positions: teamPositions ?? null }),
  });
}

export function setShelterAvailability(
  shelterId: string,
  availability: "available" | "unavailable"
): Promise<Shelter> {
  return requestJson<Shelter>(`/shelters/${shelterId}/availability`, {
    method: "PATCH",
    body: JSON.stringify({ availability }),
  });
}

export function setTeamAvailability(
  teamId: string,
  availability: "available" | "busy" | "offline"
): Promise<RescueTeam> {
  return requestJson<RescueTeam>(`/teams/${teamId}/availability`, {
    method: "PATCH",
    body: JSON.stringify({ availability }),
  });
}

export function sendAomiMessage(
  message: string,
  history: { role: "user" | "assistant"; content: string }[] = [],
  force = false,
  teamPositions?: Record<string, Coordinates>
): Promise<AomiChatResponse> {
  return requestJson<AomiChatResponse>("/aomi/chat", {
    method: "POST",
    body: JSON.stringify({ message, history, force, team_positions: teamPositions ?? null }),
  });
}

export function activateDispatch(
  assignments: { team_id: string; incident_id: string }[]
): Promise<{ status: string; assigned_count: number }> {
  return requestJson<{ status: string; assigned_count: number }>("/dispatch/activate", {
    method: "POST",
    body: JSON.stringify({ assignments }),
  });
}

export function resolveIncidents(incidentIds: string[]): Promise<ResolveIncidentsResponse> {
  return requestJson<ResolveIncidentsResponse>("/incidents/resolve", {
    method: "POST",
    body: JSON.stringify({ incident_ids: incidentIds }),
  });
}

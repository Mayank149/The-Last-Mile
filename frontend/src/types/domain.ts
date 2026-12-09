export interface Coordinates {
  lat: number;
  lon: number;
}

export type UrgencyLevel = "critical" | "high" | "medium" | "low";
export type VerificationStatus = "verified" | "unverified_location" | "pending_review";
export type IncidentStatus = "open" | "assigned" | "resolved";
export type RoadStatus = "open" | "degraded" | "blocked";
export type WorkspaceId = "overview" | "operations" | "intake" | "coverage-allocation" | "map" | "aomi";

export interface Incident {
  id: string;
  original_message: string;
  incident_type: string;
  need_type: string;
  urgency: UrgencyLevel;
  priority_score: number;
  required_capability: string;
  estimated_demand: number;
  vulnerable_indicators: string[];
  location_hint: string;
  uncertainty_notes: string;
  coordinates: Coordinates | null;
  confidence: number;
  verification: VerificationStatus;
  status: IncidentStatus;
  extraction_source: "gemini" | "local_fallback" | "manual" | "synthetic_seed";
  ai_summary?: string;
  recommended_actions?: string[];
  recommended_team_tag?: string;
  location_auto_marked?: boolean;
}

export interface RescueTeam {
  id: string;
  name: string;
  coordinates: Coordinates;
  base_coordinates?: Coordinates | null;
  availability: "available" | "busy" | "offline";
  busy_remaining_sec?: number;
  buffer_sec?: number;
  capacity: number;
  capabilities: string[];
  assigned_incident_ids: string[];
  is_aerial?: boolean;
  aomi_authorized?: boolean;
  air_speed_kmh?: number;
}

export interface Shelter {
  id: string;
  name: string;
  coordinates: Coordinates;
  capacity: number;
  simulated_occupancy: number;
  availability?: "available" | "unavailable";
}

export interface RoadEdge {
  id: string;
  u: string;
  v: string;
  key: number;
  name: string;
  road_type: string;
  length_m: number;
  base_travel_time_sec: number;
  effective_travel_time_sec: number;
  status: RoadStatus;
  coords: [number, number][];
}

export interface ZoneDefinition {
  id: string;
  name: string;
  description: string;
  polygon: [number, number][];
  center: Coordinates;
  baseline_reporting_count: number;
}

export interface ScenarioMetadata {
  scenario_name: string;
  area_name: string;
  is_synthetic: boolean;
  disclaimer: string;
  attribution: string;
  bbox: {
    north: number;
    south: number;
    east: number;
    west: number;
  };
  travel_time_note: string;
  node_count: number;
  edge_count: number;
  disrupted_edge_count: number;
}

export interface ScenarioResponse {
  metadata: ScenarioMetadata;
  teams: RescueTeam[];
  shelters: Shelter[];
  incidents: Incident[];
  zones: ZoneDefinition[];
}

export interface RouteComparison {
  team_id: string;
  team_name: string;
  incident_id: string;
  incident_label: string;
  reachable: boolean;
  baseline_travel_time_sec: number | null;
  current_travel_time_sec: number | null;
  delta_sec: number | null;
  distance_m: number | null;
  route_status: "unchanged" | "detoured_or_delayed" | "unreachable";
  path_coords: [number, number][];
  used_edge_ids: string[];
  note: string;
}

export interface SimulationResult {
  disrupted_edge_count: number;
  blocked_edge_count: number;
  degraded_edge_count: number;
  reachable_pairs: number;
  unreachable_pairs: number;
  delayed_or_detoured_pairs: number;
  travel_time_note: string;
  routes: RouteComparison[];
}

export interface IncidentExtractionResult {
  original_message: string;
  incident_type: string;
  need_type: string;
  urgency: UrgencyLevel;
  priority_score: number;
  required_capability: string;
  estimated_demand: number;
  vulnerable_indicators: string[];
  location_hint: string;
  uncertainty_notes: string;
  confidence: number;
  coordinates: Coordinates | null;
  verification: VerificationStatus;
  extraction_source: "gemini" | "local_fallback";
  ai_summary?: string;
  recommended_actions?: string[];
  recommended_team_tag?: string;
  location_auto_marked?: boolean;
}

export interface ZoneGapAssessment {
  id: string;
  name: string;
  description: string;
  polygon: [number, number][];
  center: Coordinates;
  coverage_deficit: number;
  accessibility_deficit: number;
  reporting_uncertainty: number;
  resource_deficit: number;
  gap_score: number;
  gap_level: "high" | "moderate" | "low";
  contributing_factors: string[];
  verification_warning: string;
}

export interface CoverageGapsResponse {
  weights: Record<string, number>;
  note: string;
  zones: ZoneGapAssessment[];
}

export interface AllocationAssignment {
  incident_id: string;
  incident_label: string;
  priority_score: number;
  urgency: UrgencyLevel;
  team_id: string;
  team_name: string;
  team_status_at_assign?: "available" | "engaged";
  busy_wait_sec?: number;
  buffer_sec?: number;
  route_travel_time_sec?: number;
  travel_time_sec: number;
  distance_m: number;
  path_coords: [number, number][];
  is_alternate_fallback?: boolean;
  rationale: string;
}

export interface ReassignedDispatchRoute {
  action: "reassigned_to_incident";
  team_id: string;
  team_name: string;
  incident_id: string;
  incident_label: string;
  priority_score: number;
  urgency: UrgencyLevel;
  travel_time_sec: number;
  distance_m: number;
  path_coords: [number, number][];
  is_alternate_fallback?: boolean;
  rationale: string;
}

export interface ReturnToBaseRoute {
  action: "return_to_base";
  team_id: string;
  team_name: string;
  travel_time_sec: number;
  distance_m: number;
  path_coords: [number, number][];
}

export interface ResolveIncidentsResponse {
  resolved_incident_ids: string[];
  reassigned: ReassignedDispatchRoute[];
  returning_to_base: ReturnToBaseRoute[];
  incidents: Incident[];
  teams: RescueTeam[];
}

export interface UnassignedIncident {
  incident_id: string;
  incident_label: string;
  urgency: UrgencyLevel;
  priority_score: number;
  reason: string;
}

export interface AllocationPlan {
  method: string;
  assignments: AllocationAssignment[];
  unassigned: UnassignedIncident[];
  total_assigned: number;
  total_unassigned: number;
  total_travel_time_sec: number;
  total_priority_covered: number;
}

export interface AllocationResponse {
  human_review_note: string;
  optimised: AllocationPlan;
  baseline: AllocationPlan;
  comparison: {
    travel_time_saved_sec: number;
    priority_gain: number;
    summary: string;
  };
}

export interface AomiChatResponse {
  reply: string;
  intent: string;
  state_changed: boolean;
  critique: {
    severity: "warning" | "critical";
    title: string;
    reason: string;
    recommendation: string;
  } | null;
  suggested_alternative: {
    label: string;
    message: string;
  } | null;
  map_focus: {
    lat: number;
    lon: number;
    label: string;
  } | null;
  map_route: {
    origin_label: string;
    destination_label: string;
    travel_time_sec: number;
    distance_m: number;
    path_coords: [number, number][];
  } | null;
  dispatch_action?: {
    team_id: string;
    team_name: string;
    incident_id: string;
    incident_label: string;
    path_coords: [number, number][];
    travel_time_sec: number;
    busy_wait_sec?: number;
    buffer_sec?: number;
  } | null;
  resolve_action?: ResolveIncidentsResponse | null;
  return_to_base_action?: {
    team_id: string;
    team_name: string;
    travel_time_sec: number;
    distance_m: number;
    path_coords: [number, number][];
    is_aerial?: boolean;
  } | null;
}

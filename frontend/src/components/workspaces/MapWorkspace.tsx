import type { CSSProperties } from "react";
import {
  Layers,
  MapPin,
  X,
  Route,
  Navigation,
  AlertTriangle,
  Users,
  Building2,
  Square,
} from "lucide-react";
import MapView from "../MapView";
import type { AnimationRoute } from "../MapView";
import {
  formatDuration,
  formatEta,
  getAssignmentKey,
  type AssignmentDispatchState,
} from "../../utils/eta";
import type {
  AllocationAssignment,
  Coordinates,
  Incident,
  RescueTeam,
  RoadEdge,
  RoadStatus,
  RouteComparison,
  Shelter,
  ZoneDefinition,
  ZoneGapAssessment,
} from "../../types/domain";

interface MapWorkspaceProps {
  bbox: { north: number; south: number; east: number; west: number };
  roads: RoadEdge[];
  incidents: Incident[];
  teams: RescueTeam[];
  shelters: Shelter[];
  zones: ZoneDefinition[];
  zoneGaps: ZoneGapAssessment[];
  allocationAssignments: AllocationAssignment[];
  activeRoute: RouteComparison | null;
  onClearActiveRoute: () => void;
  selectedRoad: RoadEdge | null;
  onSelectRoad: (edge: RoadEdge | null) => void;
  onDisruptRoad: (status: RoadStatus) => void;
  pickingLocationFor: "draft" | string | null;
  onCancelPickLocation: () => void;
  onMapPickLocation: (coords: Coordinates) => void;
  layers: {
    roads: boolean;
    routes: boolean;
    incidents: boolean;
    teams: boolean;
    shelters: boolean;
    zones: boolean;
  };
  onToggleLayer: (layerKey: keyof MapWorkspaceProps["layers"]) => void;
  busy: boolean;
  animationRoutes: AnimationRoute[];
  simulationPreviewRoutes?: RouteComparison[];
  assignmentDispatchStates?: Record<string, AssignmentDispatchState>;
  onTeamArrived?: (teamId: string) => void;
  onToggleShelterAvailability?: (shelterId: string) => void;
}

const LAYER_ITEMS: {
  key: keyof MapWorkspaceProps["layers"];
  label: string;
  icon: typeof Route;
  activeColor: string;
}[] = [
  { key: "roads", label: "Roads", icon: Route, activeColor: "#22d3ee" },
  { key: "routes", label: "Routes", icon: Navigation, activeColor: "#a855f7" },
  { key: "incidents", label: "Incidents", icon: AlertTriangle, activeColor: "#fb7185" },
  { key: "teams", label: "Teams", icon: Users, activeColor: "#818cf8" },
  { key: "shelters", label: "Shelters", icon: Building2, activeColor: "#34d399" },
  { key: "zones", label: "Zones", icon: Square, activeColor: "#c084fc" },
];

export default function MapWorkspace({
  bbox,
  roads,
  incidents,
  teams,
  shelters,
  zones,
  zoneGaps,
  allocationAssignments,
  activeRoute,
  onClearActiveRoute,
  selectedRoad,
  onSelectRoad,
  onDisruptRoad,
  pickingLocationFor,
  onCancelPickLocation,
  onMapPickLocation,
  layers,
  onToggleLayer,
  busy,
  animationRoutes,
  simulationPreviewRoutes = [],
  assignmentDispatchStates = {},
  onTeamArrived,
  onToggleShelterAvailability,
}: MapWorkspaceProps) {
  const isPicking = pickingLocationFor !== null;

  return (
    <div className="workspace-container map-workspace">
      {/* Location Pinning Alert Bar */}
      {isPicking && (
        <div className="map-pinning-banner">
          <div className="pinning-banner-content">
            <MapPin size={16} className="pinning-icon-pulse" />
            <span className="pinning-banner-text">
              <strong>LOCATION PINNING MODE ACTIVE:</strong> Click anywhere on the map to pin precise coordinates for{" "}
              <strong className="mono-tabular">
                {pickingLocationFor === "draft"
                  ? "Draft Incident"
                  : `Incident ${pickingLocationFor.toUpperCase()}`}
              </strong>
            </span>
          </div>
          <button className="btn btn-xs btn-ghost-white" onClick={onCancelPickLocation}>
            <X size={13} />
            <span>Cancel</span>
          </button>
        </div>
      )}

      {/* Floating Map Controls Bar */}
      <div className="map-floating-bar">
        {/* Layer Toggles */}
        <div className="map-layer-toggles" role="toolbar" aria-label="Map layer toggles">
          <span className="layer-bar-label">
            <Layers size={13} className="layer-bar-icon" />
            <span>Layers</span>
          </span>
          <span className="layer-bar-divider" aria-hidden="true" />
          {LAYER_ITEMS.map(({ key, label, icon: Icon, activeColor }) => {
            const isActive = layers[key];
            return (
              <button
                key={key}
                type="button"
                className={`layer-chip-btn ${isActive ? "active" : ""}`}
                style={{ "--layer-color": activeColor } as CSSProperties}
                onClick={() => onToggleLayer(key)}
                aria-pressed={isActive}
                title={`Toggle ${label} layer (${isActive ? "Visible" : "Hidden"})`}
              >
                <Icon size={12} className="layer-chip-icon" />
                <span className="layer-chip-label">{label}</span>
                <span className="layer-chip-dot" />
              </button>
            );
          })}
        </div>

        {/* Active Route Pill if route selected */}
        {activeRoute &&
          (() => {
            const activeDispatch =
              assignmentDispatchStates[
                getAssignmentKey(activeRoute.team_id, activeRoute.incident_id)
              ];
            const routeStatusText = activeDispatch
              ? activeDispatch.arrived
                ? "Arrived"
                : `ETA ${formatEta(activeDispatch.remainingEtaSec)}`
              : formatDuration(activeRoute.current_travel_time_sec ?? 0);
            return (
              <div className="active-route-pill">
                <span>
                  Route: <strong>{activeRoute.team_name.split(" ")[0]}</strong> →{" "}
                  <strong className="mono-tabular">{activeRoute.incident_id.toUpperCase()}</strong>{" "}
                  ({routeStatusText})
                </span>
                <button
                  className="pill-clear-btn"
                  onClick={onClearActiveRoute}
                  title="Clear highlighted route"
                >
                  <X size={12} />
                </button>
              </div>
            );
          })()}
      </div>

      {/* Floating Selected Road Disruption Card */}
      {selectedRoad && (
        <div className="map-floating-road-card">
          <div className="floating-card-header">
            <div>
              <h4 className="floating-road-name">{selectedRoad.name || "Unnamed Segment"}</h4>
              <span className="floating-road-type">{selectedRoad.road_type}</span>
            </div>
            <button
              className="btn btn-xs btn-ghost"
              onClick={() => onSelectRoad(null)}
              title="Close panel"
            >
              <X size={14} />
            </button>
          </div>

          <div className="floating-road-meta mono-tabular">
            Length: <strong>{selectedRoad.length_m}m</strong> · ETA:{" "}
            <strong>
              {selectedRoad.status === "blocked"
                ? "BLOCKED"
                : formatDuration(selectedRoad.effective_travel_time_sec)}
            </strong>{" "}
            ({selectedRoad.status})
          </div>

          <div className="floating-road-actions">
            <button
              className={`btn btn-xs ${
                selectedRoad.status === "open" ? "btn-ok active" : "btn-secondary"
              }`}
              disabled={busy}
              onClick={() => onDisruptRoad("open")}
            >
              Open
            </button>
            <button
              className={`btn btn-xs ${
                selectedRoad.status === "degraded" ? "btn-warn active" : "btn-secondary"
              }`}
              disabled={busy}
              onClick={() => onDisruptRoad("degraded")}
            >
              Degrade (3x)
            </button>
            <button
              className={`btn btn-xs ${
                selectedRoad.status === "blocked" ? "btn-critical active" : "btn-secondary"
              }`}
              disabled={busy}
              onClick={() => onDisruptRoad("blocked")}
            >
              Block
            </button>
          </div>
        </div>
      )}

      {/* Map Canvas */}
      <div className="map-canvas-wrapper">
        <MapView
          bbox={bbox}
          roads={roads}
          incidents={incidents}
          teams={teams}
          shelters={shelters}
          zones={zones}
          zoneGaps={zoneGaps}
          allocationAssignments={allocationAssignments}
          activeRoute={activeRoute}
          selectedRoadId={selectedRoad?.id ?? null}
          onSelectRoad={(edge) => onSelectRoad(edge)}
          pickingLocation={isPicking}
          onPickLocation={onMapPickLocation}
          layers={layers}
          animationRoutes={animationRoutes}
          simulationPreviewRoutes={simulationPreviewRoutes}
          assignmentDispatchStates={assignmentDispatchStates}
          onTeamArrived={onTeamArrived}
          onToggleShelterAvailability={onToggleShelterAvailability}
        />
      </div>
    </div>
  );
}

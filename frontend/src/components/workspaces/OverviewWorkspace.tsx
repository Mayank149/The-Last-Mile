import type { CSSProperties } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Building2,
  Cpu,
  FilePlus,
  Layers,
  Maximize2,
  Navigation,
  Play,
  Radio,
  Route,
  ShieldAlert,
  Square,
  Users,
  X,
} from "lucide-react";
import MapView from "../MapView";
import type { AnimationRoute } from "../MapView";
import InfoButton from "../InfoButton";
import AnimatedNumber from "../ui/AnimatedNumber";
import HolographicRadar3D from "../ui/HolographicRadar3D";
import TacticalGauge3D from "../ui/TacticalGauge3D";
import TiltCard from "../ui/TiltCard";
import {
  formatDuration,
  formatEta,
  getAssignmentKey,
  type ActiveDispatchLeg,
  type AssignmentDispatchState,
} from "../../utils/eta";
import type {
  AllocationResponse,
  CoverageGapsResponse,
  RoadEdge,
  RoadStatus,
  RouteComparison,
  ScenarioResponse,
  SimulationResult,
  UrgencyLevel,
  WorkspaceId,
} from "../../types/domain";

interface OverviewWorkspaceProps {
  scenario: ScenarioResponse;
  roads: RoadEdge[];
  simulation: SimulationResult | null;
  gaps: CoverageGapsResponse | null;
  allocation: AllocationResponse | null;
  selectedRoad: RoadEdge | null;
  onSelectRoad: (edge: RoadEdge | null) => void;
  onDisruptRoad: (status: RoadStatus) => void;
  activeRoute: RouteComparison | null;
  onClearActiveRoute: () => void;
  layers: {
    roads: boolean;
    routes: boolean;
    incidents: boolean;
    teams: boolean;
    shelters: boolean;
    zones: boolean;
  };
  onToggleLayer: (layerKey: keyof OverviewWorkspaceProps["layers"]) => void;
  animationRoutes: AnimationRoute[];
  simulationPreviewRoutes: RouteComparison[];
  dispatchLegs: ActiveDispatchLeg[];
  assignmentDispatchStates: Record<string, AssignmentDispatchState>;
  teamMotionStates: Record<string, "en_route" | "arrived" | "returning" | "at_base" | "shelter_run">;
  onTeamArrived: (teamId: string) => void;
  onResolveIncidents: (incidentIds: string[]) => void;
  onNavigate: (workspace: WorkspaceId) => void;
  onSelectUrgencyFilter: (urgency: UrgencyLevel | "all") => void;
  onRunSimulation: () => void;
  onClearSimulation?: () => void;
  onToggleShelterAvailability?: (shelterId: string) => void;
  onAnalyzeGaps: () => void;
  onRunAllocation: () => void;
  busy: boolean;
}

const LAYER_ITEMS: {
  key: keyof OverviewWorkspaceProps["layers"];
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

export default function OverviewWorkspace({
  scenario,
  roads,
  simulation,
  gaps,
  allocation,
  selectedRoad,
  onSelectRoad,
  onDisruptRoad,
  activeRoute,
  onClearActiveRoute,
  layers,
  onToggleLayer,
  animationRoutes,
  simulationPreviewRoutes,
  dispatchLegs,
  assignmentDispatchStates,
  teamMotionStates,
  onTeamArrived,
  onResolveIncidents,
  onNavigate,
  onSelectUrgencyFilter,
  onRunSimulation,
  onClearSimulation,
  onToggleShelterAvailability,
  onAnalyzeGaps,
  onRunAllocation,
  busy,
}: OverviewWorkspaceProps) {
  const { metadata, teams, shelters, incidents, zones } = scenario;

  const verifiedCount = incidents.filter((i) => i.verification === "verified").length;
  const unverifiedCount = incidents.length - verifiedCount;
  const criticalCount = incidents.filter((i) => i.urgency === "critical").length;
  const highCount = incidents.filter((i) => i.urgency === "high").length;
  const mediumCount = incidents.filter((i) => i.urgency === "medium").length;
  const lowCount = incidents.filter((i) => i.urgency === "low").length;
  const maxSeverityCount = Math.max(criticalCount, highCount, mediumCount, lowCount, 1);

  const availableTeams = teams.filter((t) => t.availability === "available");
  const totalTeamCapacity = teams.reduce((acc, t) => acc + t.capacity, 0);

  const totalShelterCapacity = shelters.reduce((acc, s) => acc + s.capacity, 0);
  const totalShelterOccupancy = shelters.reduce((acc, s) => acc + s.simulated_occupancy, 0);
  const shelterOccupancyPct =
    totalShelterCapacity > 0
      ? Math.round((totalShelterOccupancy / totalShelterCapacity) * 100)
      : 0;

  const roadOperationalPct =
    metadata.edge_count > 0
      ? Number(
          (
            ((metadata.edge_count - metadata.disrupted_edge_count) / metadata.edge_count) *
            100
          ).toFixed(1)
        )
      : 100;

  const totalSimPairs = simulation
    ? simulation.reachable_pairs + simulation.unreachable_pairs
    : 0;
  const reachabilityPct =
    simulation && totalSimPairs > 0
      ? Math.round((simulation.reachable_pairs / totalSimPairs) * 100)
      : 0;

  function handleFilterAndNavigate(u: UrgencyLevel | "all") {
    onSelectUrgencyFilter(u);
    onNavigate("operations");
  }

  return (
    <div className="cockpit-container">
      {/* Compact Command Strip */}
      <div className="cockpit-top-strip">
        <div className="cockpit-title-group">
          <div className="cockpit-kicker-row">
            <span className="live-beacon-dot" />
            <span className="cockpit-kicker">LIVE SITUATIONAL COCKPIT</span>
          </div>
          <h2 className="cockpit-title">Command Overview</h2>
          <span className="cockpit-subtitle mono-tabular">
            {metadata.area_name} · {metadata.node_count.toLocaleString()} nodes ·{" "}
            {metadata.edge_count.toLocaleString()} OSM segments
          </span>
        </div>

        <div className="cockpit-actions">
          <button
            className="btn btn-sm btn-primary cyber-shimmer-btn"
            onClick={() => onNavigate("intake")}
          >
            <FilePlus size={13} />
            <span>Intake Incident</span>
          </button>
          <button className="btn btn-sm btn-secondary" onClick={onAnalyzeGaps} disabled={busy}>
            <ShieldAlert size={13} />
            <span>{gaps ? "Re-Analyze Gaps" : "Analyze Gaps"}</span>
          </button>
          <button className="btn btn-sm btn-accent-violet" onClick={onRunAllocation} disabled={busy}>
            <Cpu size={13} />
            <span>{allocation ? "Re-Dispatch" : "Dispatch"}</span>
          </button>
          <button className="btn btn-sm btn-secondary" onClick={() => onNavigate("map")}>
            <Maximize2 size={13} />
            <span>Full Map</span>
          </button>
        </div>
      </div>

      {/* Main 2-Region Grid: Center Map Viewport + Right 3D & Telemetry Stack */}
      <div className="cockpit-main-grid">
        {/* Center Tactical Map Panel */}
        <div className="cmd-card cockpit-map-panel">
          {/* Compact Layer Toolbar over Map */}
          <div className="cockpit-map-toolbar">
            <div className="cockpit-layer-group" role="toolbar" aria-label="Map layers">
              <span className="cockpit-layer-prefix">
                <Layers size={12} className="text-cyan" />
                <span>Layers</span>
              </span>
              {LAYER_ITEMS.map(({ key, label, icon: Icon, activeColor }) => {
                const isActive = layers[key];
                return (
                  <button
                    key={key}
                    type="button"
                    className={`cockpit-layer-chip ${isActive ? "active" : ""}`}
                    style={{ "--layer-color": activeColor } as CSSProperties}
                    onClick={() => onToggleLayer(key)}
                    aria-pressed={isActive}
                  >
                    <Icon size={11} />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {activeRoute &&
              (() => {
                const activeDispatch =
                  assignmentDispatchStates[
                    getAssignmentKey(activeRoute.team_id, activeRoute.incident_id)
                  ];
                const routeBadge = activeDispatch
                  ? activeDispatch.arrived
                    ? "Arrived"
                    : `ETA ${formatEta(activeDispatch.remainingEtaSec)}`
                  : activeRoute.reachable
                  ? formatDuration(activeRoute.current_travel_time_sec ?? 0)
                  : "Blocked";
                return (
                  <div className="cockpit-route-pill">
                    <span>
                      <strong>{activeRoute.team_name.split(" ")[0]}</strong> →{" "}
                      <strong className="mono-tabular">
                        {activeRoute.incident_id.toUpperCase()}
                      </strong>{" "}
                      ({routeBadge})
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

          {/* Floating Road Disruption Card when a road is clicked */}
          {selectedRoad && (
            <div className="cockpit-road-popover">
              <div className="floating-card-header">
                <div>
                  <h4 className="floating-road-name">{selectedRoad.name || "Unnamed Segment"}</h4>
                  <span className="floating-road-type">{selectedRoad.road_type}</span>
                </div>
                <button
                  className="btn btn-xs btn-ghost"
                  onClick={() => onSelectRoad(null)}
                  title="Close"
                >
                  <X size={13} />
                </button>
              </div>
              <div className="floating-road-meta mono-tabular">
                {selectedRoad.length_m}m ·{" "}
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

          {/* Embedded Interactive Leaflet Map */}
          <div className="cockpit-map-canvas">
            <MapView
              bbox={metadata.bbox}
              roads={roads}
              incidents={incidents}
              teams={teams}
              shelters={shelters}
              zones={zones}
              zoneGaps={gaps?.zones ?? []}
              allocationAssignments={allocation?.optimised.assignments ?? []}
              activeRoute={activeRoute}
              selectedRoadId={selectedRoad?.id ?? null}
              onSelectRoad={(edge) => onSelectRoad(edge)}
              pickingLocation={false}
              onPickLocation={() => {}}
              layers={layers}
              animationRoutes={animationRoutes}
              simulationPreviewRoutes={simulationPreviewRoutes}
              assignmentDispatchStates={assignmentDispatchStates}
              onTeamArrived={onTeamArrived}
              onToggleShelterAvailability={onToggleShelterAvailability}
            />
          </div>
        </div>

        {/* Right Telemetry Stack (Interactive 3D Radar + Readiness & Severity + Shelters) */}
        <div className="cockpit-right-stack">
          {/* Card 1: Interactive 3D Spatial Sector Radar */}
          <TiltCard className="cmd-card cockpit-radar-card" intensity={3.5} glowColor="cyan">
            <HolographicRadar3D
              bbox={metadata.bbox}
              incidents={incidents}
              teams={teams}
              shelters={shelters}
              onSelectIncidentFilter={(urgency) => handleFilterAndNavigate(urgency)}
            />
          </TiltCard>

          {/* Card 2: Operational Readiness & Severity Matrix */}
          <TiltCard className="cmd-card cockpit-tele-card" intensity={4.5} glowColor="violet">
            <div className="cmd-card-header">
              <span className="cmd-card-title">Readiness &amp; Severity</span>
              <button
                className="cmd-card-link"
                onClick={() => handleFilterAndNavigate("all")}
                title="Open Operations"
              >
                Queue (<AnimatedNumber value={incidents.length} />) <ArrowUpRight size={13} />
              </button>
            </div>

            <div className="tele-donut-row">
              <TacticalGauge3D
                value={roadOperationalPct}
                label={`${roadOperationalPct}%`}
                sublabel="Roads Open"
                accentFrom={metadata.disrupted_edge_count > 0 ? "#fbbf24" : "#22d3ee"}
                accentTo={metadata.disrupted_edge_count > 0 ? "#f97316" : "#818cf8"}
                size={76}
              />
              <div className="tele-kpis-grid">
                <div className="tele-kpi">
                  <span className="tele-kpi-label">Verified</span>
                  <span className="tele-kpi-val mono-tabular">
                    <AnimatedNumber value={verifiedCount} />
                    <small>/{incidents.length}</small>
                  </span>
                </div>
                <div className="tele-kpi">
                  <span className="tele-kpi-label">Avail. Teams</span>
                  <span className="tele-kpi-val mono-tabular">
                    <AnimatedNumber value={availableTeams.length} />
                    <small>/{teams.length}</small>
                  </span>
                </div>
                <div className="tele-kpi">
                  <span className="tele-kpi-label">Disrupted</span>
                  <span
                    className={`tele-kpi-val mono-tabular ${
                      metadata.disrupted_edge_count > 0 ? "text-amber" : "text-green"
                    }`}
                  >
                    <AnimatedNumber value={metadata.disrupted_edge_count} />
                  </span>
                </div>
                <div className="tele-kpi">
                  <span className="tele-kpi-label">Pending Pin</span>
                  <span
                    className={`tele-kpi-val mono-tabular ${
                      unverifiedCount > 0 ? "text-amber" : "text-green"
                    }`}
                  >
                    <AnimatedNumber value={unverifiedCount} />
                  </span>
                </div>
              </div>
            </div>

            <div className="tactical-bars-row">
              {[
                {
                  key: "critical" as const,
                  label: "CRIT",
                  count: criticalCount,
                  from: "#fb7185",
                  to: "#be123c",
                },
                {
                  key: "high" as const,
                  label: "HIGH",
                  count: highCount,
                  from: "#fb923c",
                  to: "#c2410c",
                },
                {
                  key: "medium" as const,
                  label: "MED",
                  count: mediumCount,
                  from: "#22d3ee",
                  to: "#0284c7",
                },
                {
                  key: "low" as const,
                  label: "LOW",
                  count: lowCount,
                  from: "#34d399",
                  to: "#059669",
                },
              ].map((bar) => {
                const heightPct = Math.max(14, Math.round((bar.count / maxSeverityCount) * 100));
                return (
                  <button
                    key={bar.key}
                    type="button"
                    className="tactical-bar-col"
                    onClick={() => handleFilterAndNavigate(bar.key)}
                    title={`Filter ${bar.key} incidents in Operations`}
                  >
                    <span className="tactical-bar-count mono-tabular">{bar.count}</span>
                    <div className="tactical-bar-track">
                      <div
                        className="tactical-bar-fill"
                        style={{
                          height: `${heightPct}%`,
                          background: `linear-gradient(180deg, ${bar.from}, ${bar.to})`,
                          boxShadow: `0 0 14px ${bar.from}55`,
                        }}
                      />
                    </div>
                    <span className="tactical-bar-label">{bar.label}</span>
                  </button>
                );
              })}
            </div>
          </TiltCard>

          {/* Card 3: Shelter Occupancy Donut & Breakdown */}
          <TiltCard className="cmd-card cockpit-tele-card" intensity={4.5} glowColor="emerald">
            <div className="cmd-card-header">
              <span className="cmd-card-title">Shelter Capacity</span>
              <span className="cmd-card-meta mono-tabular">
                {totalShelterOccupancy}/{totalShelterCapacity}
              </span>
            </div>
            <div className="tele-shelter-layout">
              <TacticalGauge3D
                value={shelterOccupancyPct}
                label={`${shelterOccupancyPct}%`}
                sublabel="Occupied"
                accentFrom="#34d399"
                accentTo="#22d3ee"
                size={72}
              />
              <div className="tele-shelter-bars">
                {shelters.slice(0, 4).map((sh) => {
                  const isUnavailable = sh.availability === "unavailable";
                  const pct =
                    sh.capacity > 0 ? Math.round((sh.simulated_occupancy / sh.capacity) * 100) : 0;
                  return (
                    <div
                      key={sh.id}
                      className="shelter-bar-item"
                      style={{
                        opacity: isUnavailable ? 0.55 : 1,
                        cursor: onToggleShelterAvailability ? "pointer" : "default",
                      }}
                      onClick={() => onToggleShelterAvailability?.(sh.id)}
                      title="Click to toggle shelter availability"
                    >
                      <div className="shelter-bar-top">
                        <span className="shelter-bar-name">
                          {sh.name.replace(" (Simulated)", "")}
                        </span>
                        <span className="shelter-bar-pct mono-tabular">
                          {isUnavailable ? "UNAVAIL" : `${pct}%`}
                        </span>
                      </div>
                      <div className="progress-bar-wrap">
                        <div
                          className="progress-bar-fill fill-cyber-mint"
                          style={{
                            width: `${Math.min(100, pct)}%`,
                            background: isUnavailable ? "#ef4444" : undefined,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </TiltCard>
        </div>
      </div>

      {/* Bottom 4-Card Analytical Deck */}
      <div className="cockpit-bottom-grid">
        {/* Bottom Card 1: Route Simulation Health */}
        <TiltCard className="cmd-card cockpit-bottom-card" intensity={4} glowColor="cyan">
          <div className="cmd-card-header">
            <div className="card-title-with-info">
              <span className="cmd-card-title">Route Simulation</span>
              <InfoButton
                title="Route Simulation (Network Reachability)"
                summary="Evaluates shortest-path travel times across all team-to-incident pairs on the current road graph and compares them against the undisrupted baseline."
                steps={[
                  "Click any road on the map and mark it Degraded (3x) or Blocked.",
                  "Click 'Simulate' to recalculate travel-time delays, detours, and unreachable pairs.",
                  "Note: Simulation tests the road network without dispatching teams.",
                ]}
                note="Travel times are modelled estimates based on OSM road classes, not live traffic."
              />
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {simulation && onClearSimulation && (
                <button
                  className="btn btn-xs btn-secondary"
                  onClick={onClearSimulation}
                  disabled={busy}
                  title="Clear simulated route overlays"
                >
                  Unsimulate
                </button>
              )}
              <button
                className="btn btn-xs btn-primary"
                onClick={onRunSimulation}
                disabled={busy}
              >
                <Play size={11} />
                <span>{busy ? "..." : "Simulate"}</span>
              </button>
            </div>
          </div>
          {simulation ? (
            <div className="bottom-sim-body">
              <TacticalGauge3D
                value={reachabilityPct}
                label={`${reachabilityPct}%`}
                sublabel="Reachable"
                accentFrom={simulation.unreachable_pairs > 0 ? "#fbbf24" : "#22d3ee"}
                accentTo={simulation.unreachable_pairs > 0 ? "#fb7185" : "#a855f7"}
                size={72}
              />
              <div className="bottom-sim-stats">
                <div className="bottom-stat-line">
                  <span>Reachable Pairs</span>
                  <strong className="text-green mono-tabular">
                    <AnimatedNumber value={simulation.reachable_pairs} />
                  </strong>
                </div>
                <div className="bottom-stat-line">
                  <span>Unreachable</span>
                  <strong className="text-red mono-tabular">
                    <AnimatedNumber value={simulation.unreachable_pairs} />
                  </strong>
                </div>
                <div className="bottom-stat-line">
                  <span>Delayed / Detour</span>
                  <strong className="text-amber mono-tabular">
                    <AnimatedNumber value={simulation.delayed_or_detoured_pairs} />
                  </strong>
                </div>
              </div>
            </div>
          ) : (
            <div className="bottom-empty">
              <Radio size={18} className="text-cyan" />
              <span>Ready — click Simulate to test road reachability</span>
            </div>
          )}
        </TiltCard>

        {/* Bottom Card 2: Live 5-Team Rescue Fleet Status */}
        <TiltCard className="cmd-card cockpit-bottom-card" intensity={4} glowColor="violet">
          <div className="cmd-card-header">
            <div className="card-title-with-info">
              <span className="cmd-card-title">Rescue Fleet ({teams.length})</span>
              <InfoButton
                title="Live Rescue Fleet Status"
                summary="Shows real-time availability and dispatch state for all 5 rescue units (Rafts, Ambulance, Rescue Truck, Recon Unit)."
                steps={[
                  "Alpha & Charlie are Rescue Rafts; Bravo is an Ambulance; Delta is a Rescue Truck.",
                  "Echo is currently BUSY (engaged) and is only assigned if its free-in + buffer + travel beats free units by >15 min.",
                  "Assigned units transition from AT BASE → EN ROUTE (min ETA) → ARRIVED. Resolving sends units to the next closer incident or back to base.",
                ]}
              />
            </div>
            <div className="fleet-header-actions">
              {(() => {
                const arrivedIncidentIds = Object.values(assignmentDispatchStates)
                  .filter((s) => s.kind === "incident" && s.arrived)
                  .map((s) => s.incidentId);
                if (arrivedIncidentIds.length > 0) {
                  return (
                    <button
                      className="btn btn-xs btn-ok"
                      disabled={busy}
                      onClick={() => onResolveIncidents(arrivedIncidentIds)}
                      title="Resolve all arrived incidents (dispatches closer freed units to open incidents or returns to base)"
                    >
                      Resolve Arrived ({arrivedIncidentIds.length})
                    </button>
                  );
                }
                return null;
              })()}
              <button className="cmd-card-link" onClick={() => onNavigate("operations")}>
                Fleet <ArrowUpRight size={13} />
              </button>
            </div>
          </div>

          <div className="fleet-compact-list">
            {teams.map((t) => {
              const teamLegs = dispatchLegs.filter((l) => l.teamId === t.id);
              const incidentLegs = teamLegs.filter((l) => l.kind === "incident");
              const shelterLeg = teamLegs.find((l) => l.kind === "shelter_run");
              const returnLeg = teamLegs.find((l) => l.kind === "return_to_base");
              const states = incidentLegs
                .map((l) => assignmentDispatchStates[getAssignmentKey(l.teamId, l.incidentId)])
                .filter((s): s is AssignmentDispatchState => Boolean(s));
              const shelterState = shelterLeg
                ? assignmentDispatchStates[getAssignmentKey(shelterLeg.teamId, shelterLeg.incidentId)]
                : undefined;
              const returnState = returnLeg
                ? assignmentDispatchStates[getAssignmentKey(returnLeg.teamId, returnLeg.incidentId)]
                : undefined;
              const motion = teamMotionStates[t.id];

              let statusLabel = "AT BASE";
              let badgeCls = "badge-ok";
              let arrivedIncIdsForTeam: string[] = [];

              if (shelterLeg && shelterState) {
                if (shelterState.arrived) {
                  statusLabel = "AT SHELTER";
                  badgeCls = "badge-ok";
                } else {
                  statusLabel = `TO SHELTER · ${formatEta(shelterState.remainingEtaSec)}`;
                  badgeCls = "badge-warn";
                }
              } else if (returnState) {
                if (returnState.arrived || motion === "at_base") {
                  statusLabel = "AT BASE";
                  badgeCls = "badge-ok";
                } else {
                  statusLabel = `TO BASE · ${formatEta(returnState.remainingEtaSec)}`;
                  badgeCls = "badge-warn";
                }
              } else if (incidentLegs.length > 0) {
                const enRouteStates = states.filter((s) => !s.arrived);
                const allArrived =
                  (states.length > 0 && enRouteStates.length === 0) || motion === "arrived";
                if (allArrived) {
                  arrivedIncIdsForTeam = incidentLegs.map((l) => l.incidentId);
                  const incList = arrivedIncIdsForTeam.map((id) => id.toUpperCase()).join(", ");
                  statusLabel = `ARRIVED (${incList})`;
                  badgeCls = "badge-ok";
                } else if (enRouteStates.length > 0) {
                  const nextState = enRouteStates.reduce((best, s) =>
                    s.remainingEtaSec < best.remainingEtaSec ? s : best
                  );
                  statusLabel = `EN ROUTE → ${nextState.incidentId.toUpperCase()} · ${formatEta(
                    nextState.remainingEtaSec
                  )}`;
                  badgeCls = "badge-critical";
                }
              } else if (t.availability !== "available") {
                statusLabel =
                  t.busy_remaining_sec && t.busy_remaining_sec > 0
                    ? `BUSY · ${formatEta(t.busy_remaining_sec)} free`
                    : t.availability.toUpperCase();
                badgeCls = "badge-warn";
              }

              return (
                <div key={t.id} className="fleet-compact-row">
                  <span className="fleet-compact-name">
                    {t.name.split(" ")[0]} <small className="mono-tabular">({t.capacity})</small>
                  </span>
                  <div className="fleet-compact-badges">
                    <span className={`badge badge-mini mono-tabular ${badgeCls}`}>
                      {statusLabel}
                    </span>
                    {arrivedIncIdsForTeam.length > 0 && (
                      <button
                        className="btn btn-xs btn-secondary btn-mini-resolve"
                        disabled={busy}
                        onClick={() => onResolveIncidents(arrivedIncIdsForTeam)}
                        title={`Resolve ${arrivedIncIdsForTeam.map((i) => i.toUpperCase()).join(", ")}`}
                      >
                        Resolve
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </TiltCard>

        {/* Bottom Card 3: OR-Tools Allocation & Team Resources */}
        <TiltCard className="cmd-card cockpit-bottom-card" intensity={4} glowColor="violet">
          <div className="cmd-card-header">
            <div className="card-title-with-info">
              <span className="cmd-card-title">OR-Tools Dispatch</span>
              <InfoButton
                title="OR-Tools Resource Allocation & Dispatch"
                summary="Uses Google OR-Tools (MILP) to compute the globally optimal assignment of available rescue vehicles (Rafts, Ambulances, Rescue Trucks) to verified incidents."
                steps={[
                  "Enforces team availability (Echo is BUSY and stays at base), required capabilities, and capacity limits.",
                  "Excludes unverified incidents (like INC-106) until an operator pins their location.",
                  "Click 'Dispatch (OR-Tools)' to run the solver and watch assigned vehicles travel along real roads to their incidents.",
                ]}
                note="Recommendations require human coordinator approval; no autonomous dispatch is performed."
              />
            </div>
            <button
              className="cmd-card-link"
              onClick={() => onNavigate("coverage-allocation")}
            >
              Solver <ArrowUpRight size={13} />
            </button>
          </div>

          <div className="bottom-alloc-body">
            <div className="alloc-bar-group">
              <div className="alloc-bar-row">
                <span>Available Fleet</span>
                <strong className="mono-tabular">
                  {availableTeams.length}/{teams.length} ({totalTeamCapacity} cap)
                </strong>
              </div>
              <div className="progress-bar-wrap">
                <div
                  className="progress-bar-fill fill-cyber-cyan"
                  style={{
                    width: `${teams.length > 0 ? (availableTeams.length / teams.length) * 100 : 0}%`,
                  }}
                />
              </div>
            </div>

            {allocation ? (
              <div className="bottom-sim-stats">
                <div className="bottom-stat-line">
                  <span>Assigned Incidents</span>
                  <strong className="text-cyan mono-tabular">
                    <AnimatedNumber value={allocation.optimised.total_assigned} />
                  </strong>
                </div>
                <div className="bottom-stat-line">
                  <span>Travel Time Saved</span>
                  <strong className="text-green mono-tabular">
                    {formatDuration(allocation.comparison.travel_time_saved_sec)}
                  </strong>
                </div>
                <div className="bottom-stat-line">
                  <span>Priority Covered</span>
                  <strong className="mono-tabular">
                    <AnimatedNumber value={allocation.optimised.total_priority_covered} />
                  </strong>
                </div>
              </div>
            ) : (
              <div className="bottom-cta-row">
                <span className="text-muted text-xs">
                  Assigns rafts, ambulances &amp; trucks to verified incidents.
                </span>
                <button
                  className="btn btn-xs btn-accent-violet"
                  onClick={onRunAllocation}
                  disabled={busy}
                >
                  <Cpu size={11} />
                  <span>Dispatch</span>
                </button>
              </div>
            )}
          </div>
        </TiltCard>

        {/* Bottom Card 4: Coverage Gaps (FR-04) */}
        <TiltCard className="cmd-card cockpit-bottom-card" intensity={4} glowColor="amber">
          <div className="cmd-card-header">
            <div className="card-title-with-info">
              <span className="cmd-card-title">Coverage Gaps</span>
              <InfoButton
                title="Potential Underserved-Area Detection"
                summary="Scores each geographic zone using response coverage deficit (35%), road accessibility deficit (30%), reporting uncertainty (20%), and nearby team capacity (15%)."
                steps={[
                  "Click 'Analyze' to evaluate all 6 Koramangala & Ejipura zones.",
                  "Zones with high gap scores are shaded on the map with contributing factors.",
                ]}
                note="Sparse reporting increases information uncertainty—it never claims a known number of trapped or unreported people."
              />
            </div>
            <button
              className="cmd-card-link"
              onClick={() => onNavigate("coverage-allocation")}
            >
              Zones <ArrowUpRight size={13} />
            </button>
          </div>

          {gaps ? (
            <div className="gaps-compact-body">
              <div className="gap-chips-compact">
                {gaps.zones.slice(0, 4).map((z) => (
                  <span
                    key={z.id}
                    className={`badge mono-tabular ${
                      z.gap_level === "high"
                        ? "badge-critical"
                        : z.gap_level === "moderate"
                        ? "badge-warn"
                        : "badge-ok"
                    }`}
                  >
                    {z.name.split(":")[0]}: {z.gap_score}
                  </span>
                ))}
              </div>
              <span className="text-muted text-xs">
                Sparse reporting = uncertainty, not victim count.
              </span>
            </div>
          ) : (
            <div className="bottom-cta-row bottom-cta-push">
              <span className="text-muted text-xs">
                {zones.length} zones ready for deficit &amp; uncertainty scoring.
              </span>
              <button
                className="btn btn-xs btn-secondary"
                onClick={onAnalyzeGaps}
                disabled={busy}
              >
                <ShieldAlert size={11} />
                <span>Analyze Gaps</span>
              </button>
            </div>
          )}
        </TiltCard>
      </div>
    </div>
  );
}

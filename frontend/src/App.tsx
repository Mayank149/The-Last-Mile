import { useEffect, useMemo, useState } from "react";
import {
  activateDispatch,
  applyRoadDisruption,
  fetchCoverageGaps,
  fetchMapRoads,
  fetchScenario,
  resetScenario,
  resolveIncidents,
  runAllocation,
  runSimulation,
  verifyIncidentLocation,
} from "./api/client";
import Header from "./components/Header";
import Navigation from "./components/Navigation";
import type { AnimationRoute } from "./components/MapView";
import CyberBackdrop from "./components/ui/CyberBackdrop";
import CoverageAllocationWorkspace from "./components/workspaces/CoverageAllocationWorkspace";
import IntakeWorkspace from "./components/workspaces/IntakeWorkspace";
import MapWorkspace from "./components/workspaces/MapWorkspace";
import OperationsWorkspace from "./components/workspaces/OperationsWorkspace";
import OverviewWorkspace from "./components/workspaces/OverviewWorkspace";
import {
  assignmentToDispatchLeg,
  computeLegDispatchStates,
  type ActiveDispatchLeg,
  type AssignmentDispatchState,
} from "./utils/eta";
import type {
  AllocationResponse,
  Coordinates,
  CoverageGapsResponse,
  Incident,
  RoadEdge,
  RoadStatus,
  RouteComparison,
  ScenarioResponse,
  SimulationResult,
  UrgencyLevel,
  WorkspaceId,
} from "./types/domain";

function getInitialWorkspace(): WorkspaceId {
  const hash = window.location.hash.replace("#", "") as WorkspaceId;
  const validWorkspaces: WorkspaceId[] = [
    "overview",
    "operations",
    "intake",
    "coverage-allocation",
    "map",
  ];
  return validWorkspaces.includes(hash) ? hash : "overview";
}

export default function App() {
  const [scenario, setScenario] = useState<ScenarioResponse | null>(null);
  const [roads, setRoads] = useState<RoadEdge[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Active Workspace Navigation (Hash synced)
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceId>(getInitialWorkspace);
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Operational State
  const [urgencyFilter, setUrgencyFilter] = useState<UrgencyLevel | "all">("all");
  const [selectedRoad, setSelectedRoad] = useState<RoadEdge | null>(null);
  const [simulation, setSimulation] = useState<SimulationResult | null>(null);
  const [activeRoute, setActiveRoute] = useState<RouteComparison | null>(null);
  const [gaps, setGaps] = useState<CoverageGapsResponse | null>(null);
  const [allocation, setAllocation] = useState<AllocationResponse | null>(null);
  const [busy, setBusy] = useState(false);

  // Location Pinning State
  const [pickingLocationFor, setPickingLocationFor] = useState<"draft" | string | null>(null);
  const [pickedDraftCoords, setPickedDraftCoords] = useState<Coordinates | null>(null);

  // Real-time Team Dispatch Motion & ETA Clock State
  const [dispatchLegs, setDispatchLegs] = useState<ActiveDispatchLeg[]>([]);
  const [dispatchNowMs, setDispatchNowMs] = useState<number>(() => Date.now());

  // Map Layer Visibility
  const [layers, setLayers] = useState({
    roads: true,
    routes: true,
    incidents: true,
    teams: true,
    shelters: true,
    zones: true,
  });

  // Sync workspace with URL hash
  function handleSelectWorkspace(id: WorkspaceId) {
    setActiveWorkspace(id);
    window.location.hash = id;
  }

  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash.replace("#", "") as WorkspaceId;
      const validWorkspaces: WorkspaceId[] = [
        "overview",
        "operations",
        "intake",
        "coverage-allocation",
        "map",
      ];
      if (validWorkspaces.includes(hash)) {
        setActiveWorkspace(hash);
      }
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  async function loadAll() {
    try {
      setLoading(true);
      setError(null);
      const [scen, roadRes] = await Promise.all([fetchScenario(), fetchMapRoads()]);
      setScenario(scen);
      setRoads(roadRes.edges);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load scenario from backend");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  const assignmentDispatchStates: Record<string, AssignmentDispatchState> = useMemo(() => {
    if (dispatchLegs.length === 0) return {};
    return computeLegDispatchStates(dispatchLegs, dispatchNowMs);
  }, [dispatchLegs, dispatchNowMs]);

  const teamMotionStates: Record<string, "en_route" | "arrived" | "returning" | "at_base"> = useMemo(() => {
    if (dispatchLegs.length === 0) return {};
    const byTeam = new Map<string, AssignmentDispatchState[]>();
    for (const state of Object.values(assignmentDispatchStates)) {
      const list = byTeam.get(state.teamId) ?? [];
      list.push(state);
      byTeam.set(state.teamId, list);
    }
    const result: Record<string, "en_route" | "arrived" | "returning" | "at_base"> = {};
    for (const [teamId, states] of byTeam.entries()) {
      const hasReturn = states.some((s) => s.kind === "return_to_base");
      if (hasReturn) {
        result[teamId] = states.every((s) => s.arrived) ? "at_base" : "returning";
      } else {
        result[teamId] = states.every((s) => s.arrived) ? "arrived" : "en_route";
      }
    }
    return result;
  }, [dispatchLegs, assignmentDispatchStates]);

  const allDispatchedArrived = useMemo(() => {
    const states = Object.values(assignmentDispatchStates);
    return states.length > 0 && states.every((s) => s.arrived);
  }, [assignmentDispatchStates]);

  useEffect(() => {
    if (dispatchLegs.length === 0 || allDispatchedArrived) return;
    const timer = window.setInterval(() => {
      setDispatchNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [dispatchLegs.length, allDispatchedArrived]);

  // ONLY OR-Tools Allocation / Reassignment / Return-to-Base dispatches animate teams along roads.
  const animationRoutes: AnimationRoute[] = useMemo(() => {
    if (!scenario || dispatchLegs.length === 0) return [];
    const routes: AnimationRoute[] = [];

    for (const leg of dispatchLegs) {
      if (leg.pathCoords.length < 2) continue;
      routes.push({
        teamId: leg.teamId,
        teamName: leg.teamName,
        incidentId: leg.incidentId,
        incidentLabel: leg.incidentLabel,
        pathCoords: leg.pathCoords,
        color: leg.kind === "return_to_base" ? "#22d3ee" : "#a855f7",
        type: leg.kind === "return_to_base" ? "return_to_base" : "allocation",
        travelTimeSec: leg.travelTimeSec,
        startedAtMs: leg.startedAtMs,
        preTravelDelaySec: (leg.busyWaitSec ?? 0) + (leg.bufferSec ?? 0),
      });
    }
    return routes;
  }, [scenario, dispatchLegs]);

  // Representative simulated routes per incident when Simulation is run (for reachability/detour visualization)
  const simulationPreviewRoutes: RouteComparison[] = useMemo(() => {
    if (!simulation || allocation) return [];
    const bestByIncident = new Map<string, RouteComparison>();
    for (const r of simulation.routes) {
      if (!r.reachable || r.path_coords.length < 2) continue;
      const existing = bestByIncident.get(r.incident_id);
      if (
        !existing ||
        (r.current_travel_time_sec ?? Infinity) < (existing.current_travel_time_sec ?? Infinity)
      ) {
        bestByIncident.set(r.incident_id, r);
      }
    }
    return Array.from(bestByIncident.values());
  }, [simulation, allocation]);

  async function handleReset() {
    setBusy(true);
    try {
      const scen = await resetScenario();
      const roadRes = await fetchMapRoads();
      setScenario(scen);
      setRoads(roadRes.edges);
      setSelectedRoad(null);
      setSimulation(null);
      setActiveRoute(null);
      setGaps(null);
      setAllocation(null);
      setDispatchLegs([]);
      setPickingLocationFor(null);
      setPickedDraftCoords(null);
    } finally {
      setBusy(false);
    }
  }

  async function handleMapPickLocation(coords: Coordinates) {
    if (pickingLocationFor === "draft") {
      setPickedDraftCoords(coords);
      setPickingLocationFor(null);
      handleSelectWorkspace("intake");
      return;
    }

    if (pickingLocationFor) {
      setBusy(true);
      try {
        await verifyIncidentLocation(pickingLocationFor, coords);
        const scen = await fetchScenario();
        setScenario(scen);
        setPickingLocationFor(null);
      } finally {
        setBusy(false);
      }
    }
  }

  async function handleDisruptRoad(status: RoadStatus) {
    if (!selectedRoad) return;
    setBusy(true);
    try {
      await applyRoadDisruption([selectedRoad.id], status);
      const [scen, roadRes, sim] = await Promise.all([
        fetchScenario(),
        fetchMapRoads(),
        runSimulation(),
      ]);
      setScenario(scen);
      setRoads(roadRes.edges);
      setSelectedRoad(roadRes.edges.find((e) => e.id === selectedRoad.id) ?? null);
      setSimulation(sim);
      if (sim.routes.length > 0) {
        const delayed = sim.routes.find((r) => r.route_status === "detoured_or_delayed");
        setActiveRoute(delayed ?? sim.routes[0]);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRunSimulation() {
    setBusy(true);
    try {
      const sim = await runSimulation();
      setSimulation(sim);
      setAllocation(null);
      setDispatchLegs([]);
      if (sim.routes.length > 0) {
        const delayed = sim.routes.find((r) => r.route_status === "detoured_or_delayed");
        setActiveRoute(delayed ?? null);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRefreshGaps() {
    setBusy(true);
    try {
      const res = await fetchCoverageGaps();
      setGaps(res);
    } finally {
      setBusy(false);
    }
  }

  async function handleRunAllocation() {
    setBusy(true);
    try {
      const res = await runAllocation();
      await activateDispatch(
        res.optimised.assignments.map((a) => ({
          team_id: a.team_id,
          incident_id: a.incident_id,
        }))
      );
      const scen = await fetchScenario();
      const now = Date.now();
      setScenario(scen);
      setAllocation(res);
      setActiveRoute(null);
      setDispatchLegs(res.optimised.assignments.map((a) => assignmentToDispatchLeg(a, now)));
      setDispatchNowMs(now);
    } finally {
      setBusy(false);
    }
  }

  async function handleResolveIncidents(incidentIds: string[]) {
    if (incidentIds.length === 0) return;
    setBusy(true);
    try {
      const res = await resolveIncidents(incidentIds);
      const now = Date.now();
      const resolvedSet = new Set(res.resolved_incident_ids);

      setScenario((prev) =>
        prev
          ? {
              ...prev,
              incidents: res.incidents,
              teams: res.teams,
            }
          : prev
      );

      const newReassignedLegs: ActiveDispatchLeg[] = res.reassigned.map((r) => ({
        teamId: r.team_id,
        teamName: r.team_name,
        incidentId: r.incident_id,
        incidentLabel: r.incident_label,
        kind: "incident",
        pathCoords: r.path_coords,
        travelTimeSec: r.travel_time_sec,
        startedAtMs: now,
      }));

      const newReturnLegs: ActiveDispatchLeg[] = res.returning_to_base.map((r) => ({
        teamId: r.team_id,
        teamName: r.team_name,
        incidentId: "base",
        incidentLabel: "Base",
        kind: "return_to_base",
        pathCoords: r.path_coords,
        travelTimeSec: r.travel_time_sec,
        startedAtMs: now,
      }));

      const movingTeamIds = new Set([
        ...newReassignedLegs.map((l) => l.teamId),
        ...newReturnLegs.map((l) => l.teamId),
      ]);

      setDispatchLegs((prev) => {
        const kept = prev.filter(
          (l) => !resolvedSet.has(l.incidentId) && !movingTeamIds.has(l.teamId)
        );
        return [...kept, ...newReassignedLegs, ...newReturnLegs];
      });

      setAllocation((prev) => {
        if (!prev) return prev;
        const remainingAssignments = prev.optimised.assignments.filter(
          (a) => !resolvedSet.has(a.incident_id)
        );
        const addedAssignments = res.reassigned.map((r) => ({
          incident_id: r.incident_id,
          incident_label: r.incident_label,
          priority_score: r.priority_score,
          urgency: r.urgency,
          team_id: r.team_id,
          team_name: r.team_name,
          travel_time_sec: r.travel_time_sec,
          distance_m: r.distance_m,
          path_coords: r.path_coords,
          rationale: r.rationale,
        }));
        const nextAssignments = [...remainingAssignments, ...addedAssignments];
        const nextUnassigned = prev.optimised.unassigned.filter(
          (u) =>
            !resolvedSet.has(u.incident_id) &&
            !res.reassigned.some((r) => r.incident_id === u.incident_id)
        );
        return {
          ...prev,
          optimised: {
            ...prev.optimised,
            assignments: nextAssignments,
            unassigned: nextUnassigned,
            total_assigned: nextAssignments.length,
            total_unassigned: nextUnassigned.length,
          },
        };
      });

      setDispatchNowMs(now);
    } finally {
      setBusy(false);
    }
  }

  function handleIncidentCreated(newIncident: Incident) {
    setScenario((prev) => {
      if (!prev) return null;
      return {
        ...prev,
        incidents: [newIncident, ...prev.incidents.filter((i) => i.id !== newIncident.id)],
      };
    });
  }

  const unverifiedIncidentCount = useMemo(() => {
    if (!scenario) return 0;
    return scenario.incidents.filter((i) => i.verification !== "verified").length;
  }, [scenario]);

  if (loading) {
    return (
      <div className="app-loading-screen">
        <CyberBackdrop />
        <div className="orbital-loader" aria-hidden="true">
          <div className="orbital-ring orbital-ring-1" />
          <div className="orbital-ring orbital-ring-2" />
          <div className="orbital-ring orbital-ring-3" />
          <div className="orbital-core" />
        </div>
        <div className="loading-text-block">
          <span className="loading-kicker">INITIALIZING CYBER-TACTICAL KERNEL</span>
          <h2 className="loading-title">THE LAST MILE</h2>
          <p className="loading-desc">
            Mounting OpenStreetMap road graph &amp; telemetry state for Koramangala &amp; Ejipura...
          </p>
        </div>
      </div>
    );
  }

  if (error || !scenario) {
    return (
      <div className="app-error-screen">
        <CyberBackdrop />
        <div className="error-card">
          <span className="error-kicker">API LINK INTERRUPTED</span>
          <h2>Failed to Connect to Emergency Monolith API</h2>
          <p>{error ?? "Backend scenario state is unavailable."}</p>
          <button className="btn btn-primary" onClick={() => void loadAll()}>
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  const { metadata, teams, shelters, incidents, zones } = scenario;

  return (
    <div className="app-shell">
      <CyberBackdrop />

      {/* Top Header */}
      <Header
        metadata={metadata}
        busy={busy}
        onRunSimulation={handleRunSimulation}
        onResetScenario={handleReset}
        mobileNavOpen={mobileNavOpen}
        onToggleMobileNav={() => setMobileNavOpen((prev) => !prev)}
      />

      {/* Main Body Shell: Left Navigation + Main Content Area */}
      <div className="app-body">
        <Navigation
          activeWorkspace={activeWorkspace}
          onSelectWorkspace={handleSelectWorkspace}
          collapsed={navCollapsed}
          onToggleCollapse={() => setNavCollapsed((prev) => !prev)}
          mobileOpen={mobileNavOpen}
          onCloseMobile={() => setMobileNavOpen(false)}
          disruptedRoadCount={metadata.disrupted_edge_count}
          unverifiedIncidentCount={unverifiedIncidentCount}
          totalIncidentCount={incidents.length}
        />

        {/* Main Content Area */}
        <main
          className={`app-main-content ${
            activeWorkspace === "map" ? "main-content-map-mode" : ""
          }`}
        >
          <div key={activeWorkspace} className="workspace-transition-stage">
            {activeWorkspace === "overview" && (
              <OverviewWorkspace
                scenario={scenario}
                roads={roads}
                simulation={simulation}
                gaps={gaps}
                allocation={allocation}
                selectedRoad={selectedRoad}
                onSelectRoad={setSelectedRoad}
                onDisruptRoad={handleDisruptRoad}
                activeRoute={activeRoute}
                onClearActiveRoute={() => setActiveRoute(null)}
                layers={layers}
                onToggleLayer={(key) => setLayers((prev) => ({ ...prev, [key]: !prev[key] }))}
                animationRoutes={animationRoutes}
                simulationPreviewRoutes={simulationPreviewRoutes}
                dispatchLegs={dispatchLegs}
                assignmentDispatchStates={assignmentDispatchStates}
                teamMotionStates={teamMotionStates}
                onTeamArrived={() => setDispatchNowMs(Date.now())}
                onResolveIncidents={handleResolveIncidents}
                onNavigate={handleSelectWorkspace}
                onSelectUrgencyFilter={(u) => setUrgencyFilter(u)}
                onRunSimulation={handleRunSimulation}
                onAnalyzeGaps={handleRefreshGaps}
                onRunAllocation={handleRunAllocation}
                busy={busy}
              />
            )}

            {activeWorkspace === "operations" && (
              <OperationsWorkspace
                roads={roads}
                incidents={incidents}
                teams={teams}
                allocation={allocation}
                assignmentDispatchStates={assignmentDispatchStates}
                teamMotionStates={teamMotionStates}
                onResolveIncidents={handleResolveIncidents}
                selectedRoad={selectedRoad}
                onSelectRoad={setSelectedRoad}
                onDisruptRoad={handleDisruptRoad}
                simulation={simulation}
                activeRoute={activeRoute}
                onSelectActiveRoute={setActiveRoute}
                onRunSimulation={handleRunSimulation}
                urgencyFilter={urgencyFilter}
                onSetUrgencyFilter={setUrgencyFilter}
                onStartPinLocation={(incidentId) => {
                  setPickingLocationFor(incidentId);
                  handleSelectWorkspace("map");
                }}
                onNavigate={handleSelectWorkspace}
                busy={busy}
              />
            )}

            {activeWorkspace === "intake" && (
              <IntakeWorkspace
                incidents={incidents}
                onIncidentCreated={handleIncidentCreated}
                pickedDraftCoords={pickedDraftCoords}
                onClearPickedDraftCoords={() => setPickedDraftCoords(null)}
                onStartPinLocationForDraft={() => {
                  setPickingLocationFor("draft");
                  handleSelectWorkspace("map");
                }}
                onNavigate={handleSelectWorkspace}
                onStartPinLocationForIncident={(incidentId) => {
                  setPickingLocationFor(incidentId);
                  handleSelectWorkspace("map");
                }}
              />
            )}

            {activeWorkspace === "coverage-allocation" && (
              <CoverageAllocationWorkspace
                gaps={gaps}
                allocation={allocation}
                assignmentDispatchStates={assignmentDispatchStates}
                busy={busy}
                onRefreshGaps={handleRefreshGaps}
                onRunAllocation={handleRunAllocation}
                onResolveIncidents={handleResolveIncidents}
                onNavigate={handleSelectWorkspace}
                onSelectActiveRoute={setActiveRoute}
              />
            )}

            {activeWorkspace === "map" && (
              <MapWorkspace
                bbox={metadata.bbox}
                roads={roads}
                incidents={incidents}
                teams={teams}
                shelters={shelters}
                zones={zones}
                zoneGaps={gaps?.zones ?? []}
                allocationAssignments={allocation?.optimised.assignments ?? []}
                assignmentDispatchStates={assignmentDispatchStates}
                activeRoute={activeRoute}
                onClearActiveRoute={() => setActiveRoute(null)}
                selectedRoad={selectedRoad}
                onSelectRoad={setSelectedRoad}
                onDisruptRoad={handleDisruptRoad}
                pickingLocationFor={pickingLocationFor}
                onCancelPickLocation={() => setPickingLocationFor(null)}
                onMapPickLocation={handleMapPickLocation}
                layers={layers}
                onToggleLayer={(key) => setLayers((prev) => ({ ...prev, [key]: !prev[key] }))}
                busy={busy}
                animationRoutes={animationRoutes}
                simulationPreviewRoutes={simulationPreviewRoutes}
                onTeamArrived={() => setDispatchNowMs(Date.now())}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import {
  activateDispatch,
  applyRoadDisruption,
  fetchCoverageGaps,
  fetchMapRoads,
  fetchScenario,
  rerouteActiveLeg,
  resetScenario,
  resolveIncidents,
  runAllocation,
  runSimulation,
  setShelterAvailability,
  setTeamAvailability,
  verifyIncidentLocation,
} from "./api/client";
import Header from "./components/Header";
import Navigation from "./components/Navigation";
import type { AnimationRoute } from "./components/MapView";
import CyberBackdrop from "./components/ui/CyberBackdrop";
import AomiWorkspace from "./components/workspaces/AomiWorkspace";
import CoverageAllocationWorkspace from "./components/workspaces/CoverageAllocationWorkspace";
import IntakeWorkspace from "./components/workspaces/IntakeWorkspace";
import MapWorkspace from "./components/workspaces/MapWorkspace";
import OperationsWorkspace from "./components/workspaces/OperationsWorkspace";
import OverviewWorkspace from "./components/workspaces/OverviewWorkspace";
import {
  SIM_TIME_SCALE,
  assignmentToDispatchLeg,
  computeLegDispatchStates,
  evaluateLegPosition,
  type ActiveDispatchLeg,
  type AssignmentDispatchState,
} from "./utils/eta";
import type {
  AllocationResponse,
  Coordinates,
  CoverageGapsResponse,
  Incident,
  IncidentExtractionResult,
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
    "aomi",
  ];
  return validWorkspaces.includes(hash) ? hash : "overview";
}

function buildStraightLineFlight(
  origin: Coordinates,
  dest: Coordinates,
  speedKmh = 40
): { path_coords: [number, number][]; travel_time_sec: number } {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(dest.lat - origin.lat);
  const dLon = toRad(dest.lon - origin.lon);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(origin.lat)) * Math.cos(toRad(dest.lat)) * Math.sin(dLon / 2) ** 2;
  const distM = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const speedMps = Math.max(speedKmh, 25) / 3.6;
  const travelSec = distM > 5 ? Math.round(distM / speedMps + 150) : 0;
  const steps = 12;
  const path_coords: [number, number][] = Array.from({ length: steps + 1 }, (_, i) => [
    Number((origin.lat + (dest.lat - origin.lat) * (i / steps)).toFixed(6)),
    Number((origin.lon + (dest.lon - origin.lon) * (i / steps)).toFixed(6)),
  ]);
  return { path_coords, travel_time_sec: Math.max(travelSec, 60) };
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

  // Location Pinning & Lifted Intake Draft State (persists across workspace switches)
  const [pickingLocationFor, setPickingLocationFor] = useState<"draft" | string | null>(null);
  const [pickedDraftCoords, setPickedDraftCoords] = useState<Coordinates | null>(null);
  const [intakeMessage, setIntakeMessage] = useState("");
  const [intakeDraft, setIntakeDraft] = useState<IncidentExtractionResult | null>(null);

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
        "aomi",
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

  const teamMotionStates: Record<string, "en_route" | "arrived" | "returning" | "at_base" | "shelter_run"> = useMemo(() => {
    if (dispatchLegs.length === 0) return {};
    const byTeam = new Map<string, AssignmentDispatchState[]>();
    for (const state of Object.values(assignmentDispatchStates)) {
      const list = byTeam.get(state.teamId) ?? [];
      list.push(state);
      byTeam.set(state.teamId, list);
    }
    const result: Record<string, "en_route" | "arrived" | "returning" | "at_base" | "shelter_run"> = {};
    for (const [teamId, states] of byTeam.entries()) {
      const hasReturn = states.some((s) => s.kind === "return_to_base");
      const hasShelter = states.some((s) => s.kind === "shelter_run");
      if (hasReturn) {
        result[teamId] = states.every((s) => s.arrived) ? "at_base" : "returning";
      } else if (hasShelter) {
        result[teamId] = states.every((s) => s.arrived) ? "arrived" : "shelter_run";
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

  // Real-time countdown for engaged/busy teams (e.g. Echo) so they automatically become available
  const hasBusyCountdown = useMemo(
    () =>
      Boolean(
        scenario?.teams.some(
          (t) => t.availability === "busy" && (t.busy_remaining_sec ?? 0) > 0
        )
      ),
    [scenario?.teams]
  );

  useEffect(() => {
    if (!hasBusyCountdown) return;
    const timer = window.setInterval(() => {
      setScenario((prev) => {
        if (!prev) return prev;
        let changed = false;
        const nextTeams = prev.teams.map((t) => {
          if (t.availability === "busy" && (t.busy_remaining_sec ?? 0) > 0) {
            changed = true;
            const nextRem = Math.max(0, (t.busy_remaining_sec ?? 0) - SIM_TIME_SCALE);
            if (nextRem <= 0) {
              void setTeamAvailability(t.id, "available").catch(() => {});
              return { ...t, availability: "available" as const, busy_remaining_sec: 0, buffer_sec: 0 };
            }
            return { ...t, busy_remaining_sec: nextRem };
          }
          return t;
        });
        return changed ? { ...prev, teams: nextTeams } : prev;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasBusyCountdown]);

  // ONLY OR-Tools Allocation / Reassignment / Return-to-Base / Shelter-Run dispatches animate teams along roads.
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
        color:
          leg.kind === "return_to_base"
            ? "#22d3ee"
            : leg.kind === "shelter_run"
            ? "#10b981"
            : "#a855f7",
        type:
          leg.kind === "return_to_base"
            ? "return_to_base"
            : leg.kind === "shelter_run"
            ? "shelter_run"
            : "allocation",
        travelTimeSec: leg.travelTimeSec,
        startedAtMs: leg.startedAtMs,
        preTravelDelaySec: (leg.busyWaitSec ?? 0) + (leg.bufferSec ?? 0),
        shelterAction: leg.shelterAction,
      });
    }
    return routes;
  }, [scenario, dispatchLegs]);

  // Auto-free Team Echo after 18s so it doesn't stay permanently busy
  const echoAvailability = scenario?.teams.find((t) => t.id === "team-5")?.availability;
  useEffect(() => {
    if (echoAvailability !== "busy") return;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const updated = await setTeamAvailability("team-5", "available");
          setScenario((prev) =>
            prev
              ? {
                  ...prev,
                  teams: prev.teams.map((t) => (t.id === "team-5" ? updated : t)),
                }
              : prev
          );
        } catch {
          // Ignore if backend unavailable
        }
      })();
    }, 18000);
    return () => window.clearTimeout(timer);
  }, [echoAvailability]);

  // Periodic Shelter Run: every 25s, a random idle or on-scene team shuttles to an available shelter
  useEffect(() => {
    if (!scenario) return;
    const availableShelters = scenario.shelters.filter((s) => s.availability !== "unavailable");
    if (availableShelters.length === 0) return;

    const timer = window.setInterval(() => {
      void (async () => {
        const now = Date.now();
        const states = computeLegDispatchStates(dispatchLegs, now);
        const movingTeams = new Set(
          Object.values(states)
            .filter((s) => !s.arrived)
            .map((s) => s.teamId)
        );
        const candidates = scenario.teams.filter(
          (t) => t.availability === "available" && !movingTeams.has(t.id)
        );
        if (candidates.length === 0) return;

        const chosenTeam = candidates[Math.floor(Math.random() * candidates.length)];

        const existingLeg = dispatchLegs.find((l) => l.teamId === chosenTeam.id);
        const atIncident = existingLeg && existingLeg.kind === "incident";
        const incObj = atIncident
          ? scenario.incidents.find((i) => i.id === existingLeg.incidentId)
          : undefined;

        const isEvacIncident =
          incObj &&
          (incObj.need_type === "evacuation" ||
            incObj.need_type === "boat_rescue" ||
            incObj.incident_type === "stranded_persons");
        const action: "drop_off" | "pickup_supplies" =
          isEvacIncident || Math.random() < 0.55 ? "drop_off" : "pickup_supplies";

        const originCoords = existingLeg
          ? (() => {
              const p = evaluateLegPosition(existingLeg, now);
              return { lat: p[0], lon: p[1] };
            })()
          : chosenTeam.coordinates;

        // Sort available shelters by proximity to the team's current location, then pick the fastest reachable one
        const sheltersByProximity = [...availableShelters].sort((a, b) => {
          const da = Math.hypot(
            a.coordinates.lat - originCoords.lat,
            a.coordinates.lon - originCoords.lon
          );
          const db = Math.hypot(
            b.coordinates.lat - originCoords.lat,
            b.coordinates.lon - originCoords.lon
          );
          return da - db;
        });

        const returnTarget = atIncident
          ? {
              kind: "incident" as const,
              incidentId: existingLeg.incidentId,
              incidentLabel: existingLeg.incidentLabel,
              coords: {
                lat: existingLeg.pathCoords[existingLeg.pathCoords.length - 1][0],
                lon: existingLeg.pathCoords[existingLeg.pathCoords.length - 1][1],
              },
            }
          : {
              kind: "base" as const,
              incidentId: "base",
              incidentLabel: "Base",
              coords: chosenTeam.coordinates,
            };

        try {
          let chosenShelter = null as (typeof sheltersByProximity)[number] | null;
          let routed: Awaited<ReturnType<typeof rerouteActiveLeg>> | null = null;

          for (const candidateShelter of sheltersByProximity) {
            if (chosenTeam.is_aerial) {
              const flight = buildStraightLineFlight(
                originCoords,
                candidateShelter.coordinates,
                chosenTeam.air_speed_kmh || 40
              );
              chosenShelter = candidateShelter;
              routed = {
                reachable: true,
                travel_time_sec: flight.travel_time_sec,
                distance_m: 0,
                path_coords: flight.path_coords,
              };
              break;
            }
            const res = await rerouteActiveLeg(originCoords, candidateShelter.coordinates);
            if (res.reachable && res.path_coords.length >= 2 && res.travel_time_sec) {
              chosenShelter = candidateShelter;
              routed = res;
              break;
            }
          }

          if (!chosenShelter || !routed || !routed.travel_time_sec) {
            return;
          }
          const shelterNameShort = chosenShelter.name.replace(" (Simulated)", "");
          const newLeg: ActiveDispatchLeg = {
            teamId: chosenTeam.id,
            teamName: chosenTeam.name,
            incidentId: chosenShelter.id,
            incidentLabel:
              action === "drop_off"
                ? `Drop Evacuees @ ${shelterNameShort}`
                : `Pickup Supplies @ ${shelterNameShort}`,
            kind: "shelter_run",
            shelterAction: action,
            shelterId: chosenShelter.id,
            returnTarget,
            pathCoords: routed.path_coords,
            travelTimeSec: Math.max(routed.travel_time_sec, 60),
            startedAtMs: now,
          };

          setDispatchLegs((prev) => [
            ...prev.filter((l) => l.teamId !== chosenTeam.id),
            newLeg,
          ]);
          setDispatchNowMs(now);
        } catch {
          // Ignore transient shelter shuttle errors
        }
      })();
    }, 25000);

    return () => window.clearInterval(timer);
  }, [scenario, dispatchLegs]);

  // Brief 2.5s stop at shelter, then automatically return to incident (or queued OR-Tools incident, or base)
  useEffect(() => {
    if (!scenario) return;
    const arrivedShelterLegs = dispatchLegs.filter((leg) => {
      if (leg.kind !== "shelter_run" || !leg.returnTarget) return false;
      const st = assignmentDispatchStates[`${leg.teamId}::${leg.incidentId}`];
      return Boolean(st?.arrived);
    });
    if (arrivedShelterLegs.length === 0) return;

    const timer = window.setTimeout(() => {
      void (async () => {
        const now = Date.now();
        for (const leg of arrivedShelterLegs) {
          const shelter = scenario.shelters.find((s) => s.id === leg.shelterId);
          if (shelter && leg.shelterAction === "drop_off") {
            setScenario((prev) =>
              prev
                ? {
                    ...prev,
                    shelters: prev.shelters.map((sh) =>
                      sh.id === shelter.id
                        ? {
                            ...sh,
                            simulated_occupancy: Math.min(sh.capacity, sh.simulated_occupancy + 5),
                          }
                        : sh
                    ),
                  }
                : prev
            );
          }
          const target = leg.returnTarget!;
          const fromPos = leg.pathCoords[leg.pathCoords.length - 1];
          const teamObj = scenario.teams.find((t) => t.id === leg.teamId);
          try {
            let pathCoords: [number, number][];
            let travelSec: number;
            if (teamObj?.is_aerial) {
              const flight = buildStraightLineFlight(
                { lat: fromPos[0], lon: fromPos[1] },
                target.coords,
                teamObj.air_speed_kmh || 40
              );
              pathCoords = flight.path_coords;
              travelSec = flight.travel_time_sec;
            } else {
              const routed = await rerouteActiveLeg(
                { lat: fromPos[0], lon: fromPos[1] },
                target.coords
              );
              if (!routed.reachable || routed.path_coords.length < 2 || !routed.travel_time_sec) {
                continue;
              }
              pathCoords = routed.path_coords;
              travelSec = Math.max(routed.travel_time_sec, 60);
            }
            const nextLeg: ActiveDispatchLeg = {
              teamId: leg.teamId,
              teamName: leg.teamName,
              incidentId: target.incidentId,
              incidentLabel: target.incidentLabel,
              kind: target.kind === "incident" ? "incident" : "return_to_base",
              pathCoords,
              travelTimeSec: travelSec,
              startedAtMs: now,
            };
            setDispatchLegs((prev) => [
              ...prev.filter((l) => l.teamId !== leg.teamId),
              nextLeg,
            ]);
            setDispatchNowMs(now);
          } catch {
            // Ignore transient return errors
          }
        }
      })();
    }, 2500);

    return () => window.clearTimeout(timer);
  }, [scenario, dispatchLegs, assignmentDispatchStates]);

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

      // IMPORTANT: If teams are currently moving, reroute each active leg from its CURRENT live position
      // on the newly disrupted road network (never teleporting back to base or straight to the incident!).
      if (dispatchLegs.length > 0) {
        const now = Date.now();
        const currentStates = computeLegDispatchStates(dispatchLegs, now);
        const updatedLegs = await Promise.all(
          dispatchLegs.map(async (leg) => {
            const state = currentStates[`${leg.teamId}::${leg.incidentId}`];
            if (state?.arrived || leg.pathCoords.length < 2) {
              return leg;
            }
            const currPos = evaluateLegPosition(leg, now);
            const destPos = leg.pathCoords[leg.pathCoords.length - 1];
            const rerouted = await rerouteActiveLeg(
              { lat: currPos[0], lon: currPos[1] },
              { lat: destPos[0], lon: destPos[1] }
            );
            if (!rerouted.reachable || rerouted.path_coords.length < 2 || rerouted.travel_time_sec === null) {
              return leg;
            }
            return {
              ...leg,
              pathCoords: rerouted.path_coords,
              travelTimeSec: Math.max(rerouted.travel_time_sec, 30),
              startedAtMs: now,
              busyWaitSec: 0,
              bufferSec: 0,
            };
          })
        );
        setDispatchLegs(updatedLegs);
        setDispatchNowMs(now);

        if (allocation) {
          setAllocation((prev) => {
            if (!prev) return prev;
            const legByTeam = new Map(updatedLegs.map((l) => [l.teamId, l]));
            return {
              ...prev,
              optimised: {
                ...prev.optimised,
                assignments: prev.optimised.assignments.map((a) => {
                  const l = legByTeam.get(a.team_id);
                  return l && l.incidentId === a.incident_id
                    ? { ...a, path_coords: l.pathCoords, travel_time_sec: l.travelTimeSec }
                    : a;
                }),
              },
            };
          });
        }
      } else if (sim.routes.length > 0) {
        const delayed = sim.routes.find((r) => r.route_status === "detoured_or_delayed");
        setActiveRoute(delayed ?? sim.routes[0]);
      }
    } finally {
      setBusy(false);
    }
  }

  function getLiveTeamPositions(): Record<string, Coordinates> {
    const positions: Record<string, Coordinates> = {};
    if (!scenario) return positions;
    const now = Date.now();
    for (const team of scenario.teams) {
      const activeLeg = dispatchLegs.find((l) => l.teamId === team.id);
      if (activeLeg) {
        const pos = evaluateLegPosition(activeLeg, now);
        if (pos[0] !== 0 || pos[1] !== 0) {
          positions[team.id] = { lat: pos[0], lon: pos[1] };
          continue;
        }
      }
      positions[team.id] = team.coordinates;
    }
    return positions;
  }

  async function handleRunSimulation() {
    setBusy(true);
    try {
      const livePositions = getLiveTeamPositions();
      const sim = await runSimulation(undefined, undefined, livePositions);
      setSimulation(sim);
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

  function handleClearSimulation() {
    setSimulation(null);
    setActiveRoute(null);
  }

  async function handleToggleShelterAvailability(shelterId: string) {
    if (!scenario) return;
    const target = scenario.shelters.find((s) => s.id === shelterId);
    if (!target) return;
    const nextAvail: "available" | "unavailable" =
      target.availability === "unavailable" ? "available" : "unavailable";

    let nextShelters = scenario.shelters.map((s) =>
      s.id === shelterId ? { ...s, availability: nextAvail } : s
    );
    try {
      const updated = await setShelterAvailability(shelterId, nextAvail);
      nextShelters = scenario.shelters.map((s) => (s.id === shelterId ? updated : s));
    } catch {
      // Fallback to local state if backend hasn't reloaded
    }
    setScenario((prev) => (prev ? { ...prev, shelters: nextShelters } : prev));

    // If a shelter just became unavailable while teams are en route to it,
    // divert each affected team from its current live position to the nearest available shelter, or back to base/incident.
    if (nextAvail === "unavailable" && dispatchLegs.length > 0) {
      const now = Date.now();
      const states = computeLegDispatchStates(dispatchLegs, now);
      const remainingAvailShelters = nextShelters.filter((s) => s.availability !== "unavailable");

      const updatedLegs = await Promise.all(
        dispatchLegs.map(async (leg) => {
          const isHeadingToTarget =
            leg.kind === "shelter_run" &&
            (leg.shelterId === shelterId || leg.incidentId === shelterId);
          const st = states[`${leg.teamId}::${leg.incidentId}`];
          if (!isHeadingToTarget || st?.arrived) {
            return leg;
          }

          const currPos = evaluateLegPosition(leg, now);
          const origin = { lat: currPos[0], lon: currPos[1] };

          // 1. Try nearest remaining available & reachable shelter
          const sortedAlt = [...remainingAvailShelters].sort((a, b) => {
            const da = Math.hypot(a.coordinates.lat - origin.lat, a.coordinates.lon - origin.lon);
            const db = Math.hypot(b.coordinates.lat - origin.lat, b.coordinates.lon - origin.lon);
            return da - db;
          });

          for (const altShelter of sortedAlt) {
            const routed = await rerouteActiveLeg(origin, altShelter.coordinates);
            if (routed.reachable && routed.path_coords.length >= 2 && routed.travel_time_sec) {
              const altName = altShelter.name.replace(" (Simulated)", "");
              return {
                ...leg,
                incidentId: altShelter.id,
                shelterId: altShelter.id,
                incidentLabel:
                  leg.shelterAction === "drop_off"
                    ? `Drop Evacuees @ ${altName}`
                    : `Pickup Supplies @ ${altName}`,
                pathCoords: routed.path_coords,
                travelTimeSec: Math.max(routed.travel_time_sec, 60),
                startedAtMs: now,
              };
            }
          }

          // 2. Otherwise return to incident (if came from one) or back to base
          const teamObj = scenario.teams.find((t) => t.id === leg.teamId);
          const fallbackTarget = leg.returnTarget ?? {
            kind: "base" as const,
            incidentId: "base",
            incidentLabel: "Base",
            coords: teamObj?.coordinates ?? origin,
          };
          const backRouted = await rerouteActiveLeg(origin, fallbackTarget.coords);
          if (backRouted.reachable && backRouted.path_coords.length >= 2 && backRouted.travel_time_sec) {
            return {
              teamId: leg.teamId,
              teamName: leg.teamName,
              incidentId: fallbackTarget.incidentId,
              incidentLabel: fallbackTarget.incidentLabel,
              kind: fallbackTarget.kind === "incident" ? ("incident" as const) : ("return_to_base" as const),
              pathCoords: backRouted.path_coords,
              travelTimeSec: Math.max(backRouted.travel_time_sec, 60),
              startedAtMs: now,
            };
          }

          return leg;
        })
      );

      setDispatchLegs(updatedLegs);
      setDispatchNowMs(now);
    }
  }

  async function handleRunAllocation() {
    setBusy(true);
    try {
      const livePositions = getLiveTeamPositions();
      const res = await runAllocation(livePositions);
      const seenTeams = new Set<string>();
      const uniqueAssignments = res.optimised.assignments.filter((a) => {
        if (seenTeams.has(a.team_id)) return false;
        seenTeams.add(a.team_id);
        return true;
      });
      await activateDispatch(
        uniqueAssignments.map((a) => ({
          team_id: a.team_id,
          incident_id: a.incident_id,
        }))
      );
      const scen = await fetchScenario();
      const now = Date.now();
      const currentStates = computeLegDispatchStates(dispatchLegs, now);

      // Build updated legs from each team's live current position (never teleporting or resetting active legs)
      const resolvedIds = new Set(
        scen.incidents.filter((i) => i.status === "resolved").map((i) => i.id)
      );
      const assignedTeamIds = new Set(uniqueAssignments.map((a) => a.team_id));
      const nextLegs: ActiveDispatchLeg[] = uniqueAssignments.map((a) => {
        const activeLeg = dispatchLegs.find((l) => l.teamId === a.team_id);
        const st = activeLeg ? currentStates[`${activeLeg.teamId}::${activeLeg.incidentId}`] : undefined;
        if (activeLeg && activeLeg.kind === "shelter_run" && st && !st.arrived) {
          const endCoord = a.path_coords[a.path_coords.length - 1];
          return {
            ...activeLeg,
            returnTarget: {
              kind: "incident",
              incidentId: a.incident_id,
              incidentLabel: a.incident_label,
              coords: { lat: endCoord[0], lon: endCoord[1] },
            },
          };
        }
        // If team is already en route to or arrived at the same open incident, keep its current leg
        if (
          activeLeg &&
          activeLeg.kind === "incident" &&
          !resolvedIds.has(activeLeg.incidentId) &&
          activeLeg.incidentId === a.incident_id
        ) {
          return activeLeg;
        }
        return assignmentToDispatchLeg(a, now);
      });

      // Preserve any active return_to_base, shelter_run, or open incident legs for teams without a new assignment
      for (const leg of dispatchLegs) {
        if (!assignedTeamIds.has(leg.teamId)) {
          if (leg.kind === "incident" && resolvedIds.has(leg.incidentId)) continue;
          const st = currentStates[`${leg.teamId}::${leg.incidentId}`];
          if ((st && !st.arrived) || leg.kind === "incident") {
            nextLegs.push(leg);
          }
        }
      }

      setScenario(scen);
      setAllocation(res);
      setActiveRoute(null);
      setDispatchLegs(nextLegs);
      setDispatchNowMs(now);
    } finally {
      setBusy(false);
    }
  }

  function applyResolveResponse(res: Awaited<ReturnType<typeof resolveIncidents>>) {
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
  }

  async function handleResolveIncidents(incidentIds: string[]) {
    if (incidentIds.length === 0) return;
    setBusy(true);
    try {
      const res = await resolveIncidents(incidentIds);
      applyResolveResponse(res);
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
    // If dispatch is already active and the new incident is verified, re-run dispatch so critical incidents get priority
    if (allocation && newIncident.verification === "verified") {
      void handleRunAllocation();
    }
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
        hasSimulation={simulation !== null}
        onRunSimulation={handleRunSimulation}
        onClearSimulation={handleClearSimulation}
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
                onClearSimulation={handleClearSimulation}
                onToggleShelterAvailability={handleToggleShelterAvailability}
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
                message={intakeMessage}
                onChangeMessage={setIntakeMessage}
                draft={intakeDraft}
                onChangeDraft={setIntakeDraft}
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
                onToggleShelterAvailability={handleToggleShelterAvailability}
                onTeamArrived={() => setDispatchNowMs(Date.now())}
              />
            )}

            {activeWorkspace === "aomi" && (
              <AomiWorkspace
                bbox={metadata.bbox}
                roads={roads}
                incidents={incidents}
                teams={teams}
                shelters={shelters}
                zones={zones}
                zoneGaps={gaps?.zones ?? []}
                allocationAssignments={allocation?.optimised.assignments ?? []}
                assignmentDispatchStates={assignmentDispatchStates}
                animationRoutes={animationRoutes}
                simulationPreviewRoutes={simulationPreviewRoutes}
                selectedRoad={selectedRoad}
                onSelectRoad={setSelectedRoad}
                onDisruptRoad={handleDisruptRoad}
                onToggleShelterAvailability={handleToggleShelterAvailability}
                teamPositions={getLiveTeamPositions()}
                onStateChangedByAomi={async ({
                  intent,
                  dispatchAction,
                  resolveAction,
                  returnToBaseAction,
                }) => {
                  const scen = await fetchScenario();
                  setScenario(scen);
                  if (intent === "disrupt_road") {
                    const roadRes = await fetchMapRoads();
                    setRoads(roadRes.edges);
                  }
                  if (resolveAction) {
                    applyResolveResponse(resolveAction);
                  } else {
                    const resolvedIds = new Set(
                      scen.incidents.filter((i) => i.status === "resolved").map((i) => i.id)
                    );
                    if (resolvedIds.size > 0) {
                      setDispatchLegs((prev) =>
                        prev.filter((l) => l.kind !== "incident" || !resolvedIds.has(l.incidentId))
                      );
                    }
                  }
                  if (returnToBaseAction && returnToBaseAction.path_coords.length >= 2) {
                    const now = Date.now();
                    const rtbLeg: ActiveDispatchLeg = {
                      teamId: returnToBaseAction.team_id,
                      teamName: returnToBaseAction.team_name,
                      incidentId: "base",
                      incidentLabel: "Base",
                      kind: "return_to_base",
                      pathCoords: returnToBaseAction.path_coords,
                      travelTimeSec: returnToBaseAction.travel_time_sec,
                      startedAtMs: now,
                    };
                    setDispatchLegs((prev) => [
                      ...prev.filter((l) => l.teamId !== returnToBaseAction.team_id),
                      rtbLeg,
                    ]);
                    setDispatchNowMs(now);
                  }
                  if (dispatchAction && dispatchAction.path_coords.length >= 2) {
                    const now = Date.now();
                    const newLeg: ActiveDispatchLeg = {
                      teamId: dispatchAction.team_id,
                      teamName: dispatchAction.team_name,
                      incidentId: dispatchAction.incident_id,
                      incidentLabel: dispatchAction.incident_label,
                      kind: "incident",
                      pathCoords: dispatchAction.path_coords,
                      travelTimeSec: dispatchAction.travel_time_sec,
                      startedAtMs: now,
                      busyWaitSec: dispatchAction.busy_wait_sec,
                      bufferSec: dispatchAction.buffer_sec,
                    };
                    setDispatchLegs((prev) => [
                      ...prev.filter((l) => l.teamId !== dispatchAction.team_id),
                      newLeg,
                    ]);
                    setDispatchNowMs(now);
                  }
                }}
                layers={layers}
                onToggleLayer={(key) => setLayers((prev) => ({ ...prev, [key]: !prev[key] }))}
                onTeamArrived={() => setDispatchNowMs(Date.now())}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

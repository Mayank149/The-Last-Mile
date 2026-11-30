import { useEffect, useRef, useCallback } from "react";
import L from "leaflet";
import {
  SIM_TIME_SCALE,
  formatDuration,
  formatEta,
  getAssignmentKey,
  type AssignmentDispatchState,
} from "../utils/eta";
import type {
  AllocationAssignment,
  Coordinates,
  Incident,
  RescueTeam,
  RoadEdge,
  RouteComparison,
  Shelter,
  ZoneDefinition,
  ZoneGapAssessment,
} from "../types/domain";

export interface AnimationRoute {
  teamId: string;
  teamName: string;
  incidentId: string;
  incidentLabel: string;
  pathCoords: [number, number][];
  color: string;
  type: "simulation" | "allocation" | "return_to_base";
  travelTimeSec: number;
  startedAtMs: number;
  preTravelDelaySec?: number;
}

interface RouteGeometry {
  pathCoords: [number, number][];
  cumDistances: number[];
  totalDist: number;
}

interface AnimatedRouteEntry {
  teamId: string;
  teamName: string;
  shortName: string;
  incidentId: string;
  incidentLabel: string;
  type: "simulation" | "allocation" | "return_to_base";
  geom: RouteGeometry;
  travelTimeSec: number;
  startedAtMs: number;
  preTravelDelaySec: number;
  marker: L.Marker | null;
  trail: L.Polyline | null;
  arrived: boolean;
  lastStatusKey: string;
}

function buildMarkerLabel(
  shortName: string,
  type: "simulation" | "allocation" | "return_to_base",
  arrived: boolean,
  remainingSec: number
): string {
  if (type === "return_to_base") {
    return arrived ? `${shortName} · AT BASE` : `${shortName} · BASE ${formatEta(remainingSec)}`;
  }
  return arrived ? `${shortName} · ARRIVED` : `${shortName} · ${formatEta(remainingSec)}`;
}

function buildMarkerPopupHtml(
  teamName: string,
  incidentLabel: string,
  type: "simulation" | "allocation" | "return_to_base",
  arrived: boolean,
  remainingSec: number
): string {
  if (type === "return_to_base") {
    if (arrived) {
      return (
        `<strong>${teamName}</strong><br/>` +
        `Status: <strong style="color:#10b981">At Base</strong><br/>` +
        `<small>Available for next dispatch</small>`
      );
    }
    return (
      `<strong>${teamName}</strong><br/>` +
      `Returning to <strong>Base</strong><br/>` +
      `<small>Live ETA: <strong>${formatEta(remainingSec)}</strong></small>`
    );
  }
  const routeTag = type === "allocation" ? "Allocated Route" : "Simulated Route";
  if (arrived) {
    return (
      `<strong>${teamName}</strong><br/>` +
      `Status: <strong style="color:#10b981">Arrived</strong> at <strong>${incidentLabel}</strong><br/>` +
      `<small>On scene · ${routeTag}</small>`
    );
  }
  return (
    `<strong>${teamName}</strong><br/>` +
    `En route → <strong>${incidentLabel}</strong><br/>` +
    `<small>Live ETA: <strong>${formatEta(remainingSec)}</strong> · ${routeTag}</small>`
  );
}

function buildAllocationPolylinePopupHtml(
  a: AllocationAssignment,
  state?: AssignmentDispatchState
): string {
  if (state?.arrived) {
    return (
      `<strong>Allocated: ${a.team_name} → ${a.incident_id.toUpperCase()}</strong><br/>` +
      `Status: <strong style="color:#10b981">Arrived</strong><br/><small>${a.rationale}</small>`
    );
  }
  if (state) {
    return (
      `<strong>Allocated: ${a.team_name} → ${a.incident_id.toUpperCase()}</strong><br/>` +
      `Live ETA: <strong>${formatEta(state.remainingEtaSec)}</strong><br/><small>${a.rationale}</small>`
    );
  }
  return (
    `<strong>Proposed: ${a.team_name} → ${a.incident_id.toUpperCase()}</strong><br/>` +
    `Modelled ETA: <strong>${formatDuration(a.travel_time_sec)}</strong><br/><small>${a.rationale}</small>`
  );
}

interface MapViewProps {
  bbox: { north: number; south: number; east: number; west: number };
  roads: RoadEdge[];
  incidents: Incident[];
  teams: RescueTeam[];
  shelters: Shelter[];
  zones: ZoneDefinition[];
  zoneGaps: ZoneGapAssessment[];
  allocationAssignments: AllocationAssignment[];
  activeRoute: RouteComparison | null;
  selectedRoadId: string | null;
  onSelectRoad: (edge: RoadEdge) => void;
  pickingLocation: boolean;
  onPickLocation: (coords: Coordinates) => void;
  layers: {
    roads: boolean;
    incidents: boolean;
    teams: boolean;
    shelters: boolean;
    zones: boolean;
    routes: boolean;
  };
  animationRoutes: AnimationRoute[];
  simulationPreviewRoutes?: RouteComparison[];
  assignmentDispatchStates?: Record<string, AssignmentDispatchState>;
  onTeamArrived?: (teamId: string) => void;
}

const URGENCY_COLORS: Record<string, string> = {
  critical: "#ef4444",
  high: "#f97316",
  medium: "#eab308",
  low: "#22c55e",
};

function getTeamVehicleSpec(teamName: string, capabilities: string[] = []): {
  svg: string;
  color: string;
  vehicleLabel: string;
} {
  const lowerName = teamName.toLowerCase();
  if (capabilities.includes("boat_rescue") || lowerName.includes("boat") || lowerName.includes("swift-water")) {
    // Rescue Raft / Boat SVG
    return {
      vehicleLabel: "Rescue Raft",
      color: "#0284c7",
      svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 16c2 2 4 2 6 0s4-2 6 0 4 2 6 0"/><path d="M4 13l2-6h12l2 6"/><path d="M9 7V4m6 3V4"/><line x1="7" y1="10" x2="17" y2="10"/></svg>`,
    };
  }
  if (capabilities.includes("medical_aid") && !capabilities.includes("evacuation")) {
    // Ambulance SVG (with medical cross)
    return {
      vehicleLabel: "Ambulance",
      color: "#e11d48",
      svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="14" height="10" rx="2"/><path d="M16 9h4l2 3v4h-6V9z"/><circle cx="6.5" cy="17.5" r="1.5"/><circle cx="18.5" cy="17.5" r="1.5"/><path d="M9 9v4M7 11h4"/></svg>`,
    };
  }
  if (capabilities.includes("food_water") || capabilities.includes("shelter") || lowerName.includes("relief")) {
    // Firetruck / Relief Rescue Truck SVG
    return {
      vehicleLabel: "Rescue Truck",
      color: "#ea580c",
      svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 15h14V7H2v8z"/><path d="M16 10h4l2 3v2h-6v-5z"/><line x1="4" y1="4" x2="14" y2="4"/><circle cx="6" cy="17" r="1.7"/><circle cx="18" cy="17" r="1.7"/></svg>`,
    };
  }
  // Rapid Assessment / Recon Vehicle
  return {
    vehicleLabel: "Recon Unit",
    color: "#3b82f6",
    svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 11l2-5h10l2 5"/><rect x="3" y="11" width="18" height="6" rx="2"/><circle cx="7" cy="17" r="1.5"/><circle cx="17" cy="17" r="1.5"/></svg>`,
  };
}

export default function MapView({
  bbox,
  roads,
  incidents,
  teams,
  shelters,
  zones,
  zoneGaps,
  allocationAssignments,
  activeRoute,
  selectedRoadId,
  onSelectRoad,
  pickingLocation,
  onPickLocation,
  layers,
  animationRoutes,
  simulationPreviewRoutes = [],
  assignmentDispatchStates = {},
  onTeamArrived,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const animMarkersRef = useRef<Map<string, AnimatedRouteEntry>>(new Map());
  const animLayerRef = useRef<L.LayerGroup | null>(null);
  const allocatedPolylinesRef = useRef<
    Map<string, { poly: L.Polyline; assignment: AllocationAssignment; lastKey: string }>
  >(new Map());
  const onTeamArrivedRef = useRef(onTeamArrived);
  onTeamArrivedRef.current = onTeamArrived;
  const layerGroupsRef = useRef<{
    zones: L.LayerGroup;
    roads: L.LayerGroup;
    routes: L.LayerGroup;
    shelters: L.LayerGroup;
    teams: L.LayerGroup;
    incidents: L.LayerGroup;
  } | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const centerLat = (bbox.north + bbox.south) / 2;
    const centerLon = (bbox.east + bbox.west) / 2;

    const map = L.map(containerRef.current, {
      center: [centerLat, centerLon],
      zoom: 15,
      zoomControl: false,
    });

    // Compact vertical map controls in the top-right corner
    const zoomControl = L.control.zoom({
      position: "topright",
      zoomInTitle: "Zoom in",
      zoomOutTitle: "Zoom out",
    });
    zoomControl.addTo(map);

    // Re-center / reset view button in the same vertical control stack
    const zoomContainer = zoomControl.getContainer();
    if (zoomContainer) {
      const resetBtn = L.DomUtil.create(
        "a",
        "leaflet-control-zoom-reset leaflet-bar-part",
        zoomContainer
      );
      resetBtn.href = "#";
      resetBtn.title = "Reset map view";
      resetBtn.setAttribute("role", "button");
      resetBtn.setAttribute("aria-label", "Reset map view");
      resetBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M3 12h3m12 0h3M12 3v3m0 12v3"/></svg>`;

      L.DomEvent.on(resetBtn, "click", (e) => {
        L.DomEvent.preventDefault(e);
        L.DomEvent.stopPropagation(e);
        map.setView([centerLat, centerLon], 15);
      });
    }

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    }).addTo(map);

    // Single outside blue box covering the entire operational area
    L.rectangle(
      [
        [bbox.south, bbox.west],
        [bbox.north, bbox.east],
      ],
      {
        color: "#2563eb",
        weight: 2,
        fill: false,
      }
    ).addTo(map);

    layerGroupsRef.current = {
      zones: L.layerGroup().addTo(map),
      roads: L.layerGroup().addTo(map),
      routes: L.layerGroup().addTo(map),
      shelters: L.layerGroup().addTo(map),
      teams: L.layerGroup().addTo(map),
      incidents: L.layerGroup().addTo(map),
    };

    animLayerRef.current = L.layerGroup().addTo(map);

    mapRef.current = map;

    // Invalidate size immediately and when container resizes
    const observer = new ResizeObserver(() => {
      map.invalidateSize();
    });
    observer.observe(containerRef.current);
    const timer = setTimeout(() => {
      map.invalidateSize();
    }, 150);

    return () => {
      observer.disconnect();
      clearTimeout(timer);
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      map.remove();
      mapRef.current = null;
      layerGroupsRef.current = null;
      animLayerRef.current = null;
      animMarkersRef.current.clear();
    };
  }, [bbox.east, bbox.north, bbox.south, bbox.west]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const container = map.getContainer();
    container.style.cursor = pickingLocation ? "crosshair" : "";

    const handleClick = (e: L.LeafletMouseEvent) => {
      if (!pickingLocation) return;
      onPickLocation({
        lat: Number(e.latlng.lat.toFixed(6)),
        lon: Number(e.latlng.lng.toFixed(6)),
      });
    };

    map.on("click", handleClick);
    return () => {
      map.off("click", handleClick);
    };
  }, [pickingLocation, onPickLocation]);

  // Zones layer: render gap-scored zone overlays after Analyze Gaps is run
  useEffect(() => {
    const groups = layerGroupsRef.current;
    if (!groups) return;
    groups.zones.clearLayers();
    if (!layers.zones || zoneGaps.length === 0) return;

    const gapById = new Map(zoneGaps.map((g) => [g.id, g]));
    for (const zone of zones) {
      const gap = gapById.get(zone.id);
      if (!gap) continue;
      const fillColor =
        gap.gap_level === "high"
          ? "#ef4444"
          : gap.gap_level === "moderate"
          ? "#f59e0b"
          : "#38bdf8";
      const fillOpacity =
        gap.gap_level === "high" ? 0.2 : gap.gap_level === "moderate" ? 0.12 : 0.05;

      L.polygon(zone.polygon, {
        color: fillColor,
        weight: 1.5,
        dashArray: "4 4",
        fillColor,
        fillOpacity,
      })
        .bindPopup(
          `<strong>${zone.name}</strong><br/>` +
            `Gap Score: <strong>${gap.gap_score}</strong> (${gap.gap_level.toUpperCase()})<br/>` +
            `<small>${gap.contributing_factors.join("<br/>")}</small>`
        )
        .addTo(groups.zones);
    }
  }, [zones, zoneGaps, layers.zones]);

  // Render Roads
  useEffect(() => {
    const groups = layerGroupsRef.current;
    if (!groups) return;
    groups.roads.clearLayers();
    if (!layers.roads) return;

    for (const edge of roads) {
      const isSelected = edge.id === selectedRoadId;
      const color = isSelected
        ? "#e879f9"
        : edge.status === "blocked"
        ? "#ef4444"
        : edge.status === "degraded"
        ? "#f59e0b"
        : "#38bdf8";
      const weight = isSelected ? 6 : edge.status === "open" ? 2.5 : 4.5;
      const opacity = isSelected ? 1.0 : edge.status === "open" ? 0.5 : 0.9;

      const poly = L.polyline(edge.coords, {
        color,
        weight,
        opacity,
        dashArray: edge.status === "blocked" ? "6 6" : undefined,
      });

      poly.on("click", () => {
        onSelectRoad(edge);
      });

      poly
        .bindPopup(
          `<strong>${edge.name}</strong><br/>` +
            `Class: ${edge.road_type} | Length: ${edge.length_m} m<br/>` +
            `Modelled time: ${
              edge.status === "blocked"
                ? "BLOCKED"
                : formatDuration(edge.effective_travel_time_sec)
            } (${edge.status})`
        )
        .addTo(groups.roads);
    }
  }, [roads, layers.roads, selectedRoadId, onSelectRoad]);

  // Render Active Simulated Route, Simulation Reachability Preview, & Allocation Assignment Routes
  useEffect(() => {
    const groups = layerGroupsRef.current;
    if (!groups) return;
    groups.routes.clearLayers();
    allocatedPolylinesRef.current.clear();
    if (!layers.routes) return;

    for (const r of simulationPreviewRoutes) {
      if (!r.reachable || r.path_coords.length === 0) continue;
      L.polyline(r.path_coords, {
        color: r.route_status === "detoured_or_delayed" ? "#facc15" : "#22c55e",
        weight: 5,
        opacity: 0.92,
      })
        .bindPopup(
          `<strong>Sim Reachability: ${r.team_name} → ${r.incident_id.toUpperCase()}</strong><br/>` +
            `Modelled: ${formatDuration(r.current_travel_time_sec ?? 0)} (Baseline: ${formatDuration(
              r.baseline_travel_time_sec ?? 0
            )})<br/>` +
            `<small>${r.note}</small>`
        )
        .addTo(groups.routes);
    }

    for (const a of allocationAssignments) {
      if (a.path_coords.length === 0) continue;
      const key = getAssignmentKey(a.team_id, a.incident_id);
      const state = assignmentDispatchStates[key];
      const statusKey = state
        ? state.arrived
          ? "arrived"
          : formatEta(state.remainingEtaSec)
        : "static";
      const poly = L.polyline(a.path_coords, {
        color: "#a855f7",
        weight: 4,
        opacity: 0.8,
        dashArray: "8 4",
      })
        .bindPopup(buildAllocationPolylinePopupHtml(a, state))
        .addTo(groups.routes);
      allocatedPolylinesRef.current.set(key, { poly, assignment: a, lastKey: statusKey });
    }

    if (activeRoute && activeRoute.reachable && activeRoute.path_coords.length > 0) {
      const activeKey = getAssignmentKey(activeRoute.team_id, activeRoute.incident_id);
      const activeDispatch = assignmentDispatchStates[activeKey];
      const activeMeta = activeDispatch?.arrived
        ? `Status: <strong style="color:#10b981">Arrived</strong>`
        : activeDispatch
        ? `Live ETA: <strong>${formatEta(activeDispatch.remainingEtaSec)}</strong>`
        : `Modelled: ${formatDuration(activeRoute.current_travel_time_sec ?? 0)} (Baseline: ${formatDuration(
            activeRoute.baseline_travel_time_sec ?? 0
          )})`;

      L.polyline(activeRoute.path_coords, {
        color: activeRoute.route_status === "detoured_or_delayed" ? "#facc15" : "#22c55e",
        weight: 5.5,
        opacity: 0.95,
      })
        .bindPopup(
          `<strong>${activeRoute.team_name} → ${activeRoute.incident_label}</strong><br/>${activeMeta}`
        )
        .addTo(groups.routes);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRoute, allocationAssignments, simulationPreviewRoutes, layers.routes]);

  // Keep allocated route polyline popups synced with live ETA / arrival without recreating layers
  useEffect(() => {
    for (const [key, entry] of allocatedPolylinesRef.current.entries()) {
      const state = assignmentDispatchStates[key];
      const nextKey = state
        ? state.arrived
          ? "arrived"
          : formatEta(state.remainingEtaSec)
        : "static";
      if (nextKey !== entry.lastKey) {
        entry.lastKey = nextKey;
        entry.poly.setPopupContent(buildAllocationPolylinePopupHtml(entry.assignment, state));
      }
    }
  }, [assignmentDispatchStates]);

  // Render Shelters
  useEffect(() => {
    const groups = layerGroupsRef.current;
    if (!groups) return;
    groups.shelters.clearLayers();
    if (!layers.shelters) return;

    for (const sh of shelters) {
      L.circleMarker([sh.coordinates.lat, sh.coordinates.lon], {
        radius: 7,
        color: "#064e3b",
        weight: 2,
        fillColor: "#10b981",
        fillOpacity: 0.95,
      })
        .bindPopup(
          `<strong>${sh.name}</strong><br/>Occupancy: ${sh.simulated_occupancy} / ${sh.capacity} (Simulated)`
        )
        .addTo(groups.shelters);
    }
  }, [shelters, layers.shelters]);

  // Render static/base markers for all teams not currently animating (including BUSY teams like Echo)
  useEffect(() => {
    const groups = layerGroupsRef.current;
    if (!groups) return;
    groups.teams.clearLayers();
    if (!layers.teams) return;

    const animatingTeamIds = new Set(animationRoutes.map((r) => r.teamId));

    for (const team of teams) {
      if (animatingTeamIds.has(team.id)) continue;
      const isAvailable = team.availability === "available";
      const spec = getTeamVehicleSpec(team.name, team.capabilities);
      const color = isAvailable ? spec.color : "#64748b";
      const shortName = team.name.split(" ")[0].toUpperCase();
      const labelText = isAvailable ? shortName : `${shortName} · BUSY`;

      const icon = L.divIcon({
        className: "rescue-team-static-icon",
        html: `<div class="motion-marker-outer ${isAvailable ? "" : "motion-marker-busy"}" style="--team-color: ${color}">
          <div class="motion-marker-dot motion-marker-dot--vehicle">${spec.svg}</div>
          <div class="motion-marker-label">${labelText}</div>
        </div>`,
        iconSize: [78, 40],
        iconAnchor: [39, 13],
      });

      L.marker([team.coordinates.lat, team.coordinates.lon], {
        icon,
        zIndexOffset: isAvailable ? 500 : 450,
      })
        .bindPopup(
          `<strong>${team.name}</strong> (${spec.vehicleLabel})<br/>` +
            `Status: <strong>${team.availability.toUpperCase()}</strong> | Capacity: ${team.capacity}<br/>` +
            `Capabilities: ${team.capabilities.join(", ")}`
        )
        .addTo(groups.teams);
    }
  }, [teams, layers.teams, animationRoutes]);

  // Render Distinguished Severity-Coded Incident Beacons
  useEffect(() => {
    const groups = layerGroupsRef.current;
    if (!groups) return;
    groups.incidents.clearLayers();
    if (!layers.incidents) return;

    const getBeaconSvg = (urgency: string) => {
      if (urgency === "critical") {
        return `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
      }
      if (urgency === "high") {
        return `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
      }
      if (urgency === "medium") {
        return `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="#0f172a" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>`;
      }
      return `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/></svg>`;
    };

    for (const inc of incidents) {
      if (!inc.coordinates) continue;
      const isResolved = inc.status === "resolved";
      const color = isResolved ? "#10b981" : (URGENCY_COLORS[inc.urgency] ?? "#ef4444");
      const badgeText = isResolved
        ? "RESOLVED"
        : inc.urgency === "critical"
        ? "CRIT"
        : inc.urgency === "high"
        ? "HIGH"
        : inc.urgency === "medium"
        ? "MED"
        : "LOW";
      const unverifiedCls =
        !isResolved && inc.verification !== "verified" ? " incident-beacon--unverified" : "";
      const resolvedCls = isResolved ? " incident-beacon--resolved" : "";

      const icon = L.divIcon({
        className: "incident-beacon-wrapper",
        html: `<div class="incident-beacon incident-beacon--${inc.urgency}${unverifiedCls}${resolvedCls}" style="--inc-color: ${color};${
          isResolved ? " opacity: 0.65;" : ""
        }">
          <div class="incident-beacon-ring"${isResolved ? ' style="animation:none;opacity:0;"' : ""}></div>
          <div class="incident-beacon-ring-secondary"${isResolved ? ' style="animation:none;opacity:0;"' : ""}></div>
          <div class="incident-beacon-core">${getBeaconSvg(inc.urgency)}</div>
          <div class="incident-beacon-tag">${inc.id.toUpperCase()} · ${badgeText}</div>
        </div>`,
        iconSize: [72, 46],
        iconAnchor: [36, 18],
      });

      L.marker([inc.coordinates.lat, inc.coordinates.lon], {
        icon,
        zIndexOffset: inc.urgency === "critical" ? 800 : inc.urgency === "high" ? 700 : 600,
      })
        .bindPopup(
          `<strong>${inc.id.toUpperCase()} (${inc.urgency.toUpperCase()})</strong><br/>` +
            `${inc.location_hint}<br/>` +
            `Need: ${inc.need_type} | Verification: ${inc.verification}<br/>` +
            `<small>${inc.original_message}</small>`
        )
        .addTo(groups.incidents);
    }
  }, [incidents, layers.incidents]);

  // ======== Rescue Team Motion Animation ========
  const buildRouteGeometry = useCallback((pathCoords: [number, number][]): RouteGeometry => {
    const cumDistances: number[] = [0];
    for (let i = 1; i < pathCoords.length; i++) {
      const [lat1, lon1] = pathCoords[i - 1];
      const [lat2, lon2] = pathCoords[i];
      const d = Math.hypot(lat2 - lat1, lon2 - lon1);
      cumDistances.push(cumDistances[i - 1] + d);
    }
    return {
      pathCoords,
      cumDistances,
      totalDist: cumDistances[cumDistances.length - 1] || 0,
    };
  }, []);

  const evaluateRouteAtFraction = useCallback(
    (
      geom: RouteGeometry,
      fraction: number
    ): { pos: [number, number]; trailCoords: [number, number][] } => {
      const { pathCoords, cumDistances, totalDist } = geom;
      if (pathCoords.length === 0) return { pos: [0, 0], trailCoords: [] };
      if (pathCoords.length === 1 || fraction <= 0 || totalDist === 0) {
        return { pos: pathCoords[0], trailCoords: [pathCoords[0]] };
      }
      if (fraction >= 1) {
        return {
          pos: pathCoords[pathCoords.length - 1],
          trailCoords: pathCoords,
        };
      }

      const targetDist = fraction * totalDist;
      const trailCoords: [number, number][] = [pathCoords[0]];

      for (let i = 1; i < cumDistances.length; i++) {
        if (cumDistances[i] < targetDist) {
          trailCoords.push(pathCoords[i]);
        } else {
          const segStart = cumDistances[i - 1];
          const segEnd = cumDistances[i];
          const segFraction =
            segEnd > segStart ? (targetDist - segStart) / (segEnd - segStart) : 0;
          const [lat1, lon1] = pathCoords[i - 1];
          const [lat2, lon2] = pathCoords[i];
          const pos: [number, number] = [
            lat1 + (lat2 - lat1) * segFraction,
            lon1 + (lon2 - lon1) * segFraction,
          ];
          trailCoords.push(pos);
          return { pos, trailCoords };
        }
      }

      return {
        pos: pathCoords[pathCoords.length - 1],
        trailCoords: pathCoords,
      };
    },
    []
  );

  // Create the vehicle-specific team icon for animation markers (Raft, Ambulance, Truck, Recon)
  const createTeamIcon = useCallback(
    (teamName: string, capabilities: string[], labelText: string, arrived: boolean) => {
      const spec = getTeamVehicleSpec(teamName, capabilities);
      return L.divIcon({
        className: "rescue-team-motion-icon",
        html: `<div class="motion-marker-outer${arrived ? " motion-marker-arrived" : ""}" style="--team-color: ${spec.color}">
        <div class="motion-marker-ping"></div>
        <div class="motion-marker-dot motion-marker-dot--vehicle">${spec.svg}</div>
        <div class="motion-marker-label">${labelText}</div>
      </div>`,
        iconSize: [116, 40],
        iconAnchor: [58, 13],
      });
    },
    []
  );

  const applyProgressToMarkers = useCallback(
    (nowMs: number) => {
      let allDone = true;
      for (const entry of animMarkersRef.current.values()) {
        const elapsedSimSec = Math.max(0, (nowMs - entry.startedAtMs) / 1000) * SIM_TIME_SCALE;
        const routeDurationSec = Math.max(entry.travelTimeSec || 60, 1);
        const totalArrived = elapsedSimSec >= routeDurationSec;
        if (!totalArrived) allDone = false;

        const preDelay = Math.min(entry.preTravelDelaySec, Math.max(0, routeDurationSec - 1));
        const travelWindowSec = Math.max(routeDurationSec - preDelay, 1);
        const routeFraction =
          elapsedSimSec <= preDelay
            ? 0
            : Math.min(Math.max((elapsedSimSec - preDelay) / travelWindowSec, 0), 1);

        const arrived = routeFraction >= 1 || totalArrived;
        const remainingSec = arrived ? 0 : Math.max(1, Math.ceil(routeDurationSec - elapsedSimSec));
        const { pos, trailCoords } = evaluateRouteAtFraction(entry.geom, routeFraction);

        if (entry.marker) {
          entry.marker.setLatLng(pos);
          const nextStatusKey = arrived ? "arrived" : formatEta(remainingSec);
          if (nextStatusKey !== entry.lastStatusKey) {
            entry.lastStatusKey = nextStatusKey;
            const el = entry.marker.getElement();
            if (el) {
              const lbl = el.querySelector(".motion-marker-label");
              if (lbl) {
                lbl.textContent = buildMarkerLabel(entry.shortName, entry.type, arrived, remainingSec);
              }
              if (arrived) {
                el.querySelector(".motion-marker-outer")?.classList.add("motion-marker-arrived");
              }
            }
            entry.marker.setPopupContent(
              buildMarkerPopupHtml(
                entry.teamName,
                entry.incidentLabel,
                entry.type,
                arrived,
                remainingSec
              )
            );
          }

          if (arrived && !entry.arrived) {
            entry.arrived = true;
            onTeamArrivedRef.current?.(entry.teamId);
          }
        }
        if (entry.trail) {
          entry.trail.setLatLngs(trailCoords);
        }
      }
      return allDone;
    },
    [evaluateRouteAtFraction]
  );

  // Build animation markers and route polylines only when routes or layer toggles change
  useEffect(() => {
    const map = mapRef.current;
    const animLayer = animLayerRef.current;
    if (!map || !animLayer) return;

    animLayer.clearLayers();
    animMarkersRef.current.clear();

    if (animationRoutes.length === 0) return;

    const nowMs = Date.now();

    for (const route of animationRoutes) {
      if (route.pathCoords.length < 2) continue;

      const geom = buildRouteGeometry(route.pathCoords);
      const startPos = route.pathCoords[0];
      const shortName = route.teamName.split(" ")[0].toUpperCase();
      const incidentDisplay = route.incidentLabel || route.incidentId.toUpperCase();
      const routeDurationSec = Math.max(route.travelTimeSec || 60, 1);
      const elapsedSimSec = Math.max(0, (nowMs - route.startedAtMs) / 1000) * SIM_TIME_SCALE;
      const initialArrived = elapsedSimSec >= routeDurationSec;
      const initialRemaining = initialArrived
        ? 0
        : Math.max(1, Math.ceil(routeDurationSec - elapsedSimSec));
      const initialStatusKey = initialArrived ? "arrived" : formatEta(initialRemaining);

      let trail: L.Polyline | null = null;
      if (layers.routes) {
        // Ghost path showing the full planned route (faded)
        L.polyline(route.pathCoords, {
          color: route.color,
          weight: 2,
          opacity: 0.25,
          dashArray: "6 4",
        }).addTo(animLayer);

        // Trail polyline showing the path already traversed
        trail = L.polyline([startPos], {
          color: route.color,
          weight: 4,
          opacity: 0.9,
        }).addTo(animLayer);
      }

      let marker: L.Marker | null = null;
      if (layers.teams) {
        const teamObj = teams.find((t) => t.id === route.teamId);
        const icon = createTeamIcon(
          route.teamName,
          teamObj?.capabilities ?? [],
          buildMarkerLabel(shortName, route.type, initialArrived, initialRemaining),
          initialArrived
        );
        marker = L.marker([startPos[0], startPos[1]], {
          icon,
          zIndexOffset: 1000,
          interactive: true,
        })
          .bindPopup(
            buildMarkerPopupHtml(
              route.teamName,
              incidentDisplay,
              route.type,
              initialArrived,
              initialRemaining
            )
          )
          .addTo(animLayer);
      }

      animMarkersRef.current.set(`${route.teamId}-${route.incidentId}-${route.type}`, {
        teamId: route.teamId,
        teamName: route.teamName,
        shortName,
        incidentId: route.incidentId,
        incidentLabel: incidentDisplay,
        type: route.type,
        geom,
        travelTimeSec: routeDurationSec,
        startedAtMs: route.startedAtMs,
        preTravelDelaySec: route.preTravelDelaySec ?? 0,
        marker,
        trail,
        arrived: initialArrived,
        lastStatusKey: initialStatusKey,
      });
    }

    applyProgressToMarkers(nowMs);
  }, [
    animationRoutes,
    teams,
    layers.teams,
    layers.routes,
    buildRouteGeometry,
    createTeamIcon,
    applyProgressToMarkers,
  ]);

  // Animation loop: smoothly dispatch teams along assigned road routes synced with per-route startedAtMs
  useEffect(() => {
    if (animationRoutes.length === 0) {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
      return;
    }

    const doneInitially = applyProgressToMarkers(Date.now());
    if (doneInitially) {
      animFrameRef.current = null;
      return;
    }

    const tick = () => {
      const done = applyProgressToMarkers(Date.now());
      if (done) {
        animFrameRef.current = null;
        return;
      }
      animFrameRef.current = requestAnimationFrame(tick);
    };

    animFrameRef.current = requestAnimationFrame(tick);

    return () => {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
    };
  }, [animationRoutes, applyProgressToMarkers]);

  return (
    <div className="map-container">
      <style>{`
        .map-container .leaflet-top.leaflet-right {
          top: 16px;
          right: 16px;
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          gap: 6px;
        }

        .map-container .leaflet-control-zoom.leaflet-bar {
          background: rgba(15, 23, 42, 0.88);
          backdrop-filter: blur(16px) saturate(180%);
          -webkit-backdrop-filter: blur(16px) saturate(180%);
          border: 1px solid rgba(255, 255, 255, 0.1);
          border-radius: 12px;
          padding: 3px;
          display: flex;
          flex-direction: column;
          gap: 3px;
          box-shadow: 0 12px 30px -4px rgba(0, 0, 0, 0.45), 0 4px 12px -2px rgba(0, 0, 0, 0.25), inset 0 1px 0 rgba(255, 255, 255, 0.08);
          overflow: hidden;
          margin: 0;
        }

        .map-container .leaflet-control-zoom.leaflet-bar a {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 34px;
          height: 34px;
          line-height: 34px;
          background: rgba(30, 41, 59, 0.45);
          color: #cbd5e1;
          font-size: 16px;
          font-weight: 500;
          text-decoration: none;
          border: 1px solid rgba(255, 255, 255, 0.06);
          border-radius: 8px;
          transition: all 0.15s cubic-bezier(0.4, 0, 0.2, 1);
          cursor: pointer;
          user-select: none;
        }

        .map-container .leaflet-control-zoom.leaflet-bar a:hover {
          background: rgba(51, 65, 85, 0.7);
          border-color: rgba(255, 255, 255, 0.18);
          color: #38bdf8;
          transform: translateY(-1px);
          box-shadow: 0 3px 8px rgba(0, 0, 0, 0.25);
        }

        .map-container .leaflet-control-zoom.leaflet-bar a:active {
          background: rgba(15, 23, 42, 0.95);
          transform: translateY(0);
          color: #ffffff;
        }

        .map-container .leaflet-control-zoom.leaflet-bar a.leaflet-disabled {
          background: rgba(15, 23, 42, 0.4);
          color: #475569;
          cursor: not-allowed;
          border-color: rgba(255, 255, 255, 0.03);
          transform: none;
          box-shadow: none;
        }

        .map-container .leaflet-control-zoom.leaflet-bar a svg {
          display: block;
          stroke: currentColor;
          transition: stroke 0.15s ease;
        }
      `}</style>
      <div ref={containerRef} style={{ height: "100%", width: "100%" }} />
      <div className="map-legend">
        <strong>Map Legend (Synthetic Overlay)</strong>
        <div className="legend-item">
          <span className="dot dot-animated" style={{ background: "#ef4444" }} /> Critical Incident
        </div>
        <div className="legend-item">
          <span className="dot dot-animated" style={{ background: "#f97316" }} /> High Incident
        </div>
        <div className="legend-item">
          <span className="dot" style={{ background: "#eab308" }} /> Medium Incident
        </div>
        <div className="legend-item">
          <span className="dot" style={{ background: "#22c55e" }} /> Low Incident
        </div>
        <div className="legend-item">
          <span className="dot" style={{ background: "#3b82f6" }} /> Rescue Team
        </div>
        <div className="legend-item">
          <span className="dot" style={{ background: "#10b981" }} /> Shelter (Simulated)
        </div>
        <div className="legend-item">
          <span className="dot" style={{ background: "#38bdf8" }} /> OSM Road Segment
        </div>
        {animationRoutes.length > 0 && (
          <>
            <div className="legend-divider" />
            <div className="legend-item">
              <span className="dot dot-animated" style={{ background: "#22c55e" }} /> Team In Motion (Sim)
            </div>
            <div className="legend-item">
              <span className="dot dot-animated" style={{ background: "#a855f7" }} /> Team In Motion (Alloc)
            </div>
          </>
        )}
      </div>
    </div>
  );
}

import { memo, useEffect, useRef, useCallback } from "react";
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
  type: "simulation" | "allocation" | "return_to_base" | "shelter_run";
  travelTimeSec: number;
  startedAtMs: number;
  preTravelDelaySec?: number;
  shelterAction?: "drop_off" | "pickup_supplies";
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
  type: "simulation" | "allocation" | "return_to_base" | "shelter_run";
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
  type: "simulation" | "allocation" | "return_to_base" | "shelter_run",
  arrived: boolean,
  remainingSec: number
): string {
  if (type === "return_to_base") {
    return arrived ? `${shortName} · AT BASE` : `${shortName} · BASE ${formatEta(remainingSec)}`;
  }
  if (type === "shelter_run") {
    return arrived ? `${shortName} · AT SHELTER` : `${shortName} · SHELTER ${formatEta(remainingSec)}`;
  }
  return arrived ? `${shortName} · ARRIVED` : `${shortName} · ${formatEta(remainingSec)}`;
}

function buildMarkerPopupHtml(
  teamName: string,
  incidentLabel: string,
  type: "simulation" | "allocation" | "return_to_base" | "shelter_run",
  arrived: boolean,
  remainingSec: number
): string {
  if (type === "return_to_base") {
    return `<div class="tactical-popup">
      <div class="tp-header"><strong>${teamName}</strong><span class="tp-badge tp-badge-ok">${
      arrived ? "AT BASE" : `ETA ${formatEta(remainingSec)}`
    }</span></div>
      <div class="tp-row"><span>Mission</span><strong>${
        arrived ? "Available for next dispatch" : "Returning to Base"
      }</strong></div>
    </div>`;
  }
  if (type === "shelter_run") {
    return `<div class="tactical-popup">
      <div class="tp-header"><strong>${teamName}</strong><span class="tp-badge tp-badge-ok">${
      arrived ? "AT SHELTER" : `ETA ${formatEta(remainingSec)}`
    }</span></div>
      <div class="tp-row"><span>Shuttle</span><strong>${incidentLabel}</strong></div>
    </div>`;
  }
  const routeTag = type === "allocation" ? "Dispatched Route" : "Simulated Route";
  return `<div class="tactical-popup">
    <div class="tp-header"><strong>${teamName}</strong><span class="tp-badge ${
    arrived ? "tp-badge-ok" : "tp-badge-info"
  }">${arrived ? "ON SCENE" : `ETA ${formatEta(remainingSec)}`}</span></div>
    <div class="tp-row"><span>Target</span><strong>${incidentLabel}</strong></div>
    <div class="tp-row"><span>Mode</span><span>${routeTag}</span></div>
  </div>`;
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
  onToggleShelterAvailability?: (shelterId: string) => void;
  aomiFocusPin?: { lat: number; lon: number; label: string } | null;
  aomiRoute?: { pathCoords: [number, number][]; label: string } | null;
  onClearAomiPin?: () => void;
}

const URGENCY_COLORS: Record<string, string> = {
  critical: "#fb7185",
  high: "#fb923c",
  medium: "#facc15",
  low: "#34d399",
};

function getTeamVehicleSpec(teamName: string, capabilities: string[] = []): {
  svg: string;
  color: string;
  vehicleLabel: string;
} {
  const lowerName = teamName.toLowerCase();
  if (lowerName.includes("drone") || lowerName.includes("falcon")) {
    // Detailed Quadcopter Aerial Drone SVG
    return {
      vehicleLabel: "Aerial Drone",
      color: "#06b6d4",
      svg: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8 8l2.5 2.5M16 8l-2.5 2.5M8 16l2.5-2.5M16 16l-2.5-2.5"/><rect x="9.5" y="9.5" width="5" height="5" rx="1.2" fill="rgba(255,255,255,0.28)"/></svg>`,
    };
  }
  if (lowerName.includes("helicopter") || lowerName.includes("garuda")) {
    // Detailed Rescue Helicopter SVG
    return {
      vehicleLabel: "Rescue Helicopter",
      color: "#d97706",
      svg: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h16M11 6v3"/><path d="M7 10h8a4 4 0 0 1 4 4v1H6a2 2 0 0 1-2-2v-1a2 2 0 0 1 2-2z" fill="rgba(255,255,255,0.22)"/><path d="M19 13h3v-2M5 17h14M8 15v2m8-2v2"/></svg>`,
    };
  }
  if (capabilities.includes("boat_rescue") || lowerName.includes("boat") || lowerName.includes("swift-water")) {
    // Detailed Inflatable Rescue Raft / Swift-Water Boat SVG
    return {
      vehicleLabel: "Rescue Raft",
      color: "#0284c7",
      svg: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 14c1.5-3.5 4.5-6 9-6s7.5 2.5 9 6c-1.5 2-4.5 3-9 3s-7.5-1-9-3z" fill="rgba(255,255,255,0.22)"/><path d="M7 13.5h10M9 10.5l-3-3M15 10.5l3-3"/><path d="M2 19c2 1.2 4 1.2 6 0s4-1.2 6 0 4 1.2 6 0"/></svg>`,
    };
  }
  if (capabilities.includes("medical_aid") && !capabilities.includes("evacuation")) {
    // Detailed Ambulance SVG with lightbar, cab, wheels & medical cross
    return {
      vehicleLabel: "Ambulance",
      color: "#e11d48",
      svg: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h3v1.5H9z" fill="white"/><rect x="2" y="6" width="13" height="10" rx="1.5" fill="rgba(255,255,255,0.16)"/><path d="M15 9h4.2l2.3 3.2V16H15V9z" fill="rgba(255,255,255,0.22)"/><circle cx="6.5" cy="17.5" r="1.8" fill="#0f172a"/><circle cx="18" cy="17.5" r="1.8" fill="#0f172a"/><path d="M8.5 8.5v5M6 11h5" stroke-width="2.2"/></svg>`,
    };
  }
  if (capabilities.includes("food_water") || capabilities.includes("shelter") || lowerName.includes("relief")) {
    // Detailed Firetruck / Heavy Rescue Truck SVG with ladder & lightbar
    return {
      vehicleLabel: "Fire / Rescue Truck",
      color: "#ea580c",
      svg: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5h12M4 5V3.5M8 5V3.5M12 5V3.5"/><rect x="2" y="7" width="13" height="9" rx="1" fill="rgba(255,255,255,0.18)"/><path d="M15 8.5h4.5L22 12v4h-7V8.5z" fill="rgba(255,255,255,0.24)"/><path d="M5 10.5h7M5 13h4"/><circle cx="6" cy="17.5" r="1.8" fill="#0f172a"/><circle cx="18.5" cy="17.5" r="1.8" fill="#0f172a"/></svg>`,
    };
  }
  // Detailed 4x4 Recon SUV SVG with roof rack & lightbar
  return {
    vehicleLabel: "Recon 4x4",
    color: "#3b82f6",
    svg: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 6h9"/><path d="M4.5 11.5L7 7h8.5l2.5 4.5" fill="rgba(255,255,255,0.18)"/><rect x="2.5" y="11.5" width="19" height="5" rx="1.5" fill="rgba(255,255,255,0.22)"/><circle cx="7" cy="17.5" r="1.8" fill="#0f172a"/><circle cx="17" cy="17.5" r="1.8" fill="#0f172a"/></svg>`,
  };
}

function MapView({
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
  onToggleShelterAvailability,
  aomiFocusPin = null,
  aomiRoute = null,
  onClearAomiPin,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const animMarkersRef = useRef<Map<string, AnimatedRouteEntry>>(new Map());
  const animLayerRef = useRef<L.LayerGroup | null>(null);
  const lastTrailUpdateRef = useRef<number>(0);
  const allocatedPolylinesRef = useRef<
    Map<string, { poly: L.Polyline; assignment: AllocationAssignment; lastKey: string }>
  >(new Map());
  const onTeamArrivedRef = useRef(onTeamArrived);
  onTeamArrivedRef.current = onTeamArrived;
  const onToggleShelterRef = useRef(onToggleShelterAvailability);
  onToggleShelterRef.current = onToggleShelterAvailability;
  const onClearAomiPinRef = useRef(onClearAomiPin);
  onClearAomiPinRef.current = onClearAomiPin;
  const lastFlownAomiPinRef = useRef<string | null>(null);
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
      preferCanvas: true,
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
        ? "#fb7185"
        : edge.status === "degraded"
        ? "#fbbf24"
        : "#22d3ee";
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
        weight: 4.5,
        opacity: 0.85,
        interactive: false,
      }).addTo(groups.routes);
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
        opacity: 0.78,
        dashArray: "8 4",
        interactive: false,
      }).addTo(groups.routes);
      allocatedPolylinesRef.current.set(key, { poly, assignment: a, lastKey: statusKey });
    }

    if (activeRoute && activeRoute.reachable && activeRoute.path_coords.length > 0) {
      L.polyline(activeRoute.path_coords, {
        color: activeRoute.route_status === "detoured_or_delayed" ? "#facc15" : "#22c55e",
        weight: 5,
        opacity: 0.92,
        interactive: false,
      }).addTo(groups.routes);
    }

    if (aomiRoute && aomiRoute.pathCoords.length >= 2) {
      L.polyline(aomiRoute.pathCoords, {
        color: "#f472b6",
        weight: 5.5,
        opacity: 0.95,
        interactive: false,
      }).addTo(groups.routes);
    }

    if (aomiFocusPin) {
      const focusIcon = L.divIcon({
        className: "aomi-focus-wrapper",
        html: `<div class="incident-beacon incident-beacon--critical" style="--inc-color: #c084fc">
          <div class="incident-beacon-ring"></div>
          <div class="incident-beacon-core" style="background:#a855f7;">
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="white" stroke-width="2.5"><circle cx="12" cy="12" r="4"/></svg>
          </div>
          <div class="incident-beacon-tag" style="border-color:#c084fc;">AOMI · ${aomiFocusPin.label}</div>
        </div>`,
        iconSize: [140, 46],
        iconAnchor: [70, 18],
      });
      const focusMarker = L.marker([aomiFocusPin.lat, aomiFocusPin.lon], {
        icon: focusIcon,
        zIndexOffset: 950,
      }).addTo(groups.routes);
      focusMarker.bindPopup(
        `<div class="tactical-popup">
          <div class="tp-header"><strong>AOMI Marked Location</strong><span class="tp-badge tp-badge-info">PINNED</span></div>
          <div class="tp-row"><span>Place</span><strong>${aomiFocusPin.label}</strong></div>
          <div class="tp-row"><span>Coords</span><span>${aomiFocusPin.lat}, ${aomiFocusPin.lon}</span></div>
          <div style="margin-top:8px;">
            <button type="button" class="tp-btn tp-btn--danger" data-clear-aomi-pin="1" style="width:100%;">Remove Pin</button>
          </div>
        </div>`
      );
      focusMarker.on("popupopen", (ev) => {
        const el = ev.popup.getElement();
        const btn = el?.querySelector("[data-clear-aomi-pin]");
        if (btn) {
          btn.addEventListener("click", () => {
            onClearAomiPinRef.current?.();
            focusMarker.closePopup();
          });
        }
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRoute, allocationAssignments, simulationPreviewRoutes, aomiFocusPin, aomiRoute, layers.routes]);

  useEffect(() => {
    if (!aomiFocusPin) {
      lastFlownAomiPinRef.current = null;
      return;
    }
    const key = `${aomiFocusPin.lat.toFixed(5)}:${aomiFocusPin.lon.toFixed(5)}:${aomiFocusPin.label}`;
    if (lastFlownAomiPinRef.current !== key) {
      lastFlownAomiPinRef.current = key;
      mapRef.current?.flyTo([aomiFocusPin.lat, aomiFocusPin.lon], 16, { duration: 0.6 });
    }
  }, [aomiFocusPin]);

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

  // Render Shelters with proper Relief Camp / Tent + Medical Cross Symbol
  useEffect(() => {
    const groups = layerGroupsRef.current;
    if (!groups) return;
    groups.shelters.clearLayers();
    if (!layers.shelters) return;

    const shelterSvg = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"/><path d="M5 21V9l7-6 7 6v12"/><path d="M12 10v5M9.5 12.5h5"/></svg>`;

    for (const sh of shelters) {
      const isUnavailable = sh.availability === "unavailable";
      const pct = sh.capacity > 0 ? Math.round((sh.simulated_occupancy / sh.capacity) * 100) : 0;
      const icon = L.divIcon({
        className: "shelter-beacon-wrapper",
        html: `<div class="shelter-marker-outer${isUnavailable ? " shelter-marker-unavailable" : ""}">
          <div class="shelter-marker-dot">${shelterSvg}</div>
          <div class="shelter-marker-tag">${
            isUnavailable ? "UNAVAILABLE" : `${sh.simulated_occupancy}/${sh.capacity}`
          }</div>
        </div>`,
        iconSize: [70, 36],
        iconAnchor: [35, 12],
      });

      const marker = L.marker([sh.coordinates.lat, sh.coordinates.lon], {
        icon,
        zIndexOffset: 420,
      }).bindPopup(
        `<div class="tactical-popup">
          <div class="tp-header"><strong>${sh.name.replace(" (Simulated)", "")}</strong><span class="tp-badge ${
          isUnavailable ? "tp-badge-critical" : "tp-badge-ok"
        }">${isUnavailable ? "UNAVAILABLE" : `${pct}% FULL`}</span></div>
          <div class="tp-row"><span>Occupancy</span><strong>${sh.simulated_occupancy} / ${sh.capacity} (Simulated)</strong></div>
          <div class="tp-row"><span>Status</span><strong>${
            isUnavailable ? "Closed / Unavailable" : "Open for Drop-off &amp; Resupply"
          }</strong></div>
          <button type="button" class="tp-action-btn" data-shelter-toggle="${sh.id}">${
          isUnavailable ? "Mark Shelter Available" : "Mark Shelter Unavailable"
        }</button>
        </div>`
      );

      marker.on("popupopen", () => {
        const el = marker.getPopup()?.getElement();
        const btn = el?.querySelector(`[data-shelter-toggle="${sh.id}"]`);
        if (btn) {
          btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            onToggleShelterRef.current?.(sh.id);
            marker.closePopup();
          });
        }
      });

      marker.addTo(groups.shelters);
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
          `<div class="tactical-popup">
            <div class="tp-header"><strong>${team.name}</strong><span class="tp-badge ${
            isAvailable ? "tp-badge-ok" : "tp-badge-warn"
          }">${team.availability.toUpperCase()}</span></div>
            <div class="tp-row"><span>Vehicle</span><strong>${spec.vehicleLabel}</strong></div>
            <div class="tp-row"><span>Capacity</span><strong>${team.capacity} units</strong></div>
            <div class="tp-row"><span>Capabilities</span><span>${team.capabilities.join(", ")}</span></div>
          </div>`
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
      const capTagMap: Record<string, string> = {
        boat_rescue: "RAFT",
        medical_aid: "AMBULANCE",
        evacuation: "EVAC",
        food_water: "TRUCK",
        shelter: "TRUCK",
        assessment: "RECON",
      };
      const needTeamTag = capTagMap[inc.required_capability] ?? "RECON";

      const icon = L.divIcon({
        className: "incident-beacon-wrapper",
        html: `<div class="incident-beacon incident-beacon--${inc.urgency}${unverifiedCls}${resolvedCls}" style="--inc-color: ${color};${
          isResolved ? " opacity: 0.65;" : ""
        }">
          <div class="incident-beacon-ring"${isResolved ? ' style="animation:none;opacity:0;"' : ""}></div>
          <div class="incident-beacon-ring-secondary"${isResolved ? ' style="animation:none;opacity:0;"' : ""}></div>
          <div class="incident-beacon-core">${getBeaconSvg(inc.urgency)}</div>
          <div class="incident-beacon-tag">${inc.id.toUpperCase()} · ${badgeText}${
            isResolved ? "" : ` · ${needTeamTag}`
          }</div>
        </div>`,
        iconSize: [110, 46],
        iconAnchor: [55, 18],
      });

      L.marker([inc.coordinates.lat, inc.coordinates.lon], {
        icon,
        zIndexOffset: inc.urgency === "critical" ? 800 : inc.urgency === "high" ? 700 : 600,
      })
        .bindPopup(
          `<div class="tactical-popup">
            <div class="tp-header"><strong>${inc.id.toUpperCase()}</strong><span class="tp-badge tp-badge-${
            isResolved ? "ok" : inc.urgency
          }">${isResolved ? "RESOLVED" : inc.urgency.toUpperCase()}</span></div>
            <div class="tp-row"><span>Location</span><strong>${inc.location_hint}</strong></div>
            <div class="tp-row"><span>Needs Team</span><strong>${
              inc.recommended_team_tag || needTeamTag
            } (${inc.need_type})</strong></div>
            <div class="tp-row"><span>Verification</span><span>${inc.verification}</span></div>
            ${inc.ai_summary ? `<div class="tp-summary">${inc.ai_summary}</div>` : ""}
            <div class="tp-raw">${inc.original_message}</div>
          </div>`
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
      const shouldUpdateTrails = nowMs - lastTrailUpdateRef.current >= 65;
      if (shouldUpdateTrails) {
        lastTrailUpdateRef.current = nowMs;
      }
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
        if (entry.trail && (shouldUpdateTrails || arrived)) {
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
    const seenAnimTeams = new Set<string>();

    for (const route of animationRoutes) {
      if (route.pathCoords.length < 2) continue;
      if (seenAnimTeams.has(route.teamId)) continue;
      seenAnimTeams.add(route.teamId);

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
        // Full planned route (clearly visible for shelter_run, return_to_base, and allocation)
        const isShuttleOrReturn = route.type === "shelter_run" || route.type === "return_to_base";
        L.polyline(route.pathCoords, {
          color: route.color,
          weight: isShuttleOrReturn ? 4 : 3,
          opacity: isShuttleOrReturn ? 0.85 : 0.45,
          dashArray: "8 5",
          interactive: false,
        }).addTo(animLayer);

        // Trail polyline showing the path already traversed
        trail = L.polyline([startPos], {
          color: route.color,
          weight: 5,
          opacity: 0.95,
          interactive: false,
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
      <div ref={containerRef} className="map-leaflet-mount" />
      <div className="map-legend map-legend--compact">
        <div className="legend-title">Tactical Legend</div>
        <div className="legend-grid">
          <div className="legend-item">
            <span className="dot dot-animated" style={{ background: "#fb7185" }} /> Critical
          </div>
          <div className="legend-item">
            <span className="dot dot-animated" style={{ background: "#fb923c" }} /> High
          </div>
          <div className="legend-item">
            <span className="dot" style={{ background: "#facc15" }} /> Medium
          </div>
          <div className="legend-item">
            <span className="dot" style={{ background: "#34d399" }} /> Shelter / Low
          </div>
          <div className="legend-item">
            <span className="dot" style={{ background: "#0284c7" }} /> Raft
          </div>
          <div className="legend-item">
            <span className="dot" style={{ background: "#e11d48" }} /> Ambulance
          </div>
          <div className="legend-item">
            <span className="dot" style={{ background: "#ea580c" }} /> Rescue Truck
          </div>
          <div className="legend-item">
            <span className="dot" style={{ background: "#64748b" }} /> Busy / Recon
          </div>
          <div className="legend-item">
            <span className="legend-line" style={{ background: "#22c55e" }} /> Sim Open
          </div>
          <div className="legend-item">
            <span className="legend-line" style={{ background: "#a855f7" }} /> Dispatched
          </div>
        </div>
      </div>
    </div>
  );
}

export default memo(MapView);

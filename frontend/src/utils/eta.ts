import type { AllocationAssignment, Incident, RescueTeam } from "../types/domain";

/**
 * Simulation playback speed relative to modelled travel time:
 * 1 real-time second advances 60 simulated seconds (1 simulated minute per second),
 * so a 15-30 min modelled dispatch ticks down 1 min every second and completes in 15-30s.
 */
export const SIM_TIME_SCALE = 60;

export interface ActiveDispatchLeg {
  teamId: string;
  teamName: string;
  incidentId: string;
  incidentLabel: string;
  kind: "incident" | "return_to_base" | "shelter_run";
  shelterAction?: "drop_off" | "pickup_supplies";
  shelterId?: string;
  returnTarget?: {
    kind: "incident" | "base";
    incidentId: string;
    incidentLabel: string;
    coords: { lat: number; lon: number };
  };
  pathCoords: [number, number][];
  travelTimeSec: number;
  startedAtMs: number;
  busyWaitSec?: number;
  bufferSec?: number;
  routeTravelTimeSec?: number;
  teamStatusAtAssign?: "available" | "engaged";
}

export interface AssignmentDispatchState {
  teamId: string;
  incidentId: string;
  kind: "incident" | "return_to_base" | "shelter_run";
  totalEtaSec: number;
  remainingEtaSec: number;
  progress: number; // 0..1
  arrived: boolean;
}

/** Evaluate a leg's current [lat, lon] coordinate at `nowMs`. */
export function evaluateLegPosition(leg: ActiveDispatchLeg, nowMs: number): [number, number] {
  const pts = leg.pathCoords;
  if (pts.length === 0) return [0, 0];
  if (pts.length === 1) return pts[0];

  const elapsedSimSec = Math.max(0, (nowMs - leg.startedAtMs) / 1000) * SIM_TIME_SCALE;
  const totalSec = Math.max(leg.travelTimeSec || 60, 1);
  const preDelay = Math.min((leg.busyWaitSec ?? 0) + (leg.bufferSec ?? 0), Math.max(0, totalSec - 1));
  const travelWindow = Math.max(totalSec - preDelay, 1);
  const fraction =
    elapsedSimSec <= preDelay
      ? 0
      : Math.min(Math.max((elapsedSimSec - preDelay) / travelWindow, 0), 1);

  if (fraction <= 0) return pts[0];
  if (fraction >= 1) return pts[pts.length - 1];

  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const totalDist = cum[cum.length - 1] || 0;
  if (totalDist === 0) return pts[0];

  const target = fraction * totalDist;
  for (let i = 1; i < cum.length; i++) {
    if (cum[i] >= target) {
      const segLen = cum[i] - cum[i - 1];
      const f = segLen > 0 ? (target - cum[i - 1]) / segLen : 0;
      return [
        pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f,
        pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f,
      ];
    }
  }
  return pts[pts.length - 1];
}

export function getAssignmentKey(teamId: string, incidentId: string): string {
  return `${teamId}::${incidentId}`;
}

/** Format a remaining ETA duration strictly in minutes (e.g. "18 min", "1 hr 10 min"). */
export function formatEta(seconds: number): string {
  const mins = Math.max(1, Math.ceil(seconds / 60));
  return formatMinutes(mins);
}

/** Format any duration strictly in minutes (e.g. "0 min", "18 min", "1 hr 10 min"). */
export function formatDuration(seconds: number): string {
  if (seconds <= 0) return "0 min";
  const mins = Math.max(1, Math.round(seconds / 60));
  return formatMinutes(mins);
}

function formatMinutes(totalMins: number): string {
  if (totalMins >= 60) {
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    return m > 0 ? `${h} hr ${m} min` : `${h} hr`;
  }
  return `${totalMins} min`;
}

/** Compute live per-leg progress, remaining ETA, and arrival status from each leg's start time. */
export function computeLegDispatchStates(
  legs: ActiveDispatchLeg[],
  nowMs: number
): Record<string, AssignmentDispatchState> {
  const result: Record<string, AssignmentDispatchState> = {};

  for (const leg of legs) {
    const key = getAssignmentKey(leg.teamId, leg.incidentId);
    const totalEtaSec = leg.travelTimeSec;
    if (totalEtaSec <= 0) {
      result[key] = {
        teamId: leg.teamId,
        incidentId: leg.incidentId,
        kind: leg.kind,
        totalEtaSec: 0,
        remainingEtaSec: 0,
        progress: 1,
        arrived: true,
      };
      continue;
    }

    const elapsedSimSec = Math.max(0, (nowMs - leg.startedAtMs) / 1000) * SIM_TIME_SCALE;
    const progress = Math.min(Math.max(elapsedSimSec / totalEtaSec, 0), 1);
    const arrived = progress >= 1;
    const remainingEtaSec = arrived ? 0 : Math.max(1, Math.ceil(totalEtaSec - elapsedSimSec));

    result[key] = {
      teamId: leg.teamId,
      incidentId: leg.incidentId,
      kind: leg.kind,
      totalEtaSec,
      remainingEtaSec,
      progress,
      arrived,
    };
  }

  return result;
}

/** Convert an AllocationAssignment into an ActiveDispatchLeg starting at startedAtMs. */
export function assignmentToDispatchLeg(
  a: AllocationAssignment,
  startedAtMs: number
): ActiveDispatchLeg {
  return {
    teamId: a.team_id,
    teamName: a.team_name,
    incidentId: a.incident_id,
    incidentLabel: a.incident_label,
    kind: "incident",
    pathCoords: a.path_coords as [number, number][],
    travelTimeSec: a.travel_time_sec || 900,
    startedAtMs,
    busyWaitSec: a.busy_wait_sec,
    bufferSec: a.buffer_sec,
    routeTravelTimeSec: a.route_travel_time_sec,
    teamStatusAtAssign: a.team_status_at_assign,
  };
}

export interface TeamOperationalStatus {
  label: string;
  badgeCls: string;
  arrivedIncidentIds: string[];
}

/**
 * Single centralized source of truth for deriving a team's live operational status
 * from scenario state (`team`, `incidents`) + active playback legs (`dispatchLegs`).
 */
export function getTeamOperationalStatus(params: {
  team: RescueTeam;
  incidents: Incident[];
  dispatchLegs: ActiveDispatchLeg[];
  assignmentDispatchStates: Record<string, AssignmentDispatchState>;
  motionState?: string;
}): TeamOperationalStatus {
  const { team, incidents, dispatchLegs, assignmentDispatchStates, motionState } = params;
  const resolvedIds = new Set(
    incidents.filter((i) => i.status === "resolved").map((i) => i.id)
  );
  const teamLegs = dispatchLegs.filter((l) => l.teamId === team.id);
  const shelterLeg = teamLegs.find((l) => l.kind === "shelter_run");
  const returnLeg = teamLegs.find((l) => l.kind === "return_to_base");
  const activeIncidentLegs = teamLegs.filter(
    (l) => l.kind === "incident" && !resolvedIds.has(l.incidentId)
  );

  const shelterState = shelterLeg
    ? assignmentDispatchStates[getAssignmentKey(shelterLeg.teamId, shelterLeg.incidentId)]
    : undefined;
  const returnState = returnLeg
    ? assignmentDispatchStates[getAssignmentKey(returnLeg.teamId, returnLeg.incidentId)]
    : undefined;
  const incidentStates = activeIncidentLegs
    .map((l) => assignmentDispatchStates[getAssignmentKey(l.teamId, l.incidentId)])
    .filter((s): s is AssignmentDispatchState => Boolean(s));

  if (shelterLeg && shelterState) {
    if (shelterState.arrived) {
      return { label: "AT SHELTER", badgeCls: "badge-ok", arrivedIncidentIds: [] };
    }
    return {
      label: `TO SHELTER · ${formatEta(shelterState.remainingEtaSec)}`,
      badgeCls: "badge-warn",
      arrivedIncidentIds: [],
    };
  }

  if (returnState) {
    if (returnState.arrived || motionState === "at_base") {
      return { label: "AT BASE", badgeCls: "badge-ok", arrivedIncidentIds: [] };
    }
    return {
      label: `TO BASE · ${formatEta(returnState.remainingEtaSec)}`,
      badgeCls: "badge-warn",
      arrivedIncidentIds: [],
    };
  }

  if (activeIncidentLegs.length > 0) {
    const enRouteStates = incidentStates.filter((s) => !s.arrived);
    const allArrived =
      (incidentStates.length > 0 && enRouteStates.length === 0) || motionState === "arrived";
    if (allArrived) {
      const arrivedIds = activeIncidentLegs.map((l) => l.incidentId);
      const incList = arrivedIds.map((id) => id.toUpperCase()).join(", ");
      return {
        label: `ARRIVED (${incList})`,
        badgeCls: "badge-ok",
        arrivedIncidentIds: arrivedIds,
      };
    }
    if (enRouteStates.length > 0) {
      const nextState = enRouteStates.reduce((best, s) =>
        s.remainingEtaSec < best.remainingEtaSec ? s : best
      );
      return {
        label: `EN ROUTE → ${nextState.incidentId.toUpperCase()} · ${formatEta(
          nextState.remainingEtaSec
        )}`,
        badgeCls: "badge-critical",
        arrivedIncidentIds: [],
      };
    }
  }

  const pendingAssigned = team.assigned_incident_ids.filter((id) => !resolvedIds.has(id));
  if (pendingAssigned.length > 0) {
    return {
      label: `ASSIGNED (${pendingAssigned.map((id) => id.toUpperCase()).join(", ")})`,
      badgeCls: "badge-info",
      arrivedIncidentIds: [],
    };
  }

  if (team.availability !== "available") {
    const busyLabel =
      team.busy_remaining_sec && team.busy_remaining_sec > 0
        ? `BUSY · ${formatEta(team.busy_remaining_sec)} free`
        : team.availability.toUpperCase();
    return { label: busyLabel, badgeCls: "badge-warn", arrivedIncidentIds: [] };
  }

  return { label: "AT BASE", badgeCls: "badge-ok", arrivedIncidentIds: [] };
}

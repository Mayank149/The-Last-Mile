import type { AllocationAssignment } from "../types/domain";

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
  kind: "incident" | "return_to_base";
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
  kind: "incident" | "return_to_base";
  totalEtaSec: number;
  remainingEtaSec: number;
  progress: number; // 0..1
  arrived: boolean;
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

import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  AlertTriangle,
  Bot,
  Building2,
  CheckCircle2,
  Flame,
  Layers,
  MapPin,
  Navigation,
  Route,
  Send,
  Sparkles,
  Square,
  Users,
  Waypoints,
  X,
} from "lucide-react";
import { sendAomiMessage } from "../../api/client";
import { formatDuration } from "../../utils/eta";
import InfoButton from "../InfoButton";
import MapView, { type AnimationRoute } from "../MapView";
import type {
  AllocationAssignment,
  AomiChatResponse,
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
import type { AssignmentDispatchState } from "../../utils/eta";

interface AomiTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  rawCommand?: string;
  critique?: AomiChatResponse["critique"];
  suggestedAlternative?: AomiChatResponse["suggested_alternative"];
  mapFocus?: AomiChatResponse["map_focus"];
  mapRoute?: AomiChatResponse["map_route"];
}

interface AomiWorkspaceProps {
  bbox: { north: number; south: number; east: number; west: number };
  roads: RoadEdge[];
  incidents: Incident[];
  teams: RescueTeam[];
  shelters: Shelter[];
  zones: ZoneDefinition[];
  zoneGaps: ZoneGapAssessment[];
  allocationAssignments: AllocationAssignment[];
  assignmentDispatchStates: Record<string, AssignmentDispatchState>;
  animationRoutes: AnimationRoute[];
  simulationPreviewRoutes: RouteComparison[];
  selectedRoad: RoadEdge | null;
  onSelectRoad: (edge: RoadEdge | null) => void;
  onDisruptRoad: (status: RoadStatus) => void;
  onToggleShelterAvailability: (shelterId: string) => void;
  teamPositions?: Record<string, Coordinates>;
  onStateChangedByAomi: (info: {
    intent: string;
    dispatchAction?: AomiChatResponse["dispatch_action"];
    resolveAction?: AomiChatResponse["resolve_action"];
    returnToBaseAction?: AomiChatResponse["return_to_base_action"];
  }) => Promise<void>;
  layers: {
    roads: boolean;
    routes: boolean;
    incidents: boolean;
    teams: boolean;
    shelters: boolean;
    zones: boolean;
  };
  onToggleLayer: (key: keyof AomiWorkspaceProps["layers"]) => void;
  onTeamArrived: (teamId: string) => void;
}

const QUICK_PROMPTS = [
  "Give me an operational status briefing",
  "Which roads are blocked or degraded?",
  "Find optimal path from Bravo to INC-101",
  "Where is Sony World Junction on the map?",
  "Assign Delta to INC-102",
  "Show coverage gaps and underserved zones",
];

const LAYER_ITEMS = [
  { key: "roads", label: "Roads", icon: Waypoints, activeColor: "#94a3b8" },
  { key: "routes", label: "Routes", icon: Route, activeColor: "#e2e8f0" },
  { key: "incidents", label: "Incidents", icon: Flame, activeColor: "#ef4444" },
  { key: "teams", label: "Teams", icon: Users, activeColor: "#10b981" },
  { key: "shelters", label: "Shelters", icon: Building2, activeColor: "#34d399" },
  { key: "zones", label: "Zones", icon: Square, activeColor: "#f59e0b" },
] as const;

function renderFormattedLine(line: string): React.ReactNode {
  const parts = line.split(/(\*\*.*?\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={i} className="aomi-inline-strong">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

function AomiChatInput({
  sending,
  onSend,
}: {
  sending: boolean;
  onSend: (text: string) => void;
}) {
  const [input, setInput] = useState("");
  return (
    <form
      className="aomi-input-bar"
      onSubmit={(e) => {
        e.preventDefault();
        const trimmed = input.trim();
        if (!trimmed || sending) return;
        setInput("");
        onSend(trimmed);
      }}
    >
      <input
        type="text"
        className="form-input"
        placeholder="Ask AOMI about roads, routes, incidents, teams, or issue a command..."
        value={input}
        onChange={(e) => setInput(e.target.value)}
        disabled={sending}
      />
      <button type="submit" className="btn btn-primary" disabled={sending || !input.trim()}>
        <Send size={14} />
        <span>{sending ? "..." : "Send"}</span>
      </button>
    </form>
  );
}

export default function AomiWorkspace({
  bbox,
  roads,
  incidents,
  teams,
  shelters,
  zones,
  zoneGaps,
  allocationAssignments,
  assignmentDispatchStates,
  animationRoutes,
  simulationPreviewRoutes,
  selectedRoad,
  onSelectRoad,
  onDisruptRoad,
  onToggleShelterAvailability,
  teamPositions,
  onStateChangedByAomi,
  layers,
  onToggleLayer,
  onTeamArrived,
}: AomiWorkspaceProps) {
  const [turns, setTurns] = useState<AomiTurn[]>([
    {
      id: "welcome",
      role: "assistant",
      content:
        "Hello, I am **AOMI** (Advanced Operational Management Intelligence). I have live visibility into all roads, incidents, rescue teams, shelters, and coverage gaps in Koramangala & Ejipura.\n\nAsk me to locate landmarks, compute optimal paths, block/degrade roads, or assign teams—and I will warn you if a decision looks suboptimal or risky.",
    },
  ]);
  const [sending, setSending] = useState(false);
  const [focusPin, setFocusPin] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [aomiRoute, setAomiRoute] = useState<{
    pathCoords: [number, number][];
    label: string;
    teamId?: string;
  } | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns]);

  // Clear AOMI route automatically once the associated unit arrives at its destination
  useEffect(() => {
    if (!aomiRoute?.teamId) return;
    const teamStates = Object.values(assignmentDispatchStates).filter(
      (s) => s.teamId === aomiRoute.teamId
    );
    if (teamStates.length > 0 && teamStates.every((s) => s.arrived)) {
      setAomiRoute(null);
    }
  }, [aomiRoute, assignmentDispatchStates]);

  async function handleSend(text: string, force = false) {
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    const userTurn: AomiTurn = {
      id: `u-${Date.now()}`,
      role: "user",
      content: force ? `${trimmed} (Override Confirmed)` : trimmed,
    };
    setTurns((prev) => [...prev, userTurn]);
    setSending(true);

    try {
      const history = turns.slice(-6).map((t) => ({ role: t.role, content: t.content }));
      const res = await sendAomiMessage(trimmed, history, force, teamPositions);

      if (res.map_focus) {
        setFocusPin(res.map_focus);
      }
      if (res.map_route) {
        const trackedTeamId =
          res.dispatch_action?.team_id ?? res.return_to_base_action?.team_id;
        setAomiRoute({
          pathCoords: res.map_route.path_coords,
          label: `${res.map_route.origin_label} → ${res.map_route.destination_label}`,
          teamId: trackedTeamId,
        });
      }
      if (res.state_changed || res.dispatch_action || res.resolve_action || res.return_to_base_action) {
        void onStateChangedByAomi({
          intent: res.intent,
          dispatchAction: res.dispatch_action,
          resolveAction: res.resolve_action,
          returnToBaseAction: res.return_to_base_action,
        });
      }

      const botTurn: AomiTurn = {
        id: `a-${Date.now()}`,
        role: "assistant",
        content: res.reply,
        rawCommand: trimmed,
        critique: res.critique,
        suggestedAlternative: res.suggested_alternative,
        mapFocus: res.map_focus,
        mapRoute: res.map_route,
      };
      setTurns((prev) => [...prev, botTurn]);
    } catch (err) {
      setTurns((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: "assistant",
          content: `AOMI encountered an error: ${err instanceof Error ? err.message : "Request failed"}`,
        },
      ]);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="workspace-container aomi-workspace">
      <div className="workspace-header">
        <div>
          <span className="workspace-kicker">AOMI AI COPILOT</span>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <h2 className="workspace-title">AOMI — Advanced Operational Management Intelligence</h2>
            <InfoButton
              title="AOMI Operations Copilot"
              summary="AOMI is an independent conversational assistant with full read/write access to the Koramangala & Ejipura flood scenario and interactive map."
              steps={[
                "Ask about blocked roads, active incidents, team status, shelter occupancy, or coverage gaps.",
                "Ask AOMI to mark locations ('Where is Sony World?') or compute optimal paths ('Path from Bravo to INC-101').",
                "Instruct AOMI to block roads or assign teams—AOMI will critique risky/mismatched decisions and suggest better alternatives.",
              ]}
            />
          </div>
          <p className="workspace-subtitle">
            Live situational Q&amp;A, map marking, optimal routing, command execution, and decision critique
          </p>
        </div>
      </div>

      <div className="aomi-split-grid">
        {/* Left: Chat & Decision Critique Panel */}
        <div className="cmd-card aomi-chat-panel">
          <div className="aomi-chat-header">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Bot size={18} style={{ color: "#38bdf8" }} />
              <strong>AOMI Command Channel</strong>
            </div>
            <span className="badge badge-info">LIVE CONTEXT</span>
          </div>

          <div className="aomi-quick-chips">
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                className="chip chip-sample"
                onClick={() => void handleSend(q)}
                disabled={sending}
              >
                <Sparkles size={11} />
                <span>{q}</span>
              </button>
            ))}
          </div>

          <div className="aomi-messages-scroll">
            {turns.map((turn) => (
              <div
                key={turn.id}
                className={`aomi-bubble ${turn.role === "user" ? "aomi-bubble--user" : "aomi-bubble--bot"}`}
              >
                <div className="aomi-bubble-meta">
                  <strong>{turn.role === "user" ? "Coordinator" : "AOMI"}</strong>
                </div>
                <div className="aomi-bubble-text">
                  {turn.content.split("\n").map((line, idx) => {
                    const trimmed = line.trim();
                    if (!trimmed) {
                      return <div key={idx} className="aomi-line-spacer" />;
                    }
                    const isBullet = /^[-•*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed);
                    return (
                      <div
                        key={idx}
                        className={`aomi-text-line ${isBullet ? "aomi-text-line--bullet" : ""}`}
                      >
                        {renderFormattedLine(line)}
                      </div>
                    );
                  })}
                </div>

                {turn.mapFocus && (
                  <div className="aomi-action-pill">
                    <MapPin size={12} /> Marked <strong>{turn.mapFocus.label}</strong> on map
                  </div>
                )}

                {turn.mapRoute && (
                  <div className="aomi-action-pill">
                    <Navigation size={12} /> Route drawn:{" "}
                    <strong>
                      {turn.mapRoute.origin_label} → {turn.mapRoute.destination_label}
                    </strong>{" "}
                    ({Math.round(turn.mapRoute.travel_time_sec)}s)
                  </div>
                )}

                {turn.critique && (
                  <div className="aomi-critique-card">
                    <div className="aomi-critique-title">
                      <AlertTriangle size={14} />
                      <span>{turn.critique.title}</span>
                    </div>
                    <p>{turn.critique.reason}</p>
                    <p style={{ color: "#7dd3fc" }}>
                      <strong>Recommendation:</strong> {turn.critique.recommendation}
                    </p>
                    <div className="aomi-critique-actions">
                      {turn.suggestedAlternative && (
                        <button
                          type="button"
                          className="btn btn-xs btn-primary"
                          disabled={sending}
                          onClick={() => void handleSend(turn.suggestedAlternative!.message)}
                        >
                          <CheckCircle2 size={12} />
                          <span>{turn.suggestedAlternative.label}</span>
                        </button>
                      )}
                      {turn.rawCommand && turn.critique.severity !== "critical" && (
                        <button
                          type="button"
                          className="btn btn-xs btn-secondary"
                          disabled={sending}
                          onClick={() => void handleSend(turn.rawCommand!, true)}
                        >
                          Override &amp; Execute Anyway
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>

          <AomiChatInput sending={sending} onSend={(text) => void handleSend(text)} />
        </div>

        {/* Right: Dedicated Map View with Command Cockpit Controls & AOMI Markers */}
        <div className="cmd-card aomi-map-panel">
          {/* Layer Toolbar & Active Pin/Route Controls (matches Command Cockpit) */}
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

            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              {focusPin && (
                <div className="cockpit-route-pill">
                  <span>
                    <MapPin size={11} style={{ display: "inline", marginRight: 4, verticalAlign: "-1px" }} />
                    <strong>{focusPin.label}</strong>
                  </span>
                  <button
                    type="button"
                    className="pill-clear-btn"
                    onClick={() => setFocusPin(null)}
                    title="Remove AOMI map pin"
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
              {aomiRoute && (
                <div className="cockpit-route-pill">
                  <span>
                    <Navigation size={11} style={{ display: "inline", marginRight: 4, verticalAlign: "-1px" }} />
                    <strong>{aomiRoute.label}</strong>
                  </span>
                  <button
                    type="button"
                    className="pill-clear-btn"
                    onClick={() => setAomiRoute(null)}
                    title="Clear AOMI route"
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Floating Road Disruption Card when a road is clicked (matches Command Cockpit) */}
          {selectedRoad && (
            <div className="cockpit-road-popover">
              <div className="floating-card-header">
                <div>
                  <h4 className="floating-road-name">{selectedRoad.name || "Unnamed Segment"}</h4>
                  <span className="floating-road-type">{selectedRoad.road_type}</span>
                </div>
                <button
                  type="button"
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
                  type="button"
                  className={`btn btn-xs ${
                    selectedRoad.status === "open" ? "btn-ok active" : "btn-secondary"
                  }`}
                  onClick={() => onDisruptRoad("open")}
                >
                  Open
                </button>
                <button
                  type="button"
                  className={`btn btn-xs ${
                    selectedRoad.status === "degraded" ? "btn-warn active" : "btn-secondary"
                  }`}
                  onClick={() => onDisruptRoad("degraded")}
                >
                  Degrade (3x)
                </button>
                <button
                  type="button"
                  className={`btn btn-xs ${
                    selectedRoad.status === "blocked" ? "btn-critical active" : "btn-secondary"
                  }`}
                  onClick={() => onDisruptRoad("blocked")}
                >
                  Block
                </button>
              </div>
            </div>
          )}

          <div className="cockpit-map-canvas">
            <MapView
              bbox={bbox}
              roads={roads}
              incidents={incidents}
              teams={teams}
              shelters={shelters}
              zones={zones}
              zoneGaps={zoneGaps}
              allocationAssignments={allocationAssignments}
              assignmentDispatchStates={assignmentDispatchStates}
              activeRoute={null}
              selectedRoadId={selectedRoad?.id ?? null}
              onSelectRoad={(edge) => onSelectRoad(edge)}
              pickingLocation={false}
              onPickLocation={(_c: Coordinates) => {}}
              layers={layers}
              animationRoutes={animationRoutes}
              simulationPreviewRoutes={simulationPreviewRoutes}
              onTeamArrived={onTeamArrived}
              onToggleShelterAvailability={onToggleShelterAvailability}
              aomiFocusPin={focusPin}
              aomiRoute={aomiRoute}
              onClearAomiPin={() => setFocusPin(null)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

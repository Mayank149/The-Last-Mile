import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Bot, CheckCircle2, MapPin, Navigation, Send, Sparkles } from "lucide-react";
import { sendAomiMessage } from "../../api/client";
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
  onStateChangedByAomi: () => Promise<void>;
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
  onToggleShelterAvailability,
  onStateChangedByAomi,
  layers,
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
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [focusPin, setFocusPin] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [aomiRoute, setAomiRoute] = useState<{ pathCoords: [number, number][]; label: string } | null>(
    null
  );
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns]);

  async function handleSend(text: string, force = false) {
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    const userTurn: AomiTurn = {
      id: `u-${Date.now()}`,
      role: "user",
      content: force ? `${trimmed} (Override Confirmed)` : trimmed,
    };
    setTurns((prev) => [...prev, userTurn]);
    if (!force) setInput("");
    setSending(true);

    try {
      const history = turns.slice(-6).map((t) => ({ role: t.role, content: t.content }));
      const res = await sendAomiMessage(trimmed, history, force);

      if (res.map_focus) {
        setFocusPin(res.map_focus);
      }
      if (res.map_route) {
        setAomiRoute({
          pathCoords: res.map_route.path_coords,
          label: `${res.map_route.origin_label} → ${res.map_route.destination_label}`,
        });
      }
      if (res.state_changed) {
        await onStateChangedByAomi();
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
                  {turn.content.split("\n").map((line, idx) => (
                    <div key={idx} style={{ minHeight: line ? undefined : 6 }}>
                      {line.replace(/\*\*(.*?)\*\*/g, "$1")}
                    </div>
                  ))}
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

          <form
            className="aomi-input-bar"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend(input);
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
        </div>

        {/* Right: Dedicated Map View with AOMI Markers & Routes */}
        <div className="cmd-card aomi-map-panel">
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
          />
        </div>
      </div>
    </div>
  );
}

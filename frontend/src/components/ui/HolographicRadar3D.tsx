import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Compass, Maximize2, RotateCw, X } from "lucide-react";
import type { Incident, RescueTeam, Shelter } from "../../types/domain";

interface HolographicRadar3DProps {
  bbox: { north: number; south: number; east: number; west: number };
  incidents: Incident[];
  teams: RescueTeam[];
  shelters: Shelter[];
  onSelectIncidentFilter?: (urgency: Incident["urgency"]) => void;
}

interface ProjectedBlip {
  id: string;
  kind: "incident" | "team" | "shelter";
  label: string;
  sub: string;
  color: string;
  sx: number;
  sy: number;
  topY: number;
  depth: number;
  urgency?: Incident["urgency"];
  available?: boolean;
}

interface RadarEntity {
  id: string;
  kind: "incident" | "team" | "shelter";
  label: string;
  sub: string;
  color: string;
  nx: number;
  nz: number;
  height: number;
  urgency?: Incident["urgency"];
  available?: boolean;
}

const URGENCY_HEX: Record<Incident["urgency"], string> = {
  critical: "#fb7185",
  high: "#fb923c",
  medium: "#facc15",
  low: "#34d399",
};

/**
 * Interactive 3D projected holographic sector scanner.
 * Bounded strictly inside its frame container so it never displaces sibling cards.
 */
export default function HolographicRadar3D({
  bbox,
  incidents,
  teams,
  shelters,
  onSelectIncidentFilter,
}: HolographicRadar3DProps) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const modalFrameRef = useRef<HTMLDivElement | null>(null);
  const modalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [autoOrbit, setAutoOrbit] = useState(true);
  const [isEnlarged, setIsEnlarged] = useState(false);
  const [hovered, setHovered] = useState<ProjectedBlip | null>(null);
  const [selectedEntity, setSelectedEntity] = useState<ProjectedBlip | null>(null);

  const yawRef = useRef(0.55);
  const pitchRef = useRef(0.58);
  const draggingRef = useRef(false);
  const lastPtrRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const blipsRef = useRef<ProjectedBlip[]>([]);

  const entities: RadarEntity[] = useMemo(() => {
    const lonSpan = Math.max(0.0001, bbox.east - bbox.west);
    const latSpan = Math.max(0.0001, bbox.north - bbox.south);
    const norm = (lat: number, lon: number) => ({
      nx: ((lon - bbox.west) / lonSpan - 0.5) * 1.7,
      nz: ((lat - bbox.south) / latSpan - 0.5) * -1.7,
    });

    const incItems: RadarEntity[] = incidents
      .filter((i) => i.coordinates !== null && i.status !== "resolved")
      .map((i) => {
        const { nx, nz } = norm(i.coordinates!.lat, i.coordinates!.lon);
        const height =
          i.urgency === "critical"
            ? 0.62
            : i.urgency === "high"
            ? 0.46
            : i.urgency === "medium"
            ? 0.32
            : 0.22;
        return {
          id: i.id.toUpperCase(),
          kind: "incident",
          label: `${i.id.toUpperCase()} · ${i.urgency.toUpperCase()}`,
          sub: `${i.incident_type.replace(/_/g, " ")} · ${i.location_hint}`,
          color: URGENCY_HEX[i.urgency],
          nx,
          nz,
          height,
          urgency: i.urgency,
        };
      });

    const teamItems: RadarEntity[] = teams.map((t) => {
      const { nx, nz } = norm(t.coordinates.lat, t.coordinates.lon);
      return {
        id: t.id,
        kind: "team",
        label: t.name.split(" ")[0].toUpperCase(),
        sub: `${t.availability.toUpperCase()} · Cap ${t.capacity}`,
        color: t.availability === "available" ? "#22d3ee" : "#a855f7",
        nx,
        nz,
        height: 0.3,
      };
    });

    const shelterItems: RadarEntity[] = shelters.map((s) => {
      const { nx, nz } = norm(s.coordinates.lat, s.coordinates.lon);
      const isAvailable = s.availability !== "unavailable";
      return {
        id: s.id,
        kind: "shelter",
        label: s.name.replace(" (Simulated)", ""),
        sub: `${isAvailable ? "AVAILABLE" : "UNAVAILABLE"} · ${s.simulated_occupancy}/${s.capacity} occupied`,
        color: isAvailable ? "#34d399" : "#ef4444",
        nx,
        nz,
        height: isAvailable ? 0.18 : 0.24,
        available: isAvailable,
      };
    });

    return [...incItems, ...teamItems, ...shelterItems];
  }, [bbox, incidents, teams, shelters]);

  useEffect(() => {
    const canvas = isEnlarged ? modalCanvasRef.current : canvasRef.current;
    const frame = isEnlarged ? modalFrameRef.current : frameRef.current;
    if (!canvas || !frame) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let sweep = 0;

    const project = (x: number, y: number, z: number, w: number, h: number) => {
      const yaw = yawRef.current;
      const pitch = pitchRef.current;

      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const x1 = x * cosY - z * sinY;
      const z1 = x * sinY + z * cosY;

      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);
      const y2 = y * cosP - z1 * sinP;
      const z2 = y * sinP + z1 * cosP;

      const fov = 3.4;
      // Scale up cleanly within the bounded frame without ever clipping
      const baseRadius = Math.min(w * 0.38, h * 0.58);
      const scale = (baseRadius * fov) / (fov + z2 + 1.15);
      return {
        sx: w / 2 + x1 * scale,
        sy: h * 0.61 - y2 * scale,
        depth: z2,
      };
    };

    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      // Measure the stationary parent frame so resizing canvas buffer never alters layout
      const rect = frame.getBoundingClientRect();
      const w = Math.max(200, Math.floor(rect.width));
      const h = Math.max(160, Math.floor(rect.height));

      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      if (autoOrbit && !draggingRef.current) {
        yawRef.current += 0.0045;
      }
      sweep = (sweep + 0.024) % (Math.PI * 2);

      // 3D grid floor
      const gridSteps = 6;
      ctx.lineWidth = 1;
      for (let i = -gridSteps; i <= gridSteps; i++) {
        const t = i / gridSteps;
        const a1 = project(t, 0, -1, w, h);
        const a2 = project(t, 0, 1, w, h);
        ctx.strokeStyle = i === 0 ? "rgba(34, 211, 238, 0.28)" : "rgba(129, 140, 248, 0.13)";
        ctx.beginPath();
        ctx.moveTo(a1.sx, a1.sy);
        ctx.lineTo(a2.sx, a2.sy);
        ctx.stroke();

        const b1 = project(-1, 0, t, w, h);
        const b2 = project(1, 0, t, w, h);
        ctx.beginPath();
        ctx.moveTo(b1.sx, b1.sy);
        ctx.lineTo(b2.sx, b2.sy);
        ctx.stroke();
      }

      // 3D concentric radar rings + upper holographic halo
      for (const r of [0.38, 0.72, 1.0]) {
        ctx.beginPath();
        for (let s = 0; s <= 48; s++) {
          const ang = (s / 48) * Math.PI * 2;
          const p = project(Math.cos(ang) * r, 0, Math.sin(ang) * r, w, h);
          if (s === 0) ctx.moveTo(p.sx, p.sy);
          else ctx.lineTo(p.sx, p.sy);
        }
        ctx.strokeStyle = r === 1.0 ? "rgba(34, 211, 238, 0.4)" : "rgba(168, 85, 247, 0.22)";
        ctx.stroke();
      }

      // Elevated outer holographic ring for stronger 3D depth
      ctx.beginPath();
      for (let s = 0; s <= 48; s++) {
        const ang = (s / 48) * Math.PI * 2;
        const p = project(Math.cos(ang) * 0.96, 0.22, Math.sin(ang) * 0.96, w, h);
        if (s === 0) ctx.moveTo(p.sx, p.sy);
        else ctx.lineTo(p.sx, p.sy);
      }
      ctx.strokeStyle = "rgba(34, 211, 238, 0.15)";
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Rotating sonar sweep sector
      const center = project(0, 0, 0, w, h);
      const edgeA = project(Math.cos(sweep), 0, Math.sin(sweep), w, h);
      const edgeB = project(Math.cos(sweep - 0.45), 0, Math.sin(sweep - 0.45), w, h);
      const sweepGrad = ctx.createLinearGradient(center.sx, center.sy, edgeA.sx, edgeA.sy);
      sweepGrad.addColorStop(0, "rgba(34, 211, 238, 0.28)");
      sweepGrad.addColorStop(1, "rgba(168, 85, 247, 0.05)");
      ctx.fillStyle = sweepGrad;
      ctx.beginPath();
      ctx.moveTo(center.sx, center.sy);
      ctx.lineTo(edgeA.sx, edgeA.sy);
      ctx.lineTo(edgeB.sx, edgeB.sy);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = "rgba(34, 211, 238, 0.72)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(center.sx, center.sy);
      ctx.lineTo(edgeA.sx, edgeA.sy);
      ctx.stroke();

      // Project & depth-sort live entities
      const projected: ProjectedBlip[] = entities.map((item) => {
        const base = project(item.nx, 0, item.nz, w, h);
        const top = project(item.nx, item.height, item.nz, w, h);
        return {
          id: item.id,
          kind: item.kind,
          label: item.label,
          sub: item.sub,
          color: item.color,
          sx: base.sx,
          sy: base.sy,
          topY: top.sy,
          depth: base.depth,
          urgency: item.urgency,
        };
      });

      projected.sort((a, b) => b.depth - a.depth);
      blipsRef.current = projected;

      for (const b of projected) {
        const stemGrad = ctx.createLinearGradient(b.sx, b.sy, b.sx, b.topY);
        stemGrad.addColorStop(0, "rgba(255,255,255,0.08)");
        stemGrad.addColorStop(1, b.color);
        ctx.strokeStyle = stemGrad;
        ctx.lineWidth = b.kind === "incident" ? 2.2 : 1.6;
        ctx.beginPath();
        ctx.moveTo(b.sx, b.sy);
        ctx.lineTo(b.sx, b.topY);
        ctx.stroke();

        ctx.fillStyle = b.color;
        ctx.globalAlpha = 0.28;
        ctx.beginPath();
        ctx.ellipse(b.sx, b.sy, 5, 2.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;

        ctx.shadowColor = b.color;
        ctx.shadowBlur = b.kind === "incident" ? 12 : 8;
        ctx.fillStyle = b.color;
        ctx.beginPath();
        if (b.kind === "team") {
          ctx.rect(b.sx - 4, b.topY - 4, 8, 8);
        } else if (b.kind === "shelter") {
          if (b.available === false) {
            ctx.moveTo(b.sx, b.topY - 6);
            ctx.lineTo(b.sx + 5.5, b.topY + 4.5);
            ctx.lineTo(b.sx - 5.5, b.topY + 4.5);
            ctx.closePath();
          } else {
            ctx.moveTo(b.sx, b.topY - 5.5);
            ctx.lineTo(b.sx + 5, b.topY);
            ctx.lineTo(b.sx, b.topY + 5.5);
            ctx.lineTo(b.sx - 5, b.topY);
            ctx.closePath();
          }
        } else {
          ctx.arc(b.sx, b.topY, 4.6, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.shadowBlur = 0;

        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [entities, autoOrbit, isEnlarged]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    draggingRef.current = true;
    lastPtrRef.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const frame = isEnlarged ? modalFrameRef.current : frameRef.current;
    if (!frame) return;
    if (draggingRef.current) {
      const dx = e.clientX - lastPtrRef.current.x;
      const dy = e.clientY - lastPtrRef.current.y;
      lastPtrRef.current = { x: e.clientX, y: e.clientY };
      yawRef.current += dx * 0.012;
      pitchRef.current = Math.max(0.25, Math.min(1.15, pitchRef.current + dy * 0.009));
      setHovered(null);
      return;
    }

    const rect = frame.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let closest: ProjectedBlip | null = null;
    let bestDist = 18;
    for (const b of blipsRef.current) {
      const d = Math.hypot(mx - b.sx, my - b.topY);
      if (d < bestDist) {
        bestDist = d;
        closest = b;
      }
    }
    setHovered(closest);
  };

  const handlePointerUp = () => {
    draggingRef.current = false;
  };

  const handleClick = () => {
    if (hovered) {
      setSelectedEntity(hovered);
    } else {
      setSelectedEntity(null);
    }
  };

  const activeInspector = hovered ?? selectedEntity;

  return (
    <div className="radar-3d-shell">
      <div className="radar-3d-top">
        <div className="radar-3d-badge">
          <Compass size={12} className="text-cyan" />
          <span>3D SECTOR SCANNER</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className={`radar-orbit-btn ${autoOrbit ? "active" : ""}`}
            onClick={() => setAutoOrbit((v) => !v)}
            title={autoOrbit ? "Pause 3D orbit" : "Resume 3D orbit"}
          >
            <RotateCw size={11} className={autoOrbit ? "spin-slow" : ""} />
            <span>{autoOrbit ? "Orbit" : "Paused"}</span>
          </button>
          <button
            type="button"
            className="radar-orbit-btn"
            onClick={() => setIsEnlarged(true)}
            title="Enlarge 3D Sector Scanner"
          >
            <Maximize2 size={11} />
            <span>Enlarge</span>
          </button>
        </div>
      </div>

      <div ref={frameRef} className="radar-3d-frame">
        <canvas
          ref={canvasRef}
          className="radar-3d-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={() => {
            draggingRef.current = false;
            setHovered(null);
          }}
          onClick={handleClick}
        />
      </div>

      <div className="radar-3d-footer">
        {activeInspector ? (
          <div className="radar-hover-pill">
            <span className="radar-hover-dot" style={{ background: activeInspector.color }} />
            <strong className="mono-tabular">{activeInspector.label}</strong>
            <span className="radar-hover-sub">{activeInspector.sub}</span>
            {activeInspector.kind === "incident" && activeInspector.urgency && onSelectIncidentFilter && (
              <button
                type="button"
                className="btn btn-xs btn-secondary"
                style={{ marginLeft: "auto", padding: "2px 6px", fontSize: 10 }}
                onClick={() => onSelectIncidentFilter(activeInspector.urgency!)}
              >
                Filter
              </button>
            )}
          </div>
        ) : (
          <span className="radar-drag-hint">Drag to orbit · Click shapes to inspect · Enlarge for legend</span>
        )}
      </div>

      {isEnlarged &&
        createPortal(
          <div className="radar-modal-backdrop" onClick={() => setIsEnlarged(false)}>
            <div className="radar-modal-card" onClick={(e) => e.stopPropagation()}>
              <div className="radar-modal-header">
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Compass size={16} className="text-cyan" />
                  <div>
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, letterSpacing: "0.04em" }}>
                      3D SECTOR SCANNER — TACTICAL VIEW
                    </h3>
                    <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      Real-time spatial telemetry · Click any beacon to inspect · Drag to orbit
                    </span>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <button
                    type="button"
                    className={`radar-orbit-btn ${autoOrbit ? "active" : ""}`}
                    onClick={() => setAutoOrbit((v) => !v)}
                  >
                    <RotateCw size={12} className={autoOrbit ? "spin-slow" : ""} />
                    <span>{autoOrbit ? "Orbiting" : "Paused"}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-secondary"
                    onClick={() => setIsEnlarged(false)}
                    aria-label="Close enlarged 3D scanner"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>

              <div className="radar-modal-body">
                <div ref={modalFrameRef} className="radar-3d-frame radar-3d-frame--enlarged">
                  <canvas
                    ref={modalCanvasRef}
                    className="radar-3d-canvas"
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerLeave={() => {
                      draggingRef.current = false;
                      setHovered(null);
                    }}
                    onClick={handleClick}
                  />
                </div>

                <div className="radar-modal-sidebar">
                  <div className="radar-modal-legend">
                    <div className="radar-modal-section-title">3D SCANNER LEGEND</div>
                    <div className="radar-legend-list">
                      <div className="radar-legend-item">
                        <span className="radar-shape radar-shape--circle" style={{ background: "#fb7185" }} />
                        <span>Critical Incident</span>
                      </div>
                      <div className="radar-legend-item">
                        <span className="radar-shape radar-shape--circle" style={{ background: "#fb923c" }} />
                        <span>High Urgency Incident</span>
                      </div>
                      <div className="radar-legend-item">
                        <span className="radar-shape radar-shape--circle" style={{ background: "#facc15" }} />
                        <span>Medium Incident</span>
                      </div>
                      <div className="radar-legend-item">
                        <span className="radar-shape radar-shape--square" style={{ background: "#22d3ee" }} />
                        <span>Available Rescue Team</span>
                      </div>
                      <div className="radar-legend-item">
                        <span className="radar-shape radar-shape--square" style={{ background: "#a855f7" }} />
                        <span>Engaged / Busy Team</span>
                      </div>
                      <div className="radar-legend-item">
                        <span className="radar-shape radar-shape--diamond" style={{ background: "#34d399" }} />
                        <span>Available Shelter</span>
                      </div>
                      <div className="radar-legend-item">
                        <span className="radar-shape radar-shape--triangle" />
                        <span>Unavailable Shelter</span>
                      </div>
                    </div>
                  </div>

                  <div className="radar-modal-inspector">
                    <div className="radar-modal-section-title">SELECTED BEACON</div>
                    {activeInspector ? (
                      <div className="radar-inspector-card">
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                          <span className="radar-hover-dot" style={{ background: activeInspector.color }} />
                          <strong style={{ fontSize: 13 }}>{activeInspector.label}</strong>
                        </div>
                        <div style={{ fontSize: 11, textTransform: "uppercase", color: "var(--text-muted)", marginBottom: 4 }}>
                          Type: {activeInspector.kind}
                        </div>
                        <div style={{ fontSize: 12, color: "var(--text-primary)", lineHeight: 1.45 }}>
                          {activeInspector.sub}
                        </div>
                        {activeInspector.kind === "incident" && activeInspector.urgency && onSelectIncidentFilter && (
                          <button
                            type="button"
                            className="btn btn-xs btn-primary"
                            style={{ marginTop: 10, width: "100%" }}
                            onClick={() => {
                              onSelectIncidentFilter(activeInspector.urgency!);
                              setIsEnlarged(false);
                            }}
                          >
                            Filter Queue by {activeInspector.urgency.toUpperCase()}
                          </button>
                        )}
                      </div>
                    ) : (
                      <p style={{ fontSize: 12, color: "var(--text-muted)", margin: 0, lineHeight: 1.5 }}>
                        Click any beacon, square, diamond, or red triangle on the 3D plane to inspect its live telemetry.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

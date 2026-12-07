import { useEffect, useMemo, useRef, useState } from "react";
import { Compass, RotateCw } from "lucide-react";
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
  const [autoOrbit, setAutoOrbit] = useState(true);
  const [hovered, setHovered] = useState<ProjectedBlip | null>(null);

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
      .filter((i) => i.coordinates !== null)
      .map((i) => {
        const { nx, nz } = norm(i.coordinates!.lat, i.coordinates!.lon);
        const height =
          i.status === "resolved"
            ? 0.14
            : i.urgency === "critical"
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
          sub: i.location_hint,
          color: i.status === "resolved" ? "#34d399" : URGENCY_HEX[i.urgency],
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
      return {
        id: s.id,
        kind: "shelter",
        label: s.name.replace(" (Simulated)", ""),
        sub: `${s.simulated_occupancy}/${s.capacity} occupied`,
        color: "#34d399",
        nx,
        nz,
        height: 0.18,
      };
    });

    return [...incItems, ...teamItems, ...shelterItems];
  }, [bbox, incidents, teams, shelters]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const frame = frameRef.current;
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
          ctx.moveTo(b.sx, b.topY - 5);
          ctx.lineTo(b.sx + 4.5, b.topY + 3.5);
          ctx.lineTo(b.sx - 4.5, b.topY + 3.5);
          ctx.closePath();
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
  }, [entities, autoOrbit]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    draggingRef.current = true;
    lastPtrRef.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const frame = frameRef.current;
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
    if (hovered && hovered.kind === "incident" && hovered.urgency && onSelectIncidentFilter) {
      onSelectIncidentFilter(hovered.urgency);
    }
  };

  return (
    <div className="radar-3d-shell">
      <div className="radar-3d-top">
        <div className="radar-3d-badge">
          <Compass size={12} className="text-cyan" />
          <span>3D SECTOR SCANNER</span>
        </div>
        <button
          type="button"
          className={`radar-orbit-btn ${autoOrbit ? "active" : ""}`}
          onClick={() => setAutoOrbit((v) => !v)}
          title={autoOrbit ? "Pause 3D orbit" : "Resume 3D orbit"}
        >
          <RotateCw size={11} className={autoOrbit ? "spin-slow" : ""} />
          <span>{autoOrbit ? "Orbit" : "Paused"}</span>
        </button>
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
        {hovered ? (
          <div className="radar-hover-pill">
            <span className="radar-hover-dot" style={{ background: hovered.color }} />
            <strong className="mono-tabular">{hovered.label}</strong>
            <span className="radar-hover-sub">{hovered.sub}</span>
          </div>
        ) : (
          <span className="radar-drag-hint">Drag to orbit 3D plane · Hover beacons to inspect</span>
        )}
      </div>
    </div>
  );
}

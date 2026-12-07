import { useId } from "react";

interface TacticalGauge3DProps {
  value: number;
  max?: number;
  label: string;
  sublabel: string;
  accentFrom?: string;
  accentTo?: string;
  size?: number;
}

/**
 * Multi-ring cybernetic SVG circular gauge with gradient stroke,
 * precision tick halo, and glowing core shadow.
 */
export default function TacticalGauge3D({
  value,
  max = 100,
  label,
  sublabel,
  accentFrom = "#22d3ee",
  accentTo = "#818cf8",
  size = 84,
}: TacticalGauge3DProps) {
  const uid = useId().replace(/:/g, "");
  const strokeWidth = 6.5;
  const radius = (size - strokeWidth * 2) / 2;
  const circumference = 2 * Math.PI * radius;
  const pct = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const dashOffset = circumference * (1 - pct);
  const center = size / 2;

  return (
    <div className="tactical-gauge-3d" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="gauge-svg">
        <defs>
          <linearGradient id={`grad-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={accentFrom} />
            <stop offset="100%" stopColor={accentTo} />
          </linearGradient>
          <filter id={`glow-${uid}`} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="2.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Outer calibration tick ring */}
        <circle
          cx={center}
          cy={center}
          r={radius + 4.5}
          fill="none"
          stroke="rgba(148, 163, 255, 0.16)"
          strokeWidth={1}
          strokeDasharray="2 4"
        />

        {/* Recessed track */}
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="rgba(15, 23, 52, 0.85)"
          strokeWidth={strokeWidth}
        />

        {/* Inner subtle track rim */}
        <circle
          cx={center}
          cy={center}
          r={radius - 5}
          fill="rgba(8, 12, 28, 0.55)"
          stroke="rgba(129, 140, 248, 0.14)"
          strokeWidth={1}
        />

        {/* Active holographic arc */}
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke={`url(#grad-${uid})`}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform={`rotate(-90 ${center} ${center})`}
          filter={`url(#glow-${uid})`}
          className="gauge-arc-animated"
        />
      </svg>

      <div className="tactical-donut-center">
        <span className="tactical-donut-val mono-tabular">{label}</span>
        <span className="tactical-donut-sub">{sublabel}</span>
      </div>
    </div>
  );
}

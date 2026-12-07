import type { CSSProperties, ReactNode } from "react";

interface TiltCardProps {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  intensity?: number;
  glowColor?: "cyan" | "violet" | "emerald" | "amber" | "crimson";
  onClick?: () => void;
  role?: string;
  tabIndex?: number;
}

const GLOW_MAP: Record<NonNullable<TiltCardProps["glowColor"]>, string> = {
  cyan: "rgba(34, 211, 238, 0.18)",
  violet: "rgba(168, 85, 247, 0.2)",
  emerald: "rgba(52, 211, 153, 0.18)",
  amber: "rgba(251, 191, 36, 0.18)",
  crimson: "rgba(251, 113, 133, 0.2)",
};

/**
 * Stationary cyber-glass card container with subtle border luminescence.
 * Keeps all text and telemetry completely steady on pointer movement.
 */
export default function TiltCard({
  children,
  className = "",
  style,
  glowColor = "cyan",
  onClick,
  role,
  tabIndex,
}: TiltCardProps) {
  return (
    <div
      className={`tilt-card ${className}`}
      style={
        {
          "--tilt-glow": GLOW_MAP[glowColor],
          ...style,
        } as CSSProperties
      }
      onClick={onClick}
      role={role}
      tabIndex={tabIndex}
    >
      <div className="tilt-card-content">{children}</div>
    </div>
  );
}

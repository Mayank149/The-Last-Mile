import { useEffect, useRef } from "react";

/**
 * Ambient obsidian-indigo cyber atmosphere with subtle perspective horizon grid
 * and a soft GPU-composited cursor-reactive luminescence field.
 */
export default function CyberBackdrop() {
  const glowRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let rafId: number | null = null;
    let targetX = 50;
    let targetY = 30;
    let currentX = 50;
    let currentY = 30;

    const handleMove = (e: PointerEvent) => {
      targetX = (e.clientX / window.innerWidth) * 100;
      targetY = (e.clientY / window.innerHeight) * 100;
    };

    const tick = () => {
      currentX += (targetX - currentX) * 0.08;
      currentY += (targetY - currentY) * 0.08;
      if (glowRef.current) {
        glowRef.current.style.setProperty("--cursor-x", `${currentX.toFixed(2)}%`);
        glowRef.current.style.setProperty("--cursor-y", `${currentY.toFixed(2)}%`);
      }
      rafId = requestAnimationFrame(tick);
    };

    window.addEventListener("pointermove", handleMove, { passive: true });
    rafId = requestAnimationFrame(tick);

    return () => {
      window.removeEventListener("pointermove", handleMove);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div className="cyber-backdrop" aria-hidden="true">
      <div className="cyber-aurora cyber-aurora-1" />
      <div className="cyber-aurora cyber-aurora-2" />
      <div className="cyber-aurora cyber-aurora-3" />
      <div className="cyber-perspective-grid" />
      <div ref={glowRef} className="cyber-cursor-field" />
    </div>
  );
}

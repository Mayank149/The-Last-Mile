import { Menu, Play, RotateCcw, MapPin, Activity, X } from "lucide-react";
import type { ScenarioMetadata } from "../types/domain";
import InfoButton from "./InfoButton";

interface HeaderProps {
  metadata: ScenarioMetadata;
  busy: boolean;
  hasSimulation?: boolean;
  onRunSimulation: () => void;
  onClearSimulation?: () => void;
  onResetScenario: () => void;
  mobileNavOpen: boolean;
  onToggleMobileNav: () => void;
}

export default function Header({
  metadata,
  busy,
  hasSimulation = false,
  onRunSimulation,
  onClearSimulation,
  onResetScenario,
  mobileNavOpen,
  onToggleMobileNav,
}: HeaderProps) {
  return (
    <header className="app-header">
      <div className="header-primary-bar">
        <div className="header-left">
          <button
            className="mobile-nav-toggle"
            onClick={onToggleMobileNav}
            aria-label={mobileNavOpen ? "Close menu" : "Open menu"}
            title="Toggle Navigation"
          >
            {mobileNavOpen ? <X size={20} /> : <Menu size={20} />}
          </button>

          <div className="brand-lockup">
            <div className="brand-logo" aria-hidden="true">
              <div className="brand-orbit-ring" />
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" className="brand-icon">
                <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.6" strokeDasharray="3 2" />
                <circle cx="12" cy="12" r="4" stroke="#10b981" strokeWidth="1.8" />
                <circle cx="12" cy="12" r="1.5" fill="#ef4444" />
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </div>
            <div className="brand-text">
              <div className="brand-title-row">
                <h1 className="brand-title">THE LAST MILE</h1>
                <span className="brand-tag">CMD-OPS v2.0</span>
              </div>
              <p className="brand-subtitle">
                AI-Assisted Emergency Intelligence &amp; Resource Allocation
              </p>
            </div>
          </div>
        </div>

        <div className="header-center">
          <div className="status-pill location-pill" title="Geographic operational boundary">
            <MapPin size={13} className="text-cyan" />
            <span className="status-label">{metadata.area_name}</span>
          </div>

          <div
            className={`status-pill network-pill ${
              metadata.disrupted_edge_count > 0 ? "status-warning" : "status-ok"
            }`}
            title="Current road network condition"
          >
            <Activity size={13} className="status-icon" />
            <span className="status-indicator-dot" />
            <span className="status-label">
              {metadata.disrupted_edge_count > 0
                ? `${metadata.disrupted_edge_count} Disrupted Roads`
                : "Network Optimal"}
            </span>
            <span className="status-detail mono-tabular">
              {metadata.node_count.toLocaleString()}N · {metadata.edge_count.toLocaleString()}E
            </span>
          </div>
        </div>

        <div className="header-right">
          <InfoButton
            label="Guide"
            title="THE LAST MILE — Guided Workflow"
            summary="This prototype combines real OpenStreetMap roads for Koramangala & Ejipura with synthetic flood incidents, rescue vehicles (Rafts, Ambulances, Rescue Trucks), and AI-assisted report intake."
            steps={[
              "1. Review Incidents: Critical & High incidents pulse on the map and 3D sector scanner. Unverified reports (like INC-106) must be pinned by an operator before dispatch.",
              "2. Test Road Disruptions: Click any road segment on the map to Degrade (3x travel time) or Block it, then click 'Simulate Routes' to see reachability & detours (no teams move yet).",
              "3. Analyze Coverage Gaps: Click 'Analyze' to score zones for response blindspots and reporting uncertainty.",
              "4. Dispatch Teams: Click 'Dispatch' to compute optimal team-to-incident assignments and watch each vehicle travel along real roads to its assigned incident.",
            ]}
            note="All incidents, teams, shelters, and disruptions are synthetic for demonstration. Human review is required before any dispatch."
          />

          <button
            className="action-btn primary-action-btn cyber-shimmer-btn"
            onClick={onRunSimulation}
            disabled={busy}
            title="Calculate shortest paths & disruptions vs baseline"
          >
            <Play size={13} className={busy ? "spin-icon" : ""} />
            <span>{busy ? "Simulating..." : "Simulate Routes"}</span>
          </button>

          {hasSimulation && onClearSimulation && (
            <button
              className="action-btn secondary-action-btn"
              onClick={onClearSimulation}
              disabled={busy}
              title="Clear simulated route overlays"
            >
              <X size={13} />
              <span>Unsimulate</span>
            </button>
          )}

          <button
            className="action-btn secondary-action-btn"
            onClick={onResetScenario}
            disabled={busy}
            title="Reset scenario to initial preloaded state"
          >
            <RotateCcw size={13} />
            <span>Reset</span>
          </button>
        </div>
      </div>
    </header>
  );
}

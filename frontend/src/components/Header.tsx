import { AlertTriangle, Menu, Play, RotateCcw, Shield, MapPin, Activity, X } from "lucide-react";
import { useState } from "react";
import type { ScenarioMetadata } from "../types/domain";
import InfoButton from "./InfoButton";

interface HeaderProps {
  metadata: ScenarioMetadata;
  busy: boolean;
  onRunSimulation: () => void;
  onResetScenario: () => void;
  mobileNavOpen: boolean;
  onToggleMobileNav: () => void;
}

export default function Header({
  metadata,
  busy,
  onRunSimulation,
  onResetScenario,
  mobileNavOpen,
  onToggleMobileNav,
}: HeaderProps) {
  const [showDisclaimer, setShowDisclaimer] = useState(true);

  return (
    <header className="app-header">
      {showDisclaimer && (
        <div className="top-disclaimer-banner">
          <div className="disclaimer-content">
            <span className="disclaimer-pill">
              <AlertTriangle size={11} className="disclaimer-icon" />
              <span>SYNTHETIC PROTOTYPE</span>
            </span>
            <span className="disclaimer-text">{metadata.disclaimer}</span>
            <span className="disclaimer-attribution">({metadata.attribution})</span>
          </div>
          <button
            className="disclaimer-dismiss"
            onClick={() => setShowDisclaimer(false)}
            title="Dismiss notice"
            aria-label="Dismiss notice"
          >
            <X size={13} />
          </button>
        </div>
      )}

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
              <Shield size={18} className="brand-icon" />
            </div>
            <div className="brand-text">
              <div className="brand-title-row">
                <h1 className="brand-title">THE LAST MILE</h1>
                <span className="brand-tag">CYBER-OPS v0.1</span>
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
              "4. Dispatch Teams (OR-Tools): Click 'Dispatch (OR-Tools)' to compute optimal team-to-incident assignments and watch each vehicle travel along real roads to its assigned incident.",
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

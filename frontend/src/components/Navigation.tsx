import {
  Bot,
  ChevronLeft,
  ChevronRight,
  FileText,
  Layers,
  LayoutDashboard,
  Map,
  Radio,
  Cpu,
} from "lucide-react";
import type { WorkspaceId } from "../types/domain";

interface NavigationProps {
  activeWorkspace: WorkspaceId;
  onSelectWorkspace: (id: WorkspaceId) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  disruptedRoadCount: number;
  unverifiedIncidentCount: number;
  totalIncidentCount: number;
}

interface NavItem {
  id: WorkspaceId;
  label: string;
  description: string;
  icon: typeof LayoutDashboard;
  badge?: string | number | null;
  badgeType?: "warning" | "info" | "neutral";
}

export default function Navigation({
  activeWorkspace,
  onSelectWorkspace,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  disruptedRoadCount,
  unverifiedIncidentCount,
  totalIncidentCount,
}: NavigationProps) {
  const items: NavItem[] = [
    {
      id: "overview",
      label: "Command Cockpit",
      description: "3D Sector & Live KPIs",
      icon: LayoutDashboard,
      badge: `${totalIncidentCount}`,
      badgeType: "info",
    },
    {
      id: "operations",
      label: "Operations",
      description: "Roads & Simulation",
      icon: Radio,
      badge: disruptedRoadCount > 0 ? `${disruptedRoadCount} alert` : null,
      badgeType: "warning",
    },
    {
      id: "intake",
      label: "Incident Intake",
      description: "FR-01 AI Triage",
      icon: FileText,
      badge: unverifiedIncidentCount > 0 ? `${unverifiedIncidentCount} pin` : null,
      badgeType: "warning",
    },
    {
      id: "coverage-allocation",
      label: "Gaps & OR-Tools",
      description: "FR-04 & FR-05 Solver",
      icon: Layers,
    },
    {
      id: "map",
      label: "Tactical Map",
      description: "Full Geospatial HUD",
      icon: Map,
    },
    {
      id: "aomi",
      label: "AOMI Assistant",
      description: "AI Operations Copilot",
      icon: Bot,
      badge: "AI",
      badgeType: "info",
    },
  ];

  function handleSelect(id: WorkspaceId) {
    onSelectWorkspace(id);
    onCloseMobile();
  }

  return (
    <>
      {mobileOpen && <div className="nav-mobile-backdrop" onClick={onCloseMobile} />}

      <nav
        className={`app-navigation ${collapsed ? "nav-collapsed" : ""} ${
          mobileOpen ? "nav-mobile-open" : ""
        }`}
        aria-label="Application Workspaces"
      >
        <div className="nav-header">
          {!collapsed && <span className="nav-header-label">SYSTEM MODULES</span>}
          <button
            className="nav-collapse-btn"
            onClick={onToggleCollapse}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
          </button>
        </div>

        <div className="nav-items-list">
          {items.map((item) => {
            const Icon = item.icon;
            const isActive = activeWorkspace === item.id;
            return (
              <button
                key={item.id}
                className={`nav-item ${isActive ? "nav-item-active" : ""}`}
                onClick={() => handleSelect(item.id)}
                title={collapsed ? `${item.label} — ${item.description}` : undefined}
                aria-current={isActive ? "page" : undefined}
              >
                <div className="nav-item-icon-wrap">
                  <Icon size={17} className="nav-item-icon" />
                </div>

                {!collapsed && (
                  <div className="nav-item-text">
                    <div className="nav-item-title-row">
                      <span className="nav-item-label">{item.label}</span>
                      {item.badge && (
                        <span
                          className={`nav-item-badge mono-tabular badge-${item.badgeType ?? "neutral"}`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </div>
                    <span className="nav-item-desc">{item.description}</span>
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {!collapsed && (
          <div className="nav-footer">
            <div className="nav-footer-card">
              <div className="nav-footer-title">
                <span className="nav-footer-title-left">
                  <span className="live-beacon-dot" />
                  <span>OSMnx Graph</span>
                </span>
                <Cpu size={12} className="text-violet" />
              </div>
              <div className="nav-footer-sub">
                Bengaluru · Koramangala &amp; Ejipura
              </div>
            </div>
          </div>
        )}
      </nav>
    </>
  );
}

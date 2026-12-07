import { Cpu, ShieldAlert } from "lucide-react";
import type { AllocationResponse, CoverageGapsResponse } from "../types/domain";

interface AnalyticsPanelProps {
  gaps: CoverageGapsResponse | null;
  allocation: AllocationResponse | null;
  busy: boolean;
  onRefreshGaps: () => void;
  onRunAllocation: () => void;
}

export default function AnalyticsPanel({
  gaps,
  allocation,
  busy,
  onRefreshGaps,
  onRunAllocation,
}: AnalyticsPanelProps) {
  return (
    <div className="panel-stack-md">
      <section className="card">
        <div className="card-header-row">
          <h2 className="card-title">Potential Response Gaps (FR-04)</h2>
          <button className="btn btn-sm btn-secondary" onClick={onRefreshGaps} disabled={busy}>
            <ShieldAlert size={13} />
            <span>Analyze Gaps</span>
          </button>
        </div>

        {gaps ? (
          <div className="panel-stack-sm">
            <div className="text-xs text-amber">{gaps.note}</div>
            <div className="panel-stack-sm">
              {gaps.zones.map((z) => (
                <div className="zone-gap-card" key={z.id}>
                  <div className="card-header-row">
                    <strong>{z.name}</strong>
                    <span
                      className={`badge mono-tabular ${
                        z.gap_level === "high"
                          ? "badge-critical"
                          : z.gap_level === "moderate"
                          ? "badge-warn"
                          : "badge-ok"
                      }`}
                    >
                      {z.gap_level} ({z.gap_score})
                    </span>
                  </div>
                  <div className="text-xs text-muted mono-tabular">
                    Cov: {z.coverage_deficit} · Acc: {z.accessibility_deficit} · Uncert:{" "}
                    {z.reporting_uncertainty} · Res: {z.resource_deficit}
                  </div>
                  <ul className="factors-list">
                    {z.contributing_factors.map((f, idx) => (
                      <li key={idx}>{f}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="text-xs text-muted">
            Click <strong>Analyze Gaps</strong> to score zones using coverage, accessibility, reporting uncertainty, and nearby team capacity.
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-header-row">
          <h2 className="card-title">Resource Allocation (FR-05)</h2>
          <button className="btn btn-sm btn-accent-violet" onClick={onRunAllocation} disabled={busy}>
            <Cpu size={13} />
            <span>Run OR-Tools</span>
          </button>
        </div>

        {allocation ? (
          <div className="panel-stack-sm">
            <div className="text-xs text-amber">{allocation.human_review_note}</div>
            <div className="panel-draft-well">
              <strong>OR-Tools vs Nearest-Team Baseline:</strong>
              <div className="text-xs text-muted">{allocation.comparison.summary}</div>
            </div>

            <div className="panel-stack-sm">
              {allocation.optimised.assignments.map((a) => (
                <div className="assignment-card" key={`${a.team_id}-${a.incident_id}`}>
                  <div className="card-header-row">
                    <strong>
                      {a.team_name.split(" ")[0]} → {a.incident_id.toUpperCase()}
                    </strong>
                    <span className={`badge badge-${a.urgency} mono-tabular`}>
                      P{a.priority_score}
                    </span>
                  </div>
                  <div className="text-xs text-muted">{a.rationale}</div>
                </div>
              ))}
              {allocation.optimised.unassigned.map((u) => (
                <div className="unassigned-card" key={u.incident_id}>
                  <div className="card-header-row">
                    <strong>{u.incident_id.toUpperCase()} (Unassigned)</strong>
                    <span className="badge badge-warn">unassigned</span>
                  </div>
                  <div className="unassigned-reason">{u.reason}</div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="text-xs text-muted">
            Click <strong>Run OR-Tools</strong> to compute constrained team-to-incident recommendations and compare with the greedy baseline.
          </div>
        )}
      </section>
    </div>
  );
}

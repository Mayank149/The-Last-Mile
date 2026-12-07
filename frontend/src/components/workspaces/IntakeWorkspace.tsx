import { useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  MapPin,
  Sparkles,
  X,
} from "lucide-react";
import { createIncident, extractIncident } from "../../api/client";
import InfoButton from "../InfoButton";
import TiltCard from "../ui/TiltCard";
import type {
  Coordinates,
  Incident,
  IncidentExtractionResult,
  UrgencyLevel,
  WorkspaceId,
} from "../../types/domain";

interface IntakeWorkspaceProps {
  incidents: Incident[];
  message: string;
  onChangeMessage: (msg: string) => void;
  draft: IncidentExtractionResult | null;
  onChangeDraft: (draft: IncidentExtractionResult | null) => void;
  onIncidentCreated: (newIncident: Incident) => void;
  pickedDraftCoords: Coordinates | null;
  onClearPickedDraftCoords: () => void;
  onStartPinLocationForDraft: () => void;
  onNavigate: (workspace: WorkspaceId) => void;
  onStartPinLocationForIncident: (incidentId: string) => void;
}

const SAMPLE_MESSAGES = [
  {
    label: "Critical Elderly Couple (Ejipura Main Road — Auto-Pins)",
    text: "Elderly couple stranded on ground floor near Ejipura Main Road; waist-deep water rising rapidly. Need immediate boat rescue and medical check.",
  },
  {
    label: "Critical Dialysis Patient (Sony World Junction — Auto-Pins)",
    text: "URGENT: Dialysis patient stranded on 1st floor at Sony World Junction, Koramangala 4th Block. Power out, ambulance needed immediately.",
  },
  {
    label: "Supplies & Infant Needs (Koramangala 1st Block — Auto-Pins)",
    text: "Mother and 6-month-old infant stuck in Koramangala 1st Block. No power, clean drinking water and baby food exhausted.",
  },
  {
    label: "Ambiguous Dropped Call (Unverified Location)",
    text: "Caller says water entering ground floor somewhere near the lake side, call dropped before street name.",
  },
];

export default function IntakeWorkspace({
  incidents,
  message,
  onChangeMessage: setMessage,
  draft,
  onChangeDraft: setDraft,
  onIncidentCreated,
  pickedDraftCoords,
  onClearPickedDraftCoords,
  onStartPinLocationForDraft,
  onNavigate,
  onStartPinLocationForIncident,
}: IntakeWorkspaceProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [filterVerification, setFilterVerification] = useState<"all" | "unverified" | "verified">(
    "all"
  );

  async function handleExtract() {
    if (message.trim().length < 5) return;
    setBusy(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const res = await extractIncident(message.trim());
      setDraft(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Extraction failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirm() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    const resolvedCoords = pickedDraftCoords ?? draft.coordinates;
    try {
      const created = await createIncident({
        original_message: draft.original_message,
        incident_type: draft.incident_type,
        need_type: draft.need_type,
        urgency: draft.urgency,
        priority_score: draft.priority_score,
        required_capability: draft.required_capability,
        location_hint: draft.location_hint,
        uncertainty_notes: draft.uncertainty_notes,
        vulnerable_indicators: draft.vulnerable_indicators,
        coordinates: resolvedCoords,
        confidence: draft.confidence,
        operator_confirmed: true,
        extraction_source: draft.extraction_source,
        ai_summary: draft.ai_summary,
        recommended_actions: draft.recommended_actions,
        recommended_team_tag: draft.recommended_team_tag,
        location_auto_marked: Boolean(!pickedDraftCoords && draft.location_auto_marked),
      });
      onIncidentCreated(created);
      setMessage("");
      setDraft(null);
      onClearPickedDraftCoords();
      setSuccessMessage(
        `Incident ${created.id.toUpperCase()} logged! Verification: ${created.verification}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save incident");
    } finally {
      setBusy(false);
    }
  }

  function handlePinOnMap() {
    onStartPinLocationForDraft();
    onNavigate("map");
  }

  const filteredIncidents = incidents.filter((i) => {
    if (filterVerification === "verified") return i.verification === "verified";
    if (filterVerification === "unverified") return i.verification !== "verified";
    return true;
  });

  return (
    <div className="workspace-container intake-workspace">
      {/* Workspace Header */}
      <div className="workspace-header">
        <div>
          <span className="workspace-kicker">FR-01 NLP TRIAGE PIPELINE</span>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <h2 className="workspace-title">Incident Intake &amp; Entity Extraction</h2>
            <InfoButton
              title="AI-Assisted Incident Intake"
              summary="Parses raw flood distress messages using Gemini API (with deterministic local fallback) into structured urgency, needed unit tag, operational summary, and recommended actions."
              steps={[
                "Paste a message or pick one of the synthetic sample reports.",
                "Click Extract Structured Incident to review AI summary, recommended actions, and best unit tag.",
                "Clear landmarks auto-pin on the map; vague reports stay unverified until you pin them manually.",
              ]}
            />
          </div>
          <p className="workspace-subtitle">
            Parse unstructured distress reports via Gemini API or local fallback, review extracted entities, and verify GPS pins.
          </p>
        </div>
        <div className="workspace-header-actions">
          <button className="btn btn-secondary" onClick={() => onNavigate("operations")}>
            View Operations Queue
          </button>
        </div>
      </div>

      {/* 2-Column Layout */}
      <div className="intake-layout-grid">
        {/* Left Column: Intake Input & Extracted Draft Inspector */}
        <div className="intake-main-col">
          <TiltCard className="card" intensity={2} glowColor="violet">
            <h3 className="card-title">1. Raw Emergency Message Input</h3>
            <p className="intake-guide-text">
              Paste citizen reports, social media alerts, or transcribed emergency calls.
            </p>

            <textarea
              rows={4}
              placeholder="e.g. Elderly couple stranded in waist-deep water near 80 Feet Road Koramangala..."
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="intake-textarea"
            />

            <div className="sample-chips-wrap">
              <span className="sample-label">Or load synthetic test report:</span>
              <div className="sample-chips-row">
                {SAMPLE_MESSAGES.map((s, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className="chip chip-sample"
                    onClick={() => setMessage(s.text)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="intake-action-row">
              <button
                className="btn btn-accent-violet cyber-shimmer-btn"
                onClick={handleExtract}
                disabled={busy || message.trim().length < 5}
              >
                <Sparkles size={14} className={busy ? "spin-icon" : ""} />
                <span>{busy ? "Extracting Entities..." : "Extract Structured Incident"}</span>
              </button>
              {message && (
                <button
                  className="btn btn-ghost"
                  onClick={() => {
                    setMessage("");
                    setDraft(null);
                    setError(null);
                  }}
                >
                  Clear Form
                </button>
              )}
            </div>

            {error && (
              <div className="error-alert">
                <AlertCircle size={14} className="text-red flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {successMessage && (
              <div className="success-alert">
                <CheckCircle2 size={14} className="text-green flex-shrink-0" />
                <span>{successMessage}</span>
              </div>
            )}
          </TiltCard>

          {/* Draft Inspector Card */}
          {draft && (
            <div className="card draft-inspector-card">
              <div className="card-header-row">
                <div className="draft-title-wrap">
                  <h3 className="card-title">2. Extracted Incident Review</h3>
                  <span className="badge badge-info">Source: {draft.extraction_source}</span>
                </div>
                <div className="confidence-pill mono-tabular">
                  Confidence: <strong>{(draft.confidence * 100).toFixed(0)}%</strong>
                </div>
              </div>

              <div className="draft-form-grid">
                <div className="form-group">
                  <label className="form-label">Urgency Assessment</label>
                  <select
                    className="form-select"
                    value={draft.urgency}
                    onChange={(e) =>
                      setDraft({ ...draft, urgency: e.target.value as UrgencyLevel })
                    }
                  >
                    <option value="critical">Critical (Immediate danger to life)</option>
                    <option value="high">High (Flooding with vulnerability indicators)</option>
                    <option value="medium">Medium (Property risk / rising water)</option>
                    <option value="low">Low (General assistance / assessment)</option>
                  </select>
                </div>

                <div className="form-group">
                  <label className="form-label">Calculated Priority</label>
                  <div className="priority-display-box mono-tabular">
                    <strong>P{draft.priority_score}</strong> (Score: {draft.priority_score}/10)
                  </div>
                </div>

                <div className="form-group full-width">
                  <label className="form-label">Location Hint (Human Operator Verified/Editable)</label>
                  <input
                    type="text"
                    className="form-input"
                    value={draft.location_hint}
                    onChange={(e) => setDraft({ ...draft, location_hint: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Need Type</label>
                  <input
                    type="text"
                    className="form-input"
                    value={draft.need_type}
                    onChange={(e) => setDraft({ ...draft, need_type: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Required Capability</label>
                  <input
                    type="text"
                    className="form-input"
                    value={draft.required_capability}
                    onChange={(e) => setDraft({ ...draft, required_capability: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Estimated Demand</label>
                  <input
                    type="number"
                    className="form-input mono-tabular"
                    value={draft.estimated_demand}
                    onChange={(e) =>
                      setDraft({ ...draft, estimated_demand: Number(e.target.value) || 1 })
                    }
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Vulnerable Indicators</label>
                  <div className="tags-row">
                    {draft.vulnerable_indicators.length > 0 ? (
                      draft.vulnerable_indicators.map((tag) => (
                        <span key={tag} className="tag-pill">
                          {tag}
                        </span>
                      ))
                    ) : (
                      <span className="text-muted text-sm">None detected</span>
                    )}
                  </div>
                </div>
              </div>

              {draft.ai_summary && (
                <div
                  style={{
                    background: "rgba(56, 189, 248, 0.08)",
                    border: "1px solid rgba(56, 189, 248, 0.3)",
                    borderRadius: 8,
                    padding: "10px 12px",
                    marginBottom: 12,
                    fontSize: 12,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                    <strong style={{ color: "#38bdf8" }}>AI Operational Triage Summary</strong>
                    {draft.recommended_team_tag && (
                      <span className="badge badge-info">
                        Best Unit: {draft.recommended_team_tag}
                      </span>
                    )}
                  </div>
                  <p style={{ margin: "0 0 8px 0", color: "#e2e8f0" }}>{draft.ai_summary}</p>
                  {draft.recommended_actions && draft.recommended_actions.length > 0 && (
                    <div>
                      <strong style={{ fontSize: 11, color: "#94a3b8" }}>Recommended Actions:</strong>
                      <ul style={{ margin: "4px 0 0 0", paddingLeft: 18, color: "#cbd5e1" }}>
                        {draft.recommended_actions.map((act, i) => (
                          <li key={i}>{act}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {draft.uncertainty_notes && (
                <div className="uncertainty-box">
                  <AlertTriangle size={14} className="text-amber flex-shrink-0" />
                  <div>
                    <strong>Uncertainty Notes:</strong> {draft.uncertainty_notes}
                  </div>
                </div>
              )}

              <div className="geo-verification-box">
                <div className="geo-box-top">
                  <div className="geo-title">
                    <MapPin size={16} className="text-cyan" />
                    <strong>Geographic Location Verification</strong>
                  </div>
                  {pickedDraftCoords ? (
                    <span className="badge badge-ok">Operator Pinned</span>
                  ) : draft.coordinates ? (
                    <span className="badge badge-ok">AI Auto-Marked Landmark</span>
                  ) : (
                    <span className="badge badge-warn">Unverified Location</span>
                  )}
                </div>

                <p className="geo-box-desc">
                  {draft.coordinates && !pickedDraftCoords
                    ? `AI matched a clear landmark in the report (${draft.location_hint}) at (${draft.coordinates.lat}, ${draft.coordinates.lon}). You can confirm or adjust it on the map.`
                    : "AI never invents coordinates for vague reports. Pin or verify coordinates on the map."}
                </p>

                <div className="geo-action-row">
                  <button className="btn btn-secondary" onClick={handlePinOnMap}>
                    <MapPin size={14} />
                    <span className="mono-tabular">
                      {pickedDraftCoords
                        ? `Change Pin (${pickedDraftCoords.lat}, ${pickedDraftCoords.lon})`
                        : draft.coordinates
                        ? `Adjust Auto-Pin (${draft.coordinates.lat}, ${draft.coordinates.lon})`
                        : "Pick / Pin Location on Map"}
                    </span>
                  </button>

                  {pickedDraftCoords && (
                    <button
                      className="btn btn-ghost btn-xs"
                      onClick={onClearPickedDraftCoords}
                      title="Clear pinned coordinates"
                    >
                      <X size={13} />
                      <span>Remove Pin</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="confirm-incident-row">
                <button
                  className="btn btn-primary btn-lg cyber-shimmer-btn"
                  onClick={handleConfirm}
                  disabled={busy}
                >
                  <CheckCircle2 size={16} />
                  <span>
                    {busy
                      ? "Saving Incident..."
                      : pickedDraftCoords || draft.coordinates
                      ? "Confirm & Save Verified Incident"
                      : "Confirm & Save (As Unverified Location)"}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Ingested Incidents Log & Verification Queue */}
        <div className="intake-side-col">
          <div className="card">
            <div className="card-header-row">
              <h3 className="card-title">
                Ingested Incidents Stream (<span className="mono-tabular">{filteredIncidents.length}</span>)
              </h3>
            </div>

            <div className="filter-chip-row">
              <button
                className={`chip ${filterVerification === "all" ? "active" : ""}`}
                onClick={() => setFilterVerification("all")}
              >
                All ({incidents.length})
              </button>
              <button
                className={`chip ${filterVerification === "unverified" ? "active" : ""}`}
                onClick={() => setFilterVerification("unverified")}
              >
                Unverified ({incidents.filter((i) => i.verification !== "verified").length})
              </button>
              <button
                className={`chip ${filterVerification === "verified" ? "active" : ""}`}
                onClick={() => setFilterVerification("verified")}
              >
                Verified ({incidents.filter((i) => i.verification === "verified").length})
              </button>
            </div>

            <div className="ingested-list-stack">
              {filteredIncidents.map((inc) => (
                <div key={inc.id} className="ingested-item-card">
                  <div className="ingested-item-top">
                    <span className="incident-id-badge mono-tabular">{inc.id.toUpperCase()}</span>
                    <div className="incident-status-badges">
                      <span className={`badge badge-${inc.urgency}`}>{inc.urgency}</span>
                      <span
                        className={`badge ${
                          inc.verification === "verified" ? "badge-ok" : "badge-warn"
                        }`}
                      >
                        {inc.verification === "verified" ? "Verified" : "Unverified"}
                      </span>
                    </div>
                  </div>

                  <div className="ingested-item-desc">{inc.location_hint}</div>

                  <div className="ingested-item-meta mono-tabular">
                    Need: <strong>{inc.need_type}</strong> · Priority:{" "}
                    <strong>P{inc.priority_score}</strong>
                  </div>

                  <div className="ingested-item-source mono-tabular">
                    Source: {inc.extraction_source} · Conf: {(inc.confidence * 100).toFixed(0)}%
                  </div>

                  {inc.verification !== "verified" && (
                    <button
                      className="btn btn-xs btn-warn w-full mt-2"
                      onClick={() => {
                        onStartPinLocationForIncident(inc.id);
                        onNavigate("map");
                      }}
                    >
                      <MapPin size={11} />
                      <span>Pin Location on Map</span>
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

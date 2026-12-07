import { useState } from "react";
import { MapPin, Sparkles } from "lucide-react";
import { createIncident, extractIncident } from "../api/client";
import type {
  Coordinates,
  Incident,
  IncidentExtractionResult,
  UrgencyLevel,
} from "../types/domain";

interface IncidentIntakePanelProps {
  pickedCoords: Coordinates | null;
  pickingLocation: boolean;
  onTogglePickLocation: () => void;
  onIncidentCreated: (incident: Incident) => void;
}

const SAMPLE_MESSAGES = [
  "Elderly couple stranded on ground floor in Ejipura near Inner Ring Road; waist-deep water rising.",
  "Water entering basement near Koramangala 4th Block, need assessment.",
];

export default function IncidentIntakePanel({
  pickedCoords,
  pickingLocation,
  onTogglePickLocation,
  onIncidentCreated,
}: IncidentIntakePanelProps) {
  const [message, setMessage] = useState("");
  const [draft, setDraft] = useState<IncidentExtractionResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleExtract() {
    if (message.trim().length < 5) return;
    setBusy(true);
    setError(null);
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
    try {
      const created = await createIncident({
        original_message: draft.original_message,
        incident_type: draft.incident_type,
        need_type: draft.need_type,
        urgency: draft.urgency,
        priority_score: draft.priority_score,
        location_hint: draft.location_hint,
        uncertainty_notes: draft.uncertainty_notes,
        vulnerable_indicators: draft.vulnerable_indicators,
        coordinates: pickedCoords,
        confidence: draft.confidence,
        operator_confirmed: true,
        extraction_source: draft.extraction_source,
      });
      onIncidentCreated(created);
      setMessage("");
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save incident");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2 className="card-title">Emergency Report Intake (FR-01)</h2>
      <div className="panel-stack-sm">
        <textarea
          rows={3}
          placeholder="Paste unstructured flood emergency message..."
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          className="intake-textarea"
        />
        <div className="chip-row">
          <button
            className="btn btn-sm btn-accent-violet"
            onClick={handleExtract}
            disabled={busy || message.trim().length < 5}
          >
            <Sparkles size={13} />
            <span>{busy ? "Extracting..." : "Extract Fields"}</span>
          </button>
          <button
            className="chip"
            onClick={() => setMessage(SAMPLE_MESSAGES[0])}
            title="Load sample message"
          >
            Sample 1
          </button>
          <button
            className="chip"
            onClick={() => setMessage(SAMPLE_MESSAGES[1])}
            title="Load ambiguous sample"
          >
            Sample 2
          </button>
        </div>

        {error && <div className="error-alert">{error}</div>}

        {draft && (
          <div className="panel-draft-well">
            <div className="card-header-row">
              <strong>Extracted Draft ({draft.extraction_source})</strong>
              <span className="badge badge-warn mono-tabular">
                Conf: {(draft.confidence * 100).toFixed(0)}%
              </span>
            </div>

            <label className="form-group">
              <span className="form-label">Urgency</span>
              <select
                className="form-select"
                value={draft.urgency}
                onChange={(e) =>
                  setDraft({ ...draft, urgency: e.target.value as UrgencyLevel })
                }
              >
                <option value="critical">critical</option>
                <option value="high">high</option>
                <option value="medium">medium</option>
                <option value="low">low</option>
              </select>
            </label>

            <label className="form-group">
              <span className="form-label">Location Hint (Operator Editable)</span>
              <input
                type="text"
                className="form-input"
                value={draft.location_hint}
                onChange={(e) => setDraft({ ...draft, location_hint: e.target.value })}
              />
            </label>

            <div className="text-xs text-muted">
              Need: <strong>{draft.need_type}</strong> · Indicators:{" "}
              {draft.vulnerable_indicators.length > 0
                ? draft.vulnerable_indicators.join(", ")
                : "none"}
            </div>
            <div className="text-xs text-amber">{draft.uncertainty_notes}</div>

            <div className="chip-row">
              <button
                className={`btn btn-sm ${pickingLocation ? "btn-primary" : "btn-secondary"}`}
                onClick={onTogglePickLocation}
              >
                <MapPin size={13} />
                <span>{pickingLocation ? "Click Map Now..." : "Pick Location on Map"}</span>
              </button>
              <button className="btn btn-sm btn-primary" onClick={handleConfirm} disabled={busy}>
                Confirm Incident
              </button>
            </div>
            <div className="text-xs text-muted mono-tabular">
              {pickedCoords
                ? `Pinned: ${pickedCoords.lat}, ${pickedCoords.lon} (will mark verified)`
                : "No coordinates pinned yet (will save as unverified_location)."}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

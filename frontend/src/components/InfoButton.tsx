import { useEffect, useState } from "react";
import { HelpCircle, Sparkles, X } from "lucide-react";

interface InfoButtonProps {
  title: string;
  summary: string;
  steps?: string[];
  note?: string;
  label?: string;
}

export default function InfoButton({
  title,
  summary,
  steps = [],
  note,
  label,
}: InfoButtonProps) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <button
        type="button"
        className={`info-help-btn ${label ? "info-help-btn--labeled" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        title={`Learn how ${title} works`}
        aria-label={`Help: ${title}`}
      >
        <HelpCircle size={13} />
        {label && <span>{label}</span>}
      </button>

      {open && (
        <div
          className="info-modal-backdrop"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(false);
          }}
        >
          <div
            className="info-modal-card"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="info-modal-title"
          >
            <div className="info-modal-header">
              <div className="info-modal-title-wrap">
                <div className="info-modal-icon-badge">
                  <Sparkles size={15} />
                </div>
                <h3 id="info-modal-title" className="info-modal-title">
                  {title}
                </h3>
              </div>
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                onClick={() => setOpen(false)}
                aria-label="Close help dialog"
              >
                <X size={15} />
              </button>
            </div>

            <div className="info-modal-body">
              <p className="info-modal-summary">{summary}</p>

              {steps.length > 0 && (
                <div className="info-modal-steps">
                  <div className="info-modal-section-label">Operational Sequence</div>
                  <ol>
                    {steps.map((s, idx) => (
                      <li key={idx}>{s}</li>
                    ))}
                  </ol>
                </div>
              )}

              {note && <div className="info-modal-note">{note}</div>}
            </div>

            <div className="info-modal-footer">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setOpen(false)}
              >
                Understood
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

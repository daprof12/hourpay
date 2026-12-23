import { useEffect, useState } from "react";
import { Loading } from "../Loading";
import { api, ApiError, when } from "../api";
import { OnlineReview, PracticalReview, type Review } from "./Grow";
import { UserLink } from "./AdminOps";

interface StaffReview extends Review {
  candidate: { id: string; name: string; phone: string };
  assessor: { id: string; name: string; phone: string } | null;
  auditStatus: string | null;
}

/**
 * Staff: one attempt in full. Every online answer next to the right one (shared-bank questions too), the practical's
 * score and notes, and the photos and videos the assessor kept of the work.
 */
export function AssessmentSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const [r, setR] = useState<StaffReview | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api<StaffReview>("GET", `/v1/admin/assessments/${id}/review`).then(setR).catch((e) => setErr((e as ApiError).problem?.title ?? "Couldn't load this assessment")); }, [id]);
  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet wide stack" role="dialog" aria-label="Assessment answers and evidence">
        <div className="handle" />
        <div className="row-between">
          <h2>{r ? `${r.categoryName} assessment` : "Assessment"}</h2>
          <button className="btn ghost sm" onClick={onClose}>Close</button>
        </div>
        {!r && (err ? <p className="err">{err}</p> : <Loading as="detail" />)}
        {r && (
          <>
            <p className="small">
              <UserLink id={r.candidate.id} name={r.candidate.name} /> <span className="muted mono">{r.candidate.phone}</span>
              {r.assessor && <> · assessed by <UserLink id={r.assessor.id} name={r.assessor.name} /></>}
              {r.decidedAt && <span className="muted"> · {when(r.decidedAt)}</span>}
              {r.auditStatus && <> · <span className={`stamp ${r.auditStatus === "voided" ? "danger" : r.auditStatus === "pending" ? "pending" : "approved"}`}>Audit {r.auditStatus}</span></>}
            </p>
            {r.online && <OnlineReview o={r.online} staff />}
            {r.practical && <PracticalReview p={r.practical} evidence={r.evidence ?? []} staff />}
            {!r.online && !r.practical && <p className="muted">Nothing has been taken yet.</p>}
          </>
        )}
      </div>
    </div>
  );
}

import { useNavigate } from "react-router-dom";
import { isLoggedIn } from "./api";

/** True when the app itself navigated here, so "back" stays inside Hourpay (React Router keeps an index in history.state). */
export const canGoBack = () => ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0;

/**
 * The back button on nested pages. Goes back when there's an in-app page to return to; otherwise (opened from a
 * link, an SMS or a refresh) goes to `to`. With `onlyWithHistory` it hides instead, for public pages a
 * signed-out visitor opened from a shared link.
 *
 * An icon-only round button pinned to the page's top-left corner (see .btn.back.pinned in app.css); `label` is
 * what it returns to, read out by screen readers and shown on hover. `inline` keeps it in the flow, for a header
 * row that lays it out itself (the chat thread).
 */
export function BackButton({ to, label = "", onlyWithHistory = false, inline = false, className = "" }: { to: string; label?: string; onlyWithHistory?: boolean; inline?: boolean; className?: string }) {
  const nav = useNavigate();
  if (onlyWithHistory && !canGoBack() && !isLoggedIn()) return null;
  const name = label && label !== "Back" ? `Back to ${label}` : "Back";
  return (
    <button type="button" className={`btn ghost back ${inline ? "" : "pinned"} ${className}`.replace(/\s+/g, " ").trim()} onClick={() => (canGoBack() ? nav(-1) : nav(to))} aria-label={name} title={name}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
  );
}

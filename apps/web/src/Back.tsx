import { useNavigate } from "react-router-dom";
import { isLoggedIn } from "./api";

/** True when the app itself navigated here, so "back" stays inside Hourpay (React Router keeps an index in history.state). */
export const canGoBack = () => ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0;

/**
 * The back button on nested pages. Goes back when there's an in-app page to return to; otherwise (opened from a
 * link, an SMS or a refresh) goes to `to`. With `onlyWithHistory` it hides instead, for public pages a
 * signed-out visitor opened from a shared link.
 */
export function BackButton({ to, label = "Back", onlyWithHistory = false, className = "" }: { to: string; label?: string; onlyWithHistory?: boolean; className?: string }) {
  const nav = useNavigate();
  if (onlyWithHistory && !canGoBack() && !isLoggedIn()) return null;
  return (
    <button type="button" className={`btn ghost back ${className}`.trim()} onClick={() => (canGoBack() ? nav(-1) : nav(to))}>
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      <span>{label}</span>
    </button>
  );
}

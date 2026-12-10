import { useState } from "react";

/** Compact rating: "★ 4.8 (12)", or "No reviews yet". */
export function Stars({ rating, reviews, empty = "No reviews yet" }: { rating: number | null; reviews: number; empty?: string }) {
  if (!reviews || rating == null) return <span className="muted">{empty}</span>;
  return (
    <span className="stars-inline" aria-label={`Rated ${rating} out of 5 from ${reviews} review${reviews === 1 ? "" : "s"}`}>
      <span aria-hidden="true">★</span> <b className="mono">{rating.toFixed(1)}</b> <span className="muted">({reviews})</span>
    </span>
  );
}

/** Fixed row of five stars for a given rating (read-only). */
export function StarRow({ rating }: { rating: number }) {
  return (
    <span className="star-row" aria-label={`${rating} out of 5`}>
      {[1, 2, 3, 4, 5].map((i) => <span key={i} aria-hidden="true" className={i <= Math.round(rating) ? "on" : ""}>★</span>)}
    </span>
  );
}

const WORDS = ["", "Poor", "Below expectations", "Okay", "Good", "Excellent"];

/** Tap-to-rate input: five large star buttons (radio group). */
export function StarInput({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  const [hover, setHover] = useState(0);
  const shown = hover || value;
  return (
    <div className="star-input-wrap">
      <div className="star-input" role="radiogroup" aria-label={label} onMouseLeave={() => setHover(0)}>
        {[1, 2, 3, 4, 5].map((i) => (
          <button key={i} type="button" role="radio" aria-checked={value === i} aria-label={`${i} star${i > 1 ? "s" : ""}: ${WORDS[i]}`}
            className={i <= shown ? "on" : ""} onMouseEnter={() => setHover(i)} onClick={() => onChange(i)}>★</button>
        ))}
      </div>
      <span className="small muted">{shown ? WORDS[shown] : "Tap a star"}</span>
    </div>
  );
}

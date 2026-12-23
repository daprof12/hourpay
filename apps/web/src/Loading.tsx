import type { ReactNode } from "react";

/** The Hourpay clock with its hands turning: marks light up as the long hand passes them. Moves with CSS (app.css, "Loading"). */
export function Clock({ size = 72 }: { size?: number }) {
  const START = 46.8, TURN = 2.4; // where the long hand rests (ten past ten), and seconds per turn
  return (
    <svg className="clock" width={size} height={size} viewBox="0 0 96 96" aria-hidden="true">
      <circle className="clock-face" cx="48" cy="48" r="44.4" />
      {Array.from({ length: 12 }, (_, i) => {
        const main = i % 3 === 0;
        return <line key={i} className="clock-mark" x1="48" x2="48" y1={main ? 9.9 : 11} y2="20.1" strokeWidth={main ? 4.1 : 2.8} transform={`rotate(${i * 30} 48 48)`}
          style={{ animationDelay: `${((((i * 30 - START + 360) % 360) / 360 - 1) * TURN).toFixed(2)}s` }} />;
      })}
      <g className="clock-hour"><line x1="48" x2="48" y1="56" y2="27" transform="rotate(-57.8 48 48)" /></g>
      <g className="clock-minute"><line x1="48" x2="48" y1="57.6" y2="17.1" transform={`rotate(${START} 48 48)`} /></g>
      <circle className="clock-hub" cx="48" cy="48" r="3.9" />
    </svg>
  );
}

const Bar = ({ w, h }: { w: string; h?: number }) => <i className="sk" style={{ width: w, height: h }} />;
const times = (n: number, f: (i: number) => ReactNode) => Array.from({ length: n }, (_, i) => f(i));
const W = ["62%", "48%", "70%", "54%"];

type Shape = "list" | "cards" | "stats" | "detail" | "form" | "chat" | "lines";
const SHAPES: Record<Shape, (n: number) => ReactNode> = {
  /** Rows with a round picture: people, messages, payments. */
  list: (n: number) => <div className="sk-card">{times(n, (i) => <div className="sk-row" key={i}><i className="sk round" /><span><Bar w={W[i % 4]} /><Bar w="36%" h={10} /></span><Bar w="56px" /></div>)}</div>,
  /** Separate cards: jobs, gigs, campaigns. */
  cards: (n: number) => times(n, (i) => <div className="sk-card" key={i}><div className="sk-row"><i className="sk square" /><span><Bar w={W[i % 4]} h={16} /><Bar w="40%" h={10} /></span></div><Bar w="92%" /><Bar w="74%" /><div className="sk-ends"><Bar w="84px" h={22} /><Bar w="110px" h={36} /></div></div>),
  /** Number tiles, then a card. */
  stats: (n: number) => <><div className="sk-tiles">{times(n, (i) => <div className="sk-card" key={i}><Bar w="60%" h={24} /><Bar w="84%" h={10} /></div>)}</div>{SHAPES.list(3)}</>,
  /** One thing: a title and its details. */
  detail: (n: number) => <><Bar w="56%" h={26} /><Bar w="34%" h={12} /><div className="sk-card">{times(n, (i) => <Bar key={i} w={["94%", "82%", "88%", "46%"][i % 4]} />)}</div><div className="sk-card"><Bar w="38%" h={16} /><Bar w="78%" /><Bar w="100%" h={44} /></div></>,
  /** Labels and boxes. */
  form: (n: number) => <div className="sk-card">{times(n, (i) => <div className="sk-field" key={i}><Bar w="28%" h={10} /><Bar w="100%" h={44} /></div>)}</div>,
  chat: (n: number) => times(n, (i) => <i key={i} className={`sk bubble${i % 2 ? " out" : ""}`} style={{ width: ["58%", "44%", "66%", "36%"][i % 4] }} />),
  /** A few lines inside a card that's already there. */
  lines: (n: number) => times(n, (i) => <Bar key={i} w={["88%", "64%", "76%"][i % 3]} />),
};

/**
 * What to show while something loads: the shape of what's coming, or the turning clock when we don't know it yet
 * ("page" fills the screen, "clock" sits in a panel). Screen readers hear "Loading".
 */
export function Loading({ as = "list", n }: { as?: Shape | "page" | "clock"; n?: number }) {
  const clock = as === "page" || as === "clock";
  return (
    <div className={clock ? `loading-clock ${as}` : `loading ${as}`} role="status">
      <span className="sr-only">Loading</span>
      {clock ? <Clock size={as === "page" ? 88 : 64} /> : SHAPES[as](n ?? (as === "stats" || as === "chat" || as === "detail" ? 4 : 3))}
    </div>
  );
}

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { api, naira } from "./api";

export interface Category { slug: string; name: string; group: string; highSafety: boolean; rateFloorKobo: number }

let cache: Promise<Category[]> | null = null;
export const refreshCategories = () => { cache = null; };
export function useCategories() {
  const [c, setC] = useState<Category[]>([]);
  useEffect(() => { (cache ??= api<Category[]>("GET", "/v1/categories")).then(setC).catch(() => (cache = null)); }, []);
  return c;
}

/** Everyday words people type that aren't in the skill's name. */
const ALIASES: Record<string, string> = {
  "data-analyst": "excel sql power bi analytics dashboard",
  "cyber-security": "infosec hacking soc pentest network security",
  "ui-designer": "ux figma product design app design",
  "graphic-designer": "logo branding photoshop flyer canva design",
  "software-engineer": "developer programmer coding web app react",
  "fashion-designer": "tailor sewing clothes",
  barber: "haircut clipper",
  hairstylist: "braids hair salon weave",
  "farm-hand": "farming agriculture crops poultry",
  electrician: "wiring light",
  plumber: "pipes water leak",
  "solar-installer": "inverter battery panel",
  mechanic: "car repair vehicle",
  delivery: "dispatch rider okada bike",
  driver: "chauffeur car",
  nanny: "babysitter childcare",
  caregiver: "elderly nurse aged care",
  cleaner: "housekeeping cleaning",
  chef: "cook catering kitchen",
  "home-tutor": "lesson lessons teacher",
  secretary: "admin receptionist office",
  "social-media": "instagram tiktok content marketing",
  "security-guard": "guard watchman",
  painter: "painting paint wall",
  tiler: "tiles tiling",
  carpenter: "wood furniture",
  "video-editor": "editing premiere capcut",
  accountant: "bookkeeping accounts tax",
};

export interface SkillOption { slug: string; name: string; group: string; hint?: string }

/**
 * Type-to-search skill picker (ARIA combobox). Matches every word typed against the name, group and common aliases,
 * so "tailor", "figma" or "okada" find the right skill. Arrow keys + Enter, Escape to close.
 */
export function SkillPicker({
  options, value, onChange, placeholder = "Search skills, e.g. plumber, figma, tailor", allLabel, exclude = [], label, autoFocus, onCustom,
}: {
  options: SkillOption[]; value: string; onChange: (slug: string) => void; placeholder?: string;
  /** When set, the picker can be cleared and shows this when empty (e.g. "All skills"). */
  allLabel?: string; exclude?: string[]; label?: string; autoFocus?: boolean;
  /** When set, typing a skill that isn't listed offers "Request it anyway", which calls this with the typed words. */
  onCustom?: (text: string) => void;
}) {
  const id = useId();
  const selected = options.find((o) => o.slug === value);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => { if (!open) setText(""); }, [open]);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const matches = useMemo(() => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const pool = options.filter((o) => !exclude.includes(o.slug));
    if (!words.length) return pool;
    const scored = pool
      .map((o) => {
        const name = o.name.toLowerCase();
        const hay = `${name} ${o.group.toLowerCase()} ${ALIASES[o.slug] ?? ""} ${o.slug}`;
        if (!words.every((w) => hay.includes(w))) return null;
        const score = name.startsWith(words[0]) ? 0 : name.split(/[\s/]+/).some((p) => p.startsWith(words[0])) ? 1 : name.includes(words[0]) ? 2 : 3;
        return { o, score };
      })
      .filter(Boolean) as { o: SkillOption; score: number }[];
    return scored.sort((a, b) => a.score - b.score || a.o.name.localeCompare(b.o.name)).map((s) => s.o);
  }, [text, options, exclude]);
  useEffect(() => setActive(0), [text]);
  useEffect(() => { listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const pick = (slug: string) => {
    onChange(slug);
    setOpen(false);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, matches.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter" && open && matches[active]) { e.preventDefault(); pick(matches[active].slug); }
    else if (e.key === "Enter" && open && canCustom && !matches.length) { e.preventDefault(); custom(); }
    else if (e.key === "Escape") setOpen(false);
  };
  const grouped = !text.trim();
  const typed = text.replace(/\s+/g, " ").trim();
  const canCustom = !!onCustom && typed.length >= 3;
  const custom = () => { onCustom!(typed); setOpen(false); };

  return (
    <div className="skill-picker" ref={box}>
      {label && <label className="field-label" htmlFor={id}>{label}</label>}
      <div className="sp-input">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4" /></svg>
        <input
          id={id} className="input" role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list"
          aria-activedescendant={open && matches[active] ? `${id}-${matches[active].slug}` : undefined}
          placeholder={selected ? selected.name : allLabel ?? placeholder} autoFocus={autoFocus} autoComplete="off"
          value={open ? text : selected?.name ?? ""}
          onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
          onChange={(e) => { setText(e.target.value); setOpen(true); }} onKeyDown={onKey}
        />
        {allLabel && value && <button type="button" className="sp-clear" aria-label="Clear" onClick={() => pick("")}>✕</button>}
      </div>
      {open && (
        <ul className="sp-list" id={`${id}-list`} role="listbox" ref={listRef}>
          {allLabel && !text && (
            <li role="option" aria-selected={!value} className={!value ? "on" : ""} onMouseDown={(e) => { e.preventDefault(); pick(""); }}>{allLabel}</li>
          )}
          {matches.length === 0 && !canCustom && <li className="sp-empty">No skill matches "{text}". Try another word.</li>}
          {matches.map((o, i) => (
            <li key={o.slug}>
              {grouped && (i === 0 || matches[i - 1].group !== o.group) && <div className="sp-group" aria-hidden="true">{o.group}</div>}
              <div
                id={`${id}-${o.slug}`} role="option" aria-selected={o.slug === value} data-i={i}
                className={`sp-opt ${i === active ? "active" : ""} ${o.slug === value ? "on" : ""}`}
                onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(o.slug); }}
              >
                <span>{o.name}</span>{o.hint && <span className="muted small">{o.hint}</span>}
              </div>
            </li>
          ))}
          {canCustom && (
            <li className="sp-custom-wrap">
              <div role="option" aria-selected={false} className="sp-opt sp-custom" onMouseDown={(e) => { e.preventDefault(); custom(); }}>
                <span>＋ Request "<b>{typed}</b>"</span><span className="muted small">{matches.length ? "Not what you need? Post it as a custom request" : "Not on our list yet. Post it as a custom request"}</span>
              </div>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

export const catOptions = (cats: Category[], withFloor = false): SkillOption[] =>
  cats.map((c) => ({ slug: c.slug, name: c.name, group: c.group, hint: withFloor ? `from ${naira(c.rateFloorKobo)}/h` : undefined }));

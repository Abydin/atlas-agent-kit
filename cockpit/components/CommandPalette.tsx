"use client";
import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { VIEWS, type ViewId } from "@/components/NavRail";

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

type CommandCategory = "recent" | "navigate" | "agents" | "system";

interface Command {
  id: string;
  label: string;
  category: CommandCategory;
  icon: string;
  shortcut?: string;
  action: () => void;
}

/* -------------------------------------------------------------------------- */
/* View icon map (emoji fallbacks for palette -- light and fast)               */
/* -------------------------------------------------------------------------- */

const VIEW_ICONS: Record<ViewId, string> = {
  overview:   "⊞",
  roundtable: "◎",
  fleet:      "⬡",
  projects:   "▦",
  research:   "⌕",
  knowledge:  "◈",
  models:     "⬚",
  config:     "⚙",
  schedules:  "▦",
  teams:      "⊕",
  about:      "⚡",
  learning:   "◈",
  reports:    "▤",
  terminal:   ">_",
  approvals:  "⊛",
  tasks:      "▤",
  agentbuilder: "⚒",
  conversations: "◇",
};

/* -------------------------------------------------------------------------- */
/* Simple fuzzy score: returns a non-negative integer (lower = better match)  */
/* Returns -1 when no match.                                                  */
/* -------------------------------------------------------------------------- */

function fuzzyScore(query: string, target: string): number {
  if (!query) return 0;
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  if (t === q) return 0;
  if (t.startsWith(q)) return 1;
  if (t.includes(q)) return 2;

  // character-by-character subsequence match
  let qi = 0;
  let gaps = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      qi++;
    } else if (qi > 0) {
      gaps++;
    }
  }
  if (qi < q.length) return -1;
  return 3 + gaps;
}

/* -------------------------------------------------------------------------- */
/* Highlight matched characters in a label                                    */
/* -------------------------------------------------------------------------- */

function HighlightedLabel({ label, query }: { label: string; query: string }) {
  if (!query.trim()) return <span>{label}</span>;
  const q = query.toLowerCase();
  const t = label.toLowerCase();
  const idx = t.indexOf(q);
  if (idx !== -1) {
    return (
      <span>
        {label.slice(0, idx)}
        <span className="text-[var(--accent)]">{label.slice(idx, idx + q.length)}</span>
        {label.slice(idx + q.length)}
      </span>
    );
  }
  return <span>{label}</span>;
}

/* -------------------------------------------------------------------------- */
/* localStorage helpers                                                        */
/* -------------------------------------------------------------------------- */

const RECENT_KEY = "hq-recent-views";
const RECENT_MAX = 5;

function getRecentViews(): ViewId[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    return raw ? (JSON.parse(raw) as ViewId[]) : [];
  } catch {
    return [];
  }
}

function recordRecentView(id: ViewId): void {
  if (typeof window === "undefined") return;
  try {
    const existing = getRecentViews().filter((v) => v !== id);
    const next = [id, ...existing].slice(0, RECENT_MAX);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // silently drop - localStorage may be unavailable
  }
}

/* -------------------------------------------------------------------------- */
/* Category metadata                                                           */
/* -------------------------------------------------------------------------- */

const CATEGORY_LABELS: Record<CommandCategory, string> = {
  recent:   "recent",
  navigate: "navigate",
  agents:     "agent actions",
  system:   "system",
};

const CATEGORY_ORDER: CommandCategory[] = ["recent", "navigate", "agents", "system"];

/* -------------------------------------------------------------------------- */
/* Agent-action commands                                                         */
/* -------------------------------------------------------------------------- */

const AGENT_COMMANDS = [
  { id: "agent-athena",   label: "Brief Athena",        icon: "🦉" },
  { id: "agent-heph",     label: "Brief Hephaestus",     icon: "🔨" },
  { id: "agent-apollo",   label: "Brief Apollo",         icon: "☀️" },
  { id: "agent-hermes",   label: "Dispatch Hermes",      icon: "⚡" },
  { id: "agent-mnem",     label: "Save to Mnemosyne",    icon: "🧠" },
  { id: "agent-ascl",     label: "Wake Asclepius",       icon: "⚕️" },
];

/* -------------------------------------------------------------------------- */
/* System commands                                                             */
/* -------------------------------------------------------------------------- */

const SYSTEM_COMMANDS = [
  { id: "sys-atlas",    label: "Check Atlas status",   icon: "◉", shortcut: "⌘." },
  { id: "sys-terminal", label: "Open Terminal",        icon: ">_", viewTarget: "terminal" as ViewId },
  { id: "sys-config",   label: "Open Config",          icon: "⚙",  viewTarget: "config"   as ViewId },
  { id: "sys-restart",  label: "Restart Cockpit",      icon: "↺" },
];

/* -------------------------------------------------------------------------- */
/* Props                                                                       */
/* -------------------------------------------------------------------------- */

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (view: ViewId) => void;
}

/* -------------------------------------------------------------------------- */
/* Component                                                                  */
/* -------------------------------------------------------------------------- */

export function CommandPalette({ isOpen, onClose, onNavigate }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  /* --- build full command list ------------------------------------------- */

  const allCommands = useMemo((): Command[] => {
    const navigate = (id: ViewId) => {
      recordRecentView(id);
      onNavigate(id);
      onClose();
    };

    const recentIds = getRecentViews();

    const recentCmds: Command[] = recentIds.map((id) => ({
      id: `recent-${id}`,
      label: VIEWS.find((v) => v.id === id)?.label ?? id,
      category: "recent" as CommandCategory,
      icon: VIEW_ICONS[id] ?? "◉",
      action: () => navigate(id),
    }));

    const navCmds: Command[] = VIEWS.map((v) => ({
      id: `nav-${v.id}`,
      label: v.label,
      category: "navigate" as CommandCategory,
      icon: VIEW_ICONS[v.id] ?? "◉",
      action: () => navigate(v.id),
    }));

    const agentCmds: Command[] = AGENT_COMMANDS.map((g) => ({
      id: g.id,
      label: g.label,
      category: "agents" as CommandCategory,
      icon: g.icon,
      // agents panel isn't wired to a route yet - navigate to fleet as proxy
      action: () => { navigate("fleet"); },
    }));

    const sysCmds: Command[] = SYSTEM_COMMANDS.map((s) => ({
      id: s.id,
      label: s.label,
      category: "system" as CommandCategory,
      icon: s.icon,
      shortcut: s.shortcut,
      action: "viewTarget" in s && s.viewTarget
        ? () => navigate(s.viewTarget as ViewId)
        : s.id === "sys-restart"
        ? () => { onClose(); window.location.reload(); }
        : () => { navigate("overview"); },
    }));

    return [...recentCmds, ...navCmds, ...agentCmds, ...sysCmds];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, onNavigate, onClose]);

  /* --- filter + score ------------------------------------------------------- */

  const filtered = useMemo((): Command[] => {
    if (!query.trim()) return allCommands;
    return allCommands
      .map((cmd) => ({ cmd, score: fuzzyScore(query, cmd.label) }))
      .filter(({ score }) => score >= 0)
      .sort((a, b) => a.score - b.score)
      .map(({ cmd }) => cmd);
  }, [allCommands, query]);

  /* --- group by category ---------------------------------------------------- */

  const grouped = useMemo((): { category: CommandCategory; items: Command[] }[] => {
    const map = new Map<CommandCategory, Command[]>();
    for (const cmd of filtered) {
      const list = map.get(cmd.category) ?? [];
      list.push(cmd);
      map.set(cmd.category, list);
    }
    return CATEGORY_ORDER.flatMap((cat) => {
      const items = map.get(cat);
      return items && items.length > 0 ? [{ category: cat, items }] : [];
    });
  }, [filtered]);

  /* --- flat index for keyboard nav ----------------------------------------- */

  const flatFiltered = useMemo(() => filtered, [filtered]);

  /* --- reset on open/query change ------------------------------------------ */

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, isOpen]);

  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setSelectedIndex(0);
      // focus after transition
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [isOpen]);

  /* --- scroll selected into view ------------------------------------------- */

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLLIElement>(`[data-idx="${selectedIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  /* --- keyboard handler ----------------------------------------------------- */

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => Math.min(i + 1, flatFiltered.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) => Math.max(i - 1, 0));
      } else if (e.key === "Enter") {
        e.preventDefault();
        flatFiltered[selectedIndex]?.action();
      } else if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    },
    [flatFiltered, selectedIndex, onClose],
  );

  /* --- backdrop click ------------------------------------------------------- */

  const handleBackdropClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.target === e.currentTarget) onClose();
    },
    [onClose],
  );

  if (!isOpen) return null;

  /* --- render --------------------------------------------------------------- */

  let flatCursor = 0;

  return (
    <>
      <style>{`
        @keyframes cp-in {
          from { opacity: 0; transform: scale(0.97) translateY(-6px); }
          to   { opacity: 1; transform: scale(1)    translateY(0);     }
        }
        .cp-card {
          animation: cp-in 0.15s cubic-bezier(0.22, 1, 0.36, 1) both;
        }
        .cp-backdrop {
          animation: cp-in 0.1s ease both;
        }
      `}</style>

      {/* backdrop */}
      <div
        className="cp-backdrop fixed inset-0 z-[100] flex items-start justify-center pt-[12vh] backdrop-blur-xl bg-black/70"
        onClick={handleBackdropClick}
        role="presentation"
      >
        {/* palette card */}
        <div
          className="cp-card glass w-full max-w-xl mx-4 rounded-2xl overflow-hidden"
          style={{ border: "1px solid var(--line-strong)" }}
          role="dialog"
          aria-modal="true"
          aria-label="Command palette"
        >
          {/* search input row */}
          <div className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--line-strong)]">
            <svg
              width={16}
              height={16}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="shrink-0 text-[var(--muted)]"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m21 21-4.35-4.35" />
            </svg>
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Type a command or search..."
              className="flex-1 bg-transparent font-mono text-lg text-[var(--text)] placeholder:text-[var(--muted)] outline-none caret-[var(--accent)]"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
            />
            <kbd className="hidden sm:inline-flex items-center gap-0.5 rounded border border-[var(--line-strong)] px-1.5 py-0.5 font-mono text-[0.6rem] text-[var(--muted)]">
              ESC
            </kbd>
          </div>

          {/* results list */}
          <ul
            ref={listRef}
            className="max-h-[420px] overflow-y-auto overscroll-contain py-2"
          >
            {grouped.length === 0 && (
              <li className="flex flex-col items-center gap-3 py-10 text-[var(--muted)]">
                <span className="font-mono text-sm">No commands match &ldquo;{query}&rdquo;</span>
                <button
                  onClick={() => {
                    onNavigate("roundtable");
                    onClose();
                  }}
                  className="rounded-lg border border-[var(--line-strong)] px-4 py-1.5 font-mono text-xs text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/10"
                >
                  Chat with Atlas &rarr;
                </button>
              </li>
            )}

            {grouped.map(({ category, items }) => (
              <li key={category}>
                {/* section header */}
                <div className="px-4 pt-3 pb-1">
                  <span
                    className="readout"
                    style={{ fontSize: "0.6rem", letterSpacing: "0.12em" }}
                  >
                    {CATEGORY_LABELS[category]}
                  </span>
                </div>

                {/* command rows */}
                <ul>
                  {items.map((cmd) => {
                    const idx = flatCursor++;
                    const isSelected = idx === selectedIndex;
                    return (
                      <li
                        key={cmd.id}
                        data-idx={idx}
                        onClick={cmd.action}
                        onMouseEnter={() => setSelectedIndex(idx)}
                        className="flex cursor-pointer items-center gap-3 px-4 py-2.5 transition-colors"
                        style={
                          isSelected
                            ? {
                                background: "color-mix(in srgb, var(--accent) 8%, transparent)",
                                borderLeft: "2px solid var(--accent)",
                                paddingLeft: "calc(1rem - 2px)",
                              }
                            : { borderLeft: "2px solid transparent" }
                        }
                      >
                        {/* icon */}
                        <span
                          className="w-6 shrink-0 text-center font-mono text-base leading-none"
                          style={{ color: isSelected ? "var(--accent)" : "var(--muted)" }}
                          aria-hidden="true"
                        >
                          {cmd.icon}
                        </span>

                        {/* label */}
                        <span
                          className="flex-1 font-display text-sm tracking-wide"
                          style={{ color: isSelected ? "var(--text)" : "var(--muted)" }}
                        >
                          <HighlightedLabel label={cmd.label} query={query} />
                        </span>

                        {/* shortcut badge */}
                        {cmd.shortcut && (
                          <kbd className="rounded border border-[var(--line-strong)] px-1.5 py-0.5 font-mono text-[0.6rem] text-[var(--muted)]">
                            {cmd.shortcut}
                          </kbd>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>

          {/* footer hint */}
          <div className="flex items-center gap-4 border-t border-[var(--line)] px-4 py-2">
            <span className="readout !text-[0.55rem] flex items-center gap-1">
              <kbd className="rounded border border-[var(--line-strong)] px-1 font-mono text-[0.55rem] text-[var(--muted)]">↑↓</kbd>
              navigate
            </span>
            <span className="readout !text-[0.55rem] flex items-center gap-1">
              <kbd className="rounded border border-[var(--line-strong)] px-1 font-mono text-[0.55rem] text-[var(--muted)]">↵</kbd>
              select
            </span>
            <span className="readout !text-[0.55rem] flex items-center gap-1">
              <kbd className="rounded border border-[var(--line-strong)] px-1 font-mono text-[0.55rem] text-[var(--muted)]">esc</kbd>
              close
            </span>
          </div>
        </div>
      </div>
    </>
  );
}

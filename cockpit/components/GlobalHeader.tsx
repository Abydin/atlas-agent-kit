"use client";

import { useEffect, useRef, useState } from "react";
import { useNavBadges } from "@/lib/navBadges";

interface TranscriptRes {
  alive: boolean;
  busy: boolean;
  messages: Array<{ role: string; content: string; agent?: string }>;
}

function useTranscript(intervalMs: number) {
  const [data, setData] = useState<TranscriptRes>({ alive: false, busy: false, messages: [] });
  useEffect(() => {
    let alive = true;
    async function poll() {
      try {
        const r = await fetch("/api/chat/transcript");
        if (r.ok) setData(await r.json());
      } catch {}
    }
    poll();
    const id = setInterval(() => { if (alive) poll(); }, intervalMs);
    return () => { alive = false; clearInterval(id); };
  }, [intervalMs]);
  return data;
}

function useApprovalsCount() {
  const { approvalsCount } = useNavBadges();
  return approvalsCount;
}

// ---- Machine health types ----
type MachineState = "ok" | "warn" | "critical" | "unreachable" | "stale";

interface MachineHostSnapshot {
  state: MachineState;
  checkedAt?: string;
  reasons?: string[];
  reason?: string;
}

interface MachineHealthData {
  stale: boolean;
  updatedAt: string | null;
  hosts?: {
    home?: MachineHostSnapshot;
    remote?: MachineHostSnapshot;
  };
}

function useMachineHealth() {
  const [data, setData] = useState<MachineHealthData | null>(null);
  useEffect(() => {
    let alive = true;
    async function poll() {
      try {
        const r = await fetch("/api/machine-health");
        if (r.ok && alive) setData(await r.json());
      } catch {}
    }
    poll();
    const id = setInterval(() => { if (alive) poll(); }, 15000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return data;
}

// Header dot is home-primary. Remote "unreachable" (sleeping Mac) does not
// colour the dot - the Overview card carries that context with full labels.
// Only remote WARN/CRITICAL escalates the dot.
function worstMachineState(data: MachineHealthData | null): MachineState {
  if (!data) return "stale";
  if (data.stale) return "stale";
  const home  = data.hosts?.home?.state  ?? "ok";
  const remote = data.hosts?.remote?.state ?? "ok";
  const rank: Record<MachineState, number> = {
    critical: 4, warn: 3, stale: 1, ok: 0, unreachable: 0,
  };
  return (rank[home] ?? 0) >= (rank[remote] ?? 0) ? home : remote;
}

interface RouterStatus {
  capped: boolean;
  route: { model: string; mode: string; reason: string };
}

function useRouterStatus() {
  const [status, setStatus] = useState<RouterStatus | null>(null);
  useEffect(() => {
    let alive = true;
    async function poll() {
      try {
        const r = await fetch("/api/router");
        if (r.ok && alive) setStatus(await r.json());
      } catch {}
    }
    poll();
    const id = setInterval(() => { if (alive) poll(); }, 30000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return status;
}

async function toggleCap(capped: boolean) {
  const until = capped ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() : null;
  await fetch("/api/router", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ capped, until }),
  });
}

/* ---- Atlas orb with breathing rings ---- */
function AtlasOrb({ busy }: { busy: boolean }) {
  return (
    <span className="relative grid h-[34px] w-[34px] shrink-0 place-items-center">
      {/* breathing rings */}
      <span
        className="absolute inset-0 rounded-full border border-cyan-400/50"
        style={{ animation: "jbreathe 2.4s ease-out infinite" }}
      />
      <span
        className="absolute inset-0 rounded-full border border-cyan-400/30"
        style={{ animation: "jbreathe 2.4s ease-out infinite", animationDelay: "0.9s" }}
      />
      {/* avatar circle */}
      <span
        className="relative z-10 grid h-[34px] w-[34px] place-items-center rounded-full text-[13px] font-bold text-white select-none"
        style={{ background: "radial-gradient(circle at 35% 35%, #22d3ee, #0f766e)" }}
      >
        A
      </span>
    </span>
  );
}

/* ---- animated equalizer bars ---- */
function EqBars({ color = "var(--accent)", height = 18 }: { color?: string; height?: number }) {
  const delays = ["0s", "0.15s", "0.3s", "0.45s", "0.6s"];
  return (
    <span className="flex items-end gap-[2px]">
      {delays.map((d, i) => (
        <span
          key={i}
          style={{
            display: "block",
            width: 3,
            height,
            background: color,
            borderRadius: 2,
            transformOrigin: "bottom",
            animation: `jbar 0.8s ease-in-out infinite`,
            animationDelay: d,
          }}
        />
      ))}
    </span>
  );
}

/* ---- GlobalHeader ---- */
export function GlobalHeader({ onOpenCommandPalette }: { onOpenCommandPalette: () => void }) {
  const transcript = useTranscript(3000);
  const approvals = useApprovalsCount();
  const routerStatus = useRouterStatus();
  const machineHealth = useMachineHealth();
  const { busy, messages } = transcript;

  const statusLabel = busy ? "thinking" : "ready";

  return (
    <>
      <style>{`
        @keyframes jbar {
          0%, 100% { transform: scaleY(0.28); }
          50%       { transform: scaleY(1); }
        }
        @keyframes jbreathe {
          0%   { transform: scale(1);   opacity: 0.55; }
          100% { transform: scale(2.4); opacity: 0; }
        }
        @keyframes jdot {
          0%, 100% { opacity: 1; }
          50%       { opacity: 0.25; }
        }
      `}</style>

      <header
        className="relative z-20 flex w-full shrink-0 items-center glass border-x-0 border-t-0"
        style={{ height: 62 }}
      >
        {/* ---- left: Atlas presence (240px) ---- */}
        <div
          className="flex shrink-0 items-center gap-2.5 px-4"
          style={{ width: 240, borderRight: "1px solid var(--line)" }}
        >
          <AtlasOrb busy={busy} />
          <div className="flex flex-col gap-0.5 min-w-0">
            <span className="text-[12px] font-bold text-[var(--text)] leading-none">Atlas</span>
            <div className="flex items-center gap-1.5">
              <span
                className="h-[6px] w-[6px] shrink-0 rounded-full bg-emerald-400"
                style={{ animation: "jdot 2s ease-in-out infinite" }}
              />
              <span
                className="font-mono text-[10px] leading-none text-[var(--muted)]"
              >
                {statusLabel}
              </span>
            </div>
          </div>
        </div>

        {/* ---- center: command bar ---- */}
        <button
          onClick={onOpenCommandPalette}
          className="flex flex-1 items-center gap-3 mx-4 h-10 rounded-[11px] px-3 text-left transition-colors hover:bg-white/[0.05]"
          style={{
            background: "var(--glass, rgba(255,255,255,0.03))",
            border: "1px solid var(--line)",
          }}
        >
          {/* ⌘ icon */}
          <svg
            className="shrink-0 text-[var(--muted)]"
            width={14}
            height={14}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z" />
          </svg>

          {busy ? (
            <EqBars color="var(--accent)" height={18} />
          ) : (
            <span className="flex-1 text-[12px] text-[var(--muted)] leading-none">
              Jump to an agent, a project, a view…
            </span>
          )}

          {/* keyboard hint */}
          <span
            className="ml-auto shrink-0 rounded px-1.5 py-0.5 font-mono text-[8.5px] text-[var(--muted)]"
            style={{ border: "1px solid var(--line)" }}
          >
            ⌘K
          </span>
        </button>

        {/* ---- right cluster (hidden on mobile) ---- */}
        <div className="hidden md:flex shrink-0 items-center gap-2.5 pl-2 pr-4">
          {/* approvals chip */}
          <button
            className="flex items-center gap-[7px] h-8 px-[11px] rounded-[9px] transition-colors hover:bg-amber-400/[0.08] cursor-pointer"
            style={{
              background: "rgba(245,158,11,0.08)",
              border: "1px solid rgba(245,158,11,0.28)",
            }}
          >
            <span
              className="h-[6px] w-[6px] shrink-0 rounded-full"
              style={{ background: "#f59e0b", animation: "jdot 1.6s ease-in-out infinite" }}
            />
            <span className="font-mono text-[11px] font-semibold leading-none whitespace-nowrap" style={{ color: "#f59e0b" }}>
              {approvals} approvals
            </span>
          </button>

          {/* router / cap badge */}
          {routerStatus && (
            <button
              title={routerStatus.route.reason}
              onClick={async () => {
                await toggleCap(!routerStatus.capped);
              }}
              className="flex items-center gap-[7px] h-8 px-[11px] rounded-[9px] transition-colors hover:bg-white/[0.05]"
              style={{
                background: routerStatus.capped ? "rgba(239,68,68,0.08)" : "transparent",
                border: `1px solid ${routerStatus.capped ? "rgba(239,68,68,0.36)" : "var(--line)"}`,
              }}
            >
              <span
                className="h-[6px] w-[6px] shrink-0 rounded-full"
                style={{ background: routerStatus.capped ? "#ef4444" : "#34d399" }}
              />
              <span
                className="font-mono text-[11px] font-semibold leading-none whitespace-nowrap"
                style={{ color: routerStatus.capped ? "#ef4444" : "var(--muted)" }}
              >
                {routerStatus.capped ? "CAPPED" : "CLAUDE · LIVE"}
              </span>
            </button>
          )}

          {/* machine pressure dot */}
          {(() => {
            const pressure = worstMachineState(machineHealth);
            const dotColors: Record<string, string> = {
              ok:          "#34d399",
              warn:        "#f59e0b",
              critical:    "#ef4444",
              unreachable: "#71717a",
              stale:       "#71717a",
            };
            const dotColor = dotColors[pressure] ?? "#71717a";
            const reasons: string[] = [];
            if (machineHealth?.hosts?.home?.reasons?.length)  reasons.push(...(machineHealth.hosts.home.reasons as string[]));
            if (machineHealth?.hosts?.remote?.reasons?.length) reasons.push(...(machineHealth.hosts.remote.reasons as string[]));
            const titleText = reasons.length
              ? reasons.join(" | ")
              : `Machine: ${pressure}`;
            return (
              <div
                title={titleText}
                className="hidden lg:flex items-center gap-[6px] h-8 px-[10px] rounded-[9px]"
                style={{
                  background: pressure === "ok" ? "transparent" : `${dotColor}14`,
                  border: `1px solid ${pressure === "ok" ? "var(--line)" : `${dotColor}40`}`,
                }}
              >
                <span
                  className="h-[6px] w-[6px] shrink-0 rounded-full"
                  style={{ background: dotColor }}
                />
                <span
                  className="font-mono text-[10px] font-semibold leading-none whitespace-nowrap uppercase tracking-wide"
                  style={{ color: pressure === "ok" ? "var(--muted)" : dotColor }}
                >
                  {pressure === "ok" ? "mem ok" : `mem ${pressure}`}
                </span>
              </div>
            );
          })()}

          {/* local·private badge - hide on smaller desktops */}
          <div
            className="hidden lg:flex items-center gap-[7px] h-8 px-[11px] rounded-[9px]"
            style={{
              background: "rgba(52,211,153,0.07)",
              border: "1px solid rgba(52,211,153,0.26)",
            }}
          >
            <span className="font-mono text-[11px] font-semibold leading-none whitespace-nowrap text-emerald-400 tracking-[0.04em]">
              ◆ LOCAL · PRIVATE
            </span>
          </div>

          {/* the user (owner) avatar */}
          <span
            title="Owner"
            className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full text-[13px] font-bold select-none cursor-pointer"
            style={{
              background: "#15181e",
              border: "2px solid #b45309",
              color: "#d97706",
              boxShadow: "0 0 14px rgba(180,83,9,0.3)",
            }}
          >
            A
          </span>
        </div>
      </header>
    </>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import type { Agent } from "@/lib/pantheon";

// ── types ─────────────────────────────────────────────────────────────────────

interface Team {
  id: string;
  name: string;
  agentNames: string[];
}

const STORAGE_KEY = "hq-teams";

// ── default team layout (applied on first load only) ──────────────────────────

const DEFAULT_TEAMS: Omit<Team, "id">[] = [
  { name: "Core",        agentNames: ["Atlas", "Athena", "Hephaestus"] },
  { name: "Creative",    agentNames: ["Aphrodite", "Calliope", "Pheme"] },
  { name: "Operations",  agentNames: ["Hermes", "Hestia", "Mnemosyne"] },
  { name: "Strategy",    agentNames: ["Plutus", "Auxesis", "Phobos"] },
  { name: "Unassigned",  agentNames: ["Ares", "Apollo"] },
];

function mkId() {
  return Math.random().toString(36).slice(2, 9);
}

function seedTeams(): Team[] {
  return DEFAULT_TEAMS.map((t) => ({ ...t, id: mkId() }));
}

// ── localStorage helpers ───────────────────────────────────────────────────────

function loadFromStorage(): Team[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed as Team[];
    return null;
  } catch {
    return null;
  }
}

function saveToStorage(teams: Team[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(teams));
  } catch {
    // storage unavailable - silent
  }
}

// ── AgentCard ───────────────────────────────────────────────────────────────────

function AgentCard({
  agent,
  teamId,
  onDragStart,
}: {
  agent: Agent;
  teamId: string;
  onDragStart: (agentName: string, fromTeamId: string) => void;
}) {
  return (
    <div
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        onDragStart(agent.name, teamId);
      }}
      className="group glass relative cursor-grab overflow-hidden rounded-lg p-2.5 active:cursor-grabbing"
      style={{ borderColor: `color-mix(in srgb, ${agent.color} 25%, transparent)` }}
      title={`Drag to reassign ${agent.name}`}
    >
      {/* left accent bar */}
      <span
        className="absolute inset-y-0 left-0 w-[2px]"
        style={{ background: agent.color, boxShadow: `0 0 8px ${agent.color}` }}
      />
      <div className="flex items-center gap-2 pl-2">
        {/* color dot */}
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ background: agent.color, boxShadow: `0 0 6px ${agent.color}` }}
        />
        <span
          className="font-display text-xs font-semibold tracking-wide"
          style={{ color: agent.color }}
        >
          {agent.name}
        </span>
      </div>
      <div className="mt-1 pl-4 text-[0.65rem] leading-snug text-[var(--muted)] truncate">
        {agent.role}
      </div>
    </div>
  );
}

// ── TeamColumn ────────────────────────────────────────────────────────────────

function TeamColumn({
  team,
  agents,
  onDragStart,
  onDrop,
  onRemove,
}: {
  team: Team;
  agents: Agent[];
  onDragStart: (agentName: string, fromTeamId: string) => void;
  onDrop: (toTeamId: string) => void;
  onRemove: (teamId: string) => void;
}) {
  const [over, setOver] = useState(false);
  const teamAgents = team.agentNames
    .map((n) => agents.find((g) => g.name === n))
    .filter(Boolean) as Agent[];

  function handleDragOver(e: React.DragEvent) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setOver(true);
  }

  function handleDragLeave() {
    setOver(false);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setOver(false);
    onDrop(team.id);
  }

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="glass flex flex-col rounded-xl transition-colors duration-150"
      style={{
        minWidth: "160px",
        width: "200px",
        flexShrink: 0,
        borderColor: over ? "var(--accent)" : undefined,
        boxShadow: over ? "0 0 0 1px var(--accent)" : undefined,
      }}
    >
      {/* column header */}
      <div className="flex items-center justify-between border-b border-[var(--line)] px-3 py-2.5">
        <div className="flex items-center gap-2">
          <span className="readout text-[var(--text)]">{team.name}</span>
          <span className="readout text-[var(--accent)]">
            {teamAgents.length}
          </span>
        </div>
        <button
          onClick={() => onRemove(team.id)}
          className="readout !text-[0.6rem] text-[var(--muted)] opacity-40 hover:opacity-100 hover:text-red-400 transition-opacity"
          title={`Remove "${team.name}" team`}
        >
          ✕
        </button>
      </div>

      {/* agent cards */}
      <div className="flex flex-col gap-2 p-2.5 flex-1">
        {teamAgents.length === 0 && (
          <div className="flex-1 rounded-lg border border-dashed border-[var(--line)] px-2 py-4 text-center text-[0.6rem] text-[var(--muted)]">
            drop here
          </div>
        )}
        {teamAgents.map((g) => (
          <AgentCard
            key={g.name}
            agent={g}
            teamId={team.id}
            onDragStart={onDragStart}
          />
        ))}
      </div>
    </div>
  );
}

// ── AddTeamInput ──────────────────────────────────────────────────────────────

function AddTeamInput({ onAdd }: { onAdd: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  function handleOpen() {
    setOpen(true);
    // focus next tick after render
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  function commit() {
    const trimmed = value.trim();
    if (trimmed) {
      onAdd(trimmed);
      setValue("");
    }
    setOpen(false);
  }

  function handleKey(e: React.KeyboardEvent) {
    if (e.key === "Enter") commit();
    if (e.key === "Escape") {
      setValue("");
      setOpen(false);
    }
  }

  if (!open) {
    return (
      <button
        onClick={handleOpen}
        className="glass flex h-full min-h-[60px] w-10 shrink-0 flex-col items-center justify-center rounded-xl text-[var(--muted)] hover:text-[var(--accent)] hover:border-[var(--accent)] transition-colors duration-150"
        title="Add team"
        style={{ minWidth: "48px" }}
      >
        <span className="text-lg leading-none">+</span>
      </button>
    );
  }

  return (
    <div className="glass flex flex-col gap-2 rounded-xl p-3" style={{ width: "160px", flexShrink: 0 }}>
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKey}
        onBlur={commit}
        placeholder="Team name"
        className="w-full rounded-md border border-[var(--line-strong)] bg-transparent px-2 py-1 text-xs text-[var(--text)] placeholder-[var(--muted)] outline-none focus:border-[var(--accent)]"
      />
      <div className="flex gap-1.5">
        <button
          onMouseDown={commit}
          className="readout rounded px-2 py-0.5 bg-[var(--accent-dim)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--bg)] transition-colors"
        >
          add
        </button>
        <button
          onMouseDown={() => { setValue(""); setOpen(false); }}
          className="readout rounded px-2 py-0.5 text-[var(--muted)] hover:text-[var(--text)] transition-colors"
        >
          cancel
        </button>
      </div>
    </div>
  );
}

// ── TeamsView (root) ──────────────────────────────────────────────────────────

export function TeamsView() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  // drag state - held in refs so DnD handlers don't stale-close over state
  const dragRef = useRef<{ agentName: string; fromTeamId: string } | null>(null);

  // load agents
  useEffect(() => {
    fetch("/api/agents")
      .then((r) => r.json())
      .then((d) => setAgents(d.agents ?? []))
      .catch(() => setAgents([]));
  }, []);

  // load teams from server; fall back to localStorage cache, then seed
  useEffect(() => {
    fetch("/api/teams")
      .then((r) => r.json())
      .then((d) => {
        const serverTeams = d.teams as Team[] | undefined;
        if (Array.isArray(serverTeams) && serverTeams.length > 0) {
          setTeams(serverTeams);
          saveToStorage(serverTeams);
        } else {
          const cached = loadFromStorage();
          setTeams(cached ?? seedTeams());
        }
      })
      .catch(() => {
        const cached = loadFromStorage();
        setTeams(cached ?? seedTeams());
      });
  }, []);

  // persist changes to server (source of truth) + localStorage (offline cache)
  useEffect(() => {
    if (teams.length === 0) return;
    saveToStorage(teams);
    fetch("/api/teams", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ teams }),
    }).catch(() => {
      // server unreachable - localStorage cache is still up to date
    });
  }, [teams]);

  function handleDragStart(agentName: string, fromTeamId: string) {
    dragRef.current = { agentName, fromTeamId };
  }

  function handleDrop(toTeamId: string) {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (drag.fromTeamId === toTeamId) return;
    setTeams((prev) =>
      prev.map((t) => {
        if (t.id === drag.fromTeamId) {
          return { ...t, agentNames: t.agentNames.filter((n) => n !== drag.agentName) };
        }
        if (t.id === toTeamId) {
          // avoid duplicates
          if (t.agentNames.includes(drag.agentName)) return t;
          return { ...t, agentNames: [...t.agentNames, drag.agentName] };
        }
        return t;
      })
    );
  }

  function handleAddTeam(name: string) {
    setTeams((prev) => [...prev, { id: mkId(), name, agentNames: [] }]);
  }

  function handleRemoveTeam(teamId: string) {
    setTeams((prev) => {
      const target = prev.find((t) => t.id === teamId);
      if (!target) return prev;
      // orphaned agents go to first remaining team, or a new Unassigned column
      const orphans = target.agentNames;
      const rest = prev.filter((t) => t.id !== teamId);
      if (orphans.length === 0) return rest;
      if (rest.length === 0) {
        return [{ id: mkId(), name: "Unassigned", agentNames: orphans }];
      }
      // append orphans to first column
      return rest.map((t, i) =>
        i === 0 ? { ...t, agentNames: [...t.agentNames, ...orphans] } : t
      );
    });
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* header */}
      <div className="flex shrink-0 items-center gap-3 border-b border-[var(--line)] px-5 py-3">
        <h1 className="section-title">Teams</h1>
        <span className="readout rounded border border-[var(--line-strong)] px-1.5 py-0.5 text-[var(--muted)]">
          Desktop only
        </span>
        <span className="readout ml-auto text-[var(--muted)]">
          {teams.length} teams · {agents.length} agents
        </span>
      </div>

      {/* board */}
      <div className="flex flex-1 gap-3 overflow-x-auto overflow-y-hidden p-5 pb-20">
        {teams.map((team) => (
          <TeamColumn
            key={team.id}
            team={team}
            agents={agents}
            onDragStart={handleDragStart}
            onDrop={handleDrop}
            onRemove={handleRemoveTeam}
          />
        ))}
        <AddTeamInput onAdd={handleAddTeam} />
      </div>
    </div>
  );
}

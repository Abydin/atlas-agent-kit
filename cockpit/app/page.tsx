"use client";
import { useState, useEffect } from "react";
import { Rail, BottomNav, MoreSheet, type ViewId } from "@/components/NavRail";
import { GlobalHeader } from "@/components/GlobalHeader";
import { RightRail } from "@/components/RightRail";
import { CommandPalette } from "@/components/CommandPalette";
import useCommandPalette from "@/hooks/useCommandPalette";
import { CommandSpine } from "@/components/CommandSpine";
import { AgentProfile } from "@/components/AgentProfile";
import { FleetView } from "@/components/FleetView";
import { ProjectsView } from "@/components/ProjectsView";
import { ProjectProfile } from "@/components/ProjectProfile";
import { LearningView } from "@/components/LearningView";
import { ReportsView } from "@/components/ReportsView";
import { TerminalMultiplex } from "@/components/TerminalMultiplex";
import { ApprovalsView } from "@/components/ApprovalsView";
import { OverviewView } from "@/components/OverviewView";
import { RoundTableView } from "@/components/RoundTableView";
import { ResearchView, type RtContext } from "@/components/ResearchView";
import { KnowledgeGraphView } from "@/components/KnowledgeGraphView";
import { ModelsView } from "@/components/ModelsView";
import { ConfigView } from "@/components/ConfigView";
import { SchedulesView } from "@/components/SchedulesView";
import { TeamsView } from "@/components/TeamsView";
import { AboutView } from "@/components/AboutView";
import { AgentDetail } from "@/components/AgentDetail";
import { ProjectorPanel } from "@/components/ProjectorPanel";
import { InFlightView } from "@/components/InFlightView";
import { TaskDetail, type TaskFull } from "@/components/TaskDetail";
import { AgentBuilderView } from "@/components/AgentBuilderView";
import { ConversationsView } from "@/components/ConversationsView";

export default function Page() {
  const [view, setView] = useState<ViewId>("overview");
  const [agent, setAgent] = useState<string | null>(null);
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const [selectedTask, setSelectedTask] = useState<TaskFull | null>(null);
  const [taskProjectLabel, setTaskProjectLabel] = useState<string>("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [rtContext, setRtContext] = useState<RtContext | undefined>(undefined);
  const [rtPrefill, setRtPrefill] = useState<string | undefined>(undefined);
  const [rtResumeId, setRtResumeId] = useState<string | undefined>(undefined);
  const cmdPalette = useCommandPalette();

  // navigate always clears selectedAgent + project so Rail/BottomNav/CommandPalette
  // don't leave Agent Detail or Project Profile visible after switching views
  const navigate = (v: ViewId) => {
    setSelectedAgent(null);
    setProject(null);
    setSelectedTask(null);
    setView(v);
  };

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        cmdPalette.toggle();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [cmdPalette]);

  return (
    <main className="relative z-[1] flex h-[100dvh] w-screen flex-col overflow-hidden">
      <GlobalHeader onOpenCommandPalette={cmdPalette.open} />
      <div className="flex min-h-0 flex-1">
        <Rail active={view} onSelect={navigate} />
        <section className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-[132px] md:pb-20">
          {/* Agent Detail, Project Profile, and Task Detail each replace the content area when selected */}
          <div key={selectedAgent ?? project ?? selectedTask?.id ?? view} className="view-enter h-full">
            {selectedAgent ? (
              <AgentDetail
                agentId={selectedAgent}
                onClose={() => setSelectedAgent(null)}
                onOpenChat={(prefill) => { setSelectedAgent(null); setRtContext(undefined); setRtPrefill(prefill); setView("roundtable"); }}
                onAssignTeam={() => { setSelectedAgent(null); setView("teams"); }}
                onOpenKnowledge={() => { setSelectedAgent(null); setView("knowledge"); }}
              />
            ) : project ? (
              <ProjectProfile name={project} onClose={() => setProject(null)} />
            ) : selectedTask ? (
              <TaskDetail
                task={selectedTask}
                projectLabel={taskProjectLabel}
                onClose={() => setSelectedTask(null)}
              />
            ) : (
              <>
                {view === "overview"    && <OverviewView onSelectAgent={setSelectedAgent} onNavigate={(v) => navigate(v as ViewId)} />}
                {view === "roundtable" && (
                  <RoundTableView
                    // Not keyed on rtResumeId: the outer view-switch remount
                    // (this whole block is already keyed on `view` above) is
                    // what guarantees a fresh mount when navigating in from
                    // Conversations "Resume"; re-keying on rtResumeId here
                    // too would force a SECOND remount the instant the
                    // one-shot resume effect clears it via onResumeConsumed,
                    // racing the just-applied resumed state (see the
                    // `context` one-shot note below for the same class of bug).
                    key={rtPrefill ?? "plain"}
                    context={rtContext}
                    prefill={rtPrefill}
                    onContextConsumed={() => setRtContext(undefined)}
                    resumeId={rtResumeId}
                    onResumeConsumed={() => setRtResumeId(undefined)}
                  />
                )}
                {view === "fleet"      && <FleetView onSelectAgent={setSelectedAgent} />}
                {view === "projects"   && <ProjectsView onSelectProject={setProject} />}
                {view === "research"   && <ResearchView onOpenRoundTable={(ctx) => { setRtPrefill(undefined); setRtContext(ctx); navigate("roundtable"); }} />}
                {view === "knowledge"  && <KnowledgeGraphView />}
                {view === "models"     && <ModelsView onSelectAgent={setSelectedAgent} />}
                {view === "config"     && <ConfigView />}
                {view === "schedules"  && <SchedulesView />}
                {view === "teams"      && <TeamsView />}
                {view === "about"      && <AboutView />}
                {view === "learning"   && <LearningView />}
                {view === "reports"    && <ReportsView onNavigateToTasks={() => navigate("tasks")} />}
                {view === "terminal"   && <TerminalMultiplex />}
                {view === "agentbuilder" && <AgentBuilderView />}
                {view === "conversations" && (
                  <ConversationsView
                    onResume={(cid) => {
                      setRtPrefill(undefined);
                      setRtContext(undefined);
                      setRtResumeId(cid);
                      navigate("roundtable");
                    }}
                  />
                )}
                {view === "approvals"  && <ApprovalsView />}
                {view === "tasks"      && (
                  <InFlightView
                    onSelectTask={(task, projectLabel) => {
                      setSelectedTask(task as TaskFull);
                      setTaskProjectLabel(projectLabel);
                    }}
                  />
                )}
              </>
            )}
          </div>
        </section>
        {view === "roundtable" ? (
          <ProjectorPanel roomId="roundtable" />
        ) : (
          <RightRail onSelectAgent={setSelectedAgent} />
        )}
      </div>
      <BottomNav active={view} onSelect={navigate} onMore={() => setMoreOpen(true)} />
      <MoreSheet open={moreOpen} active={view} onSelect={(v) => navigate(v)} onClose={() => setMoreOpen(false)} />
      {/* single-agent profile overlay */}
      <AgentProfile name={agent} onClose={() => setAgent(null)} />
      {/* universal command spine - present on every room */}
      <CommandSpine onNavigate={navigate} onShowAgent={setAgent} activeAgent={agent} />
      {/* global command palette - ⌘K / Ctrl+K */}
      <CommandPalette
        isOpen={cmdPalette.isOpen}
        onClose={cmdPalette.close}
        onNavigate={navigate}
      />
    </main>
  );
}

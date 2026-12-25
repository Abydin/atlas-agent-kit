// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TaskSlide } from "./TaskSlide";
import type { Slide } from "@/lib/projector/types";

function makeSlide(snapshot: unknown): Slide {
  return { kind: "task", snapshot } as unknown as Slide;
}

let container: HTMLDivElement;
let root: Root;
const originalFetch = global.fetch;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("TaskSlide", () => {
  it("renders a pre-hydrated snapshot (has desc) without calling fetch", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    await act(async () => {
      root.render(<TaskSlide slide={makeSlide({ id: "t-1", desc: "Already hydrated", agent: "Hermes" })} />);
    });

    expect(container.textContent).toContain("Already hydrated");
    expect(container.textContent).toContain("Hermes");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches and renders the found task for an id-only snapshot", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => ({
        tasks: [
          { id: "t-1", desc: "Other task", agent: "Athena" },
          { id: "t-316", desc: "Fix the projector blank card", agent: "Asclepius", agentColor: "#f00", col: "in-progress", progress: 40 },
        ],
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await act(async () => {
      root.render(<TaskSlide slide={makeSlide({ id: "t-316" })} />);
    });
    // flush the fetch().then() microtasks
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(fetchMock).toHaveBeenCalledWith("/api/tasks");
    expect(container.textContent).toContain("Fix the projector blank card");
    expect(container.textContent).toContain("Asclepius");
  });

  it("renders a not-found state when the id-only snapshot's id isn't in /api/tasks", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => ({ tasks: [{ id: "t-1", desc: "Other task", agent: "Athena" }] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await act(async () => {
      root.render(<TaskSlide slide={makeSlide({ id: "t-999" })} />);
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(container.textContent).toContain("t-999 not found");
  });
});

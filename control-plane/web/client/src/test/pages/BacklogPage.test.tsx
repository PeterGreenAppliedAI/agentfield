import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/api", () => ({ getGlobalApiKey: () => "api-key" }));

import { BacklogPage, lastTriage, normaliseBacklog } from "@/pages/BacklogPage";

const REPO = "o/app";
const OTHER = "o/tool";

function backlog(started = false) {
  return {
    [REPO]: {
      triage: { first_approved: true, last: "2026-12-08T05:00:00Z: 2 of 2 workstreams filed, 0 reranked" },
      workstreams: [
        { issue: 301, title: "Phone layout works", rank: 1, category: "presentation", severity: "critical", state: started ? "started" : "waiting", url: "https://github.com/o/app/issues/301", size: "small", items: 4, why: "Pages overflow on phones." },
        { issue: 302, title: "Search finds archived records", rank: 2, category: "function", severity: "high", state: "waiting", url: "https://github.com/o/app/issues/302", size: "medium", items: 2 },
      ],
    },
    [OTHER]: { triage: { first_approved: false, running_since: new Date().toISOString(), run_id: "run_tri" }, workstreams: [] },
  };
}

type Call = { url: string; body: { input: Record<string, unknown> }; key: string | null };
let calls: Call[] = [];
let startedNow = false;

beforeEach(() => {
  calls = [];
  startedNow = false;
  try {
    localStorage.clear();
  } catch {
    // no storage
  }
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, body, key: (init.headers as Record<string, string>)["X-API-Key"] ?? null });
    let out: unknown = {};
    if (url.endsWith("/api/v1/execute/factory.backlog")) out = { status: "succeeded", result: backlog(startedNow) };
    if (url.endsWith("/api/v1/execute/factory.start_workstream")) {
      startedNow = true;
      out = { status: "succeeded", result: { started: 301 } };
    }
    if (url.endsWith("/api/v1/execute/async/factory.triage")) out = { status: "queued", run_id: "run_new" };
    return new Response(JSON.stringify(out), { status: 200 });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage() {
  return render(
    <MemoryRouter>
      <BacklogPage />
    </MemoryRouter>,
  );
}

describe("BacklogPage", () => {
  it("normalises an older station's bare lists and nulls", () => {
    const n = normaliseBacklog({ a: null, b: [{ issue: 1 }], c: { workstreams: null, error: "x" } });
    expect(n.a.workstreams).toEqual([]);
    expect(n.b.workstreams).toHaveLength(1);
    expect(n.c).toMatchObject({ workstreams: [], error: "x" });
  });

  it("reads the factory's last triage line in plain words", () => {
    const at = new Date(Date.now() - 2 * 3600 * 1000).toISOString().replace(/\.\d+Z$/, "Z");
    expect(lastTriage(`${at}: 7 of 7 workstreams filed, 0 reranked`)).toBe("2 h ago: 7 of 7 workstreams filed");
    expect(lastTriage("something else")).toBe("something else");
  });

  it("shows every repository's ranked workstreams with the API key, and a first triage's plan card", async () => {
    renderPage();
    expect(await screen.findByText("Phone layout works")).toBeInTheDocument();
    expect(calls[0].key).toBe("api-key");
    expect(calls[0].body.input).toEqual({});
    const app = screen.getByRole("region", { name: `Backlog of ${REPO}` });
    expect(within(app).getByText("critical")).toBeInTheDocument();
    expect(within(app).getByText("4 items")).toBeInTheDocument();
    const tool = screen.getByRole("region", { name: `Backlog of ${OTHER}` });
    expect(within(tool).getByRole("link", { name: "Open the plan card" })).toHaveAttribute("href", "/runs/run_tri");
    expect(within(tool).getByRole("button", { name: /Triage running/ })).toBeDisabled();
  });

  it("starts a workstream only after it is confirmed, then the next one queues", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Start #301" }));
    expect(calls.some((c) => c.url.includes("start_workstream"))).toBe(false);
    await user.click(await screen.findByRole("button", { name: "Start it" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/factory.start_workstream"))).toBe(true));
    const start = calls.find((c) => c.url.endsWith("/factory.start_workstream"));
    expect(start?.body.input).toEqual({ repo: REPO, issue: 301 });
    expect(await screen.findByText("Started")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start #302" })).toHaveTextContent("Queue");
  });

  it("runs triage for one repository and links its run", async () => {
    const user = userEvent.setup();
    renderPage();
    const app = await screen.findByRole("region", { name: `Backlog of ${REPO}` });
    await user.click(within(app).getByRole("button", { name: /^Triage$/ }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/async/factory.triage"))).toBe(true));
    expect(calls.find((c) => c.url.endsWith("/async/factory.triage"))?.body.input).toEqual({ repo: REPO });
    expect(await within(app).findByRole("link", { name: "Open the run" })).toHaveAttribute("href", "/runs/run_new");
  });

  it("reports a failed read instead of an empty backlog", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("node offline", { status: 503 })));
    renderPage();
    expect(await screen.findByText(/The backlog couldn't be read: node offline/)).toBeInTheDocument();
  });
});

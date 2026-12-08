import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
        { issue: 301, title: "Phone layout works", rank: 1, category: "presentation", severity: "critical", state: started ? "started" : "waiting", url: "https://github.com/o/app/issues/301", size: "small", items: 4, reports: 9, why: "Pages overflow on phones." },
        { issue: 302, title: "Search finds archived records", rank: 2, category: "function", severity: "high", state: "waiting", url: "https://github.com/o/app/issues/302", size: "medium", items: 2 },
      ],
    },
    [OTHER]: { triage: { first_approved: false, running_since: new Date().toISOString(), run_id: "run_tri" }, workstreams: [] },
  };
}

type Call = { url: string; body: { input: Record<string, unknown> }; key: string | null };
let calls: Call[] = [];
let startedNow = false;
let triageStatus = "running";
let triageRecordError = "";
let memorySaved = true;

beforeEach(() => {
  calls = [];
  startedNow = false;
  triageStatus = "running";
  triageRecordError = "";
  memorySaved = true;
  try {
    localStorage.clear();
  } catch {
    // no storage
  }
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : { input: {} };
    calls.push({ url, body, key: (init.headers as Record<string, string>)["X-API-Key"] ?? null });
    let out: unknown = {};
    const current = () => {
      const b = backlog(startedNow) as Record<string, { triage: Record<string, unknown> }>;
      if (triageRecordError) b[REPO].triage = { error: triageRecordError };
      return b;
    };
    if (url.endsWith("/api/v1/memory/get")) {
      if (!memorySaved) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      out = { key: "backlog/all", data: { read_at: new Date(Date.now() - 4 * 60000).toISOString(), repos: current() } };
    }
    if (url.endsWith("/api/v1/execute/factory.backlog")) out = { status: "succeeded", result: current() };
    if (url.endsWith("/api/v1/executions/exec_new")) out = { status: triageStatus, error: "Astra didn't answer", result: { filed: 0 } };
    if (url.endsWith("/api/v1/execute/factory.start_workstream")) {
      startedNow = true;
      out = { status: "succeeded", result: { started: body.input.issue } };
    }
    if (url.endsWith("/api/v1/execute/async/factory.triage")) out = { status: "queued", run_id: "run_new", execution_id: "exec_new" };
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
    // opening the page reads the factory's saved copy: no run is started
    expect(calls.map((c) => c.url.replace("http://localhost:3000", ""))).toEqual(["/api/v1/memory/get"]);
    expect(calls[0].body).toEqual({ key: "backlog/all", scope: "global" });
    expect(screen.getByText("Read from GitHub 4 min ago")).toBeInTheDocument();
    const app = screen.getByRole("region", { name: `Backlog of ${REPO}` });
    expect(within(app).getByText("critical")).toBeInTheDocument();
    expect(within(app).getByText("4 items (9 reports)")).toBeInTheDocument();
    expect(within(app).getByText("2 items")).toBeInTheDocument();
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
    expect(screen.getByRole("button", { name: "Queue #302" })).toHaveTextContent("Queue");
    await user.click(screen.getByRole("button", { name: "Queue #302" }));
    await user.click(await screen.findByRole("button", { name: "Queue it" }));
    expect(await screen.findByText(/Queued #302\. It starts by itself/)).toBeInTheDocument();
  });

  it("refuses a confirmation that isn't for the issue started, and an array for a backlog", async () => {
    const user = userEvent.setup();
    const ok = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) =>
      url.endsWith("/factory.start_workstream") ? new Response(JSON.stringify({ status: "succeeded", result: { started: true } }), { status: 200 }) : ok(url, init)));
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Start #301" }));
    await user.click(await screen.findByRole("button", { name: "Start it" }));
    expect(await screen.findByText(/#301 couldn't start: the factory didn't confirm it/)).toBeInTheDocument();
    cleanup();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "succeeded", result: [] }), { status: 200 })));
    renderPage();
    expect(await screen.findByText(/the factory's answer carried no backlog/)).toBeInTheDocument();
  });

  it("asks the factory once when no copy is saved yet, and Refresh reads GitHub afresh", async () => {
    const user = userEvent.setup();
    memorySaved = false;
    renderPage();
    expect(await screen.findByText("Phone layout works")).toBeInTheDocument();
    expect(calls.filter((c) => c.url.endsWith("/execute/factory.backlog"))).toHaveLength(1);
    memorySaved = true;
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/execute/factory.backlog"))).toHaveLength(2));
  });

  it("never reads an unreadable answer as an empty backlog", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>sign in</html>", { status: 200 })));
    renderPage();
    expect(await screen.findByText(/The backlog couldn't be read: the platform's answer couldn't be read/)).toBeInTheDocument();
    expect(screen.queryByText("The factory lists no repositories.")).not.toBeInTheDocument();
  });

  it("keeps Triage off while the triage state can't be read", async () => {
    triageRecordError = "the triage record couldn't be read: timeout";
    renderPage();
    const app = await screen.findByRole("region", { name: `Backlog of ${REPO}` });
    expect(within(app).getByRole("button", { name: /^Triage$/ })).toBeDisabled();
    expect(within(app).getByText(/Whether a triage is running couldn't be checked/)).toBeInTheDocument();
  });

  it("follows a started triage until it ends, and reports a failure", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage();
      const app = await screen.findByRole("region", { name: `Backlog of ${REPO}` });
      fireEvent.click(within(app).getByRole("button", { name: /^Triage$/ }));
      expect(await within(app).findByRole("button", { name: /Triage running/ })).toBeDisabled();
      await act(async () => {
        vi.advanceTimersByTime(15000);
      });
      expect(within(app).getByRole("button", { name: /Triage running/ })).toBeDisabled(); // still running
      triageStatus = "failed";
      await act(async () => {
        vi.advanceTimersByTime(15000);
      });
      expect(await within(app).findByText(/Triage failed: Astra didn't answer/)).toBeInTheDocument();
      await waitFor(() => expect(within(app).getByRole("button", { name: /^Triage$/ })).toBeEnabled());
    } finally {
      vi.useRealTimers();
    }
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

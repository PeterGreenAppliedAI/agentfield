import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/api", () => ({ getGlobalApiKey: () => "api-key" }));

import { ANY, BacklogPage, blockerLine, groupOf, lastTriage, narrow, NONE, normaliseBacklog, stageLine, tagOf, TYPE_NAME, TYPE_TAG, type View, type Workstream } from "@/pages/BacklogPage";

const REPO = "o/app";
const OTHER = "o/tool";

function backlog(started = false) {
  return {
    [REPO]: {
      triage: { first_approved: true, last: "2026-12-08T05:00:00Z: 2 of 2 workstreams filed, 0 reranked" },
      release: { stage: "mvp", from: "RELEASE.md", state: "in force" },
      workstreams: [
        { issue: 301, title: "Phone layout works", rank: 1, type: "blocker", state: started ? "started" : "waiting", url: "https://github.com/o/app/issues/301", size: "small", items: 4, reports: 9, why: "Pages overflow on phones.", release: "blocks" },
        { issue: 302, title: "Search finds archived records", rank: 2, type: "suspected", state: "waiting", url: "https://github.com/o/app/issues/302", size: "medium", items: 2, checked: "Checked 22 Dec: 2 couldn't tell" },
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
    if (url.endsWith("/api/v1/execute/async/factory.backlog_check")) out = { status: "queued", run_id: "run_chk", execution_id: "exec_chk" };
    if (url.endsWith("/api/v1/execute/async/factory.release_contract")) out = { status: "queued", run_id: "run_rel", execution_id: "exec_rel" };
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
    expect(within(app).getByText("Blocks a release")).toBeInTheDocument();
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

  it("starts a check of one workstream, of the blockers, and of everything only after a question", async () => {
    const user = userEvent.setup();
    startedNow = true;
    renderPage();
    const app = await screen.findByRole("region", { name: `Backlog of ${REPO}` });
    expect(await within(app).findByText("Checked 22 Dec: 2 couldn't tell")).toBeInTheDocument();
    expect(within(app).queryByRole("button", { name: "Check #301" })).toBeNull(); // started: it belongs to its goal
    const sent = () => calls.filter((c) => c.url.endsWith("/execute/async/factory.backlog_check")).map((c) => c.body.input);
    await user.click(within(app).getByRole("button", { name: "Check #302" }));
    expect(await screen.findByText(/Check started/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the run" })).toHaveAttribute("href", "/runs/run_chk");
    await user.click(within(app).getByRole("button", { name: "Check blockers" }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    await waitFor(() => expect(within(app).getByRole("button", { name: "Check all" })).toBeEnabled()); // the last start ended
    await user.click(await within(app).findByRole("button", { name: "Check all" }));
    expect(sent()).toHaveLength(2);
    await user.click(await screen.findByRole("button", { name: "Check all" })); // the question's own button: the page behind it is hidden
    await waitFor(() => expect(sent()).toEqual([{ repo: REPO, issue: 302 }, { repo: REPO, scope: "blockers" }, { repo: REPO, scope: "all" }]));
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

  // The owner, 20 Dec 2026: no real way to sort through a long backlog to find what they need.
  const all: View = { q: "", side: ANY, type: ANY, size: ANY, blocks: false, sort: "rank" };
  const ws = (n: number, w: Partial<Workstream>): Workstream => ({ issue: n, title: `t${n}`, rank: n, state: "waiting", url: "", ...w });
  const list = [
    ws(1, { title: "Timer replacement", type: "everyday-bug", size: "medium", items: 2 }),
    ws(2, { title: "Phone layout", type: "blocker", size: "large", items: 1, release: "blocks" }),
    ws(3, { title: "Test reader", type: "code-health", size: "small", items: 5, why: "blank lines in pre-line text" }),
    ws(4, { title: "Untriaged" }),
  ];
  const ids = (v: Partial<View>) => narrow(list, { ...all, ...v }).map((w) => w.issue);

  it("narrows the list by search, side, type, size and release, and sorts it within the order of work", () => {
    expect(ids({})).toEqual([2, 1, 3, 4]);
    expect(ids({ q: "PHONE" })).toEqual([2]);
    expect(ids({ q: "pre-line" })).toEqual([3]); // the why text too
    expect(ids({ q: "#3" })).toEqual([3]);
    expect(ids({ q: "3" })).toEqual([3]);
    expect(ids({ type: "everyday-bug" })).toEqual([1]);
    expect(ids({ type: NONE })).toEqual([4]);
    // the owner, 24 Dec: front end and back end apart; a workstream on two sides shows under both
    const sided = [ws(1, { sides: ["front", "back"] }), ws(2, { sides: ["tests"] }), ws(3, {})];
    const on = (side: string) => narrow(sided, { ...all, side }).map((w) => w.issue);
    expect([on("front"), on("back"), on("tests"), on(NONE), on(ANY)]).toEqual([[1], [1], [2], [3], [1, 2, 3]]);
    expect(ids({ type: NONE, size: NONE })).toEqual([4]);
    // the filter follows the heading: one waiting to be judged again reads "Not sorted yet"
    const waiting = [ws(7, { type: "everyday-bug", pending: true }), ws(8, { type: "everyday-bug" })];
    expect(narrow(waiting, { ...all, type: NONE }).map((w) => w.issue)).toEqual([7]);
    expect(narrow(waiting, { ...all, type: "everyday-bug" }).map((w) => w.issue)).toEqual([8]);
    expect(ids({ blocks: true })).toEqual([2]);
    // the types keep their order whatever the sort (blockers first: the owner, 20 Dec); each sort orders within them
    expect(ids({ sort: "size" })).toEqual([2, 1, 3, 4]);
    expect(ids({ type: "code-health", size: "large" })).toEqual([]);
    // ties keep the factory's order: 5 ranked before 4
    const bugs = [ws(5, { type: "everyday-bug" }), ws(4, { type: "everyday-bug" }), ws(6, { type: "everyday-bug", size: "small" })];
    expect(narrow(bugs, { ...all, sort: "size" }).map((w) => w.issue)).toEqual([6, 5, 4]);
    expect(list.map((w) => w.issue)).toEqual([1, 2, 3, 4]); // the factory's list isn't reordered
  });

  it("searches and filters on the page, says how many it shows, remembers the view and clears it", async () => {
    const user = userEvent.setup();
    const { unmount } = renderPage();
    const app = await screen.findByRole("region", { name: `Backlog of ${REPO}` });
    await user.type(screen.getByRole("textbox", { name: "Search workstreams" }), "archived");
    await waitFor(() => expect(within(app).queryByText("Phone layout works")).not.toBeInTheDocument());
    expect(within(app).getByText("Search finds archived records")).toBeInTheDocument();
    expect(within(app).getByText(/Showing 1 of/)).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Search workstreams" }), " nothing like this");
    expect(await within(app).findByText("No workstream here matches the search and filters.")).toBeInTheDocument();
    unmount();
    renderPage(); // remembered
    expect(await screen.findByDisplayValue("archived nothing like this")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Clear/ }));
    expect(await screen.findByText("Phone layout works")).toBeInTheDocument();
    expect(screen.getByText("Search finds archived records")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: `Backlog of ${REPO}` })).getByText(/Showing 2 of 2 workstreams/)).toBeInTheDocument();
  });

  it("still names a started workstream a filter hides, and Start acts on the row shown", async () => {
    startedNow = true;
    const user = userEvent.setup();
    renderPage();
    const app = await screen.findByRole("region", { name: `Backlog of ${REPO}` });
    await user.type(screen.getByRole("textbox", { name: "Search workstreams" }), "#302");
    await waitFor(() => expect(within(app).queryByText("Phone layout works")).not.toBeInTheDocument());
    expect(within(app).getByText(/#301 started/)).toBeInTheDocument();
    await user.click(within(app).getByRole("button", { name: "Queue #302" }));
    expect(await screen.findByText("Queue #302?")).toBeInTheDocument();
  });

  it("says plainly how many block the release, and the stage and where it comes from", () => {
    const ws = [{ release: "blocks", type: "blocker" }, { release: "blocks", type: "security" }, { type: "on-request" }, { type: "not-proven" }] as Workstream[];
    expect(blockerLine(ws)).toBe("2 release blockers · 2 others, not blocking");
    expect(blockerLine([{ release: "blocks" }] as Workstream[])).toBe("1 release blocker · 0 others, not blocking");
    expect(ws.map(groupOf)).toEqual(["Blockers", "Security", "On request", "Not proven: needs a check"]);
    expect(stageLine({ stage: "beta", from: "RELEASE.md" })).toBe("Stage: Beta, from the approved RELEASE.md");
    expect(stageLine({ stage: "mvp", from: "setting", state: "none", waiting: true })).toBe(
      "Stage: MVP, from your setting (no approved RELEASE.md on main; its card is waiting for you)",
    );
    expect(stageLine({ error: "main couldn't be read" })).toBe("Stage unknown: main couldn't be read");
    // Astra, package 3 recheck #13: no contract and no triage with the setting since: the stage isn't claimed
    expect(stageLine({ state: "none" })).toBe("Stage: known after the next triage (no approved RELEASE.md on main)");
    // not sorted, or judged for another stage, is neither a blocker nor "not blocking"
    const moved = [{ release: "blocks", type: "", pending: true }, { pending: true, type: "everyday-bug" }, {}, { type: "everyday-bug" }] as Workstream[];
    expect(blockerLine(moved)).toBe("1 release blocker · 1 other, not blocking · 2 not sorted yet");
    expect(moved.map(groupOf)).toEqual(["Blockers", "Not sorted yet", "Not sorted yet", "Everyday bugs"]);
  });

  it("shows what is only suspected apart, right after the blockers", () => {
    const ws = [{ issue: 1, type: "on-request" }, { issue: 2, type: "suspected", items: 9 }, { issue: 3, type: "blocker", release: "blocks", items: 1 }] as Workstream[];
    expect(blockerLine(ws)).toBe("1 release blocker · 1 suspected, to check first · 1 other, not blocking");
    const v = { ...all, blocks: true, sort: "items" };
    expect(narrow(ws, v).map((w) => w.issue)).toEqual([3, 2]);
    expect(narrow(ws, { ...v, blocks: false }).map((w) => w.issue)).toEqual([3, 2, 1]);
  });

  it("leads with the blockers and heads each type", async () => {
    renderPage();
    const app = await screen.findByRole("region", { name: `Backlog of ${REPO}` });
    expect(await within(app).findByText("1 release blocker · 1 suspected, to check first · 0 others, not blocking")).toBeInTheDocument();
    expect(within(app).getByText("Stage: MVP, from the approved RELEASE.md")).toBeInTheDocument();
    const headings = within(app).getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(["Blockers (1)", "Suspected blockers and security items: check first (1)"]);
  });

  it("tags each workstream with the type it is headed under, in that type's colour", async () => {
    expect(Object.keys(TYPE_TAG)).toEqual(Object.keys(TYPE_NAME)); // no type without a tag
    const w = (o: object) => o as Workstream;
    expect(tagOf(w({ type: "everyday-bug" }))).toEqual(TYPE_TAG["everyday-bug"]);
    expect(tagOf(w({ type: "everyday-bug", pending: true }))[0]).toBe("Not sorted yet");
    expect(tagOf(w({ type: "", release: "blocks" }))[0]).toBe("Blocker");
    expect([groupOf(w({ type: "constructor", release: "blocks" })), tagOf(w({ type: "constructor", release: "blocks" }))[0]]).toEqual(["Blockers", "Blocker"]);
    expect([groupOf(w({ type: "new-kind" })), tagOf(w({ type: "new-kind" }))[0]]).toEqual(["Not sorted yet", "Not sorted yet"]);
    render(<MemoryRouter><BacklogPage /></MemoryRouter>);
    expect(await screen.findByText("Blocker")).toHaveClass("text-red-600");
    expect(screen.getByText("Suspected: check first")).toHaveClass("text-orange-600");
  });

  it("keeps the release blockers first and headed under another sort", async () => {
    localStorage.setItem("devmesh.backlog.view", JSON.stringify({ sort: "items" }));
    renderPage();
    const app = await screen.findByRole("region", { name: `Backlog of ${REPO}` });
    await within(app).findByText("Phone layout works");
    expect(within(app).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Blockers (1)", "Suspected blockers and security items: check first (1)"]);
  });

  it("moves the stage only after it is confirmed, and says the stage changes only once approved and merged", async () => {
    // jsdom has no pointer capture or scrolling, which the dropdown uses
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.releasePointerCapture ??= () => undefined;
    Element.prototype.scrollIntoView ??= () => undefined;
    const user = userEvent.setup();
    renderPage();
    const app = await screen.findByRole("region", { name: `Backlog of ${REPO}` });
    await user.click(within(app).getByRole("combobox", { name: `Move ${REPO} to another stage` }));
    expect(screen.queryByRole("option", { name: "Move to MVP" })).not.toBeInTheDocument(); // it is at MVP already
    await user.click(await screen.findByRole("option", { name: "Move to Beta" }));
    expect(calls.some((c) => c.url.includes("release_contract"))).toBe(false);
    await user.click(await screen.findByRole("button", { name: "Ask for the new RELEASE.md" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/execute/async/factory.release_contract"))).toBe(true));
    expect(calls.find((c) => c.url.endsWith("/factory.release_contract"))?.body.input).toEqual({ repo: REPO, stage: "beta" });
    expect(await within(app).findByText(/The stage changes only once you approve it and merge its pull request/)).toBeInTheDocument();
  });

  it("ignores a saved filter the page no longer offers", async () => {
    localStorage.setItem("devmesh.backlog.view", JSON.stringify({ category: "function", type: "retired", sort: "severity" }));
    renderPage();
    expect(await screen.findByText("Phone layout works")).toBeInTheDocument();
    expect(screen.getByText("Search finds archived records")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Clear/ })).not.toBeInTheDocument();
  });
});

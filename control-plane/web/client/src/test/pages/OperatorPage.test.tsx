import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/api", () => ({ getGlobalApiKey: () => "api-key" }));

import { normaliseLog, OperatorPage } from "@/pages/OperatorPage";

const REPO = "o/app";
const LOOK = {
  at: "2026-12-13T12:45:00Z",
  trigger: "o/app has 2 open goal(s) (#393, #386) and no goal has run there since 12:39 UTC",
  summary: "#386 stopped on a transcript paging test its part never touched; #393 waits behind it.",
  findings: [{ what: "The paging test fails whenever CSS grows", why: "every page inlines the stylesheet", evidence: ["src/html.ts"] }],
  actions: [
    { type: "file_root_cause", repo: REPO, title: "Serve the stylesheet once", result: { done: true, issue: 435, started: true, note: "started: it runs as a goal now" } },
    { type: "answer_question", repo: REPO, issue: 393, key: "budget", result: { done: false, why: "no standing answer 'budget' for o/app" } },
  ],
  recommendations: ["Restart #386 in AgentField once #435 has merged"],
  secs: 420,
};

let calls: { url: string; body: unknown }[] = [];
let saved: unknown[] | null = [LOOK];

beforeEach(() => {
  calls = [];
  saved = [LOOK];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    if (url.endsWith("/api/v1/memory/get")) {
      if (saved === null) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      return new Response(JSON.stringify({ key: "operator/log", data: saved }), { status: 200 });
    }
    if (url.endsWith("/api/v1/execute/async/factory.operator")) return new Response(JSON.stringify({ execution_id: "exec_op" }), { status: 200 });
    return new Response(JSON.stringify({ status: "running" }), { status: 200 });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("OperatorPage", () => {
  it("shows the latest look: what happened, what it did and what is left for the owner", async () => {
    render(<MemoryRouter><OperatorPage /></MemoryRouter>);
    expect(await screen.findByText(/#386 stopped on a transcript paging test/)).toBeTruthy();
    expect(screen.getByText(/Filed a root-cause fix/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /#435/ }).getAttribute("href")).toBe("https://github.com/o/app/issues/435");
    expect(screen.getByText(/not done: no standing answer 'budget'/)).toBeTruthy();
    expect(screen.getByText("Restart #386 in AgentField once #435 has merged")).toBeTruthy();
  });

  it("asks the factory's operator with the owner's question", async () => {
    render(<MemoryRouter><OperatorPage /></MemoryRouter>);
    await screen.findByText(/#386 stopped/);
    await userEvent.type(screen.getByLabelText(/Ask what's happening/), "Why didn't #393 start?");
    await userEvent.click(screen.getByRole("button", { name: /Ask/ }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/api/v1/execute/async/factory.operator"))).toBe(true));
    const sent = calls.find((c) => c.url.endsWith("/api/v1/execute/async/factory.operator"))!.body as { input: { question: string } };
    expect(sent.input.question).toBe("Why didn't #393 start?");
    expect(await screen.findByText(/Looking…/)).toBeTruthy();
  });

  it("says plainly when there is no look yet", async () => {
    saved = null;
    render(<MemoryRouter><OperatorPage /></MemoryRouter>);
    expect(await screen.findByText(/No looks yet/)).toBeTruthy();
  });

  it("leaves out anything in the saved log that isn't a record", () => {
    expect(normaliseLog([LOOK, null, 3, { trigger: "no time" }])).toHaveLength(1);
    expect(normaliseLog({})).toEqual([]);
  });
});

describe("normaliseLog guards old and malformed records", () => {
  it("shows a finding whose evidence was saved as one string, and an action that isn't an object", async () => {
    saved = [{ ...LOOK, findings: [{ what: "w", why: "y", evidence: "src/html.ts" }, "plain finding"], actions: ["oops"], recommendations: "one" }];
    render(<MemoryRouter><OperatorPage /></MemoryRouter>);
    expect(await screen.findByText(/Seen in: src\/html.ts/)).toBeTruthy();
    expect(screen.getByText("plain finding")).toBeTruthy();
    expect(screen.getByText("one")).toBeTruthy();
  });
});

describe("normaliseLog never throws on saved values", () => {
  it("shows an object whose toString isn't a function", () => {
    const rec = normaliseLog([{ ...LOOK, findings: [{ what: "w", evidence: [{ toString: "file.ts:12" }] }] }]);
    expect(rec[0].findings?.[0].evidence?.[0]).toContain("file.ts:12");
  });
});

describe("normaliseLog makes every action field text", () => {
  it("renders a refused action whose title was an object", async () => {
    saved = [{ ...LOOK, actions: [{ type: "file_root_cause", repo: { toString: "x" }, title: { toString: "bad" }, result: { done: false, why: { toString: "y" } } }] }];
    render(<MemoryRouter><OperatorPage /></MemoryRouter>);
    expect(await screen.findByText(/Filed a root-cause fix/)).toBeTruthy();
  });
});

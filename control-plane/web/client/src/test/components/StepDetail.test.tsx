import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { StepDetail } from "@/components/StepDetail";

const state = vi.hoisted(() => ({
  useStepDetail: vi.fn(),
  useQuery: vi.fn(),
  invalidateQueries: vi.fn(),
  retryExecutionWebhook: vi.fn(),
  clipboardWriteText: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (opts: unknown) => state.useQuery(opts),
  useQueryClient: () => ({
    invalidateQueries: state.invalidateQueries,
  }),
}));

vi.mock("react-router", () => ({
  Link: ({
    to,
    children,
    ...props
  }: React.PropsWithChildren<{ to: string } & React.AnchorHTMLAttributes<HTMLAnchorElement>>) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/services/api", () => ({
  getGlobalApiKey: () => "api-key",
}));

vi.mock("@/hooks/queries", () => ({
  useStepDetail: (executionId: string) => state.useStepDetail(executionId),
}));

vi.mock("@/services/executionsApi", () => ({
  retryExecutionWebhook: (executionId: string) => state.retryExecutionWebhook(executionId),
}));

vi.mock("@/components/ui/scroll-area", () => ({
  ScrollArea: ({ children, ...props }: React.PropsWithChildren<React.HTMLAttributes<HTMLDivElement>>) => (
    <div {...props}>{children}</div>
  ),
}));

vi.mock("@/components/ui/badge", () => ({
  Badge: ({ children }: React.PropsWithChildren) => <span>{children}</span>,
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onClick,
    disabled,
    title,
    "aria-label": ariaLabel,
    ...props
  }: React.PropsWithChildren<React.ButtonHTMLAttributes<HTMLButtonElement>>) => (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      {...props}
    >
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/skeleton", () => ({
  Skeleton: (props: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>loading</div>,
}));

vi.mock("@/components/ui/collapsible", () => ({
  Collapsible: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  CollapsibleTrigger: ({
    children,
    className,
    ...props
  }: React.PropsWithChildren<React.ButtonHTMLAttributes<HTMLButtonElement>>) => (
    <button type="button" className={className} {...props}>
      {children}
    </button>
  ),
  CollapsibleContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));

vi.mock("@/components/ui/card", () => ({
  Card: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  CardContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  CardHeader: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  CardTitle: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuLabel: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onSelect,
  }: React.PropsWithChildren<{ onSelect?: () => void }>) => (
    <button type="button" onClick={onSelect}>
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  TooltipProvider: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  TooltipTrigger: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  TooltipContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));

vi.mock("@/components/ui/json-syntax-highlight", () => ({
  JsonHighlightedPre: ({ data }: { data: unknown }) => (
    <pre>{JSON.stringify(data, null, 2)}</pre>
  ),
}));

vi.mock("@/components/StepProvenanceCard", () => ({
  StepProvenanceCard: ({
    callerDid,
    targetDid,
  }: {
    callerDid?: string;
    targetDid?: string;
  }) => <div>Provenance {callerDid} {targetDid}</div>,
}));

vi.mock("@/components/ui/icon-bridge", () => ({
  ChevronDown: () => <span>chevron-down</span>,
  Network: () => <span>network</span>,
}));

vi.mock("lucide-react", () => ({
  Copy: () => <span>copy</span>,
  Check: () => <span>check</span>,
  ShieldAlert: () => <span>shield-alert</span>,
  RefreshCw: () => <span>refresh</span>,
  Terminal: () => <span>terminal</span>,
  Info: () => <span>info</span>,
}));

vi.mock("@/lib/utils", () => ({
  cn: (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(" "),
}));

vi.mock("@/components/RunTrace", () => ({
  formatDuration: (durationMs?: number) => `${durationMs ?? 0}ms`,
}));

function buildExecution(overrides: Record<string, unknown> = {}) {
  return {
    execution_id: "exec-1",
    workflow_id: "wf-1",
    reasoner_id: "planner",
    agent_node_id: "agent-1",
    duration_ms: 1250,
    workflow_depth: 2,
    caller_did: "did:caller:1",
    target_did: "did:target:1",
    input_hash: "input-hash",
    output_hash: "output-hash",
    input_data: { hello: "world" },
    output_data: { ok: true },
    notes: [
      {
        timestamp: "2026-04-08T00:00:00Z",
        message: "step note",
        tags: ["debug"],
      },
    ],
    webhook_registered: true,
    webhook_events: [
      {
        id: "event-1",
        event_type: "completed",
        status: "failed",
        http_status: 500,
        created_at: "2026-04-08T00:00:00Z",
      },
    ],
    status: "waiting", // a pending approval's step waits for the answer
    approval_request_id: "approval-1",
    approval_status: "pending",
    approval_requested_at: "2026-04-08T00:00:00Z",
    error_message: "",
    ...overrides,
  };
}

const PENDING = { status: "pending", approval_request_id: "approval-1", question: "Approve the design?", body: "The design." };

describe("StepDetail", () => {
  beforeEach(() => {
    state.useQuery.mockReturnValue({ data: undefined, isError: false, isLoading: false, refetch: vi.fn() });
    state.useStepDetail.mockReset();
    state.invalidateQueries.mockReset();
    state.retryExecutionWebhook.mockReset();
    state.retryExecutionWebhook.mockResolvedValue(undefined);
    state.clipboardWriteText.mockReset();
    state.clipboardWriteText.mockResolvedValue(undefined);
    vi.restoreAllMocks();

    Object.defineProperty(window, "location", {
      configurable: true,
      value: { origin: "http://localhost:3000" },
    });

    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: vi.fn(() => "api-key"),
      },
    });

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: state.clipboardWriteText,
      },
    });
  });

  it("renders loading and empty states", () => {
    state.useStepDetail.mockReturnValueOnce({ data: undefined, isLoading: true });
    const { rerender } = render(<StepDetail executionId="exec-1" />);
    expect(screen.getAllByText("loading").length).toBeGreaterThan(0);

    state.useStepDetail.mockReturnValueOnce({ data: null, isLoading: false });
    rerender(<StepDetail executionId="exec-1" />);
    expect(screen.getByText("Step not found")).toBeInTheDocument();
  });

  it("renders execution details and supports copy and retry interactions", async () => {
    const user = userEvent.setup();
    state.useStepDetail.mockReturnValue({
      data: buildExecution(),
      isLoading: false,
    });

    render(<StepDetail executionId="exec-1" />);

    expect(screen.getByText("planner")).toBeInTheDocument();
    expect(screen.getByText(/Agent: agent-1/)).toBeInTheDocument();
    expect(screen.getByText("Provenance did:caller:1 did:target:1")).toBeInTheDocument();
    expect(screen.getByText(/step note/)).toBeInTheDocument();
    expect(screen.getByText(/HTTP 500/)).toBeInTheDocument();
    expect(screen.getByText("Human Approval Required")).toBeInTheDocument();
    expect(screen.getByText("pending")).toBeInTheDocument();

    await user.click(screen.getByTitle("Copy workflow ID"));
    expect(await screen.findByText("check")).toBeInTheDocument();

    await user.click(screen.getByLabelText("Copy input JSON"));
    expect(await screen.findAllByText("check")).toHaveLength(2);

  });

  it("renders external capability metadata and ignores non-boundary borrowed summaries", () => {
    state.useStepDetail.mockReturnValue({
      data: buildExecution({
        output_data: {
          external: {
            kind: "ard",
            logical_id: " external.market_data.pricing_benchmark ",
            publisher: " MarketDataCo ",
            identifier: "urn:ai:marketdata.local:agentfield:market-data:reasoner:pricing_benchmark",
            adapter: "agentfield",
            policy: "aggregate-only",
            transport: "agentfield.execute",
            mode: "ard-imported-execute",
            provider_run_id: "run-provider",
            provider_execution_id: "exec-provider",
            provider_control_plane_url: "http://market-control-plane:8080",
          },
        },
      }),
      isLoading: false,
    });

    const { rerender } = render(<StepDetail executionId="exec-1" />);

    expect(screen.getByText("External capability")).toBeInTheDocument();
    expect(screen.getByText("MarketDataCo")).toBeInTheDocument();
    expect(screen.getByText("external.market_data.pricing_benchmark")).toBeInTheDocument();
    expect(screen.getByText("urn:ai:marketdata.local:agentfield:market-data:reasoner:pricing_benchmark")).toBeInTheDocument();
    expect(screen.getByText("ard-imported-execute · agentfield.execute")).toBeInTheDocument();
    expect(screen.getByText("run-provider")).toBeInTheDocument();
    expect(screen.getByText("http://market-control-plane:8080")).toBeInTheDocument();

    state.useStepDetail.mockReturnValue({
      data: buildExecution({
        output_data: {
          borrowed_capability: {
            provider: "MarketDataCo",
            local_target: "external.market_data.pricing_benchmark",
          },
        },
      }),
      isLoading: false,
    });
    rerender(<StepDetail executionId="exec-1" />);
    expect(screen.queryByText("External capability")).not.toBeInTheDocument();

    state.useStepDetail.mockReturnValue({
      data: buildExecution({
        output_data: {
          external_call_boundary: true,
          borrowed_capability: {
            provider_name: "BoundaryProvider",
            callable: "external.boundary.capability",
          },
        },
      }),
      isLoading: false,
    });
    rerender(<StepDetail executionId="exec-1" />);
    expect(screen.getByText("BoundaryProvider")).toBeInTheDocument();
    expect(screen.getByText("external.boundary.capability")).toBeInTheDocument();

    state.useStepDetail.mockReturnValue({
      data: buildExecution({
        output_data: "not-an-object",
      }),
      isLoading: false,
    });
    rerender(<StepDetail executionId="exec-1" />);
    expect(screen.queryByText("External capability")).not.toBeInTheDocument();

    state.useStepDetail.mockReturnValue({
      data: buildExecution({
        output_data: {
          external: {
            kind: "ard",
          },
        },
      }),
      isLoading: false,
    });
    rerender(<StepDetail executionId="exec-1" />);
    expect(screen.queryByText("External capability")).not.toBeInTheDocument();
  });

  it("submits approval actions and invalidates related queries", async () => {
    const user = userEvent.setup();
    state.useStepDetail.mockReturnValue({
      data: buildExecution(),
      isLoading: false,
    });
    state.useQuery.mockReturnValue({ data: PENDING, isError: false, isLoading: false, refetch: vi.fn() });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue(PENDING),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<StepDetail executionId="exec-1" />);

    await user.click(screen.getByRole("button", { name: "Approve" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/executions/exec-1/approval-response",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            "Content-Type": "application/json",
            "X-API-Key": "api-key",
          }),
        })
      );
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/v1/executions/exec-1/approval-status");
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        body: JSON.stringify({
          decision: "approved",
        }),
      })
    );

    await waitFor(() => {
      expect(state.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["step-detail", "exec-1"],
      });
      expect(state.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["run-dag"] });
      expect(state.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["executions"] });
    });
  });

  it("shows what the approval asks, with screenshots only from the repository file host", () => {
    state.useStepDetail.mockReturnValue({ data: buildExecution(), isLoading: false });
    state.useQuery.mockReturnValue({
      data: {
        ...PENDING,
        question: "Which design direction?",
        body: "**Option A**\n\n![Option A home](https://raw.githubusercontent.com/o/r/design/a.png)\n\n![tracker](https://evil.example/t.png)",
      },
      isError: false,
    });
    render(<StepDetail executionId="exec-1" />);
    expect(screen.getByText("Which design direction?")).toBeInTheDocument();
    expect(screen.getByText("Option A")).toBeInTheDocument();
    const img = screen.getByRole("img", { name: "Option A home" });
    expect(img).toHaveAttribute("src", "https://raw.githubusercontent.com/o/r/design/a.png");
    expect(img).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(screen.queryByRole("img", { name: "tracker" })).not.toBeInTheDocument();
    expect(screen.getByText("tracker")).toBeInTheDocument();
  });

  it("sends the owner's words with Request changes, which needs them", async () => {
    const user = userEvent.setup();
    state.useStepDetail.mockReturnValue({ data: buildExecution(), isLoading: false });
    state.useQuery.mockReturnValue({ data: PENDING, isError: false, isLoading: false, refetch: vi.fn() });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue(PENDING) });
    vi.stubGlobal("fetch", fetchMock);
    render(<StepDetail executionId="exec-1" />);
    const change = screen.getByRole("button", { name: "Request changes" });
    expect(change).toBeDisabled();
    await user.type(screen.getByLabelText(/Your opinion/), "B, but less blue");
    expect(change).toBeEnabled();
    await user.click(change);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({ body: JSON.stringify({ decision: "request_changes", reason: "B, but less blue" }) })
    );
  });

  it("allows no decision until the request's text has loaded", () => {
    state.useStepDetail.mockReturnValue({ data: buildExecution(), isLoading: false });
    state.useQuery.mockReturnValue({ data: undefined, isError: true, isLoading: false, refetch: vi.fn() });
    render(<StepDetail executionId="exec-1" />);
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("allows no decision on a request that came without its text", () => {
    state.useStepDetail.mockReturnValue({ data: buildExecution(), isLoading: false });
    state.useQuery.mockReturnValue({ data: { status: "pending", approval_request_id: "approval-1" }, isError: false, isLoading: false, refetch: vi.fn() });
    render(<StepDetail executionId="exec-1" />);
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByText(/came without its text/)).toBeInTheDocument();
  });

  it("offers no answer on a request whose run is no longer waiting", () => {
    state.useStepDetail.mockReturnValue({ data: buildExecution({ status: "failed" }), isLoading: false });
    state.useQuery.mockReturnValue({ data: PENDING, isError: false, isLoading: false, refetch: vi.fn() });
    render(<StepDetail executionId="exec-1" />);
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    expect(screen.getByText(/can no longer be answered here/)).toBeInTheDocument();
  });

  it("still offers an answer on a timed-out step whose approval is pending", () => {
    state.useStepDetail.mockReturnValue({ data: buildExecution({ status: "timeout" }), isLoading: false });
    state.useQuery.mockReturnValue({ data: PENDING, isError: false, isLoading: false, refetch: vi.fn() });
    render(<StepDetail executionId="exec-1" />);
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("never sends an answer to a request that replaced the one on screen", async () => {
    const user = userEvent.setup();
    state.useStepDetail.mockReturnValue({ data: buildExecution(), isLoading: false });
    state.useQuery.mockReturnValue({ data: PENDING, isError: false, isLoading: false, refetch: vi.fn() });
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue({ status: "pending", approval_request_id: "approval-2" }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<StepDetail executionId="exec-1" />);
    await user.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledTimes(1); // the check only, no POST
    alert.mockRestore();
  });

  it("keeps words with their request and locks the box while sending", async () => {
    const user = userEvent.setup();
    state.useStepDetail.mockReturnValue({ data: buildExecution(), isLoading: false });
    state.useQuery.mockReturnValue({ data: PENDING, isError: false, isLoading: false, refetch: vi.fn() });
    let release: (v: unknown) => void = () => {};
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: vi.fn().mockResolvedValue(PENDING) })
      .mockImplementationOnce(() => new Promise((r) => { release = r; }));
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<StepDetail executionId="exec-1" />);
    await user.type(screen.getByLabelText(/Your opinion/), "words for A");
    await user.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.getByLabelText(/Your opinion/)).toBeDisabled());
    release({ ok: true, json: vi.fn().mockResolvedValue({}) });
    // a new request on the same step: an empty box
    state.useStepDetail.mockReturnValue({ data: buildExecution({ approval_request_id: "approval-2" }), isLoading: false });
    state.useQuery.mockReturnValue({ data: { ...PENDING, approval_request_id: "approval-2" }, isError: false, isLoading: false, refetch: vi.fn() });
    rerender(<StepDetail executionId="exec-1" />);
    await waitFor(() => expect(screen.getByLabelText(/Your opinion/)).toHaveValue(""));
  });

  it("shows the error panel instead of output when execution failed", () => {
    state.useStepDetail.mockReturnValue({
      data: buildExecution({
        error_message: "boom",
      }),
      isLoading: false,
    });

    render(<StepDetail executionId="exec-1" />);

    expect(screen.getByText("Error")).toBeInTheDocument();
    expect(screen.getByText("boom")).toBeInTheDocument();
    expect(screen.queryByLabelText("Copy output JSON")).not.toBeInTheDocument();
  });

  it("shows error category guidance and diagnostics links", () => {
    state.useStepDetail.mockReturnValue({
      data: buildExecution({
        error_message: "provider down",
        error_category: "llm_unavailable",
      }),
      isLoading: false,
    });

    render(<StepDetail executionId="exec-1" />);

    expect(screen.getByText("LLM unavailable")).toBeInTheDocument();
    expect(screen.getByText("LLM backend circuit breaker is open.")).toBeInTheDocument();
    expect(screen.getByText("Open LLM health")).toHaveAttribute("href", "/dashboard");
  });

  it("renders Input and Output above Provenance (issue #526)", () => {
    state.useStepDetail.mockReturnValue({
      data: buildExecution(),
      isLoading: false,
    });

    const { container } = render(<StepDetail executionId="exec-1" />);

    const text = container.textContent ?? "";
    const inputIdx = text.indexOf("Input");
    const outputIdx = text.indexOf("Output");
    const provenanceIdx = text.indexOf("Provenance did:caller:1");

    expect(inputIdx).toBeGreaterThanOrEqual(0);
    expect(outputIdx).toBeGreaterThanOrEqual(0);
    expect(provenanceIdx).toBeGreaterThanOrEqual(0);
    expect(inputIdx).toBeLessThan(provenanceIdx);
    expect(outputIdx).toBeLessThan(provenanceIdx);
  });
});

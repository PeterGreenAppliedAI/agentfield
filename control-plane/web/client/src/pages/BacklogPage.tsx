// DevMesh: the factory's backlog. The ranked workstreams triage filed for each repository, a Triage button per repository,
// and Start on each workstream (the owner, 8 Dec 2026: "we should have a way in the platform to see the newly ranked issues
// list and ... kick off the thing. That way we dont have to go to github to start it"; "I want it to be able to sort backlog
// by repo"). Everything goes through the factory's own reasoners (factory.backlog, factory.triage,
// factory.start_workstream); the page keeps no state of its own beyond the repository picked.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { ExternalLink, ListOrdered, Loader2, Play, RefreshCw, Search, X } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getGlobalApiKey } from "@/services/api";
import { cn } from "@/lib/utils";

export type Workstream = {
  issue: number;
  title: string;
  rank: number;
  category: string;
  severity: string;
  sides?: string[]; // front, back, tests: the sides its open findings are on
  state: string; // waiting, or started (queued or running as a goal)
  url: string;
  size?: string;
  items?: number;
  reports?: number; // the items plus their repeats
  why?: string;
  release?: string; // "blocks" when it blocks a release
  check_first?: boolean; // it blocks only on guesses no check has answered yet (the owner, 23 Dec)
  guess?: string; // package 3: why its classification is a best guess (none when the evidence settles it)
  checked?: string; // what the owner's last check of it said
  pending?: boolean; // package 3: a finding isn't judged for the repository's stage yet, so whether it blocks isn't known
};

// package 3 (the owner, 20 Dec 2026): the stage the repository is judged at, from its approved RELEASE.md or the owner's setting
export type ReleaseLine = {
  stage?: string;
  from?: string; // "RELEASE.md" (approved and on main) or "setting" (no release contract in force)
  state?: string; // in force, none, not approved
  waiting?: boolean; // a release card is open
  error?: string;
};

export type TriageState = {
  error?: string; // the triage record couldn't be read: whether a triage runs is unknown
  first_approved?: boolean;
  running_since?: string;
  run_id?: string;
  last?: string;
};

export type RepoBacklog = {
  workstreams: Workstream[];
  triage?: TriageState;
  release?: ReleaseLine;
  error?: string;
};

export const STAGES = ["prototype", "mvp", "beta", "production"];
export const STAGE_NAME: Record<string, string> = { prototype: "Prototype", mvp: "MVP", beta: "Beta", production: "Production" };

/** The owner, 20 Dec 2026: "I understand that 4 are release blockers and the rest are". One line per repository. */
export function blockerLine(ws: Workstream[]): string {
  const n = ws.filter((w) => w.release === "blocks" && !w.check_first).length;
  const c = ws.filter((w) => w.check_first).length;
  const p = ws.filter(isPending).length;
  const rest = ws.length - n - c - p;
  const first = c ? ` · ${c} to check first (might block)` : "";
  const pend = p ? ` · ${p} not yet judged for this stage` : "";
  return `${n} release blocker${n === 1 ? "" : "s"}${first} · ${rest} other${rest === 1 ? "" : "s"}, not blocking${pend}`;
}

/** Not a blocker, and not known not to block: judged for another stage, or an UNKNOWN from before best guesses. */
export function isPending(w: Workstream): boolean {
  return w.release !== "blocks" && (Boolean(w.pending) || w.release === "unknown");
}

export const PENDING_GROUP = "Not yet judged for this stage";
export const CHECK_GROUP = "Check first: might block, not proven";

/** The heading a workstream sits under in the factory's order: release blockers first, then what to check first, then not yet judged, then by severity. */
export function groupOf(w: Workstream): string {
  if (w.check_first) return CHECK_GROUP;
  if (w.release === "blocks") return "Release blockers";
  if (isPending(w)) return PENDING_GROUP;
  return w.severity ? `${w.severity[0].toUpperCase()}${w.severity.slice(1)}, not blocking` : "No severity yet, not blocking";
}

/** Under another sort: release blockers, then what to check first, then not yet judged, then the rest. */
export function bandOf(w: Workstream): string {
  return w.check_first ? CHECK_GROUP : w.release === "blocks" ? "Release blockers" : isPending(w) ? PENDING_GROUP : "Not blocking";
}

export function stageLine(r?: ReleaseLine): string {
  if (!r) return "";
  if (r.error) return `Stage unknown: ${r.error}`;
  const name = r.stage ? STAGE_NAME[r.stage] || r.stage : "";
  if (r.from === "RELEASE.md") return `Stage: ${name}, from the approved RELEASE.md`;
  if (!name) return `Stage: known after the next triage (no approved RELEASE.md on main${r.waiting ? "; its card is waiting for you" : ""})`;
  return `Stage: ${name}, from your setting (no approved RELEASE.md on main${r.waiting ? "; its card is waiting for you" : ""})`;
}

const ALL = "__all__";
const BACKLOG_KEY = "backlog/all"; // the factory's saved copy (AgentField Memory, global)
const PICK_KEY = "devmesh.backlog.repo";
const VIEW_KEY = "devmesh.backlog.view";

// The owner, 20 Dec 2026: "there are so many workstreams in the backlog and there is no real way to sort through this to find
// what I need". Search, filters and a sort over the list the factory already ranked; the page only narrows what it shows.
export type View = { q: string; side: string; category: string; severity: string; size: string; blocks: boolean; sort: string };
export const ANY = "any";
export const NONE = "none"; // the field is empty
const NO_VIEW: View = { q: "", side: ANY, category: ANY, severity: ANY, size: ANY, blocks: false, sort: "rank" };
// the owner, 24 Dec 2026: front end and back end apart
export const SIDE_NAME: Record<string, string> = { front: "Front end", back: "Back end", tests: "Tests and tidying" };
const SEVERITY_ORDER = ["critical", "high", "medium", "low"];
const SIZE_ORDER = ["small", "medium", "large"];
const SORTS: Record<string, string> = { rank: "Rank", severity: "Severity", size: "Smallest first", items: "Most items" };

function order(list: string[], v?: string): number {
  const i = list.indexOf(v || "");
  return i < 0 ? list.length : i;
}

function matches(want: string, have?: string): boolean {
  return want === ANY || (want === NONE ? !have : have === want);
}

/** The workstreams the view shows, in its order; ties keep the factory's rank. */
export function narrow(ws: Workstream[], v: View): Workstream[] {
  const q = v.q.trim().toLowerCase();
  const num = q.replace(/^#/, "");
  const kept = ws.filter(
    (w) =>
      (v.side === ANY || (v.side === NONE ? !w.sides?.length : !!w.sides?.includes(v.side))) &&
      matches(v.category, w.category) &&
      matches(v.severity, w.severity) &&
      matches(v.size, w.size) &&
      (!v.blocks || w.release === "blocks") &&
      (!q || (/^\d+$/.test(num) && String(w.issue) === num) || `${w.title} ${w.why || ""}`.toLowerCase().includes(q)),
  );
  const pos = new Map(ws.map((w, i) => [w.issue, i]));
  const key = (w: Workstream): number =>
    v.sort === "severity" ? order(SEVERITY_ORDER, w.severity) : v.sort === "size" ? order(SIZE_ORDER, w.size) : v.sort === "items" ? -(w.items || 0) : 0;
  // release blockers stay first whatever the sort (the owner, 20 Dec 2026); each sort orders within them and within the rest.
  // Rank is the factory's own order, which puts them first already.
  const band = ["Release blockers", CHECK_GROUP, PENDING_GROUP, "Not blocking"];
  const blocks = (w: Workstream): number => (v.sort !== "rank" ? band.indexOf(bandOf(w)) : 0);
  return [...kept].sort((a, b) => blocks(a) - blocks(b) || key(a) - key(b) || (pos.get(a.issue) ?? 0) - (pos.get(b.issue) ?? 0));
}

function readView(): View {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) || "{}") as Partial<View>;
    // a saved value the page no longer offers would hide everything behind a filter that reads "Any"
    const one = (x: unknown, known: string[]) => (typeof x === "string" && [ANY, NONE, ...known].includes(x) ? x : ANY);
    return {
      q: typeof v.q === "string" ? v.q : "",
      side: one(v.side, Object.keys(SIDE_NAME)),
      category: one(v.category, Object.keys(CATEGORY_NAME)),
      severity: one(v.severity, SEVERITY_ORDER),
      size: one(v.size, SIZE_ORDER),
      blocks: v.blocks === true,
      sort: typeof v.sort === "string" && Object.prototype.hasOwnProperty.call(SORTS, v.sort) ? v.sort : "rank",
    };
  } catch {
    return NO_VIEW;
  }
}

const serverUrl =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace("/api/ui/v1", "") || window.location.origin;

export async function call(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const key = getGlobalApiKey();
  const res = await fetch(`${serverUrl}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(key ? { "X-API-Key": key } : {}) },
  });
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  const obj = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  if (!res.ok) {
    const why = (obj?.error as string) || (obj?.error_message as string) || text || `HTTP ${res.status}`;
    throw new Error(String(why).slice(0, 400));
  }
  // an answer that isn't the platform's JSON (a sign-in page, a proxy) is never read as an empty result (Astra, 8 Dec)
  if (!obj) throw new Error(`the platform's answer couldn't be read (HTTP ${res.status})`);
  return obj;
}

export async function execute(target: string, input: Record<string, unknown>, async = false) {
  const out = await call(`/api/v1/execute/${async ? "async/" : ""}${target}`, { method: "POST", body: JSON.stringify({ input }) });
  if (out.status === "failed") throw new Error(String(out.error || out.error_message || "the factory reported a failure").slice(0, 400));
  return out;
}

export const FINISHED = new Set(["succeeded", "failed", "cancelled", "canceled", "timeout", "error"]);

/** Normalises factory.backlog's answer: an older station answered a bare list (or null) per repository. */
export function normaliseBacklog(result: unknown): Record<string, RepoBacklog> {
  const out: Record<string, RepoBacklog> = {};
  if (!result || typeof result !== "object") return out;
  for (const [repo, value] of Object.entries(result as Record<string, unknown>)) {
    if (Array.isArray(value)) out[repo] = { workstreams: value as Workstream[] };
    else if (value && typeof value === "object") {
      const v = value as RepoBacklog;
      out[repo] = { ...v, workstreams: Array.isArray(v.workstreams) ? v.workstreams : [] };
    } else out[repo] = { workstreams: [] };
  }
  return out;
}

const SEVERITY_TONE: Record<string, string> = {
  critical: "border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-400",
  high: "border-orange-500/40 bg-orange-500/15 text-orange-600 dark:text-orange-400",
  medium: "border-yellow-500/40 bg-yellow-500/15 text-yellow-700 dark:text-yellow-400",
  low: "border-border bg-muted text-muted-foreground",
};

const CATEGORY_NAME: Record<string, string> = {
  security: "Security",
  function: "Function",
  presentation: "Presentation",
  "code-health": "Code health",
};

function readPick(): string {
  try {
    return localStorage.getItem(PICK_KEY) || ALL;
  } catch {
    return ALL;
  }
}

/** "2026-12-08T06:10:00Z: 7 of 7 workstreams filed, 0 reranked" (the factory's triage log line) → "2 h ago: 7 of 7 workstreams filed". */
export function lastTriage(line?: string): string {
  if (!line) return "";
  const m = line.match(/^(\d{4}-\d\d-\d\dT[\d:]+Z):\s*(.*)$/);
  if (!m) return line;
  return `${since(m[1])}: ${m[2].replace(/, 0 reranked$/, "")}`;
}

function since(iso?: string): string {
  if (!iso) return "";
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  return h < 24 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
}

export function BacklogPage() {
  const [data, setData] = useState<Record<string, RepoBacklog> | null>(null);
  const [loading, setLoading] = useState(true);
  const [readAt, setReadAt] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<string>(readPick);
  const [view, setView] = useState<View>(readView);
  const narrowed = view.q.trim() !== "" || view.side !== ANY || view.category !== ANY || view.severity !== ANY || view.size !== ANY || view.blocks || view.sort !== "rank";
  function change(next: Partial<View>) {
    const v = { ...view, ...next };
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(v));
    } catch {
      // a private window: the view just isn't remembered
    }
  }
  const [busy, setBusy] = useState<string | null>(null); // "triage:<repo>" or "start:<repo>#<n>"
  // one notice per repository, so a second repository's never hides the first one's run link (Astra, 8 Dec)
  const [notices, setNotices] = useState<Record<string, { text: string; runId?: string }>>({});
  const setNotice = useCallback((repo: string, n: { text: string; runId?: string } | null) => {
    setNotices((cur) => {
      const next = { ...cur };
      if (n) next[repo] = n;
      else delete next[repo];
      return next;
    });
  }, []);
  const failedPolls = useRef<Record<string, number>>({});
  const [confirm, setConfirm] = useState<{ repo: string; ws: Workstream; queued: boolean } | null>(null);
  const [ask, setAsk] = useState<string | null>(null); // the repository whose whole backlog may be checked
  const [move, setMove] = useState<{ repo: string; stage: string } | null>(null);
  // a triage this page started, followed until it ends (the factory's own mark can lag behind it)
  const [pending, setPending] = useState<Record<string, { executionId: string; runId?: string }>>({});
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  // Opening the page reads the factory's saved copy, so no run is started each time (the owner, 8 Dec); the factory keeps it
  // current when triage files, a workstream starts or a goal finishes, and every ten minutes. Refresh reads GitHub afresh
  // (one factory.backlog run), and so does the first visit before any copy exists.
  const load = useCallback(async (fresh = false) => {
    setLoading(true);
    setError(null);
    try {
      let repos: unknown = null;
      let at = "";
      if (!fresh) {
        try {
          const mem = await call("/api/v1/memory/get", { method: "POST", body: JSON.stringify({ key: BACKLOG_KEY, scope: "global" }) });
          const d = mem.data as { repos?: unknown; read_at?: unknown } | undefined;
          if (d && d.repos && typeof d.repos === "object" && !Array.isArray(d.repos)) {
            repos = d.repos;
            at = typeof d.read_at === "string" ? d.read_at : "";
          }
        } catch {
          // no copy saved yet (or memory unreadable): the factory is asked below
        }
      }
      if (!repos) {
        const res = await execute("factory.backlog", {});
        if (!res.result || typeof res.result !== "object" || Array.isArray(res.result)) throw new Error("the factory's answer carried no backlog");
        repos = res.result;
        at = new Date().toISOString();
      }
      setData(normaliseBacklog(repos));
      setReadAt(at);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const repos = Object.keys(pending);
    if (repos.length === 0) return;
    const timer = setInterval(() => {
      for (const repo of repos) {
        const p = pending[repo];
        call(`/api/v1/executions/${encodeURIComponent(p.executionId)}`)
          .then((ex) => {
            failedPolls.current[p.executionId] = 0;
            const status = String(ex.status || "");
            if (!FINISHED.has(status)) return;
            // a late answer about an older triage never clears a newer one (Astra, 8 Dec)
            if (pendingRef.current[repo]?.executionId !== p.executionId) return;
            setPending((cur) => {
              if (cur[repo]?.executionId !== p.executionId) return cur;
              const next = { ...cur };
              delete next[repo];
              return next;
            });
            const result = (ex.result || {}) as { summary?: string; filed?: number };
            setNotice(
              repo,
              status === "succeeded"
                ? { runId: p.runId, text: `Triage finished: ${result.filed ?? 0} workstream(s) filed. ${result.summary || ""}`.trim() }
                : { runId: p.runId, text: `Triage ${status}: ${String(ex.error || ex.error_message || "see the run")}`.slice(0, 400) },
            );
            void load();
          })
          .catch((e) => {
            // the run's status couldn't be read: said after a minute of failures, still followed
            const n = (failedPolls.current[p.executionId] = (failedPolls.current[p.executionId] || 0) + 1);
            if (n === 4) {
              setNotice(repo, {
                runId: p.runId,
                text: `The triage's progress couldn't be checked for a minute (${e instanceof Error ? e.message : String(e)}). Open the run to see it; this page keeps trying.`.slice(0, 400),
              });
            }
          });
      }
    }, 15000);
    return () => clearInterval(timer);
  }, [pending, load, setNotice]);

  const repos = useMemo(() => Object.keys(data || {}).sort(), [data]);
  const shown = pick !== ALL && repos.includes(pick) ? [pick] : repos;

  function choose(value: string) {
    setPick(value);
    try {
      localStorage.setItem(PICK_KEY, value);
    } catch {
      // a private window: the pick just isn't remembered
    }
  }

  async function triage(repo: string) {
    setBusy(`triage:${repo}`);
    setNotice(repo, null);
    try {
      const res = await execute("factory.triage", { repo }, true);
      const executionId = typeof res.execution_id === "string" ? res.execution_id : "";
      if (!executionId) throw new Error("the platform didn't say which run it started");
      const runId = typeof res.run_id === "string" ? res.run_id : undefined;
      setPending((cur) => ({ ...cur, [repo]: { executionId, runId } }));
      setNotice(repo, {
        runId,
        text: "Triage started. Astra reads the open follow-ups, QA findings and bugs and groups them into workstreams (about 10-20 minutes).",
      });
    } catch (e) {
      setNotice(repo, { text: `Triage couldn't start: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(null);
    }
  }

  async function start(repo: string, ws: Workstream, queued: boolean) {
    setBusy(`start:${repo}#${ws.issue}`);
    setNotice(repo, null);
    try {
      const res = await execute("factory.start_workstream", { repo, issue: ws.issue });
      const started = (res.result as { started?: unknown } | undefined)?.started;
      if (typeof started !== "number" || started !== ws.issue) throw new Error("the factory didn't confirm it");
      setNotice(repo, {
        text: queued
          ? `Queued #${ws.issue}. It starts by itself when the workstream running in this repository finishes.`
          : `Started #${ws.issue}. The factory picks it up within a minute: a design card for you, then its parts in order, then QA.`,
      });
      await load();
    } catch (e) {
      setNotice(repo, { text: `#${ws.issue} couldn't start: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(null);
    }
  }

  // the owner's check (22 Dec): Astra runs main's code and says what is still true; closing waits for the owner's card
  async function check(repo: string, what: { issue?: number; scope?: "blockers" | "all" }) {
    setBusy(`check:${repo}`);
    setNotice(repo, null);
    try {
      const res = await execute("factory.backlog_check", { repo, ...what }, true);
      if (typeof res.execution_id !== "string" || !res.execution_id) throw new Error("the platform didn't say which run it started");
      setNotice(repo, {
        runId: typeof res.run_id === "string" ? res.run_id : undefined,
        text: "Check started. Astra runs the current code, ten findings at a time. If anything is no longer a problem, a card asks you before it is closed. Cancel the run to stop; the answers so far are kept.",
      });
    } catch (e) {
      setNotice(repo, { text: `The check couldn't start: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(null);
    }
  }

  async function moveStage(repo: string, stage: string) {
    setBusy(`stage:${repo}`);
    setNotice(repo, null);
    try {
      const res = await execute("factory.release_contract", { repo, stage }, true);
      const runId = typeof res.run_id === "string" ? res.run_id : undefined;
      if (typeof res.execution_id !== "string") throw new Error("the platform didn't say which run it started");
      setNotice(repo, {
        runId,
        text: `Asked for a RELEASE.md at ${STAGE_NAME[stage] || stage}. Astra redrafts it (about 10-20 minutes), then a card shows you the exact file. The stage changes only once you approve it and merge its pull request.`,
      });
      await load();
    } catch (e) {
      setNotice(repo, { text: `The stage couldn't be moved: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto">
      <PageHeader
        title="Backlog"
        description="The factory's ranked workstreams for each repository. Start one and it runs as a goal: a design card for you, its parts in order, then a final QA. One workstream per repository runs at a time; the others wait their turn."
        actions={[{ label: "Refresh", onClick: () => void load(true), variant: "outline", disabled: loading }]}
      />

      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm text-muted-foreground">Repository</span>
        <Select value={pick !== ALL && repos.includes(pick) ? pick : ALL} onValueChange={choose}>
          <SelectTrigger className="h-8 w-[min(100%,22rem)]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All repositories</SelectItem>
            {repos.map((r) => (
              <SelectItem key={r} value={r}>
                {r}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {loading ? <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading" /> : null}
        {!loading && readAt ? <span className="text-xs text-muted-foreground">Read from GitHub {since(readAt)}</span> : null}
      </div>

      <div className="flex flex-wrap items-center gap-2" role="search" aria-label="Find workstreams">
        <div className="relative w-[min(100%,20rem)]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-8 pl-8"
            placeholder="Search titles, or #number"
            aria-label="Search workstreams"
            value={view.q}
            onChange={(e) => change({ q: e.target.value })}
          />
        </div>
        <ViewSelect label="Side" value={view.side} onChange={(side) => change({ side })}
          options={[[ANY, "Front and back end"], ...Object.entries(SIDE_NAME), [NONE, "No side"]]} />
        <ViewSelect label="Category" value={view.category} onChange={(category) => change({ category })}
          options={[[ANY, "Any category"], ...Object.entries(CATEGORY_NAME), [NONE, "No category"]]} />
        <ViewSelect label="Severity" value={view.severity} onChange={(severity) => change({ severity })}
          options={[[ANY, "Any severity"], ...SEVERITY_ORDER.map((s) => [s, s[0].toUpperCase() + s.slice(1)] as [string, string]), [NONE, "No severity"]]} />
        <ViewSelect label="Size" value={view.size} onChange={(size) => change({ size })}
          options={[[ANY, "Any size"], ...SIZE_ORDER.map((s) => [s, s[0].toUpperCase() + s.slice(1)] as [string, string]), [NONE, "No size"]]} />
        <ViewSelect label="Sort" value={view.sort} onChange={(sort) => change({ sort })}
          options={Object.entries(SORTS).map(([k, t]) => [k, `Sort: ${t}`] as [string, string])} />
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={view.blocks} onCheckedChange={(blocks) => change({ blocks })} aria-label="Blocks a release only" />
          Blocks or might block
        </label>
        {narrowed ? (
          <Button size="sm" variant="ghost" onClick={() => change(NO_VIEW)}>
            <X /> Clear
          </Button>
        ) : null}
      </div>

      {error ? (
        <Card className="border-destructive/40 p-4 text-sm">
          The backlog couldn't be read: {error}
          <div className="mt-3">
            <Button size="sm" variant="outline" onClick={() => void load(true)}>
              <RefreshCw /> Try again
            </Button>
          </div>
        </Card>
      ) : null}

      {!error && !loading && repos.length === 0 ? (
        <Card className="p-6 text-sm text-muted-foreground">The factory lists no repositories.</Card>
      ) : null}

      {shown.map((repo) => {
        const b = data?.[repo] || { workstreams: [] };
        const t = b.triage || {};
        const running = Boolean(t.running_since) || Boolean(pending[repo]);
        const unknown = Boolean(t.error);
        const notice = notices[repo];
        const started = b.workstreams.filter((w) => w.state === "started");
        const list = narrow(b.workstreams, view);
        const place = new Map(b.workstreams.map((w, i) => [w.issue, i + 1]));
        return (
          <section key={repo} className="flex flex-col gap-3" aria-label={`Backlog of ${repo}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="truncate text-base font-semibold">{repo}</h2>
                <p className="text-sm font-medium">{blockerLine(b.workstreams)}</p>
                {b.release ? <p className="text-xs text-muted-foreground">{stageLine(b.release)}</p> : null}
                <p className="text-xs text-muted-foreground">
                  Showing {list.length} of {b.workstreams.length} workstream{b.workstreams.length === 1 ? "" : "s"}
                  {started.length ? ` · ${started.map((w) => `#${w.issue}`).join(", ")} started` : ""}
                  {t.last && !running ? ` · last triage ${lastTriage(t.last)}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {b.release && !b.release.error ? (
                  <Select
                    value=""
                    disabled={busy !== null || Boolean(b.release.waiting)}
                    onValueChange={(stage) => setMove({ repo, stage })}
                  >
                    <SelectTrigger className="h-8 w-auto min-w-[9rem]" aria-label={`Move ${repo} to another stage`}>
                      <SelectValue placeholder={b.release.waiting ? "Release card waiting" : "Move stage…"} />
                    </SelectTrigger>
                    <SelectContent>
                      {STAGES.filter((st) => st !== b.release?.stage || b.release?.from !== "RELEASE.md").map((st) => (
                        <SelectItem key={st} value={st}>
                          {`Move to ${STAGE_NAME[st]}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
                {b.workstreams.length > 0 && !b.error ? (
                  <>
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void check(repo, { scope: "blockers" })}>
                      Check blockers
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setAsk(repo)}>
                      Check all
                    </Button>
                  </>
                ) : null}
                <Button size="sm" variant={b.workstreams.length ? "outline" : "default"} disabled={running || unknown || busy !== null} onClick={() => void triage(repo)}>
                  {busy === `triage:${repo}` ? <Loader2 className="animate-spin" /> : <ListOrdered />}
                  {running ? "Triage running" : "Triage"}
                </Button>
              </div>
            </div>

            {unknown ? (
              <Card className="border-destructive/40 p-3 text-sm">
                {running
                  ? `The triage record couldn't be fully read (${t.error}).`
                  : `Whether a triage is running couldn't be checked (${t.error}), so Triage is off until Refresh can read it.`}
              </Card>
            ) : null}

            {running && t.running_since ? (
              <Card className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                <span>
                  A triage started {since(t.running_since)}.{" "}
                  {t.first_approved
                    ? "It files its workstreams here when it finishes."
                    : "This is the first triage, so it waits for you to approve its plan."}
                </span>
                {t.run_id ? (
                  <Link className="text-primary underline-offset-4 hover:underline" to={`/runs/${t.run_id}`}>
                    {t.first_approved ? "Open the run" : "Open the plan card"}
                  </Link>
                ) : null}
              </Card>
            ) : null}

            {notice ? (
              <Card className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm" role="status">
                <span>{notice.text}</span>
                {notice.runId ? (
                  <Link className="text-primary underline-offset-4 hover:underline" to={`/runs/${notice.runId}`}>
                    Open the run
                  </Link>
                ) : null}
              </Card>
            ) : null}

            {b.error ? <Card className="border-destructive/40 p-3 text-sm">GitHub couldn't be read for {repo}: {b.error}</Card> : null}

            {!b.error && b.workstreams.length === 0 && !running ? (
              <Card className="p-4 text-sm text-muted-foreground">
                No workstreams yet. Triage groups the open follow-ups, QA findings and bugs into ranked workstreams, each one
                outcome with a start and an end.
              </Card>
            ) : null}

            {b.workstreams.length > 0 && list.length === 0 ? (
              <Card className="p-4 text-sm text-muted-foreground">No workstream here matches the search and filters.</Card>
            ) : null}

            {list.length > 0 ? (
              <Card className="divide-y divide-border p-0">
                {list.map((w, i) => {
                  const isStarted = w.state === "started";
                  const queued = !isStarted && started.length > 0;
                  // a heading where each group starts: in the factory's order, release blockers then each severity; under
                  // another sort, release blockers then the rest
                  const groupIn = (x: Workstream) => (view.sort === "rank" ? groupOf(x) : bandOf(x));
                  const group = groupIn(w);
                  const heading = group && (i === 0 || groupIn(list[i - 1]) !== group) ? group : "";
                  const count = heading ? list.filter((x) => groupIn(x) === group).length : 0;
                  return (
                    <div key={w.issue}>
                    {heading ? (
                      <h3 className="bg-muted/50 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {heading} ({count})
                      </h3>
                    ) : null}
                    <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:gap-4">
                      <div className="w-8 shrink-0 font-mono text-sm tabular-nums text-muted-foreground">{w.rank < 99999 ? w.rank : place.get(w.issue)}</div>
                      <div className="min-w-0 flex-1">
                        <a
                          href={w.url}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="font-medium [overflow-wrap:anywhere] hover:underline"
                        >
                          {w.title} <span className="whitespace-nowrap text-muted-foreground">
                            #{w.issue} <ExternalLink className="inline size-3 align-[-1px]" />
                          </span>
                        </a>
                        {w.why ? <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{w.why}</p> : null}
                        {w.guess ? <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">Best guess: {w.guess}</p> : null}
                        {w.checked ? <p className="mt-0.5 text-xs text-muted-foreground">{w.checked}</p> : null}
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          {(w.sides || []).map((s) => <Badge key={s} variant="outline">{SIDE_NAME[s] || s}</Badge>)}
                          {w.category ? <Badge variant="outline">{CATEGORY_NAME[w.category] || w.category}</Badge> : null}
                          {w.severity ? (
                            <Badge variant="outline" className={cn("capitalize", SEVERITY_TONE[w.severity])}>
                              {w.severity}
                            </Badge>
                          ) : null}
                          {w.size ? <Badge variant="secondary">{w.size}</Badge> : null}
                          {w.release === "blocks" ? <Badge variant="outline">{w.check_first ? "Might block a release" : "Blocks a release"}</Badge> : null}
                          {w.guess ? <Badge variant="outline" title={w.guess}>Best guess</Badge> : null}
                          {isPending(w) ? <Badge variant="outline">Not yet judged for this stage</Badge> : null}
                          {w.items ? (
                            <span className="text-xs text-muted-foreground">
                              {w.items} item{w.items === 1 ? "" : "s"}
                              {w.reports && w.reports > w.items ? ` (${w.reports} reports)` : ""}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 sm:justify-end">
                        {!isStarted ? (
                          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void check(repo, { issue: w.issue })} aria-label={`Check #${w.issue}`}>
                            Check
                          </Button>
                        ) : null}
                        {isStarted ? (
                          <Badge variant="running">Started</Badge>
                        ) : (
                          <Button
                            size="sm"
                            disabled={busy !== null}
                            onClick={() => setConfirm({ repo, ws: w, queued })}
                            aria-label={`${queued ? "Queue" : "Start"} #${w.issue}`}
                          >
                            {busy === `start:${repo}#${w.issue}` ? <Loader2 className="animate-spin" /> : <Play />}
                            {queued ? "Queue" : "Start"}
                          </Button>
                        )}
                      </div>
                    </div>
                    </div>
                  );
                })}
              </Card>
            ) : null}
          </section>
        );
      })}

      <AlertDialog open={ask !== null} onOpenChange={(open) => (!open ? setAsk(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Check the whole backlog of {ask}?</AlertDialogTitle>
            <AlertDialogDescription>
              Astra checks everything that has no answer yet, release blockers first, ten findings at a time. On a large backlog this
              uses a lot of Astra. You can cancel the run at any time and start again later; it carries on from there.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const r = ask;
                setAsk(null);
                if (r) void check(r, { scope: "all" });
              }}
            >
              Check all
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={move !== null} onOpenChange={(open) => (!open ? setMove(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Move {move?.repo} to {STAGE_NAME[move?.stage || ""] || move?.stage}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Astra redrafts its RELEASE.md for that stage and a card shows you the exact file. Nothing changes until you approve
              it and merge its pull request; then the next triage judges the backlog for the new stage.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const m = move;
                setMove(null);
                if (m) void moveStage(m.repo, m.stage);
              }}
            >
              Ask for the new RELEASE.md
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => (!open ? setConfirm(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.queued ? "Queue" : "Start"} #{confirm?.ws.issue}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.ws.title}.{" "}
              {confirm?.queued
                ? "Another workstream in this repository is running, so this one starts by itself when it finishes."
                : "The factory runs it as a goal: a design card for you to approve, then its parts in order, then a final QA."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const c = confirm;
                setConfirm(null);
                if (c) void start(c.repo, c.ws, c.queued);
              }}
            >
              {confirm?.queued ? "Queue it" : "Start it"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ViewSelect({ label, value, options, onChange }: { label: string; value: string; options: [string, string][]; onChange: (v: string) => void }) {
  const known = options.some(([k]) => k === value);
  return (
    <Select value={known ? value : options[0][0]} onValueChange={onChange}>
      <SelectTrigger className="h-8 w-auto min-w-[9rem]" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map(([k, t]) => (
          <SelectItem key={k} value={k}>
            {t}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

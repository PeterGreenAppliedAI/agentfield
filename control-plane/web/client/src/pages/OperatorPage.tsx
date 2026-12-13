// DevMesh: the factory's operator (docs/factory/OPERATOR_DESIGN.md; the owner, 13 Dec 2026: "I need to be able to run the
// factory without you. So Astra needs to be able to take action." Its own page, not the Playground). Astra looks at the whole
// factory when something needs it (the foreman notices) or when the owner asks here, explains what is happening, takes only
// the actions the owner allowed (file and start a root-cause fix, answer a standing question) and recommends the rest. The page
// shows the latest look, a box to ask, and every look before it, from the factory's record (AgentField Memory, global).
import { useCallback, useEffect, useRef, useState } from "react";
import { Bot, CheckCircle2, ExternalLink, Loader2, RefreshCw, Send, XCircle } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { call, execute, FINISHED } from "./BacklogPage";

const LOG_KEY = "operator/log";

type ActionResult = { done?: boolean; why?: string; note?: string; issue?: number; started?: boolean; answered?: string };
type OperatorAction = { type?: string; repo?: string; title?: string; issue?: number; key?: string; result?: ActionResult };
type Finding = { what?: string; why?: string; evidence?: string[] };

export type OperatorRecord = {
  at: string;
  trigger: string;
  question?: string;
  summary?: string;
  findings?: Finding[];
  actions?: OperatorAction[];
  recommendations?: string[];
  error?: string;
  secs?: number;
};

// any saved value as text, never throwing (an object whose toString isn't a function: Astra's recheck, finding 13)
const text = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (v == null) return "";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v) ?? "";
  } catch {
    return "";
  }
};
const list = (v: unknown) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);

/** The saved log, newest first; anything that isn't a record is left out, and each record's parts are made safe to show
 * (a finding's evidence saved as one string, or an action that isn't an object, never breaks the page). */
export function normaliseLog(data: unknown): OperatorRecord[] {
  if (!Array.isArray(data)) return [];
  return data
    .filter((r): r is OperatorRecord => !!r && typeof r === "object" && typeof (r as OperatorRecord).at === "string")
    .map((r) => ({
      ...r,
      trigger: text(r.trigger),
      question: r.question == null ? undefined : text(r.question),
      summary: text(r.summary),
      error: r.error == null ? undefined : text(r.error),
      findings: list(r.findings).map((f) => {
        const o = (f && typeof f === "object" ? f : { what: f }) as Record<string, unknown>;
        return { what: text(o.what), why: text(o.why), evidence: list(o.evidence).map(text) };
      }),
      actions: list(r.actions).map((a) => {
        const o = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
        const res = (o.result && typeof o.result === "object" ? o.result : {}) as ActionResult;
        // every field as the page uses it, never a raw saved value (second recheck, finding 13)
        const n = typeof o.issue === "number" ? o.issue : undefined;
        const r = { done: res.done === true, why: text(res.why), note: text(res.note), issue: typeof res.issue === "number" ? res.issue : undefined };
        return { type: text(o.type) || "an unreadable action", repo: text(o.repo), title: text(o.title), key: text(o.key), issue: n, result: r };
      }),
      recommendations: list(r.recommendations).map(text),
    }));
}

function when(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function issueLink(repo: string | undefined, n: number | undefined) {
  if (!repo || !n) return null;
  return (
    <a className="inline-flex items-center gap-1 underline" href={`https://github.com/${repo}/issues/${n}`} target="_blank" rel="noreferrer">
      #{n} <ExternalLink className="size-3" aria-hidden />
    </a>
  );
}

function actionLine(a: OperatorAction) {
  const r = a.result || {};
  const what =
    a.type === "file_root_cause"
      ? `Filed a root-cause fix${a.title ? `: “${a.title}”` : ""}`
      : a.type === "answer_question"
        ? `Answered “${a.key}” on a question card`
        : `Asked to ${a.type}`;
  return (
    <li className="flex items-start gap-2">
      {r.done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green-600" aria-label="done" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="not done" />}
      <span>
        {what} {r.done ? issueLink(a.repo, r.issue ?? a.issue) : null}
        {r.done ? (r.note ? ` — ${r.note}` : "") : ` — not done: ${r.why || "refused"}`}
      </span>
    </li>
  );
}

function RecordView({ rec, first }: { rec: OperatorRecord; first?: boolean }) {
  return (
    <Card className={first ? "flex flex-col gap-3 p-4" : "flex flex-col gap-2 p-3"}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{when(rec.at)}</span>
        <Badge variant="outline">{rec.question ? "you asked" : "it noticed"}</Badge>
        <span className="truncate">{rec.question || rec.trigger}</span>
        {rec.secs ? <span>· {Math.round(rec.secs / 60) || 1} min</span> : null}
      </div>
      {rec.error ? <p className="text-sm text-red-600">The look didn't finish: {rec.error}</p> : null}
      {rec.summary ? <p className={first ? "text-base" : "text-sm"}>{rec.summary}</p> : null}
      {rec.actions && rec.actions.length > 0 ? (
        <div>
          <h3 className="text-sm font-medium">What it did</h3>
          <ul className="mt-1 flex flex-col gap-1 text-sm">{rec.actions.map((a, i) => <span key={i}>{actionLine(a)}</span>)}</ul>
        </div>
      ) : null}
      {rec.recommendations && rec.recommendations.length > 0 ? (
        <div>
          <h3 className="text-sm font-medium">For you</h3>
          <ul className="mt-1 list-disc pl-5 text-sm">{rec.recommendations.map((r, i) => <li key={i}>{r}</li>)}</ul>
        </div>
      ) : null}
      {rec.findings && rec.findings.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">What it found ({rec.findings.length})</summary>
          <ul className="mt-2 flex flex-col gap-2">
            {rec.findings.map((f, i) => (
              <li key={i}>
                <p>{f.what}</p>
                {f.why ? <p className="text-muted-foreground">Why: {f.why}</p> : null}
                {f.evidence && f.evidence.length > 0 ? <p className="text-xs text-muted-foreground">Seen in: {f.evidence.join(" · ")}</p> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Card>
  );
}

export function OperatorPage() {
  const [log, setLog] = useState<OperatorRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState<{ executionId: string; since: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const askingRef = useRef(asking);
  askingRef.current = asking;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const mem = await call("/api/v1/memory/get", { method: "POST", body: JSON.stringify({ key: LOG_KEY, scope: "global" }) });
      setLog(normaliseLog(mem.data));
    } catch (e) {
      // no look yet: the factory saves the first record when it first looks
      const msg = e instanceof Error ? e.message : String(e);
      if (/not.found|404/i.test(msg)) setLog([]);
      else setError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000); // its own looks land here too
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (!asking) return;
    const t = setInterval(() => {
      call(`/api/v1/executions/${encodeURIComponent(asking.executionId)}`)
        .then((ex) => {
          if (!FINISHED.has(String(ex.status || "")) || askingRef.current?.executionId !== asking.executionId) return;
          setAsking(null);
          setNotice(ex.status === "succeeded" ? null : `The look ended: ${String(ex.error || ex.status)}`);
          void load();
        })
        .catch(() => undefined);
    }, 10_000);
    return () => clearInterval(t);
  }, [asking, load]);

  const ask = async () => {
    const q = question.trim();
    if (!q || asking) return;
    setNotice(null);
    try {
      const out = await execute("factory.operator", { question: q }, true);
      const id = String(out.execution_id || "");
      if (!id) throw new Error("the factory didn't say which run is looking");
      setAsking({ executionId: id, since: Date.now() });
      setQuestion("");
    } catch (e) {
      setNotice(`Couldn't ask: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const [latest, ...older] = log || [];
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Operator"
        description="Astra watches the factory: when something stops, waits too long or runs far too long, it finds out why, explains it here, and fixes what you allowed it to (it files and starts a root-cause fix, and answers questions you've set a standing answer for). Everything else is a step for you below."
        actions={[{ label: "Refresh", onClick: () => void load(), variant: "outline", disabled: loading }]}
      />
      <Card className="flex flex-col gap-2 p-4">
        <label htmlFor="operator-question" className="text-sm font-medium">
          Ask what's happening
        </label>
        <textarea
          id="operator-question"
          className="min-h-20 rounded-md border bg-background p-2 text-sm"
          placeholder="Why didn't #393 start?  ·  What's #386 stuck on?  ·  Is anything blocked?"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          disabled={!!asking}
        />
        <div className="flex items-center gap-3">
          <Button size="sm" onClick={() => void ask()} disabled={!question.trim() || !!asking}>
            {asking ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Send className="size-4" aria-hidden />}
            {asking ? "Looking…" : "Ask"}
          </Button>
          {asking ? <span className="text-xs text-muted-foreground">Astra reads the runs, the issues and the code; this takes 5–15 minutes. The answer appears below.</span> : null}
        </div>
        {notice ? <p className="text-sm text-red-600">{notice}</p> : null}
      </Card>
      {error ? <p className="text-sm text-red-600">The operator's record couldn't be read: {error}</p> : null}
      {loading && !log ? <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading" /> : null}
      {log && log.length === 0 ? (
        <Card className="flex items-center gap-3 p-4 text-sm text-muted-foreground">
          <Bot className="size-5" aria-hidden /> No looks yet. It looks when something needs it, or when you ask.
        </Card>
      ) : null}
      {latest ? (
        <section className="flex flex-col gap-2" aria-label="Latest look">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <RefreshCw className="size-4" aria-hidden /> Latest
          </h2>
          <RecordView rec={latest} first />
        </section>
      ) : null}
      {older.length > 0 ? (
        <section className="flex flex-col gap-2" aria-label="Earlier looks">
          <h2 className="text-sm font-medium">Earlier</h2>
          {older.map((r, i) => (
            <RecordView key={`${r.at}-${i}`} rec={r} />
          ))}
        </section>
      ) : null}
    </div>
  );
}

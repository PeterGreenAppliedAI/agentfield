# DevMesh changes to AgentField

This branch (`devmesh`) is a fork of [Agent-Field/agentfield](https://github.com/Agent-Field/agentfield) (Apache License 2.0) with
changes made for DevMesh's software factory. The original licence ([LICENSE](LICENSE)) applies to the whole work; the changes below
are ours, made in 2026.

## Changed files

| File | Change |
|---|---|
| `control-plane/web/client/src/components/StepDetail.tsx` | The step view's Approve/Reject call the approval route the control plane serves, with the API key. A pending approval shows its question and text (Markdown), a box for the person's words, and Request changes; the words go with the decision as its reason |
| `control-plane/web/client/src/components/ui/SafeMarkdown.tsx` | Images stay blocked except from hosts the caller names (https only, no referrer); the approval view names `raw.githubusercontent.com`, where the factory publishes design screenshots |
| `control-plane/web/client/src/test/components/StepDetail.test.tsx` | Tests for the above; the approval test uses the served route and the API key setting |
| `control-plane/web/client/src/components/execution/ExecutionRetryPanel.tsx` | Sends the API key when the control plane requires one |
| `control-plane/web/client/src/components/triggers/EventDetailPanel.tsx` | Sends the API key |
| `control-plane/web/client/src/components/triggers/NewTriggerDialog.tsx` | Sends the API key |
| `control-plane/web/client/src/components/triggers/TriggerSheet.tsx` | Sends the API key |
| `control-plane/web/client/src/pages/IntegrationsPage.tsx` | Sends the API key; the page scrolls |
| `control-plane/web/client/src/pages/TriggersPage.tsx` | Sends the API key; the page scrolls |
| `control-plane/web/client/src/pages/BacklogPage.tsx` | New: the factory's Backlog page (Build menu). The ranked workstreams per repository (picker, or all grouped), Triage per repository with a link to its run and plan card, and Start (confirmed; Queue when one is running). Calls the factory's reasoners `factory.backlog`, `factory.triage` and `factory.start_workstream` with the API key |
| `control-plane/web/client/src/test/pages/BacklogPage.test.tsx` | Tests for the above |
| `control-plane/web/client/src/App.tsx`, `config/navigation.ts`, `components/AppLayout.tsx` | The Backlog route, its Build menu entry and its page title |
| `control-plane/pkg/types/execution.go`, `internal/storage/execution_records.go`, `internal/handlers/ui/workflow_runs.go` | The runs list takes `hide_scheduled=true`: it leaves out runs a cron trigger started (a replayed event's run stays) |
| `control-plane/web/client/src/pages/RunsPage.tsx`, `hooks/queries/useRuns.ts`, `services/workflowsApi.ts`, `types/workflows.ts` | The Runs page hides scheduled runs, with a Show scheduled button; a `?search=` link shows them |

Without these, the Integrations and Triggers pages fail whenever `AGENTFIELD_API_KEY` is set, the run page's Approve/Reject
buttons fail silently, and the Integrations/Triggers pages don't scroll on smaller windows.

`main` tracks upstream unchanged; upstream releases are merged into `devmesh`.

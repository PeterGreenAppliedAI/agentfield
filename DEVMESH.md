# DevMesh changes to AgentField

This branch (`devmesh`) is a fork of [Agent-Field/agentfield](https://github.com/Agent-Field/agentfield) (Apache License 2.0) with
changes made for DevMesh's software factory. The original licence ([LICENSE](LICENSE)) applies to the whole work; the changes below
are ours, made in 2026.

## Changed files

| File | Change |
|---|---|
| `control-plane/web/client/src/components/StepDetail.tsx` | The step view's Approve/Reject call the approval route the control plane serves, with the API key |
| `control-plane/web/client/src/components/execution/ExecutionRetryPanel.tsx` | Sends the API key when the control plane requires one |
| `control-plane/web/client/src/components/triggers/EventDetailPanel.tsx` | Sends the API key |
| `control-plane/web/client/src/components/triggers/NewTriggerDialog.tsx` | Sends the API key |
| `control-plane/web/client/src/components/triggers/TriggerSheet.tsx` | Sends the API key |
| `control-plane/web/client/src/pages/IntegrationsPage.tsx` | Sends the API key; the page scrolls |
| `control-plane/web/client/src/pages/TriggersPage.tsx` | Sends the API key; the page scrolls |

Without these, the Integrations and Triggers pages fail whenever `AGENTFIELD_API_KEY` is set, the run page's Approve/Reject
buttons fail silently, and the Integrations/Triggers pages don't scroll on smaller windows.

`main` tracks upstream unchanged; upstream releases are merged into `devmesh`.

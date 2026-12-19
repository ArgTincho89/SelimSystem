# Proposal: Evolutivo 17 — Secretario virtual as a planning agent

## Intent

Replace the keyword/regex-driven Secretary with an AI agent that understands free-form requests from Eduardo (75, low tech literacy), reads his data, plans one or more app actions, asks only for missing required data, shows the plan, and executes it on the real screens only after he confirms, with undo. Store every conversation server-side so they can be reviewed, exported for training and deleted (`request.md`).

## Scope

### In scope
- **Agent loop on the server** (`src/services/secretary-agent.js`): OpenAI Responses API with a static, cacheable prompt and catalog, read-only lookup tool executed server-side, and terminal tools to propose / confirm / cancel a plan or answer a field the app is waiting for. No regex intent routing.
- **Generated action catalog** (`src/services/secretary-catalog.js`) built from `AssistantFlows` (the guided flows of Ayuda), plus the existing atomic "cobrar todos los alquileres del mes".
- **Read-only lookups** (`src/services/secretary-reads.js`): bienes, personas, cuentas, categorías, obligaciones con vencimientos, alquileres pendientes del mes, movimientos de un mes, avisos. Pure reads (no lazy generation persisted).
- **Plans**: ordered list of catalog actions with data. Server validates actions, keys and enum values and renders the summary deterministically. Confirmation by button or by an explicit reply the agent maps to the exact pending plan.
- **Executor in the browser** (`public/js/components/secretaryExecutor.js`): runs each step with `AssistantRunner` on the real screens, prefilled by label; pauses to ask when a required value is missing or ambiguous; stops on failure and reports what was saved; undo via the runner's inverse operations and Perfil → Logs. Writes are logged with actor `secretary`.
- **Conversation archive**: collection `secretary_conversations` (user / assistant turns, lookups, plans, execution events, errors, token usage, feedback). Perfil section "Conversaciones del Secretario": list, export JSONL, delete exported.
- **"Esto salió mal"** feedback button with a note, stored on the conversation.
- **Removal** of the regex router, the keyword tool selection, the per-action chat flows (asset, declaration, rent, guided adapter) and their dedicated preview/confirm routes that the catalog replaces.

### Out of scope
- Replaying stored conversations against new prompts/models (phase 3; the JSONL export is its input).
- Fine-tuning itself.
- Actions with no guided flow (they are reported as not available, with the manual path).
- Persisting OpenAI-side state (`store` stays `false`).

## Capabilities

### New
- `secretary-agent`: understanding, lookups, planning, field answers, prompt/caching, limits.
- `secretary-plan-execution`: confirmation gate, visible execution, pauses, stop-on-failure, undo, actor logging.
- `secretary-conversation-archive`: storage, feedback, export, delete.

### Modified
- Secretary chat UI (`public/js/components/secretaryChat.js`) keeps the window, voice and enablement; message handling is rewritten.
- `AssistantRunner`: label-based presets with validation, plan mode (auto-save only when every answer came from the confirmed plan), end-of-flow callback.

## Approach

| Slice | Content | Depends |
|---|---|---|
| S1 | Catalog + reads + agent service + chat route + archive storage | — |
| S2 | Runner plan mode, executor, chat UI rewrite, actor header | S1 |
| S3 | Archive UI (Perfil), feedback, export/delete | S1 |
| S4 | Remove old flows/routes/tests, docs, release 1.28.0 | S2, S3 |

## Risks and rollback

- **Model quality/cost**: model and limits stay env-configurable (`SECRETARY_CHAT_MODEL`); usage is recorded per conversation to measure cost.
- **Prefill mismatch** (a flow whose steps depend on the screen): the runner asks instead of guessing; never auto-saves an answer the user did not confirm.
- **Rollback**: revert the branch merge; no data migration. The new collection is additive and can be deleted. Historical Logs entries from the old Secretary keep their undo routes.

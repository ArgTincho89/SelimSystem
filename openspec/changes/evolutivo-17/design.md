# Design: Evolutivo 17 — Secretario virtual as a planning agent

## Overview

```mermaid
sequenceDiagram
  participant E as Eduardo (chat)
  participant C as SecretaryChat (browser)
  participant S as /api/secretary (server)
  participant M as OpenAI Responses
  participant X as SecretaryExecutor + AssistantRunner
  E->>C: text or dictated transcript
  C->>S: POST /chat {conversationId, text, source}
  S->>S: append user entry, build input (prompt+catalog | transcript | state)
  loop up to 5 calls
    S->>M: responses.create(tools: consultar, proponer_plan, confirmar_plan, cancelar_plan, responder_campo)
    M-->>S: consultar(...)  → S runs pure read, appends function output
  end
  M-->>S: proponer_plan / text
  S->>S: validate plan, render summary, store plan (pending)
  S-->>C: {reply: {text, plan: {id, lines}}}
  E->>C: "Sí, hacelo" (button) or "dale" (→ agent → confirmar_plan)
  C->>S: POST /conversations/:id/plans/:planId/confirm
  S-->>C: {steps}
  C->>X: run steps (actor header = secretary)
  X->>X: openFlow(action, preset) → fill real screen → save
  X-->>C: ask (missing field) / step-done / step-failed
  C->>S: POST /conversations/:id/events
  Note over C,S: typed answer to a pending field goes to /chat with state.waitingField → responder_campo
```

## Decisions

**D1 — The guided flows are the action library.** `AssistantFlows` already navigates, fills real fields, validates, summarizes, saves with the real button and knows the inverse operations. The Secretary reuses it instead of keeping parallel per-action chat flows. Rationale: one implementation of each action, visible execution, existing undo; new app features become Secretary actions by adding a guided flow.

**D2 — Generated catalog.** `secretary-catalog.js` loads `assistantFlows.js` on the server (it already exports with `module.exports`) and evaluates `flow.steps(ctx)` with an empty/partial `ctx.a` to list step keys, types, optional flags and questions. Static option lists (functions that need no browser API, e.g. modalities, currencies) are evaluated once to expose enum values. Flows whose steps need the screen are listed by title only ("datos en pantalla"). The compact catalog text is part of the static instructions. Added manually: `rent.collectMonth` (atomic monthly batch). Excluded: `kind: 'show'` flows stay (navigation is useful), hidden flows are excluded.

**D3 — Names, not ids, in plans.** Choose steps are matched by value or normalized label in the browser, against the options the screen offers at that moment. This lets step 2 reference what step 1 created, keeps ids out of the prompt (fewer tokens, no invented ids) and makes ambiguity visible (several matches → ask). Server-side enum values are normalized to their option value so dynamic steps (e.g. `locacion.start`) can be validated.

**D4 — Server-rendered plan summary.** Lines are `«Action title»` + `question → value` from the catalog, with "No se puede deshacer automáticamente" for final flows. The model only adds a short intro. Rationale: what Eduardo confirms is exactly what will run.

**D5 — Confirmation.** Plans are stored in the conversation with status `pending | confirmed | done | failed | cancelled | superseded`. A new plan supersedes the pending one. `confirmar_plan(plan_id)` is only accepted for the pending plan; the button calls the same server confirmation. Rationale: the chat must feel like talking to a person ("dale, hacelo"), while the plan content is fixed and bound to an id.

**D6 — Plan mode in the runner.** New options in `AssistantRunner.create(ui)`: `ui.planMode` and `ui.onFlowEnd({ status, flowId, saved })`. Presets: match by value or normalized label; multi by list of labels; text/number/money/date via the existing parsers and `validate`. Unusable presets are kept in `ctx.unmatched` and the step is asked. In `finish()`, plan mode with no live answers commits directly; otherwise `showSummary`. In plan mode the runner does not show menus after a flow.

**D7 — Pauses go through the agent.** Buttons answer locally (no tokens). Typed answers go to `/chat` with `state.waitingField = { question, type, options[≤30] }`; the agent returns `responder_campo(value)` which the executor passes to `runner.input`. Rationale: Eduardo answers in his own words ("ponele quinientos mil").

**D8 — Actor header.** While the executor runs, `API.send` adds `X-Selim-Actor: secretary`; the activity-log middleware sets `actor: 'secretary'` when it is present. The header only labels the user's own actions; it grants nothing.

**D9 — Pure reads.** `secretary-reads.js` uses `alerts.readOnlyView(db)` for anything that may generate occurrences, and plain `db.findAll` otherwise. Rows are short strings without ids, max 40, plus a `total` count.

**D10 — Prompt layout for caching.** `instructions` = static prompt + catalog (identical every call). `tools` static. `input` = transcript (append-only) + a final developer message with today's date, current screen, pending plan and waiting field. Model via `SECRETARY_CHAT_MODEL` (default unchanged), `max_output_tokens` 1200, `parallel_tool_calls: false`, `store: false`. Function-call items and outputs of the current turn are appended to `input` for the follow-up call.

**D11 — Archive storage.** One document per conversation in `secretary_conversations`, created lazily on the first message. Entries are appended by the chat route and by `POST /conversations/:id/events` and `/feedback`. Export `GET /api/secretary/conversations/export` returns JSONL and the list of exported ids; `DELETE /api/secretary/conversations` with `{ ids }` deletes exactly those. All archive routes are skipped by the activity log. Access: Secretary-enabled accounts, own data only (the app has strict per-user isolation; the reviewer uses that account).

**D12 — What is removed.** `secretary-action-catalog.js` (regex tool selection), the regex router in `secretary.js`, `secretaryAssetFlow.js`, `secretaryDeclarationFlow.js`, `secretaryRentFlow.js`, `secretaryGuidedFlow.js`, the asset `secretary-options/preview/confirm/discard` routes, the declaration `secretary-*` routes and their tests. Kept: transcription, rate limiting, enablement, the monthly rent batch routes (`/rentals/secretary-*`), and the undo routes referenced by existing Logs entries (`/assets/:id/secretary-undo`, `/rentals/collections/:id/secretary-undo`).

## Data shapes

```js
// secretary_conversations
{ id, userId, startedAt, updatedAt, model, usage: { calls, input, cached, output },
  entries: [
    { at, kind: 'user', text, source: 'text' | 'voice' },
    { at, kind: 'assistant', text },
    { at, kind: 'lookup', what, query, total, text },
    { at, kind: 'plan', planId, intro, steps: [{ action, data }], lines: [], status },
    { at, kind: 'event', type, planId, step, detail },
    { at, kind: 'error', text },
    { at, kind: 'feedback', note }
  ] }
// plan step
{ action: 'asset.create', data: { kind: 'Inmueble', owner: 'Martin Miles', title: 'casa Martin', propertyKind: 'Casa' } }
```

## Event types (browser → server)
`plan-started`, `step-done` (`{ step, summary }`), `step-asked` (`{ step, question }`), `step-failed` (`{ step, reason }`), `plan-done`, `plan-cancelled`, `undo-done`. Each updates the plan status when relevant.

## Testing
- Service: catalog generation (keys, enums, dynamic keys), plan validation, reads have no side effects, transcript building and windowing.
- Route (Supertest, mocked `fetch`): access 401/403/503; message 1 of the failing conversation yields a plan; follow-up keeps history; lookup loop; invalid plan retry; confirmation binding; events; archive export/delete; activity log skip; actor header.
- UI contract (`tests/helpers/fake-dom.js` style where possible): runner label presets, plan-mode auto-save only with preset answers, executor stop-on-failure.

# Tasks: Evolutivo 17

## 1. S1 — Server agent, catalog, reads, archive
- [x] 1.1 `src/services/secretary-catalog.js`: generate catalog from `AssistantFlows` (keys, types, optional, questions, static enums, final), `rent.collectMonth`, `stepsFor(action, data)`, `normalizePlanData`, `catalogText()`.
- [x] 1.2 `src/services/secretary-reads.js`: `consult(db, userId, { what, text, month })` pure reads.
- [x] 1.3 `src/services/secretary-conversations.js`: create/append/list/export/delete, bounds.
- [x] 1.4 `src/services/secretary-agent.js`: instructions, tools, input building, call loop, plan validation and summary, confirm/cancel/field results, usage.
- [x] 1.5 `src/routes/secretary.js`: `/chat` (new contract), `/conversations/:id/plans/:planId/confirm`, `/conversations/:id/events`, `/conversations/:id/feedback`, archive list/export/delete; activity-log skips.
- [x] 1.6 Tests: catalog, reads, agent/route with mocked provider, archive.

## 2. S2 — Execution in the browser
- [x] 2.1 `AssistantRunner`: label presets with validation, `planMode`, `onFlowEnd`.
- [x] 2.2 `public/js/components/secretaryExecutor.js`: sequential steps, pauses, stop-on-failure, events, monthly rent batch, undo of last step.
- [x] 2.3 `secretaryChat.js` rewrite (plan card, buttons, waiting field, voice source, feedback button); `api.js` client.
- [x] 2.4 Actor header in `API.send` + activity-log middleware.
- [x] 2.5 Tests: runner presets/plan mode, executor, actor header.

## 3. S3 — Archive UI
- [x] 3.1 Perfil → "Conversaciones del Secretario" (Secretary accounts only): list, export JSONL download, delete exported with confirmation.

## 4. S4 — Cleanup, docs, release
- [x] 4.1 Remove old flows, routes and tests listed in design D12; update `index.html`, `sw.js` assets.
- [x] 4.2 Update `docs/secretary/README.md`, `virtualSecretaryImprovementsInstructions.md`, `Documento funcional.md`.
- [x] 4.3 Release 1.28.0: `package.json`/lock, `CHANGELOG.md`, `sw.js` cache name, functional document version.
- [x] 4.4 Full Jest + coverage; record results in `apply-progress.md`.

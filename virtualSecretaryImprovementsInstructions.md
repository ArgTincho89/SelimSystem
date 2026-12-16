# Iterating on the Virtual Secretary

Read [AGENTS.md](AGENTS.md) first. Use this guide to reproduce an issue, identify the code responsible, and check that the change improves the conversation or the saved result. User-facing replies and examples use Argentine Spanish.

## Find the code that owns the behavior

Start with the first step that behaves incorrectly. The model interprets requests and suggests drafts. The browser manages the conversation and review. SelimSystem validates proposals and performs the approved operations.

| Symptom | Start here | What to inspect |
| --- | --- | --- |
| The Secretary misunderstands a request, picks the wrong action, invents a detail, or gives misleading instructions | [Chat service](src/services/secretary.js) and [tool catalog](src/services/secretary-action-catalog.js) | `INSTRUCTIONS` is the prompt passed to OpenAI. The catalog defines when each draft tool applies and what fields it returns. `reply()` also validates and filters model output before the browser receives it. |
| It forgets a draft, asks the same question again, or mishandles a correction, confirmation, or cancellation | [Chat component](public/js/components/secretaryChat.js), [property flow](public/js/components/secretaryAssetFlow.js), and [rent flow](public/js/components/secretaryRentFlow.js) | Check the pending draft and which branch handled the message. The browser handles some replies locally, including confirmation of an active proposal. The chat session is reset when the window closes. |
| The preview shows the wrong property, holder, account, period, or amount | [Property service](src/services/secretary-assets.js) and [rent service](src/services/secretary-rent.js) | Compare the extracted draft, the records resolved by the app, and the server's preview. Check the user's local date, currency, and rental modalities where relevant. |
| The preview is correct but saving duplicates, skips, or changes records | [Property routes](src/routes/assets.js), [rental routes](src/routes/rentals.js), and [proposal store](src/services/secretary-proposals.js) | Follow confirmation through revalidation and the existing business service. Check which records were written, replay behavior, and rollback after a partial failure. |
| The Secretary reports success incorrectly, Logs are inaccurate, or undo affects the wrong record | [Chat component](public/js/components/secretaryChat.js), the action routes, and [activity log](src/services/activity-log.js) | Compare the server result to the chat message and the activity entry. Check the exact record reference, undo reason, dependencies, and restored state. |
| The button is missing, chat is unavailable, or dictation fails | [Navigation](public/js/app.js), [API client](public/js/api.js), [chat routes](src/routes/secretary.js), and [chat service](src/services/secretary.js) | Check session access, `SECRETARY_USER_IDS`, whether the server key is configured, request failures, and the audio upload or transcription path. For voice reports, compare the recording with the editable transcript and the text actually sent. |

[Initial agent instructions](docs/secretary/agent-instructions.md) describe the original rehearsal. To edit the prompt used by SelimSystem, update `INSTRUCTIONS` in [the chat service](src/services/secretary.js). Consult [integration notes](docs/secretary/integration.md) and the [action map](docs/secretary/action-map.md) for context, then verify current behavior against the handlers and tests.

The product goal is to let Eduardo ask for any operation that SelimSystem offers. Extend the existing [guided operation catalog](public/js/assistant/assistantFlows.js) for operations whose native screens can collect and validate the inputs. The [Secretary guided adapter](public/js/components/secretaryGuidedFlow.js) starts eligible operations in the Secretary's chat. Use a dedicated server proposal for workflows that benefit from structured multi-field extraction, an authoritative preview, or atomic batch execution. Keep the distinction visible in coverage and acceptance checks.

Use stable record references from successful app operations. Resolve those references against authenticated records before using them. Keep IDs and local form answers in SelimSystem. Send the model only recent conversational exchanges, typed context about the current draft, and the relevant subset of action descriptions. Confirmations, choice matching, and guided form steps can run locally. When evaluating token cost, compare the same representative conversations before and after and check whether the proposed savings increase clarification turns or wrong action choices.

## Reproduce the issue before editing

1. Capture the exact Spanish wording and relevant preceding turns, the actual result, and the expected next question, proposal, or saved state. Include the transcript if the report started with audio.
2. Recreate the relevant state in a test account with fictional records. For an action, record the starting state needed to reproduce it, such as the month, modalities, outstanding balances, and available accounts. Keep personal records, credentials, and account numbers out of fixtures and examples.
3. Repeat the conversation in the integrated chat. For model behavior, use the same effective chat model before and after the change. `SECRETARY_CHAT_MODEL` can override the code default. Note which model and revision you tested.
4. Compare the user's message, the draft returned by `/api/secretary/chat`, the browser's next step, the server preview, and the result after confirmation. Inspect only the steps the case reaches. If the browser handled the message locally, inspect its active flow and pending state.

For example, if “Registrá todos los alquileres pendientes de este mes que cobré hoy por transferencia” starts the intended draft but shows the wrong receiving account, follow the account selection and preview. If “¿Cómo registro un cobro?” starts that same draft, inspect the prompt, tool criteria, and model output first.

## Make the change at the failing layer

- **Prompt and tools.** Update the rule that governs the failing request. Use realistic examples that distinguish a request for instructions from a request to act, and a correction to a pending draft from a request to edit an existing record. Keep `INSTRUCTIONS`, tool schemas, and `reply()` consistent if you change what the model can return. Check that the draft preserves the user's wording and leaves missing details for the app to resolve.
- **Chat and preview.** Use the existing draft flow for missing details, corrections, and cancellation. Show the information the user needs to recognize the records and understand what approval will do. If the proposed action changes, discard the previous proposal and review the updated one.
- **Execution and undo.** Reuse the business services for writes, validation, money, and local dates. Keep proposals bound to the authenticated session and user. Require explicit confirmation of the active proposal and revalidate it at save time. Verify repeat confirmation produces a single write and multi-step failures roll back. Report success from the server result and keep the activity and undo references tied to the actual saved records.
- **New actions.** Check current coverage first. Adding a tool definition alone creates a possible model draft. An executable action also needs a review flow, server validation, confirmed execution, activity logging, and verification of its reversal behavior. Keep the help and action map aligned with any change to supported behavior.

Dedicated branches cover creating an immovable property, declaring a rental and recording the full outstanding rents for the current month. The chat can also request undo of a recent supported Secretary action. Some other rent collection cases use the guided or manual workflow. Check the current action coverage before treating any request as part of the bulk draft.

## Verify the improvement

Run the focused route suites from the repository root when changing Secretary behavior.

```sh
npx jest tests/routes/secretary.test.js tests/routes/secretary-rent.test.js tests/routes/secretary-declaration.test.js tests/ui/secretary-context.test.js
```

[Secretary route tests](tests/routes/secretary.test.js) cover access, mocked provider replies and audio, property confirmation, and undo safeguards. [Rent route tests](tests/routes/secretary-rent.test.js) cover preview, replay, changed or cancelled proposals, multiple currencies, and rollback. Add a regression case at the failing layer when the existing tests would miss it. Run the affected business or UI suites if the change touches shared behavior.

The route tests mock OpenAI responses. Verify prompt and intent changes with the real configured model in the integrated chat and a test account. Repeat the original conversation and try a few close variants to check for regressions. Compare the chosen action, extracted details, clarifying question, preview, and final state. Exact phrasing can vary unless the wording is part of the requirement.

| Check | Expected result |
| --- | --- |
| “¿Cómo registro un cobro de alquiler?” | The Secretary explains the steps and leaves records untouched. |
| “Registrá todos los alquileres pendientes de este mes que cobré hoy por transferencia” | The Secretary starts the supported draft, asks for any required lookup approval and missing details, and shows the affected records before saving. |
| A similar request specifies only a partial payment or an earlier month | The Secretary leaves the bulk current-month draft unopened and explains the available path. |
| “Creá un inmueble llamado Casa de Martín” | The draft preserves “Casa de Martín” and asks for the required details that are missing. |
| Edit or cancel a proposal, then attempt to confirm the previous one | The old proposal cannot create or change records. |
| Confirm the same valid proposal twice | Only one operation is saved. The result and Logs match the records that were written. |
| Undo a supported action with dependencies that allow reversal | The exact record is reversed after reason and confirmation. Verify the resulting balance or property state and its activity entry. |

Use [rehearsal cases](docs/secretary/rehearsal.md) for additional conversation ideas. Some are simulations of planned workflows. Check the current action map and code before treating a rehearsal as an executable feature.

Record which case failed before the change, what passes afterward, and what remains unverified. For a write, verify the actual records and Logs as well as the chat reply. For a PWA frontend change, follow the cache and release instructions in [AGENTS.md](AGENTS.md). Commit, push, and verify deployment only when the owner asks.

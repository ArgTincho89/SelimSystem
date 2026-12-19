# Iterating on the Virtual Secretary

Read [AGENTS.md](AGENTS.md) first. Use this guide to reproduce an issue, find the layer that owns it and check that the change improves the conversation or the saved result. User-facing replies and examples use Argentine Spanish.

The Secretary is an AI agent (evolutivo-17). The model reads the whole conversation, looks data up through read-only queries, proposes a plan made of guided Ayuda cases, and waits for Eduardo's confirmation. The browser runs the confirmed plan visibly with the same guided runner Ayuda uses. There is no keyword routing: misunderstandings are fixed in the prompt, the catalog or the reads, never with regular expressions on the user's words.

## Start from the saved conversation

Every conversation is stored in `secretary_conversations` with the user and assistant messages, lookups, plans, execution events, errors, feedback and token usage. In **Perfil → Conversaciones del Secretario**, export the JSONL and find the conversation (the "Esto salió mal" button marks one with a `feedback` entry). Delete the exported conversations from the server once they are saved elsewhere.

## Find the code that owns the behavior

| Symptom | Start here | What to inspect |
| --- | --- | --- |
| Misunderstands a request, picks the wrong action, asks for something it could look up, or answers without context | [Agent](src/services/secretary-agent.js) | `PROMPT` (working rules), `TOOLS`, `transcript()` (last 40 entries) and `stateMessage()` (date, screen, pending plan, waiting field). |
| A plan is refused, a field is missing from the plan, or an option is rejected | [Catalog](src/services/secretary-catalog.js) | The catalog is generated from [AssistantFlows](public/js/assistant/assistantFlows.js). `validatePlan()` explains each refusal to the model; `summarize()` renders the lines Eduardo confirms. |
| Data the model looked up is missing or wrong | [Reads](src/services/secretary-reads.js) | The `consultar` kinds. They are pure: they never write. |
| A confirmed step fills the wrong field, pauses unexpectedly or does not save | [Runner plan mode](public/js/assistant/assistantRunner.js) and [executor](public/js/components/secretaryExecutor.js) | `presetValue()` matches values by value or label and validates them like a typed answer; a value that does not fit is asked with a hint. |
| Chat window, plan buttons, voice or feedback | [Chat](public/js/components/secretaryChat.js), [routes](src/routes/secretary.js) | Session state, `conversationId`, plan id binding, `/events`. |
| Logs show the wrong actor | [Activity middleware](src/middleware/activity-log.js) | `API.actor` sends `X-Selim-Actor: secretary` only while a plan runs. |

## Make the change at the failing layer

- **Prompt.** Add or sharpen a working rule with a realistic Spanish example. Keep the static prefix (prompt + catalog) unchanged between turns so the provider cache keeps working.
- **New capability.** Add a guided case to AssistantFlows. The catalog, the plan validation and the executor pick it up automatically. A capability the guided runner cannot express needs its own executor branch, like `rent.collectMonth`.
- **Reads.** Add a kind to `secretary-reads.js` when the model has to ask Eduardo something the app already knows. Keep rows short and without ids.
- The Secretary never gets tools that touch the application code, files, configuration or credentials. It only plans the app's own functions.

## Verify the improvement

```sh
npx jest tests/routes/secretary.test.js tests/services/secretary-catalog.test.js tests/services/secretary-reads.test.js tests/ui/secretary-plan-runner.test.js tests/routes/secretary-rent.test.js tests/routes/secretary-asset-legacy.test.js
```

The route tests mock OpenAI. Verify prompt changes with the real model in a test account: replay the exported conversation and a few close variants, then compare the plan, the questions asked and the saved records. Check token usage in the exported `usage` field.

| Check | Expected result |
| --- | --- |
| "Quiero agregar un bien a nombre de Martin que sea la casa Martin" | Looks up the people, proposes one plan with titular and title, asks only for what is really missing. |
| "¿Cómo registro un cobro de alquiler?" | Explains; no plan. |
| Several requests in one message | One plan with the steps in order. |
| Change something after the plan is shown | A new plan replaces the old one; the old one can no longer be confirmed. |
| A value that does not fit during execution | The executor asks that field; Eduardo answers by button or in words. |
| A step fails | Execution stops and reports which steps were saved. |
| "Deshacé lo último" or the undo button | The last reversible step is undone; final steps say they cannot be. |

For a PWA frontend change, follow the cache and release instructions in [AGENTS.md](AGENTS.md). Commit, push and verify deployment only when the owner asks.

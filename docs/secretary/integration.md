# Secretario virtual chat

The authenticated Secretary opens immediately before Ayuda and uses the same conversation window layout and size. It supports text and a push-to-record microphone. Recording stops on a second press or after 60 seconds. The user reviews, edits and sends the transcript. Closing the window releases the microphone; the conversation stays in the archive. Every message goes to the agent described in the [action map](action-map.md).

## Activation on Fly.io

1. Identify the immutable user IDs of the approved accounts. Use the `id` from each account’s own authenticated `GET /api/auth/me` or a trusted administrator lookup. The display name, email and password are never authorization inputs for this feature.
2. Configure `SECRETARY_USER_IDS` as a comma-separated list of those two IDs and provision `OPENAI_API_KEY` from the approved OpenAI project through Fly.io’s secret management. Keep the key out of source control, chat, build arguments and browser settings. The same server-side key is used for replies and transcription. If reusing an existing project key, retrieve it from its authorized secret store. The application does not obtain a key from a ChatGPT or Codex session.
3. Deploy and sign back in to verify that the entry is visible only to the approved accounts. Confirm authorization for both endpoints and check a fictional chat and recording before using the pilot with live information. The production accounts should use their existing credentials.

The app uses the OpenAI Responses API and Audio Transcriptions API. Server-side overrides `SECRETARY_CHAT_MODEL` and `SECRETARY_AUDIO_MODEL` default to `gpt-6-luna` and `gpt-transcribe`. On Windows, `scripts/connect-secretary.ps1` validates a key with a synthetic prompt and applies it together with the tested chat model after confirmation. It accepts the key through a masked local prompt and passes it to Fly.io through standard input. A missing key leaves the endpoints unavailable. Provider outages and key errors produce a generic retry message. Each turn makes at most five model calls. The server enforces a per-account in-memory limit of 60 requests per hour per running process and one request at a time. Audio uploads are limited to 5 MiB.

## Data flow

- Each turn sends a static prefix (working rules and the generated catalog, cacheable by the provider), the last 40 entries of the stored conversation, and a short state message: today's date, the current screen, the pending plan and the field the executor is waiting for. Read results go to the model as short rows without record ids. Audio goes to the provider when the user records it for transcription; it is never stored. The welcome message identifies OpenAI as the provider and asks users to omit credentials and account numbers.
- Requests set `store: false`. SelimSystem stores the conversation in `secretary_conversations` (messages, lookups, plans, execution events, errors, feedback and token usage, up to 2000 entries each). Perfil → Conversaciones del Secretario exports them as JSONL and deletes exactly the exported ones from the server.
- The application checks the authenticated session and the allowlist before calling OpenAI or accepting a multipart file. Responses are marked `no-store`. API credentials and upstream diagnostics are never returned to the client. Chat, transcription and the archive are excluded from the financial activity log.

## Executable actions

The model plans with the guided cases of Ayuda, by name: it looks up what it needs, asks for what is really missing and proposes a numbered plan. The server validates the plan against the catalog and writes the lines Eduardo sees. Nothing runs until he confirms that plan (button or clear words); a later change replaces it. After confirmation the browser runs each step visibly with the runner in plan mode, pauses for a missing or unusable value, stops at the first failure and reports the outcome to the conversation. The writes are the ordinary ones of each screen, logged with the Secretary actor. The last reversible step can be undone from the chat.

The monthly rent batch keeps its dedicated routes: it previews the outstanding balances of the current month, asks a second confirmation, opens Bienes and records the checked batch atomically. Each saved group can be undone with the existing collection reversal.

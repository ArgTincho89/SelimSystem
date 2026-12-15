# Secretario virtual chat pilot

The authenticated pilot opens immediately before Ayuda and uses the same conversation window layout and size. It supports guidance by text and a push-to-record microphone. Recording stops on a second press or after 60 seconds. The user reviews, edits and sends the transcript. Closing the window discards the current chat and releases the microphone. The chat does not read financial records or execute SelimSystem operations. See the [agent instructions](agent-instructions.md) for the intended wider role.

## Activation on Fly.io

1. Identify the immutable user IDs of the approved accounts. Use the `id` from each account’s own authenticated `GET /api/auth/me` or a trusted administrator lookup. The display name, email and password are never authorization inputs for this feature.
2. Configure `SECRETARY_USER_IDS` as a comma-separated list of those two IDs and provision `OPENAI_API_KEY` from the approved OpenAI project through Fly.io’s secret management. Keep the key out of source control, chat, build arguments and browser settings. The same server-side key is used for replies and transcription. If reusing an existing project key, retrieve it from its authorized secret store. The application does not obtain a key from a ChatGPT or Codex session.
3. Deploy and sign back in to verify that the entry is visible only to the approved accounts. Confirm authorization for both endpoints and check a fictional chat and recording before using the pilot with live information. The production accounts should use their existing credentials.

The app uses the OpenAI Responses API and Audio Transcriptions API. Server-side overrides `SECRETARY_CHAT_MODEL` and `SECRETARY_AUDIO_MODEL` default to `gpt-5-mini` and `gpt-transcribe`. A missing key leaves the endpoints unavailable. Provider outages and key errors produce a generic retry message. The server enforces a per-account in-memory limit of 60 requests per hour per running process and one request at a time. Audio uploads are limited to 5 MiB.

## Data flow

- SelimSystem sends only the current bounded chat context and audio explicitly recorded for transcription. It does not add property records, names of holders, account data or any background data retrieval. The welcome message identifies OpenAI as the provider and asks users to omit credentials and account numbers.
- SelimSystem holds the recent chat in browser memory while the window is open. The API calls use no conversation storage in SelimSystem. Chat requests set `store: false` to avoid persisting the response for later API retrieval. Provider processing and retention remain subject to the organization’s OpenAI settings.
- The application checks the authenticated session and the allowlist before calling OpenAI or accepting a multipart file. Responses are marked `no-store`. API credentials and upstream diagnostics are never returned to the client. Chat and transcription are excluded from the financial activity log.
- The proposed financial tools, approvals, visual navigation and verified undo remain future work. The pilot gives guidance and drafts. It has no financial tools to execute a draft.

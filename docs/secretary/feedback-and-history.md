# Feedback and conversation history

This proposal extends the [chat pilot](integration.md). It introduces a private feedback inbox, a private conversation history and a separate export for approved evaluation or training. Implement and test these features in the pilot account before enabling them for Eduardo.

## 1. Private feedback inbox

Give Eduardo an **Informar un problema** button in the chat. The secretary can also offer a report when Eduardo encounters an unexpected result, a confusing screen or a task SelimSystem cannot do. Routine validation messages such as an already settled bill should first lead to a clear explanation. A recurring source of confusion can still be reported as a usability problem.

1. The secretary drafts one of **Bug**, **Pedido de mejora** or **Dificultad de uso**. Describe the task, screen, safe reproduction steps, expected and observed result, impact, app version and a sanitized error code when available. Use an opaque operation reference if it helps correlate an error. Say whether a change was saved, never attempted or still needs verification.
2. Eduardo reviews the exact content and who can see it. He can edit, confirm or cancel. On confirmation the application saves the report once and shows its reference. Keep the report under the application’s access controls. Omit amounts, names, bank details, documents, transcripts and recordings unless a specific approved excerpt is necessary.
3. Show new reports in **Perfil → Reportes** in the authenticated `prueba123` account. Eduardo can submit reports and see his own receipt or status. He does not get the maintainer inbox. Access is granted by a server-side maintainer assignment. The maintainer can read submitted reports, group duplicates and record decisions. That role alone does not grant access to Eduardo's assets, accounts or complete chat history.
4. Use the status flow **Nuevo → En revisión → Planificado → Resuelto**. Allow **Necesita aclaración**, **Duplicado** and **Cerrado con motivo**. Prioritize apparent data loss or wrong financial calculations, then blocked recurring tasks and confusing wording. A report is marked resolved after the fix passes its reproduction case and deploys. Show Eduardo a short acknowledgement or status update inside SelimSystem.
5. If a later notification is useful, send the maintainer a count and a link that requires sign-in through an approved channel. Keep private content in the app. The secretary has no access to GitHub, email or a developer terminal.

## 2. Complete private history

Tell Eduardo in the interface that submitted conversations will be saved and why. Once configured, capture every submitted message and its sequence. A voice message contributes the final transcript Eduardo actually sends. Capture each shown reply, clarification, proposed plan, confirmation, edit, cancellation, verified outcome, report reference, error and interruption. Distinguish failures from changes that were saved. Keep provenance, timestamps, app version and structured references so the history is usable later. Raw microphone audio, unsent drafts, provider diagnostics and internal model reasoning are outside this history. Tell the user when a draft could not be saved.

- Store this history on the server in a dedicated encrypted store with tested backups and a key outside the data volume. Keep it apart from accounting Logs, notifications, code and Git history. Use authenticated per-account access and audit history reads, exports and deletions. Provide an in-app way for Eduardo to find earlier chats. An approved export is a separate permission.
- Persist inbound messages before acknowledging receipt or calling the model. Persist the reply before showing it as saved. Use a conversation ID, stable message IDs and ordering to deduplicate retries, recover after interruptions, and show incomplete turns. If history storage is unavailable, keep the draft visible and report the failure. Never imply a complete archive when storage failed.
- Do not silently trim the saved history when limiting the context sent to the model. Show a clear retention policy and agree on retention, access, deletion and backup expiration before collecting real conversations. Design the full history independently of external provider storage.
- Keep each environment and account isolated. In test use synthetic details and simulated approvals. An approved report can link to an internal conversation reference while its viewer receives only the approved report and excerpt.

## 3. Preparing material for evaluation or training

Maintain a separate export derived from the history. Evaluate usefulness first with consented, reviewed examples of Eduardo's wording and the expected safe answer. For an export, remove names, exact addresses, account identifiers, financial amounts and references to personal relationships. Replace identifying details with plausible fictional data and preserve the structure of the request and the approval outcome. Keep tested responses distinct from observed model responses, which may contain errors. Document the purpose, authorization and version of the data used. Case selection is reviewed before exporting or using the material with any external model. The history itself is not a training dataset.

## Acceptance cases

- Eduardo dismisses a draft report and no inbox item appears. He then approves one report after removing a private detail. Two submission attempts produce one item containing the approved version only.
- The maintainer sees the report and its status. An ordinary account, the other test account and the maintainer without an archive grant cannot open the source conversation or any private financial record.
- A typed request and an edited voice transcript survive sign-out and restart with their assistant replies and outcomes in order. No raw audio or unsent transcript is recoverable from the history.
- Simulate a storage failure and a connection interruption between reply and delivery. Verify a visible recovery state, one saved message per ID and no false claim that an action completed.
- Export approved fictional examples and verify that neither the export nor its logs contain excluded details. Verify deletion and backup expiry according to the chosen retention policy.

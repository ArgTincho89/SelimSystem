# Secretario virtual for Eduardo

[Functional map](README.md) · [Operational rules](operations.md) · [Existing help and undo](assistance.md) · [Findings](findings.md) · [HTTP inventory](http.md)

**The first two executable branches are single-holder real estate creation and full current-month rent collection.** The broader financial actions remain in the [action map](action-map.md). The [chat pilot](integration.md) adds a separate entry adjacent to Ayuda and uses its window layout. Ayuda retains its own history. Use **Secretario virtual** as the working name. Persistent chat retention and the notification channel remain open. The chat pilot uses OpenAI when the server has a configured key.

## 1. Interaction agreement

Eduardo should always know which record is on screen, what will change, and how to stop. Use Argentine Spanish, one short question at a time, full property and account names, large controls, readable dates and high contrast. Keep a visible Cancelar and a path back to the current screen. Never require memorizing a number or typing an ID. Avoid covering the field being taught. Offer slower step-by-step navigation, pause, repeat and reduced motion.

- Text and push-to-talk lead to the same editable draft. Show microphone state, Stop and Delete. Never start listening on page load. Show the transcript and require an intentional send. If permission is denied, recognition fails or a number is uncertain, keep text and manual selection available. Do not retain audio by default.
- **Explain and ask before every delegated action.** Include lookups of personal data, navigation, writes, undo and incident dispatch. One confirmation can cover an explicitly listed set of related steps with a single purpose. A search approval only covers that search and the stated display. Exact changes require a separate preview and confirmation after resolving the data. Answering a generic usage question from the manual needs no application action.
- For example, before any lookup ask “¿Querés que busque el impuesto municipal de Local Circunvalación y te muestre los vencimientos de diciembre? Todavía no voy a registrar ningún pago.” No background tool calls to private data while interpreting the initial message.
- Provide explicit choices such as **Sí, buscar**, **Sí, registrar el pago**, **Cambiar datos** and **Cancelar**. Recommend a large deliberate confirmation button in the first version. A transcribed “sí”, a quote in a document, silence, earlier consent or the model's interpretation cannot trigger execution. Support accessible keyboard activation. Any change to amount, account, scope, target, date or consequence invalidates prior approval.
- If the user says “eso está mal”, pause immediately. Determine whether the problem concerns an unsaved answer, an action in progress, the last saved operation or an older record. Never guess which one to undo. A correction after saving is a new confirmed operation.
- Each business result shows **Deshacer** both in the conversation and Perfil → Logs. A read or navigation offers return/clear view. A draft offers discard. A failed operation with no changes reports exactly that. If an operation has become unsafe to reverse, retain a visible explanation and offer review of the conflict. Never claim restoration without verifying it.

### The monthly routine with Eduardo

Use Avisos as the initial overview for a chosen month. Give separate counts and next items for holder obligations, tenant payments or receipts, rent collections by modality, cheques and scheduled adjustments. The reminder window, filters and arrears can affect what is visible. An approved follow-up lookup can reconcile notices with the applicable obligations and rent periods. See [Avisos](operations.md#9-avisos).

Keep written input and the editable voice transcript on the same path. Eduardo sends the text intentionally. Before changing anything, resolve ambiguities against the authorized current state and show the ordered steps. A plan can contain several explicitly described actions, with dependencies and the expected intermediate result of each. For example, the receipt of rent and the change to a future rent amount have separate effects and can depend on which periods are already collected. Before each step revalidate its preconditions, including the verified results of earlier steps. After every saved action, show the result with an on-screen cue and the new balance, status or effective date. If a step fails or differs materially from the approved preview, halt the remaining plan and report which steps already committed. A correction or reordering requires a fresh confirmation of what remains.

## 2. Architecture and boundaries

The [action map](action-map.md) tracks implementation against the complete guided and HTTP inventories. The first connected write branches are conversational real-estate creation and collection of received balances for the current calendar month. The staged roadmap describes the remaining work.

The model may interpret text and suggest a typed intent with unresolved slots. The application owns allowed operations, validation, exact arithmetic, current data, confirmation, rendering and execution. Treat model output, transcripts, attachment text, names and notes as untrusted content. A document cannot grant consent or change the rules.

1. **Closed catalog.** Define an entry per business action. Include recognized phrases, required inputs, allowed reads, matching rules, permission, supported UI route and controls, preview, validators, write service, expected effects, inverse, conflict conditions, verification and incident codes. Unknown intents stop with a plain explanation. No arbitrary URLs, HTTP methods, selectors, scripts or general database access from model output.
2. **Isolation.** Backend derives user and session from authentication. Resolve every ID under that user. Send only necessary redacted fields to any model, preferably opaque references and minimal choices. Keep family relationships, motives for assigning title and tax arrangements out of prompts, repositories, transcripts and reports. Resolve holder labels through authenticated records scoped to the approved task. Authorize app-side access before retrieving records and restrict outgoing results to the fields allowed for that action. The model’s instructions or a familiarity cue never grant access. Keep credentials, keys and reset tokens outside prompts. Never offer code, shell, file-system, Git, repository, deployment, secret-management or migration tools. No self-modification, automatic patches, autonomous purchases, bank transfers or outbound messages.
3. **Pure reads.** Build explicit read services with no persistent side effects. Reuse the read-only approach in [alerts](../../src/services/alerts.js) and [rental periods](../../src/services/rental-periods.js). Test that no collection changes during search, preview, visible navigation or cancellation, including cold datasets. Some existing GETs materialize occurrences or initialize settings. Move those writes into authorized commit/maintenance paths or use protected projections. Re-resolve virtual occurrences by parent and date at commit.
4. **Deterministic proposal.** The server prepares a short-lived single-use proposal tied to user, session, intent, normalized fields, currency, exact entity versions, expected side effects, inverse and navigation steps. UI renders this exact data. The model cannot issue the confirmation. A trusted, session-bound control submits the proposal ID and approval. Reject missing, expired, changed, duplicate or foreign approvals. Recheck state inside the write boundary. An identical completed retry returns the original result.
5. **One executor.** Reuse UI patterns from AssistantDrive for route changes, focus and highlighting. Use stable data attributes and adapters for known screens. Wait for the right object, field values and preview. Pause if the screen changes, a dialog is missing or Eduardo edits a field manually. One authorized submission calls the same domain service used by the form. Never submit a form and send a second direct API mutation. Only show “Listo” after the result and refreshed record agree.
6. **Durability.** Per-user serialization or version checks protect against concurrent manual changes. Use an operation record with a durable write intent, linked effects, before-state and recovery status. Extend existing snapshots with restart recovery. A process crash between JSON files is possible. Recovery must resolve incomplete writes before allowing retry. After a timeout query the operation by ID. Never generate a new key while the earlier result is unknown. Prefer atomic business operations for groups.
7. **Data questions.** Render from actual results, with time of lookup, local range, property, holder, currency, totals, incomplete pages and a visible detail link. Compute with ledger helpers. Distinguish no results, missing permissions, unavailable service, unreconciled balance, stale data and partial results. Clarify every material ambiguity.

### Proposed state transitions

| State | Allowed next step | Stop condition |
|---|---|---|
| Draft | Interpret, ask a question or discard | No business access granted |
| Search proposed | Confirm bounded search and visible route, change or cancel | No private lookup before confirmation |
| Resolving | Load approved read model, show matches and missing details | Zero, multiple or stale matches require clarification |
| Preview | Show exact change, accounts, dates, remaining balances, evidence and inverse | No complete safe inverse or missing input means no save |
| Confirmed | Consume once and revalidate all dependencies | A changed record invalidates the preview |
| Executing | Drive known UI and execute exactly once | Disconnect or unknown result enters recovery |
| Verified | Display result, operation reference, current state and undo | A mismatch enters review, never blind retry |
| Undo proposed | Show affected records and current dependencies, request reason and confirmation | A new dependency requires another decision |
| Undo verified | Explain restored values, residual history and next question | Conflicting state remains visible until resolved |

## 3. First complete scenario

All amounts, dates, balances and account labels below are illustrative. This is a proposed contract for the first capability. Existing endpoint names identify the underlying domain operations. The confirmation and durable operation mechanisms still need implementation.

**Eduardo** — “Necesito que registres el pago del impuesto municipal de la propiedad Local Circunvalación correspondiente al mes de diciembre.”

1. Confirm the bounded search. If the year is missing ask “¿De qué año es ese diciembre?”. Search `GET /assets?q=Circunvalación`, then match the exact asset with name and location. Offer distinct choices when several properties fit. If there is no match, offer a corrected search. Do not create a property.
2. Show Obligaciones with that property and December date range. Use the equivalent of `GET /obligations?assetId={id}&from=2026-12-01&to=2026-12-31`. Review title, provider, external identifier, responsibility and occurrences. Include overdue, already settled and cancelled candidates when determining what happened. Do not assume a December service period always has a December due date. If two entries match, show both with due dates. If absent, ask before expanding the search.
3. If already paid show date, amount and account and offer to view the receipt. If the tenant paid, propose Resolver without debiting Eduardo. If shared, show both portions. If the owner paid, read payment context. Ask for actual amount paid, date and account, one missing fact at a time. Validate category and notes. If a bill estimate must change, propose that change separately. Never infer a payment from a due date.
4. Highlight the correct row and “Registrar pago”. Populate the same form and summarize every material field. Example with an ARS 45,000 bill and a reconciled account at ARS 120,000, assuming the payment falls after opening and no intervening movement.

> Voy a registrar que pagaste el impuesto municipal de Local Circunvalación de diciembre de 2026. Venció el 10-12-2026. Pagaste ARS 45.000 el 12-12-2026 desde Banco Centro, terminada en 1234. Lo voy a anotar en Impuestos con la nota “Municipal de diciembre”. La cuenta quedaría en ARS 75.000 y no quedaría deuda de ese vencimiento. Esto solo registra el pago en SelimSystem. ¿Lo confirmás?

5. **Cambiar datos** → “Fueron 30 mil”. Recalculate the preview to ARS 90,000 balance and ARS 15,000 remaining. The earlier approval cannot be used. **Cancelar** restores the prior screen without saving. **Sí, registrar el pago** authorizes only the displayed version.
6. For the partial payment the operation resolves to `POST /obligations/O/occurrences/V/payments`. Illustrative body after validation follows.

```json
{
  "amount": 30000,
  "accountId": "selected-account",
  "categoryId": "selected-category",
  "date": "2026-12-12",
  "notes": "Municipal de diciembre",
  "idempotencyKey": "unique-operation-key"
}
```

7. Verify exactly one linked transaction, `totalPaid`, `remainingAmount`, account, current alert and durable activity entry. Highlight the updated row even if the previous filter now excludes it, explain the change and offer to restore the filter. If the account is unreconciled report the movement and the unknown balance. A late partial payment may still appear overdue.
8. **Eduardo** — “Eso está mal”. Propose reviewing this exact action. After approval read the current payment detail using the returned transaction ID. Ask the reason if absent. Check for documents, dependencies, intervening changes and reconciliation impact. Show what would remain.
9. “Voy a deshacer solo el pago de ARS 30.000 que registré para Municipal de diciembre. Volverían a quedar pendientes ARS 45.000. ¿Lo deshago?” After explicit confirmation send the domain reversal once with reason. Verify by re-reading the occurrence, account, alert and linked audit event.
10. “Deshice el pago de ARS 30.000. El municipal de diciembre vuelve a tener ARS 45.000 pendientes. El saldo de Banco Centro volvió a ARS 120.000. ¿Qué necesitás hacer ahora?” Use the actual new balance if later unrelated movements occurred. A replacement payment requires fresh confirmation.

## 4. Audit and restoration

Retain the existing activity view and add actor filters and a group detail. Display “Eduardo”, “Ayuda guiada”, “Secretario IA” and “Sistema” from verified execution context. Keep signed-in principal, executing channel and approver distinct. Show legacy origin as unknown. A browser-supplied actor label is insufficient.

Store `operationId`, `parentOperationId`, `reversesOperationId`, actor, approver, confirmation time, canonical plan reference, affected IDs, versions, state, idempotency reference, applied steps, inverse reference and verification result. Link request retries, file operations and recovery attempts without duplicating economic actions. Restrict access to snapshots. Keep credentials, raw audio, unnecessary transcript text and file contents out of ordinary Logs.

**Release criterion for every AI mutation** is a tested inverse that restores the prior business state, including related balances, links, receipts and flags, without erasing the audit trail or overwriting newer unrelated work. Add versioned restoration or soft deletion before exposing destructive operations. Store recoverable file content when needed. Test after closing chat, restarting, logging back in and changing devices. Do not rely on the current 12-month log alone. Agree on retention and surface any expiry before enabling an operation.

Apply the same undo design to manual activity in stages. Retain the control with a reason if the operation has already been undone, was superseded, is blocked by a later dependency or lacks historical data. Never remove another payment to make an undo succeed without separate explicit authorization. If there is no safe inverse yet, explain the limitation and offer guidance. Do not execute that operation through the secretary.

## 5. Defect and limitation reporting

The [feedback and history proposal](feedback-and-history.md) specifies the private maintainer inbox, complete submitted conversation history and reviewed exports for evaluation or training.

Offer “Informar un problema” from the conversation and failed steps. Distinguish a misunderstood request, missing data, supported action rejected by a business rule, unsupported capability, unexpected result and technical failure. A normal validation error does not automatically become a defect.

1. Prepare a local draft describing expected and observed behavior, reproducible steps, app version, screen, operation type, sanitized error code, time, frequency and severity. Add an internal opaque reference if needed. Exclude addresses, names, identity numbers, account details, amounts, recordings, documents and entire chats by default.
2. Show exactly what would be saved and who could see it. Allow edit, cancel and explicit confirmation. Keep the report in a separate access-controlled queue with a receipt ID. Group duplicates and track pending, reviewed, resolved and closed. Explain how to withdraw it where possible.
3. Recommended starting channel is a private in-app inbox for the designated maintainer with a count of new approved reports. A separate authorization must designate the maintainer and limit access to approved reports. If email is chosen later, send only an approved minimal notice through a fixed destination after showing the disclosure. External delivery is not reliably undoable. Keep it outside automated AI actions.
4. A report never runs code, creates a patch, accesses developer systems or gives the secretary repository access. The maintainer evaluates changes separately.

## 6. Iterations and acceptance gates

| Stage | Deliverable | Evidence required before moving on |
|---|---|---|
| 0 · Current map and corrections | Seven regression fixes and the partial tenant payment rule are documented in the [register](findings.md). | Verify them with synthetic records before release. Keep the existing Ayuda available. |
| 0A · Secretary definition | [Agent instructions](agent-instructions.md) specify Eduardo’s needs, allowed actions, forbidden actions, confirmation, undo and incident handling. | Review the working instructions with the owner before creating a chat screen or connecting an API key. |
| 0B · Separate trial | Use the [rehearsal cases](rehearsal.md) with fictional records and simulated actions. | No access to Eduardo’s data. Check that every action waits for confirmation and that cancellation and correction work. Integrate only after review. |
| 1 · Reproducible contracts | Add regression cases for accepted fixes. Specify input/output schemas, allowed fields, read side effects, error codes, effects, inverse and a UI locator for each approved intent. | Test absent, duplicate, stale, historical and cross-user choices. Match each operation to the HTTP and help indexes. |
| 1A · Create real estate | Resolve the exact title, one holder, kind and optional location in chat. Review and confirm the server proposal before visibly filling and saving the form. | Verify edit, cancellation, replay, stale data, provenance and undo in mobile and desktop. |
| 1B · Record this month’s rents | Confirm balances per modality with a common receipt date and method and a destination per currency. Show the properties before submitting the batch. | Verify no writes during preview, duplicate confirmation, rollback, ledger effects, provenance and per-group undo. |
| 2 · Separate read-only experience | Text and editable voice transcript, explicit search approval, visible navigation, accessible confirmations, issue drafts. Start with balances, outstanding bills and rent by modality. | No private reads before approval. No application writes during navigation. Correct currency/date, empty results, microphone denial and offline recovery. Observe Eduardo using both layouts. |
| 3 · Confirmation and durable history | Trusted actor distinction, one-use proposals, grouped audit, restart recovery, undo preview and report inbox. | Tampered, stale or expired proposal fails. Concurrent edits, double click, lost response and restart cannot create a second action or undo the wrong one. |
| 4 · Municipal payment | Implement the scenario above for one owner bill. Initially restrict to cases whose entire inverse is proven. | Supertest assertions on records and balances plus Playwright checks for visible steps, correction, cancellation, replay, history and undo after reopening. |
| 5 · Tenant and rental cases | Tenant payments with balance and receipt identity checks, individual and combined receipts, partial lines, A/B, IVA, several dates/accounts, cheques and mirrors. | Exercise every subset of the three modalities, different days and currencies, two groups in one month, failed second line and protected evidence. Verify alert and group outcomes. |
| 6 · Remaining catalog | Extend to movements, transfers, recoveries, assets, records, configuration, adjustments, ending and deletion in order of safe reversibility. | No uncovered mutation. Restore links, files, revisions and settings. Manual and assistant entries remain distinguishable. Sensitive personal controls stay with Eduardo. |

For each stage run a small usability session. Ask Eduardo to find a bill, change an amount, decline a suggestion and recover a mistake. Check whether he can explain what happened, find the row again and repeat it manually. Record where assistance was needed with his consent. Technical success alone is insufficient if he cannot tell whether money was recorded.

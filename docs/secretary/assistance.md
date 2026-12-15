# Existing help, action coverage and undo

[Functional map](README.md) · [Complete menu and case index](help.md) · [HTTP operations](http.md) · [Findings](findings.md)

## 10. Two layers inside Ayuda

The current floating window combines a [static manual](../../public/js/help/helpTree.js) with a [screen-driving catalog](../../public/js/assistant/assistantFlows.js). These have different menus and capabilities. A task described by a manual leaf may have no executable flow. A single flow can lead to multiple different writes.

| Layer | Behavior |
|---|---|
| Manual | 42 menus and 174 procedures. Eight main topics cover transactions, accounts, assets, rentals, obligations, alerts, configuration and access/profile/history. Each leaf supplies instructions and sometimes a troubleshooting tip. [HelpEngine](../../public/js/help/helpEngine.js) follows labels or numbered choices, with 9 for back and 0 for home. |
| Guided catalog | 57 flows. Seven show a screen, one routes a selected alert, 18 attempt to build an inverse after saving and 31 are explicitly final. Two cheque flows are hidden until an alert selects them. A case may appear in several menus. |
| Search | Normalized words, titles and keywords, with edit and deletion intent boosting. Returns up to five candidates. A single match starts a flow, multiple matches prompt for a choice. It does not extract and validate every argument from a sentence. |
| [Runner](../../public/js/assistant/assistantRunner.js) | One question at a time. Options, multiple selections, dates, local amounts, numbers and text. Applies answers to live controls, branches on earlier answers, handles empty lists, presents a summary and offers save, correction or cancellation. Final operations carry warnings. The existing runner accepts affirmative synonyms and numbered answers at confirmation. |
| [Screen controls](../../public/js/assistant/assistantKit.js) | Navigate, wait for dialogs, find fields by labels/selectors, set values, fire events, scroll and highlight, click the real submit button. Timing, labels and dialog structure are dependencies. The guided delete path can answer the application's subsequent confirmation. |
| History | Minimize or Escape preserves the live session. Closing starts a new conversation next time. [HelpHistory](../../public/js/help/helpHistory.js) saves closed chats with user participation, caches and retries pending uploads per user. [Server](../../src/routes/help-chats.js) keeps up to 100 chats per user, 500 messages per chat, 4,000 characters per message and 120 for title. A transcript does not recreate the runner's in-memory undo stack. |

### 10.1 Case-to-screen mapping

IDs match the [case catalog](help.md). The final column describes the existing runner only. All conditional inverses are subject to the actual recorded requests and subsequent dependencies.

| Cases | Selection and visible route | Main operation | Runner recovery |
|---|---|---|---|
| `rent.view`, `rent.declare` | Bienes → eligible property → Ver alquiler or Declaración. Choose tenants, modalities, each set of terms, responsibility and notes. | Overview or POST declarations | View only or end then delete. The latter can leave history and affect responsibilities. |
| `rent.collect` | Active rental → month through 45 days ahead → per-part yes/no, amount, account, date, method, cheque delay, A/B, possible tenant account | POST collections/month | Reverse returned group |
| `rent.adjust`, `rent.end`, `rent.undoCollection` | Choose property, modality and adjustment parameters, or end date, or collected month and reason. Undo offers up to 12 recent collected entries. | Add condition, end declaration or reverse collection(s) | Final |
| `obl.view`, `obl.create` | Obligaciones → asset, all or no asset as applicable. Creation asks title, type, provider, frequency, first date, currency, estimate, responsibility. | Filter or POST obligations | View only or cancel series |
| `obl.pay` | Filter eligible bills by property → due date → amount, account, date, category and mandatory notes | POST occurrence payments | Revert the returned expense |
| `obl.resolve` | Open tenant balance → tenant, actual amount, date and notes. The proposed amount is the remainder. After recording or voiding a payment, the guide reports the balance returned by the server. | POST occurrence resolution | Void the returned resolution ID |
| `obl.revert`, `obl.void`, `obl.cancel` | Recent payment candidates (up to six dates per obligation) or visible cancellable item. For tenant payments, select the exact receipt by date, amount and notes. | Revert, void or cancel occurrence | Final |
| `tx.month` | Inicio → current, two prior or next month | Home reads | View only |
| `tx.expense`, `tx.income`, `tx.refund` | Nueva transacción → account, relevant category, amount, date and case-specific classification, title or attribution | POST transactions, possibly PUT allocations | Clear recorded allocations and delete ordinary movement(s). Linked payments use their reversal. |
| `tx.transfer` | Inicio → Transferencia → origin, other destination, amount, received value if needed, date, title | POST transfers | Delete transfer if still possible |
| `asset.view`, `asset.history` | Bienes → selected Ficha or Historial | Asset reads | View only |
| `asset.create`, `asset.note` | Select property/vehicle, holder and identifying fields, or Ficha → note title and text | POST assets/form or notes | Delete created object if eligible |
| `entity.tenant`, `entity.owner`, `entity.provider` | Configuración → role → new person/company or reuse existing record, identity, phone, provider categories | POST or PUT owners | Delete new entity or restore previous role array |
| `account.create`, `category.create` | Configuración → account name, currency, holder or category name and parent | POST accounts or categories | Delete created object if eligible |
| `logs.view`, `profile.view` | Logs or Perfil → personal actions | Navigate only | No credentials collected |
| `alerts.review`, `alert.cheque`, `alert.confirmCheque` | First 14 alerts by date. Match known types to another flow. Cheques use two separate confirmation dialogs. | Route, mark rent cheque or confirm installment | Return to alerts, undo cashed state or unconfirm transaction |

Alert routing preselects property, obligation and occurrence for due, overdue and partial payments. Tenant pending routes to resolution. Rent due passes property, month key, contract ID and occurrence ID when available. Other types provide guidance for documents, expiry, adjustment, earlier card plans, credit or funding.

### 10.2 Edit menu

Edits display available fields, collect a selection, then ask only the applicable follow-ups. The generic edit path is final because previous values are not generally retained. `profile.view` is a handoff. These decisions expand the high-level cases above.

| Flow | Fields and special cases |
|---|---|
| `asset.edit` | Owners and shares, name, property kind, characteristics, location, surfaces, cadastral/deed/registry and construction fields, responsibilities, notes. Preserve asset class. |
| `entity.owner.edit`, `entity.tenant.edit`, `entity.provider.edit` | Person/company, identity, tax details, contacts, roles, provider categories and notes. A shared entity affects all role views. |
| `rent.edit` | Tenants, selected modalities, individual start/end, currency, amount, locación IVA, adjustment settings, obligations and notes. Distinguish structural edits from price adjustments. |
| `obl.edit`, `occ.edit` | Asset first. Definition fields include provider, identifier, frequency, dates, currency, amount, category, responsibility, notes and effective date. Individual occurrence offers amount, scope and notes. |
| `tx.edit` | Last 12 months, up to 40 eligible records for the month. Excludes transfers, rent, mirrors, obligation payments and pending rows. Type, account, method, allocation, category, refund origin, title, amount, split, IVA/holder, dates, recurrence, comments and scope depend on type. |
| `transfer.edit` | Up to 30 recent transfers. Accounts, sent/received, date, status, reference, fee/category. Review income normalization in the underlying window. |
| `account.edit`, `account.reconcile` | Account identity, holder, last digits, currency when available and primary selection. Reconciliation asks balance, reference date and included movements. |
| `category.edit`, `alerts.edit` | Category name, parent, color or configurable notice windows and account forecast preferences. Saving notification settings can involve two writes. |

### 10.3 Deletion menu

All twelve deletion flows are final. Eligibility lists are aids. Server checks still apply.

- `entity.owner.delete`, `entity.tenant.delete`, `entity.provider.delete` select by role. The whole registry record can be removed, including other roles. Check all links.
- `asset.delete`, `asset.noteDelete`, `asset.documentDelete` identify the asset and any subordinate record. Deleting an attachment can remove the file itself.
- `rent.delete` selects a finished, deletable declaration. `obl.delete` cancels a series and retains paid history.
- `tx.delete` offers up to 30 eligible ordinary records in one of the last three months. `transfer.delete` lists up to 30 recent transfers. Check references.
- `account.delete` filters out primary, used and parent accounts. `category.delete` relies on server validation. Review [F5](findings.md) for parent categories.

## 11. Four different meanings of undo

1. **Before saving**, back removes an answer and replays earlier selections, closes a flow or returns to the previous menu/screen. Cancelling a draft does not reverse earlier independent saves in nested dialogs.
2. **After guided saving**, the recorder observes non-GET calls through `API.send` and document uploads while recording is active. It derives inverse steps from successful requests, including the custom role inverse. Missing inverses or a final flow block automatic undo. Reversal asks again and runs steps in reverse order. Deleting a newly created object or ending then deleting a rental is a compensating operation, with no general guarantee of identical prior state. A separately saved asset kind can remain.
3. **From Logs or domain screens**, [UndoDialog](../../public/js/components/undoDialog.js) asks for a reason and sends a domain request. [Activity eligibility](../../src/services/activity-log.js) currently exposes four types. Availability is evaluated when listing. Fresh preconditions are still necessary.
4. **On a failed service write**, some server operations attempt to restore snapshots. This happens within error handling. It gives the user no subsequent restore command.

| Successful action | Existing domain inverse | Logs checks | What remains or can block |
|---|---|---|---|
| Owner payment | POST `/obligations/O/occurrences/V/payments/{transactionId}/revert` | Linked transaction still points to V | Reversal record, retained proof, other payments, possible reconciliation reset, dependency checks |
| Tenant payment | DELETE `/obligations/O/occurrences/V/resolution` with `resolutionId` and `reason` | Selected resolution is active | Server verifies the ID again. Other receipts stay active. Recheck both balances. |
| Rent receipt | POST `/rentals/collections/G/reverse` | Group or collection exists and is live | Reversal trace, reopened balances, potential document loss, mirrors, dependencies and reconciliation |
| Rent cheque cashed | POST `/rentals/collections/{childId}/cheque-cashed/undo` | Live cashed cheque in that collection | Income stays. Other cheques keep their state. An ambiguous legacy group cannot be used. |
| Ordinary cheque installment confirmed | POST `/transactions/:id/unconfirm` | No equivalent eligibility branch in Logs | Supported by the transaction dialog and guided inverse. Totals change when pending again. |
| Other creation, edit, cancel, delete, reallocation, reconciliation, setting change, ending, reversal itself | No common restore endpoint | No general button | A later manual correction can have different IDs, links, dates or side effects. |

### 11.1 What Logs can answer today

[Middleware](../../src/middleware/activity-log.js) observes authenticated POST, PUT, PATCH and DELETE under `/api`. It resolves context, lets the route refine it, and appends on response finish with success or failure, timestamp, method, route, action, entity, Spanish message, status, supported filter metadata and optional undo descriptor. It can include a short reversal reason. Logging failure is reported separately and does not fail the business response. Successful responses flagged `replayed: true` do not add a second success entry. A rejected retry is logged as a failure. `asset.order` has no individual asset ID. `obligation.resolve-partial` shows the outstanding tenant balance.

It skips registration, login, logout, password recovery/reset, account deletion and chat saves/deletes. Reads, abandoned forms, most background work and each internal object mutation are outside this request record. There is no trustworthy actor distinction for human versus guided assistant, no universal operation ID and no full before/after snapshot.

[Logs](../../public/js/pages/logs.js) searches messages by all words ignoring accents and case. Server filters combine asset, owner, tenant, category and inclusive local days. Legacy entries can lack these fields. Newest first, `nextBefore` pagination, default 50 and maximum 200 per page. The page fetches up to 50 pages of 200. The server prunes at append time with a 12-month retention rule. Missing history is insufficient evidence that an action never occurred.

For “¿Qué hice ayer?” use local action timestamps. For “¿Qué pagué ayer?” use transaction payment dates. For “¿Qué vencía ayer?” use occurrences. For “¿Qué me explicaste ayer?” consult the appropriate conversation history. These queries can produce different correct answers.

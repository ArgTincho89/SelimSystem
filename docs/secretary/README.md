# SelimSystem functional map for assisted use

**Working tree reviewed on 15 December 2026 for version 1.26.2.** This is an implementation inventory for a Spanish-speaking user who manages his own accounts and properties. Examples use fictional amounts. The inventory does not establish which revision is installed on a particular device.

The [regression register](findings.md) covers seven corrections and the rule for partial tenant payments. The [municipal bill walkthrough](plan.md#3-first-complete-scenario) shows how these rules affect future assisted actions. The initial [Secretario virtual instructions](agent-instructions.md) and [rehearsal cases](rehearsal.md) define the first trial in a separate test account.

## Reading order

1. This chapter covers the shared model, navigation, access, money, analytics, configuration and property records.
2. [Obligations, rentals and alerts](operations.md) follows the work from a due date to settlement, correction and history. It includes decisions that change who pays, what hits an account and which other records move.
3. [Current help and undo](assistance.md) relates the executable cases to screens, writes and reversals. [All help branches](help.md) indexes every guided case and manual destination with the original Spanish wording.
4. [HTTP operations](http.md) maps all mounted API operations to handlers, browser wrappers and activity codes. It includes API-only and compatibility paths.
5. [Regression register](findings.md) separates corrected behavior from open decisions and review risks.
6. [Proposed secretary and delivery plan](plan.md) defines the separate assistant, confirmation protocol, feedback and acceptance scenarios. The [chat integration](integration.md) covers text, audio, the agent, its archive and plan execution with the shared guided runner. The [action map](action-map.md) ties the inventory to staged execution contracts.

The primary evidence is the [navigation registry](../../public/js/app.js), [client](../../public/js/api.js), [server mounts](../../src/app.js), runner, HelpTree, routes, services and tests linked throughout. Historical references include the [functional document](../../Documento%20funcional.md), [specification](../functional-specification.md), [assistant guide](../ASISTENTE-CASUISTICAS.md), [design system](../DESIGN-SYSTEM.md) and [change history](../../CHANGELOG.md). Use current handlers for validation and live screen code for availability. For example, the older assistant guide omits the edit menu, and the [pending brief](../codex/NEXT-EVOLUTIVO.md) describes the earlier single rent alert. The current code already splits alerts by modality.

## 1. Who owns what

| User expression | Object and identifying context | Distinction that changes the action |
|---|---|---|
| “Yo”, “mi papá”, “el titular” | Signed-in user, business entity with an owner role, account holder or dated property owner | The user controls one private dataset. Several legal holders can exist inside it. A holder never grants access to another login. |
| “Cuenta” | Financial account, subaccount, service bill, external customer number or login | Ask whether this concerns a balance, a bill or access. Last four digits only distinguish accounts. |
| “El local” | Asset ID plus name, location, kind and ownership | Names can collide. Resolve the property before a contract or service. |
| “El municipal” | Obligation definition plus property, provider and external identifier | A repeating series can have many individual bills. A free expense need not settle any bill. |
| “Diciembre” | Year and month, with a specific due date, rental period, transaction date or reporting month | A December bill paid in January affects January cash. An advance payment can belong to a future period. |
| “El alquiler” | Declaration, contract per modality, period per contract | One tenant group may pay different parts on different days into different accounts. |
| “Cobré”, “me dieron un cheque” | Receipt, allocated amount, income, posting date and possible cheque state | Receiving a cheque, marking it cashed and confirming an ordinary cheque installment are different actions. |
| “Comprobante” | Document linked to one or more records | A receipt alone does not settle a balance. A payment can lack evidence. |
| “Devolver”, “deshacer” | Refund, recovery of an expense, reversal of a payment, correction of a record or abandonment of a draft | Ask which real-world event occurred. Only a bookkeeping reversal removes the original economic effect. |

The main relationship chains are as follows.

- User → legal entities → roles, accounts and dated asset ownerships. Asset → obligations → occurrences → owner expense transactions or tenant resolutions. One occurrence can have several expenses and several active tenant payments. Each payment has a distinct resolution ID.
- Asset → rental declarations → modality contracts → conditions and rent occurrences. A monthly save → group → line collections → allocations to periods, income transactions and any tenant mirror expenses. A group is one save. Several saves may concern the same month.
- Account → transactions, transfers, opening reconciliation and forecasts. A transaction can have allocations, dependents, documents and downstream recovery records. References can prevent later editing, deletion or reversal.
- Alerts are projections of current conditions. Logs are request history. Asset history is a business timeline. Help history is a transcript. These four views answer different questions.

### Shared rules

[JsonDB](../../src/db/jsondb.js) stores collections per user. Handlers use the authenticated session. Documents have separate binary storage. Do not derive a user ID from a name or conversation. The same text in another account is a different record.

Use date-only `YYYY-MM-DD`, month `YYYY-MM` and the user's local day from [account-ledger](../../src/services/account-ledger.js). Display dates as `dd-mm-aaaa`. Several UI defaults use the browser or UTC, including the payment date in [Obligaciones](../../public/js/pages/obligations.js). Check the resolved calendar day around midnight. Distinguish due date, actual payment, receipt, posting, adjustment effective date and audit timestamp.

The ledger validates currency precision, calculates in integer minor units and supplies display amounts. Many requests take numeric **major** units (`amount`, `monto`), while fixed responsibility splits use minor units. Never send cents into an amount field or add currencies directly. The normal new-account choices are ARS, EUR and USD. Older records can use other ledger currencies. A display like “$ 1.234,56” needs the account currency. Show currency codes whenever accounts differ.

The client shares an identical in-flight JSON write by method, URL and body. This protects against simultaneous duplicate clicks only. Separate uploads, later retries and multi-request forms have different failure modes. Some services snapshot and restore related JSON collections on exceptions. This local rollback has a different purpose from user-visible undo after success.

## 2. Screens, access and device behavior

| Entry | Behavior and return path |
|---|---|
| `/login`, `/reset-password` | Login, register, recover/reset. Session check restores authenticated navigation. Desktop is initially selected on login. Mobile changes the layout. Reduced motion affects presentation. |
| `/home` | Month selection, money flow, balances, account actions, movements, installments and embedded Analítica. |
| `/avisos` | Attention list and shortcuts into the underlying objects. |
| `/assets` | Asset cards, view/edit, Ficha, Historial, rental declaration and rental windows. `asset` opens details. |
| `/obligations` | Definitions and due dates. `focus` and `newForAsset` support entry from other screens. |
| `/settings` | Cuentas, Avisos, holders, tenants, providers and categories. `/categories` and `/entities` redirect to configuration sections. |
| `/profile`, `/logs` | Profile, appearance, credential actions, logout and the user's activity history. |
| Ayuda | Floating assistant over the current screen. No dedicated route. |

Dialogs stack. Closing a child can expose an unfinished parent. Filters in the updated lists apply on input/change and are retained through supported refreshes with scroll restoration. Clearing filters, changing the selected month, navigating afresh and closing a modal are separate events. A filtered list can legitimately lose a row after payment changes its state. The underlying record should be checked by ID.

[Authentication](../../src/routes/auth.js) uses name, email and password for registration, checks format and uniqueness and uses a session after login. Recovery sends a reset link through the configured email service and validates the expiring token. [Profile](../../public/js/pages/profile.js) shows name and email, allows changing/removing the picture, appearance, changing email with password, changing password with current password, logout and account deletion. Account deletion calls user deletion and destroys the session. These are personal controls. No credentials belong in a help chat.

The [service worker](../../public/sw.js) caches static resources. API requests use the network and report 503 “Sin conexión” on fetch failure. A visible cached shell is no evidence that balances are fresh or that a save succeeded. Startup runs migrations for previous data models, rental responsibilities and collection classification. [Scheduled jobs](../../src/services/cron.js) include weekly JSON backups with four copies retained and daily responsibility maintenance. Binary attachments and instant per-action restoration cannot be inferred from a JSON backup.

## 3. Inicio, balances and reporting

### 3.1 Month and account cards

[Home](../../public/js/pages/home.js) coordinates the month, accounts, categories, movement list, overview, installment area and [analytics](../../public/js/pages/summary.js). Changing month changes the period under inspection. Account cards represent account balances. A monthly saving figure is a flow, independent of the account's opening stock. Cards group children with their parent and keep their balances separate. Selecting an account can prefill a movement. Local display preferences such as hiding sensitive figures, favorite visualization and flow currency do not change the ledger.

- `GET /accounts` supplies balances. `needs_reconciliation` means the balance is unknown. Show “Falta conciliar” even if transactions exist. A verified zero is meaningful.
- Reconciliation takes a reference date no later than today, opening balance and unique eligible movement IDs from that account before opening. Review existing data with `/accounts/:id/reconciliation`. Explain scope before replacing it. Statements are entered by the user.
- The balance calculation starts from the reconciled opening amount and considers eligible posted movements through the calculation date, skips included transactions, counts posted recurring occurrences and handles posted transfers. Income and refunds add, expenses subtract, outgoing transfers subtract principal and fee, incoming transfers add received value. A payment before opening may leave the current balance unchanged.
- `/accounts/:id/forecast` exposes events, next payment, minimum and possible shortfalls for reconciled accounts. An unreconciled forecast has no usable opening balance. A shortage is a warning about scheduled events.
- Movement filters combine type, account, category, classification, text, amount range and date range. Destination-side transfer filters use the received amount. The filtered list, selected chart currency and whole-month totals have different scopes.

### 3.2 Questions and authoritative reads

All paths in these chapters omit `/api`. Ask for missing dimensions and show the basis, date range and currency with the result.

| Question | Read and interpretation |
|---|---|
| “¿Qué entró y qué gasté?” | `/finance/overview?month=YYYY-MM` separates actual movements, transfers and pending obligations/rents by currency. Use `/transactions?month=…&accountId=…` for detail, including statuses. With no month the transaction list has different scope. |
| “¿Cuánto ahorré?” | `/summary?month=…` provides app-currency aggregates, category data, income composition, holder breakdown and goals. Net spending = expenses minus refunds. Savings = income minus net spending. Include posted transfer fees once. |
| “¿Qué parte fue A y cuánto IVA hay?” | Use the recorded A/B amounts, IVA and attribution by holder. Distinguish invoiced income from expenses with IVA, and net contract prices from already gross rent receipts. Keep unassigned values visible. |
| “¿Qué me falta cobrar o pagar?” | Use the overview pending sections, filtered obligation/rent periods and alerts. Reading only this month's transactions misses unpaid items. A tenant's proof obligation is separate from owner debt. |
| “¿Qué categoría creció?” | Category hierarchy and fixed/variable breakdown in Analítica. Avoid counting both a parent roll-up and its children. `/trends?from=…&to=…&categoryId=…` provides a period comparison. `/summary/burn-rate?month=…&compare=…` supplies cumulative daily series. |
| “¿Cuánto dejó el local?” | Use property economics with period and currency, drill into attributed movements, compare uncollected rent and unpaid expenses separately. Ownership percentage alone does not identify where cash was received. |

The flow offers currencies with movements and falls back to an available one when the app currency has no movements. Its selection carries into expense distribution, category and fixed/variable panels. Monthly summary, balance and [economic overview](../../src/services/economic-overview.js) use distinct computations. The latter explicitly requires posted recurring occurrences for actuals. Report any unexplained discrepancy with the filters and record IDs. Never force equal totals by adding pending items.

The [goals API](../../src/routes/goals.js) supports list by month, create for selected months and delete. Targets cover savings, category spending limits and general spending via fixed amount, percentage of estimated salary or percentage of dynamic income. Category limits need a category. Percentage modes require 1–100 and the salary mode needs a positive base. The router has no separate Goals, Trends or Summary screen. Home passes an empty goals list and null burn-rate to the embedded analytics renderer. Treat these additional API capabilities as separate from visible navigation.

## 4. Transactions, transfers and finance

### 4.1 One movement

[Transaction form](../../public/js/components/transactionForm.js) → [transactions](../../src/routes/transactions.js). Select type, active account, amount, date, title/comments, applicable category, classification and method. Check existing references before editing. The account sets the currency.

| Type | Additional decisions | Consequence |
|---|---|---|
| Gasto | Category, fixed/variable, optional invoice IVA and holder, asset or specific due date | Ordinary expense lowers the balance when eligible. Choosing a bill uses the payment path and requires comments. |
| Ingreso | A, B or Mixto. For Mixto both components must be nonnegative and sum to the total. Review IVA on the applicable portion. | Ordinary income does not by itself close a rent occurrence. Use a collection for rent. |
| Reembolso | Category, possible source expense, amount and account | Reduces net expenditure. Trace the original expense for attribution. A recorded recoverable claim has a separate collection path. |
| Transferencia | Source, destination, date, sent and received values, status, fee and category, reference, possible conversion allocations | Internal movement changes accounts. Only the fee is spending. |

Expense supports Transferencia, Efectivo, Débito, Crédito and Cheque. Income omits Crédito. Refund omits Crédito and Cheque. Choosing Transferencia as a payment method describes how a bill was paid. A transfer between two own accounts is a different operation.

Detail supports edit/delete where permitted. Linked obligation expenses are immutable through ordinary editing/deletion. Rent income deletion can reverse a whole collection group. Mirror expenses are locked. Allocation or recovery history can block structural changes. Income supporting conversion allocations must be released first. Check associations and active references before deletion. A deleted generic movement has no general restore command.

### 4.2 Repeating movements and installments

| Family | Lifecycle and controls |
|---|---|
| Recurring template | Start, optional end, monthly, every two months, quarterly, semiannual or annual. Resolve the actual template ID and occurrence date. Display expansion is distinct from posting. Post eligible due occurrences, override a single date, skip an unposted occurrence or revise future terms from an eligible date. Earlier revisions retain their history. A posted occurrence cannot simply be skipped. |
| Transaction cheque | 1–24 installments. Each has due date, positive amount and cheque number up to 30 letters, digits or hyphens. Sum equals the transaction. Each becomes a separate pending row. Confirm one by ID when credited/debited. Unconfirm with a reason. |
| Transaction credit | Expense only, 1–36 installments and interest of 0–1000%. The schedule uses subsequent months, clamps dates to month end and assigns rounding remainder to the last row. Expenses are created with their own dates. Upcoming credit alerts need no cheque confirmation. |
| Earlier card plans | Separate [card plan model](../../src/services/credit-card-installments.js). List/get, create, patch, list plan/month occurrences, post or cancel one and cancel a plan. Require an active matching account and linked credit card. Allow 1–120 installments and due day 1–31. The first eligible due day can be in the purchase month. Home and Avisos expose occurrence operations. Posting requires a category. Cancelling a plan cancels scheduled occurrences and leaves posted expenses. |

[Installment rules](../../src/services/transaction-installments.js) exclude combined credit and cheque schedules, recurring installments, Mixto installments and installment payments of an obligation. A rent cheque follows the [rental workflow](operations.md). Do not confirm the same economic event twice.

### 4.3 Transfers, allocations and recoveries

[Transfers](../../src/routes/transfers.js) require two distinct active accounts. Equal currencies require equal amounts. Conversion requires the actual amount received. A future date requires scheduled status, later posted explicitly. Use list/create/update/post/delete and the monthly transfer summary. Posted fees need a valid category. Allocating converted income links available source income to destination amounts. Check compatible currency, available source amount and total sent. Normalization changes reporting by currency. Avoid treating a transfer as newly earned income.

[Finance](../../src/routes/finance.js) offers payment methods, transaction associations, allocation search/replacement and expense recoveries.

- A method record has a name, type, optional active account, last four and notes. Method validation rejects sensitive or unexpected fields. Referenced methods cannot be removed. Distinguish this catalog from literal form method labels.
- A real expense or income can be attributed to assets, and respectively obligations or rental contracts, with corresponding occurrences. Verify amount, currency, parent and asset consistency. Partial allocations cannot exceed the movement. Complete allocations must equal it. PUT replaces the allocation set. An empty incomplete set can clear it. Do not use attribution as evidence that a due date was paid.
- Ficha → recoverable expenses selects a real expense without an existing claim, the asset, positive recoverable amount up to that expense and an eligible tenant with matching contract when applicable. Creating the claim records an entitlement. Recording a recovery requires an active same-currency account, positive amount up to outstanding, nonfuture date and idempotency key. Follow pending → partial → recovered. The route creates an income transaction titled “Reintegro de gasto” plus a recovery row. Inspect both and the remaining claim. No dedicated reversal is exposed for this recovery.
- Saving a transaction and then its allocation or evidence can involve separate calls. If a later step fails, reread the existing transaction before offering repair.

## 5. Configuración

[Settings](../../public/js/pages/settings.js) and its embedded entity/category sections contain the reference data reused across forms.

| Feature | Rules and dependencies |
|---|---|
| Accounts | Create or edit name, currency, holder and optional four digits. Primary is unique among active top-level accounts. Switching primary changes the previous selection. A child requires an active parent, can use its own currency, cannot be primary, reparented or have children. Movement history or reconciliation locks currency. |
| Order and retirement | The order API expects every account ID exactly once. Archive requires a non-primary account, resolved scheduled/recurring commitments and archived children. Physical deletion requires a non-primary unused account without children. Preserve historical references. |
| Account settings and setup | App currency, locale, timezone, lead days, forecast horizon and daily review are server preferences. Setup and migration rollback/reapply concern existing-data conversion with backup and integrity checks. They are maintenance operations. |
| People and companies | [One registry](../../src/routes/owners.js) stores people or organizations. Record names or business name, optional identity/tax details, phone, email, address, notes and roles. A person can be titular, inquilino and proveedor at the same time. The API also recognizes payment responsible and other roles. Reuse the entity when adding a role. Provider categories must exist and are restricted to providers. |
| Role changes and deletion | Changing role membership updates a record. Deleting an entity targets the entire record. References such as accounts, ownership, contracts, obligations and documents can block it. Never recreate a duplicate to bypass a conflict. |
| Categories | [Categories](../../src/routes/categories.js) support name, color, parent, ordering and deletion. Create only one nested level. Prevent self-parenting. Children and references from transactions, transfer fees, provider defaults, obligation definitions, occurrences, revisions, goals and installment plans block deletion with HTTP 409. |
| Avisos | Edit default windows and overrides. See the [alert catalog](operations.md#9-avisos). |

## 6. Bienes and supporting records

### 6.1 Find, add and maintain

[Bienes](../../public/js/pages/assets.js) supports text, type, owner, status, usage, condition, property kind and location queries. Cards support ordering, view, edit, Ficha, history, obligations and rental actions as applicable. Distinguish a read-only view from an editable form.

- Choose movable or immovable, name and holder(s). Movable data includes vehicle identification, brand and plate. Property data includes kind, description, location, covered/free surfaces, cadastral data, deed number/date, registry and construction information. Existing legacy fields may still be displayed. A new property kind can be saved separately while a form is open.
- The [form](../../src/services/asset-form.js) validates asset, owners and obligation responsibilities together. One holder can omit the percentage for implicit 100%. With several, all are distinct, positive, at most 100%, and total 100% within 0.01. Ownership periods have start and optional end. Check overlaps, effective date and owner role. Separate API operations add and close periods. The form protects asset classification. Status and holder history matter for earlier dates.
- Use the current declaration screen for rentals. The form service also has a compatibility path for older single-contract input. A change in property description should not create another contract.
- [Deletion](../../src/routes/assets.js) checks movements and allocations, obligations and resolutions, contracts and declarations, documents, notes, claims and card plans. A conflict returns grouped references. Deletable assets lose their owned status and ownership history too.

### 6.2 Ficha, timeline and reports

| Read under `/assets/:id` | Scope and use |
|---|---|
| Base and `/file?horizonDays=…` | Asset details, holders, related obligations/rental information, movements, evidence and upcoming items. Ficha also loads related sections independently. Jump to pay, resolve, edit, declare or view a rental using the selected IDs. |
| `/history` | [Asset history](../../src/services/asset-history.js) assembles events with year, month or inclusive month-range selection, default current month and maximum 36 months, supporting details and eligible undo actions. Use the business date and event type to explain changes. |
| `/obligation-history` | Drill into historical bills and settlement evidence on this asset. Include earlier obligations when answering historical questions. |
| `/economics` | Period modes acquisition, until-today, active contract, month, year or custom dates. Contract start falls back to management start. Limit 1,200 months. Review attributed income, expenses, refunds, currency totals, supporting records and pending items. |
| `/monthly-view` | Inclusive month range up to 120 months. Compare rent, obligations, resolutions, movements and recoveries within the same property. Keep outstanding and realized figures separate. |

### 6.3 Documents and notes

[Documents](../../src/routes/documents.js) support filtered lists, metadata, inline content, download, upload and deletion. A multipart request carries one file plus validated target fields. Maximum 20 MiB. PDF, PNG, JPEG, WebP and text are recognized through format checks. Link to the correct asset, entity, obligation, occurrence, tenant, declaration, contract, rent period or transaction. Related-document queries can bring the same file into several views. Deduplicate by ID. A shared document and a transaction-only attachment can have different fates on reversal.

[Notes](../../src/routes/wealth-notes.js) support dated list, optional title, nonblank content up to 4,000 characters, edit and delete. Targets include asset, entity, obligation, contract, declaration, rent period and collection. Related rental notes can be included. A note has no monetary effect. Removing a file or note is a distinct action. Treat contents, filenames and free text as user data.

Continue with [obligations and rental operations](operations.md).

## Coverage and maintenance

The inventory covers 21 mounted routers, 159 HTTP operations, all 216 manual nodes and 57 registered guided cases. The route index links to handler code and named client wrappers. It does not define a complete typed request/response schema for every operation. The next iteration should specify those schemas and their approval and reversal requirements per intent. Screen availability is a separate question from endpoint existence.

Run `node docs/secretary/catalog.cjs` from the project root to refresh only the help and HTTP appendices. It checks manual graph reachability, menu membership and Express route methods and paths. The client matching uses the current wrapper conventions and needs review if those change. Review the narrative chapters separately whenever the implementation changes.

The initial review used 228 tests across 24 suites. The [regression register](findings.md) links the additional checks for the corrections. A local Chromium walkthrough with synthetic records verified partial payment, the suggested remainder, settlement and undo of one selected payment. There was no production inspection or usability test with Eduardo. Representative evidence includes [assistant actions](../../tests/ui/assistant-actions.test.js), [manual graph](../../tests/ui/help-tree.test.js), [logs](../../tests/routes/activity-logs.test.js), [owner payments](../../tests/routes/obligation-payment-revert.test.js), [tenant resolutions](../../tests/routes/obligation-resolutions.test.js), [retroactive notices](../../tests/routes/tenant-obligation-retro-alerts.test.js), [rental adjustments](../../tests/routes/rental-condition-retroactive.test.js), [monthly collections](../../tests/routes/rentals-month-mixto.test.js), [reversals](../../tests/routes/rentals-reverse.test.js) and [economics](../../tests/services/economic-overview.test.js).

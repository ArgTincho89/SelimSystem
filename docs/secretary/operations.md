# Obligations, rentals and alerts

[Functional map](README.md) · [Current assistance](assistance.md) · [Endpoint index](http.md) · [Findings](findings.md)

All paths omit `/api`. Letters in path examples stand for resolved IDs. In particular, `O` is an obligation, `V` is its occurrence, `D` is a declaration, `C` is a contract, `R` is a rent occurrence and `G` is a collection or collection group. These objects are different even if their labels and dates coincide.

## 7. Obligaciones

### 7.1 Definition, search and individual due dates

[Screen](../../public/js/pages/obligations.js) · [Routes](../../src/routes/obligations.js) · [Domain rules](../../src/services/obligations.js)

Enter directly, from Ficha, an alert, a period, history or the guided assistant. Filter by property, provider, status, type and date range. The list API also accepts an external identifier. An obligation can stand alone. Include unlinked obligations when the question covers all bills.

1. **Create** with title, type, currency, positive estimate and first due date. Optional property, provider, category, external identifier and kind, notes, frequency and end. Types shown include services, insurance, tax, loan, maintenance, subscription and other. External IDs include account, contract, meter, policy, client and other. Existing preferred account, method and legacy responsibility fields can affect later choices.
2. **Schedule** once or monthly, every two months, quarterly, semiannually or annually. Read `/obligations?assetId=…&from=…&to=…` or `/obligations/O`. Generation checks definition revisions by effective dates and reuses an existing obligation/date pair. The standard horizon is today plus 365 days or a later start. A GET can create missing occurrence records. Always bound a historical query.
3. **Inspect** the occurrence list. By default a card shows unpaid overdue dates plus the next outstanding date. A status filter can restrict that subset. The backend's `pending` matches expected, confirmed or partial, excluding overdue. An empty “Pendientes” result cannot answer “¿Debo algo vencido?”. The list matches definitions and the screen then chooses occurrences.
4. **Confirm** an expected date through the occurrence confirmation operation when applicable. This changes its status without spending money. A cancelled or paid occurrence cannot be confirmed this way.
5. **Correct one bill** with `PUT /obligations/O/occurrences/V`, `scope=this`, `actualDueAmount` and optional notes. Choose `future` for this and later eligible dates. A future change stores the prior definition and skips cancelled, paid or actively resolved occurrences. It cannot start in the past or in an older revision. A payment, even partial, prevents ordinary occurrence editing.
6. **Edit the series** using `PUT /obligations/O`. With payment history an explicit valid `effectiveFromDate` is required, today or later. Changing the starting date then requires alignment with the effective date. Check what will change in generated dates and responsibility before saving.
7. **Cancel one** via `POST …/occurrences/V/cancel` only without payments or active resolution. **Remove the series** via `DELETE /obligations/O` marks it cancelled and cancels dates without payments or active resolutions. History remains. There is no corresponding restore-series route.

### 7.2 Who owes what

The effective responsibility comes from the date-specific pin if present, otherwise the definition. Read both before explaining an older bill. The current form focuses on Titular and Inquilino. It preserves previous shared, third-party or unassigned values unless explicitly changed.

| Responsibility | Owner balance | Tenant handling |
|---|---|---|
| `owner` | Full due less linked expenses | No tenant resolution |
| `tenant` | Zero | Sum all active tenant payments and show any remaining balance |
| `shared` | Owner portion less expenses | Percentage split must total 100. Fixed minor amounts are capped to the bill, tenant portion takes precedence, owner takes remainder. Free-text agreements fall back to the owner calculation. |
| `third`, `none` | Legacy calculation uses the owner branch | No tenant portion. The unified alert builder suppresses owner payment notices for `none`. Check real responsibility before suggesting a payment. |

A definition's dedicated `PATCH /obligations/O/responsibility` switches owner/tenant. Tenant requires an active rental on this asset. Earlier, paid and resolved dates are protected. When switching to tenant retroactively, the cutoff can reach the rental start. Unsettled dates within the rental can move to the tenant. Maintenance releases obsolete owner pins, relinks eligible obligations and returns ended-rental obligations to the owner. Check actual pins after switching. Never reassign a past payment by editing the parent.

A new obligation can be created inside an unfinished declaration with `pendingDeclarationToken`. Declaration save uses `pendingObligationToken` and explicit `obligationResponsibilities` take precedence. Abandoning that context uses `/obligations/pending-links/release`. Abandoned links age out after 24 hours through maintenance. A saved nested obligation is a separate write even when the outer form is closed.

### 7.3 Status and money

Actual due comes from the occurrence. `totalPaid` sums owner expenses. `remainingAmount` covers the owner only. Sum active receipts in minor units as `tenantPaidMinor`, displayed as `tenantPaidAmount`. The tenant balance is the greater of zero and the tenant portion minus that sum. Read `tenantRemainingAmount` even when an active receipt exists. Previously recorded underpayments can reappear as outstanding without modifying stored history.

| Observed result | Meaning |
|---|---|
| `expected` or `confirmed` | Unsettled and not past due. Confirmation recognizes the date. |
| `partial` | Some settlement and more required. The outstanding part can be exclusively the tenant's. |
| `overdue` | Past due and still open. A partially paid tenant balance is also visible in the partial filter. Inspect both amounts. |
| `paid` | Owner amount covered and any required tenant part resolved. |
| `resolved` | Tenant-only settlement. There is no owner expense. |
| `cancelled` | Removed from the payment workflow. |

Example with ARS 100,000 and a 60/40 split. A payment of 20,000 leaves 40,000 owner and 40,000 tenant. Another 40,000 clears the owner. The tenant's 40,000 still needs its own resolution. The unified tenant notice waits until the owner portion is covered. If the tenant is resolved first, the owner still owes the unpaid owner amount. Never enter 100,000 as the owner payment in that split.

### 7.4 Registering a payment

[Payment service](../../src/services/obligation-payments.js) · [Reversal](../../src/services/obligation-payment-reversal.js)

1. Read `GET /obligations/O/occurrences/V/payment-context`. Verify property and period, `remainingAmount`, responsibility, currency, block reason, account suggestion and warning. Stop for cancellation, tenant-only, settled debt or no compatible active account.
2. Account preference is explicit date/account setting, then eligible current property holders by share, earlier start, primary, parent and order, then available fallback with warning. Category preference is explicit selection → occurrence → definition → provider expense category. A proposed choice can be changed. A missing category needs selection.
3. Check the real invoice. For an estimate below the bill, correct the due before trying to pay more. A smaller amount is a partial payment unless the bill itself is corrected. Ask who paid. Recording an expense is bookkeeping only. There is no external bank payment here.
4. `POST /obligations/O/occurrences/V/payments` takes `amount`, `accountId`, `categoryId`, `date`, optional `paymentMethodId` or `paymentMethod`, optional `title` up to 100, required nonblank `notes` up to 1,000 and `idempotencyKey` of 8–120 characters. Positive, same currency, no more than remaining and no future payment date. The response contains `transaction` and updated `occurrence`. A new record returns 201. A recognized identical retry returns 200 and `replayed`. Changed request under the same key or reuse after reversal conflicts.
5. The alternate `POST /transactions` path uses an expense with `obligationPayment` and required comments. It shares the registration service, supports extra classification/IVA fields and excludes recurrence and installments. Execute only one path. The result is one linked expense, which feeds the balance, totals, status and alerts.
6. The payment dialog uploads selected receipts **after** saving. A failed attachment can leave a successful payment. Recover using “Adjuntar comprobante” on that payment. Never repeat the expense to attach the same file.
7. For reversal, select exactly one of `paymentIds`. The route parameter `paymentId` is the **transaction ID**. Inspect `GET …/payments/:paymentId` for account, details, documents, dependencies, `revertible` and `reconciliationWillReset`. `POST …/payments/:paymentId/revert` requires a trimmed reason of 1–500 characters. It removes that expense, retains a reversal snapshot, reassigns transaction receipts to the reversal and refreshes alerts. Affected reconciliations can be invalidated. Other partial payments stay. Dependents, a tenant-side obligation or prior reversal can block the action.

### 7.5 Recording tenant evidence

Use “Resolver obligación pagada por el inquilino”. Resolve the actual tenant role, linked contract membership, period, amount, date, notes and evidence. Existing documents must be compatible. New evidence uploads **before** the resolution, so a failed resolution can leave files to reuse.

`POST /obligations/O/occurrences/V/resolution` uses `tenantEntityId`, `period`, positive `amount`, optional matching `currencyCode`, `resolvedAt`, `documentIds` and mandatory `notes` up to 2,000. Send the displayed `expectedRemainingAmount` as the form does. A changed balance or settled portion returns 409. A first tenant-only payment may exceed an estimate. Subsequent payments and shared payments cannot exceed the outstanding tenant balance. A partial receipt leaves the date actionable. There is no owner transaction.

`GET /obligations/resolutions` filters active payments by occurrence, obligation, tenant, asset or period. Occurrence views include all active `resolutions` and keep `resolution` as the latest active record for compatibility. Never infer settlement from presence. For a due of 1,000 paid as 1 then 999, the balances are 999 and 0. Voiding the first payment reopens 1 only.

`DELETE …/resolution` requires `{resolutionId, reason}`. Select the exact payment by amount, date, notes and ID. A missing ID returns 400, no active receipt returns 404 and an ID that does not match an active receipt on this occurrence returns 409 when another receipt is active. Reload before offering any further action. Voided history remains. Recheck both balances and notices.

## 8. Rentals

### 8.1 Declaration and lifecycle

[Declaration form](../../public/js/pages/rentalDeclaration.js) · [Declaration service](../../src/services/rental-declarations.js) · [Contract rules](../../src/services/rentals.js)

1. Bienes → select an immovable asset → Declarar alquiler. Inspect `/rentals/declarations?assetId=…&summary=1`, including earlier rentals. Choose one or more distinct registered tenants. An owner of this property cannot be its tenant. A tenant may hold a different asset or account.
2. Choose one, two or all three different modalities. Each has its own start, optional strictly later end, currency, positive original **net** amount, optional adjustment interval of 1–120 months and criterion. Locación alone supports IVA from 0 to 100 with up to two decimals. New declarations create monthly contracts with due day based on each start. A monthly billing rhythm and an adjustment interval are different.
3. Select who pays each relevant obligation and add notes. Submit `/rentals/declarations` with `assetId`, `tenantIds`, `modalities` (each with `kind`, `startDate`, `endDate`, `currencyCode`, `amount`, applicable `ivaPercent`, `adjustmentFrequencyMonths`, `adjustmentCriterion`), `obligationResponsibilities`, optional pending token and `notes`. The service validates the set before saving the declaration, contracts, occurrences, property and affected obligations.
4. Overlapping dates across different declarations of the same asset conflict, including touching endpoints. Draft/cancelled contracts are excluded. A 409 can identify the conflicting rental. Keep existing history and ask which dates should change. Past-ended contracts are stored as history.
5. Editing a declaration uses the set of modalities. Retained contracts are updated, additions create new parts and removals can end contracts. Collected periods constrain date range and currency changes. A start cannot move past an existing adjustment. Unpaid occurrences can be rebuilt and document links affected. Re-read occurrence IDs. Use an adjustment for a price change with a specific effective date.
6. The lower-level `/rentals` contract API has draft, active, ended and cancelled states, contract types, periodicity, due day, deposit, guarantees, included expenses, responsibility, notes and documents. It supports older single-contract data. It is a distinct creation path from the declaration used on screen.

### 8.2 Ver alquiler and history

[Rental window](../../public/js/pages/rentalModal.js) · [Periods](../../public/js/pages/rentalPeriods.js) · [Read models](../../src/services/rental-periods.js)

| Tab or related view | Questions and controls |
|---|---|
| Resumen | Select year. Read header, tenants, active modalities, amounts, next collection, remaining amounts, expirations, adjustments, alert actions, counts and progress by modality and currency from `/rentals/declarations/D/overview?year=…`. |
| Períodos | Read `/rentals/declarations/D/periods?from=YYYY-MM&to=YYYY-MM`. Defaults to current year, maximum 36 months. Filter by month, state, modality, rent/obligation, responsibility, provider and text. Inspect expected, collected, remaining, due dates, obligations, allocations, receipts and available actions. |
| Contratos | Inspect each modality, agreement, effective amounts and documents. Adjust or end the intended contract. Check the distinction between terminating one part and the whole rental. |
| Documentos and Notas | Maintain supporting evidence for the declaration and linked records. Select whole rental or contract as appropriate. Related queries include child records. |
| Histórico de alquileres | Inspect summaries by asset, open earlier rentals, check editable/deletable flags and impact. Historical editing requires an eligible declaration without blocking linked history. |
| Ficha mensual, Historial and schedule | Cross-reference obligations, payments, reversals and collection detail. `/rentals/schedule?assetId=…` separates upcoming and overdue items through the current period. Display projections may include virtual records. Only real, current IDs can be used in commands. |

### 8.3 Parts and classification

A declaration groups modalities. Períodos and `/rentals/months?assetId=…` share a calendar key made of the declaration ID (or `contract:{id}` for legacy contracts), `|` and `YYYY-MM`. Preserve the date, contract ID and occurrence ID of each part. The consolidated due date follows the earliest outstanding part, falling back to the earliest date once the month is closed. Schedules and history can show individual due dates with the same monthly key. A date-specific history row only opens the parts due that day. A modality filter narrows the collection choices. A rent alert selects its exact occurrence where available, falling back to contract for a projected due date.

| Contract | Usual collection classification | Example |
|---|---|---|
| Locación | A, including when there is no IVA | ARS 100,000 net at 21% gives ARS 21,000 IVA and ARS 121,000 due |
| Mutuo | B | ARS 40,000 due |
| Comodato | B | USD 100 due, kept separate from ARS |

Contract and condition values are net. Occurrences store gross `rentMinor`, `netMinor` and `ivaMinor`. Collection amounts are actual gross receipts. Do not add IVA again. Classification can be explicitly selected on receipt. The service derives defaults from modality and applies applicable IVA to A. A combined allocation can produce Mixto. “Me pagó B” is ambiguous when both mutuo and comodato are outstanding. Display the contractual label, selected invoice classification and total separately.

### 8.4 Collect, allocate and verify

[Monthly collection service](../../src/services/rent-collections.js) · [Mirror expense](../../src/services/rent-mirror.js) · [Collection routes](../../src/routes/rentals.js)

1. Open “Registrar cobro” from Períodos, Ficha or Avisos. A modality alert supplies a selected occurrence or contract. Inspect each outstanding line. Do not assume the others were paid. The selected set can omit parts. Closed or cancelled occurrences cannot receive another allocation.
2. For each selected line capture `occurrenceId`, positive `amount` up to remaining, active same-currency `accountId`, receipt `date` no later than today, `method` or `paymentMethodId`, optional `clasificacion` A/B, and applicable `chequeDays` or `tenantAccountId`. Review a partial amount and the remainder. Separate account, date, method and currency choices are possible within one operation.
3. If a tenant also has the holder role, the first such tenant in contract order gets a matching expense. Verify the active account in the same currency. Selection defaults to primary then order when omitted. Absence of an eligible account blocks registration. The mirror copies the amount, posting date, method and applicable IVA. It is read-only. Disclose both movements even when the net total across accounts is zero.
4. `POST /rentals/collections/month` takes `{idempotencyKey, lines}`. Input length is bounded at 1–10. All lines must share one property, declaration (or one legacy contract) and calendar month. Each occurrence and modality may appear once, so the current declaration model allows at most three modalities. Different due days are valid. A key of 8–120 characters binds to ordered line details. Exact replay returns prior details without another success log. Changed or reversed use conflicts.
5. The atomic write creates one group, one collection, income and allocation per line plus any mirrors. Retrieve `/rentals/collections/G/view`. Keep the actual group, child collection, transaction, mirror and occurrence IDs. Re-read open balances per currency. The occurrence moves between `pending`, `overdue`, `partially_collected`, `collected` and `cancelled`. A positive partial collection can still be overdue by date.
6. **Cheque** requires 1–365 days. Receipt date plus days sets the income posting date. The period gets an allocation on registration. Mark a cheque through `/rentals/collections/{childId}/cheque-cashed`. Only that child changes `cashedAt`. Its `/cheque-cashed/undo` with reason restores the pending state without reopening the rent. A legacy group ID is accepted only when there is a single cheque. An ambiguous group returns 409.
7. **Separate collection API** `POST /rentals/collections` can take one actual amount with allocations to multiple eligible periods. Allocations may leave unapplied money. `POST /rentals/collections/G/allocations` applies available credit with its own idempotency key. Validate each period, currency and aggregate against both remaining rent and unapplied credit. Do not create a second income for a later allocation.
8. **Reverse** via `POST /rentals/collections/G/reverse` with reason. A child ID can resolve to the whole group. Check income and mirror dependencies first. Reversal removes linked movements and allocations, marks collections/group reversed, recalculates open amounts, may invalidate reconciliation, deletes transaction-only documents and detaches shared ones. The operation returns affected IDs. The Períodos month action includes all collection groups even under a modality filter. From Logs choose one group if that is the intended scope. A dialog reversing multiple groups runs several requests. Failure in one does not roll back earlier successful groups.

**Worked example.** With the amounts above, record ARS 121,000 locación into Banco and ARS 15,000 mutuo into Efectivo in one save. ARS 25,000 mutuo and USD 100 comodato remain outstanding. A later separate mutuo receipt of ARS 25,000 closes that part. Reversing the first group also removes its ARS 15,000 mutuo line. The later receipt stays. Remaining amounts become ARS 121,000 locación, ARS 15,000 mutuo and USD 100 comodato. If the two original receipts had been separate saves, reversing only locación would leave the mutuo fully settled.

### 8.5 Adjustment, cancellation, ending and deletion

- **Actualizar alquiler** selects a contract and actual due date. `GET /rentals/C/conditions/preview` uses `effectiveDate` and `method`. Manual uses net `rentAmount`, percentage uses `percentage` on the previous net base, index uses positive `indexValue` and previous index or supplied `baseIndexValue`. The resulting rent must be positive. The retroactive window is the last three earlier due dates. Show both net and gross totals.
- **Replace or apply** with `POST /rentals/C/conditions`. A condition on that date is replaced. Later conditions bound the effect. Eligible unpaid occurrences are superseded. For “Meses ya cobrados” show each impacted date, old amount, proposed amount and eligibility. Keep unchanged or explicitly send `rewriteCollections: [{occurrenceId, amount}]`. Each correction is positive and at most the new gross. One eligible allocation to one live collection, an income and no blocking dependents are required. The correction can update period, allocation, collection, income and mirror. Verify `skippedCollectedDates` and `updatedDates`. There is no delete-condition route.
- **Cancelar período** applies to an uncollected occurrence via `/rentals/C/occurrences/R/cancel`. A period action can iterate over several eligible parts. Confirm the full set and check each result. This differs from reversing a receipt.
- **Finalizar** previews via `/rentals/declarations/D/end-preview` or `/rentals/declarations/D/modalities/C/end-preview` with optional `endDate`. Show cancelled periods and obligation impact. POST the corresponding `/end`. Check the start, agreed end and any later collections. A future end can leave the contract active until then. Ending before another part starts can cancel that part. Repoint obligations to a remaining active contract or return responsibility to the owner. Recheck the asset and due dates afterwards.
- **Eliminar alquiler** is limited to a finished declaration without live collections. Review impact first. Removal preserves a deletion snapshot and reversed collection history, removes contracts, periods, conditions, notes and rental-only documentation, detaches other evidence and clears linked contract references. The snapshot does not support general self-service restoration.

## 9. Avisos

[Alert builder](../../src/services/alerts.js) · [Configuration](../../src/services/alert-config.js) · [Screen](../../public/js/pages/alerts.js)

`GET /alerts` supports `from`, `to`, `type`, `responsibility` (owner/tenant), `assetId`, `holderId` and `limit`. Items are deduplicated by ID and sorted by date then ID. Default upper date is today plus 90 days, default limit 200, maximum 1,000. Per-type windows still apply. Alert availability depends on eligibility, settings and filters. The unified alert builder uses a read-only view. Module-specific alert endpoints have different scopes.

| Type | Default window in days | What resolves it or what to inspect |
|---|---|---|
| `obligation_due` | 7 | Register the correct owner expense |
| `obligation_overdue` | Outstanding overdue | Inspect and pay or correct the due date |
| `partial_payment` | Follows owner due, also overdue | Pay only the remainder or inspect previous payments |
| `tenant_obligation_pending` | 7 | Show the outstanding amount once the owner portion is covered. Keep the notice for a partial payment within the configured window. |
| `document_pending` | 60 backward | Attach evidence to the existing payment |
| `rent_due` | 5 | Collect the selected open modality, one card per part |
| `contract_expiry` | 30 | Review renewal, end or edit |
| `rent_adjustment_due` | 30 | Review terms and preview an adjustment |
| `cheque_due` | 7 | Verify which rent cheque was cashed |
| `transaction_cheque_due` | 7 | Confirm the individual transaction installment |
| `credit_installment_upcoming` | 5 | Inspect scheduled credit expense |
| `card_installment_due` | 5 | Post the eligible older plan occurrence |
| `account_forecast` | 5 | Inspect forecast and funding options |

Settings allow configurable days from 0 to 365. The resolver uses an eligible obligation override, then asset, then account, then user default and catalog fallback. Only supported scopes apply to each type. Overdue and partial notices have no independent setting. A receipt window looks backward. Settings changes can hide a warning without changing the underlying debt. To answer a full historical question, read the source records even when no notice is visible.

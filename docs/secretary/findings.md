# Corrections and remaining decisions

[Functional map](README.md) · [Proposed controls](plan.md)

The original review on 15 December 2026 reproduced F1–F7 with isolated Supertest requests and synthetic accounts. The following corrections are in the working tree. This register describes expected behavior after updating the application and refreshing the PWA. It makes no claim about a running deployment or historical data repairs.

## Tenant payments · rule confirmed by the owner

A receipt for 1 against a due of 1,000 leaves 999 outstanding. The [obligation service](../../src/services/obligations.js) sums active payments in minor units each time it reads the occurrence. This includes existing underpayments even if they were previously displayed as settled. There is no new owner expense or automatic data rewrite. Partial balances remain actionable in Obligaciones, the property, Períodos and Ayuda. Overdue dates retain urgency. Within the reminder window the tenant notice remains while the tenant owes money and the owner portion is covered.

A separate payment of 999 closes the tenant portion. Undoing the first reinstates exactly 1. A tenant-only first payment above the estimate remains possible under the existing rule. A shared payment and any subsequent payment are limited to the balance. See [API checks](../../tests/routes/obligation-resolutions.test.js), [historical state](../../tests/services/obligation-status.test.js) and [the request contract](operations.md).

## Regression register

| ID | Original failure | Corrected behavior and evidence |
|---|---|---|
| F1 | Marking one of two rent cheques also marked its sibling. | [Cheque state](../../src/services/rent-collections.js), Avisos, Logs and undo now use the precise collection. A legacy group with one cheque still works. An ambiguous group returns 409. Marking and undoing leave other cheques and posting dates intact. [Tests](../../tests/routes/evolutivo7-partial-cheque.test.js) |
| F2 | After replacing payment A with B on the same occurrence, an old undo for A voided B. | [DELETE](../../src/routes/obligations.js) requires a reason and the original resolution ID. The server checks that it is still active on this occurrence for this user. An old or missing target cannot affect another receipt. [API tests](../../tests/routes/obligation-resolutions.test.js) and [dialog tests](../../tests/ui/evolutivo6-undo-contract.test.js) |
| F3 | After collecting locación due on the 1st, the Períodos button missed an open mutuo due on the 10th. | [Monthly views](../../src/services/rentals.js) use a calendar month and declaration or legacy contract. Per-part dates survive. The modality filter and the selected alert identify the intended open line. The first open due date drives the overdue flag, keeping a later modality current after the earlier one was collected. [Calendar tests](../../tests/routes/rental-calendar-month.test.js) and [form tests](../../tests/ui/evolutivo7-collect-month.test.js) |
| F4 | One monthly request could join February and March, coupling their reversal. | [The monthly command](../../src/services/rent-collections.js) checks property, rental, calendar period and uniqueness of occurrences and modalities before saving. Different days in that month are valid. Intentional multi-period allocation stays separate. [Tests](../../tests/routes/rental-calendar-month.test.js) |
| F5 | Removing a parent left children inaccessible in the category tree. | [Deletion](../../src/routes/categories.js) rejects children, transaction and fee references, provider defaults, obligation definitions, dates and revisions, goals and credit installment plans. It preserves existing records. Previously orphaned data would need a separate inspection. [Tests](../../tests/routes/categories.test.js) |
| F6 | Retrying a completed payment could show two successful actions for one expense. | [Logging](../../src/middleware/activity-log.js) omits a second success only on an explicitly recognized replay. Rejected requests remain visible. This does not add idempotency to commands that lack it. [Payment tests](../../tests/routes/evolutivo14-attribution-payment.test.js) and [monthly tests](../../tests/routes/rental-batch-collections.test.js) |
| F7 | Reordering properties logged an edit to a fictional property named `order`. | [Route mapping](../../src/services/activity-log.js) identifies `asset.order` before matching an asset ID. There is no target property. [Tests](../../tests/routes/assets-order.test.js) |

## Browser checks with synthetic records

1. Start with a property, an active tenant and a municipal bill of ARS 1,000. Open Obligaciones, record 1 and confirm that the partial badge and the suggested next payment both reflect the ARS 999 balance.
2. Keep Logs open in a second tab. Record 999 in the first tab, filter by settled tenant payments and void the receipt for 1. From the old tab attempt that same undo again. The server returned 409 and the original ARS 999 remained active. Avisos offered Resolver for ARS 1.
3. Run the existing guided assistant against the same screen with two payments. Select the first by date and amount, confirm the reason, and check the reported remaining balance. In a separate run register an additional 100 against a balance of 999. Ayuda reported 899. Its confirmed undo restored 999 and preserved the original receipt.

## Remaining business decisions

- **Meaning of period and date.** Billing and due months may legitimately differ. The server validates the format of the billing period and settlement date without enforcing equality with the due month or prohibiting future settlement dates. Owner payment and tenant resolution dialogs now use the configured local day by default. Decide on warnings or restrictions separately.
- **Undo scope of rent.** [Group reversal](../../src/services/rentals.js) reverses sibling lines even through a child ID. This is intentional group behavior. Decide whether a user should also be able to reverse one line independently. Until then show every affected line and block a narrower instruction.
- **Irreversible evidence loss.** [Rental reversal](../../src/services/rent-collections.js) can delete transaction-only files. [Payment reversal](../../src/services/obligation-payment-reversal.js) preserves evidence but can invalidate reconciliation. Decide on document retention and restoration. An audit snapshot alone cannot restore missing binary files.

## Additional improvements from source review

These are risks or capability gaps. They were not reproduced end to end in a browser.

| Observation | Consequence and recommended test |
|---|---|
| [Guided adjustment](../../public/js/assistant/assistantFlows.js) clicks the first “Guardar ajuste”. The [form](../../public/js/pages/rentalModal.js) can open “Meses ya cobrados”. | The guided flow lacks a per-period rewrite conversation. Test keeping, correcting and cancelling while the runner waits. Never auto-accept a second decision. |
| [AssistantRunner](../../public/js/assistant/assistantRunner.js) can emit success then warn about a failed subrequest. Settings saves two requests. Payment receipts upload after payment, tenant evidence before resolution. | Show a single precise partial result and a targeted recovery action. Inject failures before and after each write. Never invite a full retry when the first change succeeded. |
| [Period cancellation](../../public/js/pages/rentalPeriods.js) and [multi-group reversal](../../public/js/components/undoDialog.js) loop through separate requests. | A failure on the second request can leave the first committed. Provide one atomic server operation or an explicit per-item result and recovery path. |
| Several GETs generate occurrences, initialize accounts, refresh alerts or backfill declarations. | Trace writes on cold and migrated datasets. Isolate pure reads for the new assistant. The HTTP method alone cannot enforce a preview boundary. |
| Current help limits alerts and selection lists. “Pendientes” excludes overdue dates. The helper's local choice cache can become stale. | Expose result counts, broader history, date disambiguation and a refresh step. Test a missing 15th alert and two properties with similar names. |
| Activity logging runs on response completion, can fail independently and has no actor channel. | A business write might lack an audit row. Add durable operation tracking, conflict checks and recovery before the first AI write. |

**Next step.** Define the secretary’s boundaries and test its responses in a separate account before integration. Keep operations with unresolved reversal or evidence-retention requirements outside the executable catalog.

# Spec: secretary-plan-execution

## Requirement: Nothing runs without confirmation
The executor MUST NOT open a write flow, fill a field or save before the plan is confirmed. Cancelling a plan MUST leave records unchanged.

## Requirement: Visible execution on the real screens
Each step MUST run through the guided flow of the action (`AssistantRunner` on the real screen: navigate, fill, press the real save button), so Eduardo sees what happens. Steps MUST run in order; a later step SHALL find records created by earlier ones by name.

### Scenario: chained request
- **Given** the confirmed plan "1. Crear bien inmueble «casa Martin» (titular Martin Miles, tipo Casa) 2. Declarar alquiler de «casa Martin» a Juan Pérez, locación desde 01-01-2027, ARS 500.000"
- **When** it runs
- **Then** step 1 saves the property, step 2 picks «casa Martin» from the asset list and saves the declaration

## Requirement: Prefill by value or label
Plan data MUST be applied by option value or by normalized label. Text, number, money and date values MUST be parsed and validated like typed answers. A value that matches no option, matches several, or fails validation MUST NOT be applied: the step is asked instead.

## Requirement: Pause for missing data
When a required step has no usable value, execution MUST pause and show the question with its options as buttons. A button answers locally. A typed answer goes to the agent, which returns the value. Execution then continues.

## Requirement: Save only what was confirmed
A flow MAY save without its own summary only when every answered step came from the confirmed plan. Otherwise it MUST show the flow summary and wait for "Sí, guardar".

## Requirement: Stop on failure
If a step fails or is cancelled, the executor MUST stop the remaining steps, report which steps were saved and which were not, and record the event.

## Requirement: Undo
After a saved step, the chat MUST offer "Deshacer" for the last saved step using the runner's inverse operations (with confirmation). Steps saved by the Secretary MUST also be reversible from Perfil → Logs as any other action. Flows marked final MUST say so in the plan summary.

## Requirement: Actor in Logs
Every write sent while the executor runs MUST be logged with actor `secretary`.

## Requirement: Monthly rent batch
The action "cobrar todos los alquileres del mes" MUST use the existing preview/confirm endpoints, show the preview (properties, modalities, amounts, accounts) and require a second explicit confirmation because the amounts are only known after the preview.

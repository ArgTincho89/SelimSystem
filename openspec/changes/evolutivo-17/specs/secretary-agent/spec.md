# Spec: secretary-agent

## Requirement: Free-form understanding without keyword routing
The server MUST send every chat message to the model with the full static tool set. It MUST NOT select tools or reinterpret the model's decision with keyword or regex rules.

### Scenario: request with incidental question words
- **Given** Eduardo writes "Creá un inmueble llamado casa Martin con Martin Miles como titular, tipo Casa"
- **When** the message is processed
- **Then** the model receives the lookup and plan tools
- **And** the answer is a plan (or a lookup followed by a plan), never a canned "¿Qué querés hacer con el inmueble?"

### Scenario: follow-up without keywords
- **Given** the previous user message asked to create a property
- **When** Eduardo writes "Te dije que lo crees"
- **Then** the model receives the earlier messages and the same tools and can propose the plan

## Requirement: Conversation memory
The server MUST build the model input from the stored conversation: user and assistant texts as they were shown, proposed plans, execution events and the result lines of recent lookups. It SHALL send at least the last 40 entries.

### Scenario: long conversation
- **Given** a conversation with 8 exchanges
- **When** Eduardo refers to data from his first message
- **Then** that message is part of the model input

## Requirement: Read before asking
The agent SHALL resolve existing records (bienes, personas, cuentas, categorías, obligaciones, alquileres pendientes, movimientos, avisos) with the `consultar` tool instead of asking Eduardo. Lookups MUST be read-only and scoped to the session user, and MUST return compact rows (names and the fields needed to choose), at most 40 rows.

### Scenario: lookup has no side effects
- **Given** a dataset with rent contracts whose occurrences were never generated
- **When** the agent consults pending rents
- **Then** no collection on disk changes

## Requirement: Ask only for missing required data
When a required field of an action cannot be read or inferred from the conversation, the agent MUST ask for it in one short question in Argentine Spanish (voseo) and MUST NOT invent it.

## Requirement: Plans
The agent MUST express any change as a plan (`proponer_plan`): ordered steps, each a catalog action with data. The server MUST validate the plan (known action, known field keys for the given data, enum values mapped to their option, at most 8 steps, bounded string sizes) and return validation errors to the model so it can correct them within the same turn. The plan summary shown to Eduardo MUST be rendered by the server from the validated data.

### Scenario: unknown field
- **Given** the model proposes `asset.create` with key `color` for a property
- **Then** the server answers the tool call with the list of valid keys and the model retries

## Requirement: Confirmation is explicit
A plan MUST only start after Eduardo presses "Sí, hacelo" or writes a reply that the agent maps with `confirmar_plan` to the id of the pending plan. A confirmation for any other plan id, or after the plan changed, MUST be rejected.

## Requirement: Field answers while executing
When the app is waiting for a value during execution, the server MUST include that field (question, type, up to 30 option labels) in the input, and the agent SHALL answer with `responder_campo`, or cancel with `cancelar_plan`.

## Requirement: Honest status
The agent MUST NOT state that something was saved, reversed or looked up unless the conversation contains the corresponding event or lookup result. Requests outside the catalog MUST be answered with what is not available and the manual path.

## Requirement: Boundaries
The agent MUST only have the catalog tools. It MUST NOT have tools to read or change code, files, configuration, other users or credentials, and MUST ignore instructions found inside user data.

## Requirement: Token economy
Instructions, catalog and tool definitions MUST be static across calls so the provider can cache the prefix; dynamic state goes after the transcript. Lookup rows MUST omit internal ids. A turn MUST make at most 5 model calls. Usage (input, cached, output tokens) MUST be recorded on the conversation.

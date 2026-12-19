# Spec: secretary-conversation-archive

## Requirement: Every conversation is stored
The server MUST store each Secretary conversation in the per-user collection `secretary_conversations`, with ordered entries: user message (text, source `text` | `voice`), assistant message, lookup (kind, query, row count, rows text), plan (id, steps, summary, status), execution event, error, feedback. Each entry MUST have a timestamp. Model name and token usage MUST be recorded.

### Scenario: conversation survives closing the window
- **Given** Eduardo closed the Secretary window
- **When** an archive reader lists conversations
- **Then** the conversation is listed with all its entries

## Requirement: Feedback
Eduardo or a reviewer MUST be able to mark the conversation with "Esto salió mal" and an optional note (up to 1000 characters). Feedback MUST NOT call the model.

## Requirement: Export and delete
An authorized user MUST be able to export conversations as JSONL (one conversation per line, including entries, usage and feedback) and then delete exactly the exported ones. Deletion MUST require confirmation and MUST NOT delete conversations created after the export.

## Requirement: Access
Only accounts enabled for the Secretary MAY read, export or delete their own conversations. Archive reads and deletes MUST NOT be written to the activity log.

## Requirement: Limits
A conversation MUST keep at most 2000 entries; text fields are bounded (user message 2000, assistant message 4000, lookup text 4000). The archive MUST NOT store audio.

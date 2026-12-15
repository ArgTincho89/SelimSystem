// Closed set of live capabilities. The model sees draft tools only. HTTP and screen contracts are for tests and documentation.
const ACTIONS = Object.freeze([
  {
    id: 'asset.create-immovable',
    label: 'Create real estate in the conversation',
    guidedCases: ['asset.create'],
    boundary: 'One existing holder and an existing kind. The movable and multi-holder branches remain open.',
    requires: 'Exact title, kind, holder and optional location. Fictional values require the test account and an explicit sample request.',
    screen: 'Bienes → Nuevo bien. Populate the existing form after approved preview.',
    verification: 'One persisted asset, matching title and holder, and a Secretary actor entry.',
    undo: 'Remove the exact created asset when its snapshot still matches and it has no dependencies.',
    api: {
      lookup: 'GET /assets/secretary-options',
      preview: 'POST /assets/secretary-preview',
      confirm: 'POST /assets/secretary-confirm',
      cancel: 'POST /assets/secretary-discard',
      undo: 'POST /assets/:id/secretary-chat-undo',
      undoFromLog: 'POST /assets/:id/secretary-undo'
    },
    tool: {
      type: 'function', name: 'draft_immovable', strict: true,
      description: 'Extract or correct the fields of an unsaved real estate draft. Never saves or confirms anything.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['name', 'kind', 'owner', 'location', 'sample'],
        properties: {
          name: { type: ['string', 'null'] }, kind: { type: ['string', 'null'] }, owner: { type: ['string', 'null'] },
          location: { type: ['string', 'null'] }, sample: { type: 'boolean' }
        }
      }
    }
  },
  {
    id: 'rent.collect-current-month',
    label: 'Record all received balances for the current calendar month',
    guidedCases: ['rent.collect', 'rent.undoCollection'],
    boundary: 'Full outstanding balances with one common receipt date and one cash or transfer method. One chosen account per currency. Other collection cases remain open.',
    requires: 'Affirmative statement that these rents were received in full. Confirm date, method and destination accounts.',
    screen: 'Bienes. Highlight the properties in preview order and submit one confirmed batch.',
    verification: 'Independent rent groups with income and allocations, any required mirror expenses and a Secretary log for each group.',
    undo: 'Use the existing reversal of the selected collection group.',
    api: {
      lookup: 'GET /rentals/secretary-month',
      preview: 'POST /rentals/secretary-collect-preview',
      confirm: 'POST /rentals/secretary-collect-confirm',
      cancel: 'POST /rentals/secretary-collect-discard',
      undo: 'POST /rentals/collections/:id/secretary-undo',
      undoFromLog: 'POST /rentals/collections/:id/reverse'
    },
    tool: {
      type: 'function', name: 'draft_monthly_rents', strict: true,
      description: 'Prepare an unsaved plan to record all outstanding rent for the current month.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['dateToday', 'method'],
        properties: { dateToday: { type: 'boolean' }, method: { type: ['string', 'null'], enum: ['Efectivo', 'Transferencia', null] } }
      }
    }
  }
]);

const TOOLS = [...ACTIONS.map(action => action.tool), {
  type: 'function', name: 'draft_secretary_undo', strict: true,
  description: 'Offer to undo an action performed earlier in this conversation. Never reverses or confirms an action.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['target'],
    properties: { target: { type: ['string', 'null'] } }
  }
}];
module.exports = { ACTIONS, TOOLS };

const propertyFields = require('../../public/js/components/secretaryAssetFields');
const help = require('../../public/js/help/helpTree');
const guided = require('../../public/js/assistant/assistantFlows');
const procedures = Object.fromEntries(help.list.filter(node => node.steps).map(node => [node.id, node]));
const optional = type => ({ type: [type, 'null'] });
const modalityFields = {
  kind: { type: 'string', enum: ['locacion', 'comodato', 'mutuo'] }, startDate: optional('string'), endDate: optional('string'),
  amount: optional('number'), currencyCode: { type: ['string', 'null'], enum: ['ARS', 'EUR', 'USD', null] },
  ivaPercent: optional('number'), adjustmentFrequencyMonths: optional('integer'), adjustmentCriterion: optional('string')
};
const guidedFactKeys = ['name', 'title', 'firstName', 'lastName', 'business', 'phone', 'email', 'address', 'location', 'brand', 'plate', 'mileage', 'color', 'notes', 'description', 'amount', 'date', 'startDate', 'endDate', 'currency'];

// Closed set of live capabilities. The model sees draft and guidance tools only.
const ACTIONS = Object.freeze([
  {
    id: 'asset.create-immovable',
    label: 'Create real estate in the conversation',
    guidedCases: ['asset.create'],
    boundary: 'One existing holder and an existing kind. Movables can use the guided asset form. Enter multiple holders in the standard form or guided property editing.',
    requires: 'Exact title, kind and holder. Review optional fields before preview. Fictional values require the test account and an explicit sample request.',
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
        type: 'object', additionalProperties: false, required: ['name', 'kind', 'owner', 'location', 'sample', 'details'],
        properties: {
          name: { type: ['string', 'null'] }, kind: { type: ['string', 'null'] }, owner: { type: ['string', 'null'] },
          location: { type: ['string', 'null'] }, sample: { type: 'boolean' },
          details: {
            type: 'object', additionalProperties: false, required: Object.keys(propertyFields),
            properties: Object.fromEntries(Object.entries(propertyFields).map(([key, field]) => [key, { type: [field.type, 'null'], description: field.label }]))
          }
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
  }, {
    id: 'rent.declare',
    label: 'Declare a rental for an existing property',
    guidedCases: ['rent.declare'],
    boundary: 'Create a new declaration with existing tenants. Set the responsibility of existing eligible obligations or add new ones in the prefilled declaration form.',
    requires: 'Existing property and tenants, plus a start date, monthly net amount and currency per selected modality. Review optional fields before preview.',
    screen: 'Bienes → Declarar alquiler.',
    verification: 'One declaration and one contract per reviewed modality, with a Secretary actor entry.',
    undo: 'Manage the saved declaration through the existing rental workflows.',
    api: {
      preview: 'POST /rentals/declarations/secretary-preview',
      confirm: 'POST /rentals/declarations/secretary-confirm',
      cancel: 'POST /rentals/declarations/secretary-discard'
    },
    tool: {
      type: 'function', name: 'draft_rental_declaration', strict: true,
      description: 'Draft a rental declaration for an existing property, or update its pending draft. Extract newly supplied values. Use null for missing values, empty end date or criterion for explicit removal, and omit unmentioned modalities.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['assetName', 'tenantNames', 'modalities', 'notes'],
        properties: {
          assetName: optional('string'), tenantNames: { type: ['array', 'null'], items: { type: 'string' } }, notes: optional('string'),
          modalities: { type: 'array', items: { type: 'object', additionalProperties: false, required: Object.keys(modalityFields), properties: modalityFields } }
        }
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

function operationOptions(messages) {
  const latest = messages.at(-1).content;
  const previous = messages.filter(item => item.role === 'user').at(-2)?.content || '';
  const words = text => [...new Set(guided.normalize(text).split(' ').filter(word => word.length > 3))].map(word => word.slice(0, 5));
  const currentWords = words(latest);
  const previousWords = words(previous);
  const ranked = Object.values(procedures).map(node => {
    const title = words(node.title);
    const steps = words(node.steps.join(' '));
    const score = currentWords.reduce((sum, word) => sum + (title.includes(word) ? 5 : steps.includes(word) ? 1 : 0), 0) +
      previousWords.reduce((sum, word) => sum + (title.includes(word) ? 1 : 0), 0);
    return { node, score };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score);
  const normalized = guided.normalize(latest);
  const creating = /\b(?:crea\w*|agrega\w*|alta|nuevo|nueva)\b/.test(normalized);
  const howTo = /^(?:como|donde|que)\b/.test(normalized);
  const flows = guided.search(latest);
  const matched = flows.length ? flows : guided.search(`${latest} ${previous}`);
  const byTitle = guided.FLOWS.filter(flow => !flow.hidden).map(flow => ({
    flow, score: words(flow.title).filter(word => currentWords.includes(word)).length
  })).filter(item => item.score).sort((a, b) => b.score - a.score).map(item => item.flow);
  const related = howTo ? [] : [...new Set([...matched, ...byTitle])]
    .filter(flow => !creating || !(flow.edits || flow.deletes)).slice(0, 5);
  const choices = Object.fromEntries([
    ...related.map(flow => [`guided:${flow.id}`, `Ejecutar con el usuario: ${flow.title}`]),
    ...ranked.slice(0, 8).map(({ node }) => [node.id, `Explicar: ${node.title}`])
  ]);
  if (!Object.keys(choices).length) return { choices, tool: null };
  const tool = {
    type: 'function', name: 'find_app_procedure', strict: true,
    description: `Use the matching registered operation. ${Object.entries(choices).map(([id, label]) => `${id}: ${label}`).join(' · ')}`,
    parameters: {
      type: 'object', additionalProperties: false, required: ['id', 'recordName'],
      properties: { id: { type: 'string', enum: Object.keys(choices) }, recordName: optional('string') }
    }
  };
  if (related.length) {
    tool.parameters.required.push('facts');
    tool.parameters.properties.facts = { type: 'array', description: 'Only exact snippets the user supplied in the latest message for the selected operation. Omit ambiguous fields.', items: {
      type: 'object', additionalProperties: false, required: ['key', 'value'],
      properties: { key: { type: 'string', enum: guidedFactKeys }, value: { type: 'string' } }
    } };
  }
  return { choices, tool };
}

module.exports = { ACTIONS, TOOLS, procedures, operationOptions, guidedFactKeys };

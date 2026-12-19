'use strict';

// Closed set of actions the Secretary can plan, generated from the guided flows of Ayuda (AssistantFlows).
// The flows run in the browser; here they are only evaluated to learn their fields, so the catalog never drifts.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// The flows file is browser code: it runs in a sandbox with an API whose calls never resolve (so option lists that
// need data are detected by timeout, without network or unhandled rejections) and plain formatters.
function loadFlows() {
  const file = path.join(__dirname, '../../public/js/assistant/assistantFlows.js');
  const pending = () => new Promise(() => {});
  const call = new Proxy(pending, { get: () => pending, apply: pending });
  const sandbox = {
    module: { exports: {} }, setTimeout, setImmediate, Promise,
    API: new Proxy({}, { get: () => call }),
    // No screen on the server: every drive helper finds nothing, so steps that inspect the screen add nothing.
    AssistantDrive: new Proxy({}, { get: () => () => null }),
    $: () => null,
    $$: () => [],
    formatDate: iso => String(iso || '').split('-').reverse().join('-'),
    formatearMoneda: (amount, currency = 'ARS') => `${currency} ${amount}`,
    formatMonthLabel: value => String(value || '')
  };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file });
  return sandbox.module.exports;
}

const flows = loadFlows();
const { formatDisplayDate } = require('../utils/date-format');
const money = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const MAX_STEPS = 8;
const MAX_VALUE = 300;
const norm = text => flows.normalize(text);
const LIST_SEPARATOR = /\s*;\s*/;

const MONTHLY_RENT = {
  id: 'rent.collectMonth',
  title: 'Registrar como cobrados todos los alquileres con saldo pendiente del mes actual (saldo completo, una fecha y un medio para todos)',
  kind: 'write',
  final: false,
  screenOnly: false,
  steps: [
    { key: 'date', type: 'date', optional: false, ask: 'Fecha de cobro' },
    { key: 'method', type: 'choose', optional: false, ask: 'Medio de cobro', enum: [{ value: 'Efectivo', label: 'Efectivo' }, { value: 'Transferencia', label: 'Transferencia' }] },
    { key: 'accounts', type: 'text', optional: true, ask: 'Cuenta destino por moneda, formato "ARS=Nombre de cuenta; USD=Nombre"' }
  ]
};

function safe(fn, fallback) {
  try { return fn(); } catch { return fallback; }
}

function question(step, ctx) {
  const text = safe(() => (typeof step.ask === 'function' ? step.ask(ctx) : step.ask), '') || '';
  return String(text).split('?')[0].replace(/¿/g, '').trim();
}

// Options that need no browser API (modalities, currencies, frequencies…) become enums. The rest are resolved on screen.
async function staticOptions(step, ctx) {
  if (!['choose', 'multi'].includes(step.type) || typeof step.options !== 'function') return null;
  try {
    const result = await Promise.race([step.options(ctx), new Promise(resolve => setImmediate(() => resolve(null)))]);
    if (!Array.isArray(result) || !result.length) return null;
    return result.filter(item => item && item.value !== undefined && item.label).map(item => ({ value: item.value, label: String(item.label) }));
  } catch {
    return null;
  }
}

function newCtx(a = {}) {
  return { a, labels: {}, questions: {}, cache: {}, preset: {} };
}

function visible(step, ctx) {
  return !step.when || safe(() => step.when(ctx), true);
}

// Evaluates the steps of an action given the values known so far (dynamic steps such as `locacion.start` appear
// once `modalities` contains `locacion`). Returns the steps with their enums, or null when the flow needs the screen.
async function stepsFor(action, values = {}) {
  if (action === MONTHLY_RENT.id) return MONTHLY_RENT.steps;
  const flow = flows.byId[action];
  if (!flow || flow.hidden) return null;
  const ctx = newCtx();
  let steps = null;
  for (let round = 0; round < 6; round += 1) {
    steps = safe(() => flow.steps(ctx), null);
    if (!steps) return null;
    let changed = false;
    for (const step of steps) {
      if (step.key in values && !(step.key in ctx.a)) {
        ctx.a[step.key] = values[step.key];
        changed = true;
      }
    }
    if (!changed) break;
  }
  const result = [];
  for (const step of steps) {
    result.push({
      key: step.key, type: step.type, optional: Boolean(step.optional), ask: question(step, ctx),
      when: Boolean(step.when), active: visible(step, ctx), enum: await staticOptions(step, ctx)
    });
  }
  return result;
}

let built = null;

async function build() {
  const actions = [];
  for (const flow of flows.FLOWS) {
    if (flow.hidden) continue;
    const steps = await stepsFor(flow.id);
    actions.push({
      id: flow.id, title: flow.title, hint: flow.hint || '', kind: flow.kind || 'write', final: Boolean(flow.final),
      screenOnly: !steps, steps: steps || []
    });
  }
  actions.push(MONTHLY_RENT);
  const byId = Object.fromEntries(actions.map(action => [action.id, action]));
  return { actions, byId, text: catalogText(actions) };
}

function catalog() {
  built ||= build();
  return built;
}

function describeStep(step) {
  const type = { choose: 'elegir', multi: 'varios', text: 'texto', number: 'número', money: 'importe', date: 'fecha AAAA-MM-DD' }[step.type] || step.type;
  const options = step.enum ? `(${step.enum.map(item => item.label).join('|')})` : '';
  return `${step.key}${step.optional ? '?' : '*'}${step.when ? '~' : ''}:${type}${options}${step.ask ? ` "${step.ask.slice(0, 60)}"` : ''}`;
}

function catalogText(actions) {
  return actions.map(action => {
    const tags = [action.kind === 'show' ? 'solo muestra' : '', action.final ? 'no se deshace automáticamente' : ''].filter(Boolean).join(', ');
    const fields = action.screenOnly ? 'datos en pantalla' : action.steps.map(describeStep).join(' · ');
    return `${action.id} | ${action.title}${tags ? ` [${tags}]` : ''} | ${fields}`;
  }).join('\n');
}

function matchOption(options, value) {
  const needle = norm(value);
  const hits = options.filter(item => String(item.value) === String(value) || norm(item.label) === needle || norm(item.value) === needle);
  return hits.length === 1 ? hits[0] : null;
}

// Validates a plan proposed by the model and normalizes enum values. Returns { steps } or { error } (sent back to the model).
async function validatePlan(rawSteps) {
  const { byId } = await catalog();
  if (!Array.isArray(rawSteps) || !rawSteps.length) return { error: 'El plan no tiene pasos.' };
  if (rawSteps.length > MAX_STEPS) return { error: `Un plan puede tener hasta ${MAX_STEPS} pasos.` };
  const steps = [];
  const errors = [];
  for (const [index, raw] of rawSteps.entries()) {
    const action = byId[raw?.action];
    const where = `Paso ${index + 1}`;
    if (!action) { errors.push(`${where}: la acción «${raw?.action}» no existe en el catálogo.`); continue; }
    const values = {};
    const labels = {};
    for (const item of Array.isArray(raw.data) ? raw.data : []) {
      const key = typeof item?.key === 'string' ? item.key.trim() : '';
      const value = typeof item?.value === 'string' ? item.value.trim() : '';
      if (!key || !value) continue;
      if (value.length > MAX_VALUE) { errors.push(`${where}: el valor de ${key} es demasiado largo.`); continue; }
      values[key] = value;
    }
    if (action.screenOnly) {
      steps.push({ action: action.id, data: values, labels: { ...values } });
      continue;
    }
    // Enums are normalized round by round: dynamic keys depend on normalized values (modalities → locacion.start).
    const normalized = {};
    let fields = [];
    for (let round = 0; round < 4; round += 1) {
      fields = await stepsFor(action.id, normalized);
      const before = JSON.stringify(normalized);
      for (const [key, value] of Object.entries(values)) {
        const step = fields.find(item => item.key === key);
        if (!step) continue;
        if (!step.enum) normalized[key] = value;
        else if (step.type === 'multi') {
          const picked = value.split(LIST_SEPARATOR).map(part => matchOption(step.enum, part));
          if (picked.every(Boolean)) normalized[key] = picked.map(item => item.value);
        } else {
          const option = matchOption(step.enum, value);
          if (option) normalized[key] = option.value;
        }
      }
      if (JSON.stringify(normalized) === before) break;
    }
    fields = await stepsFor(action.id, normalized);
    const data = {};
    for (const [key, value] of Object.entries(values)) {
      const step = fields.find(item => item.key === key);
      if (!step) { errors.push(`${where} (${action.id}): el campo «${key}» no existe. Campos válidos: ${fields.map(item => item.key).join(', ')}.`); continue; }
      if (!step.active) { errors.push(`${where} (${action.id}): el campo «${key}» no corresponde con los otros datos.`); continue; }
      if (step.enum && !(key in normalized)) {
        errors.push(`${where} (${action.id}): «${value}» no es una opción de ${key}. Opciones: ${step.enum.map(item => item.label).join(', ')}${step.type === 'multi' ? ' (separadas por ;)' : ''}.`);
        continue;
      }
      if (step.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) { errors.push(`${where} (${action.id}): ${key} debe ser una fecha AAAA-MM-DD.`); continue; }
      // "500.000" would read as 500: only digits with an optional decimal point and up to two decimals are accepted.
      if ((step.type === 'money' || step.type === 'number') && !/^-?\d+(\.\d{1,2})?$/.test(value)) { errors.push(`${where} (${action.id}): ${key} debe ser un número sin separadores de miles.`); continue; }
      data[key] = step.enum ? normalized[key] : value;
      labels[key] = step.enum && step.type === 'multi' ? normalized[key].map(item => step.enum.find(option => option.value === item).label).join(', ')
        : step.enum ? step.enum.find(option => option.value === normalized[key]).label : value;
    }
    steps.push({ action: action.id, data, labels });
  }
  return errors.length ? { error: errors.join('\n') } : { steps };
}

// Deterministic lines Eduardo confirms: exactly what will run.
async function summarize(steps) {
  const { byId } = await catalog();
  const lines = [];
  for (const [index, step] of steps.entries()) {
    const action = byId[step.action];
    const fields = action.screenOnly ? [] : await stepsFor(action.id, step.data);
    const detail = Object.keys(step.data).map(key => {
      const field = fields.find(item => item.key === key);
      const value = field?.type === 'date' ? formatDisplayDate(step.labels[key]) : field?.type === 'money' ? money.format(Number(step.labels[key])) : step.labels[key];
      return `${field?.ask || key}: ${value}`;
    });
    lines.push(`${index + 1}. ${action.title}${detail.length ? ` — ${detail.join(' · ')}` : ''}${action.final ? ' (no se puede deshacer automáticamente)' : ''}`);
  }
  return lines;
}

module.exports = { catalog, stepsFor, validatePlan, summarize, MONTHLY_RENT, MAX_STEPS };

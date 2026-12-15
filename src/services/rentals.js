const crypto = require('crypto');
const ledger = require('./account-ledger');
const movementDependents = require('./movement-dependents');

const CONTRACT_TYPES = new Set(['residential', 'commercial', 'industrial', 'temporary', 'other']);
const CONTRACT_STATES = new Set(['draft', 'active', 'ended', 'cancelled']);
const PERIODICITIES = new Set(['monthly', 'bimonthly', 'quarterly', 'semiannual', 'annual']);
const CONDITION_METHODS = new Set(['manual', 'percentage', 'index']);

function validDate(value, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function monthDate(date) {
  return date.slice(0, 7);
}

function addMonths(date, count, dueDay) {
  const base = new Date(`${date.slice(0, 7)}-01T00:00:00.000Z`);
  base.setUTCMonth(base.getUTCMonth() + count);
  const year = base.getUTCFullYear();
  const month = String(base.getUTCMonth() + 1).padStart(2, '0');
  const lastDay = new Date(Date.UTC(year, base.getUTCMonth() + 1, 0)).getUTCDate();
  return `${year}-${month}-${String(Math.min(dueDay, lastDay)).padStart(2, '0')}`;
}

function intervalMonths(periodicity) {
  return ({ monthly: 1, bimonthly: 2, quarterly: 3, semiannual: 6, annual: 12 })[periodicity];
}

function decimalScaled(value, precision) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const match = String(value).match(/^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if (!match) return null;
  const digits = `${match[2]}${match[3] || ''}`;
  const shift = Number(match[4] || 0) - (match[3] || '').length + precision;
  let scaled = BigInt(digits || '0');
  if (shift >= 0) scaled *= 10n ** BigInt(shift);
  else {
    const divisor = 10n ** BigInt(-shift);
    const remainder = scaled % divisor;
    scaled /= divisor;
    if (remainder * 2n >= divisor) scaled += 1n;
  }
  if (match[1] === '-') scaled = -scaled;
  const result = Number(scaled);
  return Number.isSafeInteger(result) ? result : null;
}

function occurrenceDates(contract, throughDate, conditions = []) {
  const dueDay = contract.dueDay;
  const first = addMonths(contract.startDate, 0, dueDay);
  const dates = [];
  let date = first < contract.startDate ? addMonths(first, intervalMonths(contract.periodicity), dueDay) : first;
  for (let count = 0; date <= throughDate && count < 1200; count += 1) {
    if (!contract.endDate || date <= contract.endDate) dates.push(date);
    const applicable = [...conditions].filter(item => item.effectiveDate <= date).pop();
    date = addMonths(date, intervalMonths(applicable?.periodicity || contract.periodicity), dueDay);
  }
  return dates;
}

const CONTRACT_KINDS = new Set(['rental', 'usufruct']);
const MODALITIES = ['locacion', 'comodato', 'mutuo'];
const KIND_BY_MODALITY = { locacion: 'rental', comodato: 'usufruct', mutuo: 'usufruct' };

/** Modality of a contract; legacy contracts (no `modality`) map from their kind. */
function modalityOf(contract) {
  if (contract.modality) return contract.modality;
  return contract.contractKind === 'usufruct' ? 'comodato' : 'locacion';
}

function ivaBasisPoints(ivaPercent) {
  const scaled = ivaPercent === null || ivaPercent === undefined ? 0 : decimalScaled(Number(ivaPercent), 2);
  return scaled === null || scaled < 0 ? 0 : scaled;
}

/** Gross expected amount: net x (1 + IVA%). Legacy contracts (no IVA) keep gross = net. */
function grossMinor(netMinor, ivaPercent) {
  const bp = ivaBasisPoints(ivaPercent);
  return bp ? ledger.mulDivRound(netMinor, 10000 + bp, 10000) : netMinor;
}

// `assetHint` lets the composite asset form validate a contract before its asset exists.
function validateContract(db, userId, input, existing = null, assetHint = null) {
  const value = { ...(existing || {}) };
  const fields = ['assetId', 'type', 'startDate', 'endDate', 'initialRent', 'currencyCode', 'periodicity', 'dueDay', 'depositAmount', 'guarantee', 'includedExpenses', 'expenseResponsibility', 'notes', 'documentId', 'status', 'tenantIds', 'adjustmentFrequencyMonths', 'adjustmentCriterion', 'contractKind', 'modality', 'ivaPercent', 'declarationId'];
  fields.forEach(field => { if (input[field] !== undefined) value[field] = input[field]; });
  if (assetHint) value.assetId = assetHint.id;
  const asset = assetHint || db.findById('assets', value.assetId, userId);
  if (!asset || asset.type !== 'immovable') return { error: 'Seleccioná un inmueble válido' };
  if (!CONTRACT_TYPES.has(value.type)) return { error: 'El tipo de contrato no es válido' };
  const frequency = value.adjustmentFrequencyMonths ?? null;
  if (frequency !== null && (!Number.isInteger(frequency) || frequency < 1 || frequency > 120)) return { error: 'La frecuencia de ajuste debe ser un entero entre 1 y 120 meses' };
  const criterion = value.adjustmentCriterion ?? null;
  if (criterion !== null && (typeof criterion !== 'string' || criterion.trim().length > 120)) return { error: 'El criterio de ajuste no es válido' };
  const modality = value.modality ?? null;
  if (modality !== null && !MODALITIES.includes(modality)) return { error: 'La modalidad no es válida' };
  const contractKind = modality ? KIND_BY_MODALITY[modality] : (value.contractKind ?? 'rental');
  if (!CONTRACT_KINDS.has(contractKind)) return { error: 'El tipo de contrato (alquiler o usufructo) no es válido' };
  let ivaPercent = value.ivaPercent ?? null;
  if (ivaPercent !== null) {
    if (typeof ivaPercent !== 'number' || !Number.isFinite(ivaPercent) || ivaPercent < 0 || ivaPercent > 100 || decimalScaled(ivaPercent, 2) / 100 !== ivaPercent) return { error: 'El IVA debe estar entre 0 y 100, con hasta dos decimales' };
    if (contractKind !== 'rental' || (modality && modality !== 'locacion')) return { error: 'Solo el contrato de locación admite IVA' };
  }
  if (!validDate(value.startDate) || !validDate(value.endDate, true) || (value.endDate && value.endDate < value.startDate)) return { error: 'El período del contrato no es válido' };
  if (!ledger.CURRENCIES.has(value.currencyCode)) return { error: 'La moneda del contrato no es válida' };
  if (!PERIODICITIES.has(value.periodicity)) return { error: 'La periodicidad no es válida' };
  if (!Number.isInteger(value.dueDay) || value.dueDay < 1 || value.dueDay > 31) return { error: 'El día de vencimiento debe estar entre 1 y 31' };
  const initialRentMinor = ledger.moneyInput(value.initialRent, value.currencyCode);
  if (initialRentMinor === null) return { error: 'El alquiler inicial debe ser positivo y válido para la moneda' };
  const depositAmount = value.depositAmount === undefined || value.depositAmount === null || value.depositAmount === '' ? 0 : value.depositAmount;
  const depositMinor = ledger.toMinorUnits(depositAmount, value.currencyCode);
  if (depositMinor === null || depositMinor < 0) return { error: 'El depósito o garantía debe ser válido para la moneda' };
  if (!Array.isArray(value.tenantIds) || !value.tenantIds.length || new Set(value.tenantIds).size !== value.tenantIds.length) return { error: 'Seleccioná al menos un inquilino sin duplicados' };
  for (const tenantId of value.tenantIds) {
    const tenant = db.findById('legalOwners', tenantId, userId);
    if (!tenant || !(tenant.roles || ['owner']).includes('tenant')) return { error: 'Uno de los inquilinos no es válido' };
  }
  // A titular can rent someone else's asset (evolutivo-13), never its own: no tenant may be a current holder of the asset.
  const today = ledger.localDateForUser(db, userId);
  const holderIds = new Set(db.findAll('assetOwnerships', userId).filter(item => item.assetId === asset.id && (!item.endDate || item.endDate >= today)).map(item => item.ownerId));
  const selfTenant = value.tenantIds.map(id => db.findById('legalOwners', id, userId)).find(tenant => holderIds.has(tenant.id));
  if (selfTenant) return { error: `${selfTenant.name} es titular de este inmueble: un titular no puede alquilar su propio bien` };
  if (!CONTRACT_STATES.has(value.status || 'active')) return { error: 'El estado del contrato no es válido' };
  if (!Array.isArray(value.includedExpenses || [])) return { error: 'Los gastos incluidos deben ser una lista' };
  if ((value.includedExpenses || []).some(item => typeof item !== 'string' || item.trim().length > 120)) return { error: 'Hay un gasto incluido no válido' };
  if (!value.expenseResponsibility || typeof value.expenseResponsibility !== 'object' || Array.isArray(value.expenseResponsibility)) return { error: 'La responsabilidad de gastos debe ser un objeto' };
  if (Object.entries(value.expenseResponsibility).some(([name, party]) => !name.trim() || name.length > 120 || !['owner', 'tenant', 'shared', 'included'].includes(party))) return { error: 'La responsabilidad de gastos no es válida' };
  if (typeof (value.guarantee || '') !== 'string' || (value.guarantee || '').length > 1000 || typeof (value.notes || '') !== 'string' || (value.notes || '').length > 4000) return { error: 'Las notas o la garantía no son válidas' };
  if (value.documentId) {
    const document = db.findById('documents', value.documentId, userId);
    if (!document || document.contractId !== (existing?.id || input.id || null)) return { error: 'El documento del contrato no es válido' };
  }
  return { value: {
    assetId: asset.id, type: value.type, startDate: value.startDate, endDate: value.endDate || null,
    initialRent: ledger.fromMinorUnits(initialRentMinor, value.currencyCode), initialRentMinor,
    currencyCode: value.currencyCode, periodicity: value.periodicity, dueDay: value.dueDay,
    depositAmount: ledger.fromMinorUnits(depositMinor, value.currencyCode), depositMinor,
    guarantee: value.guarantee || '', includedExpenses: (value.includedExpenses || []).map(item => item.trim()),
    expenseResponsibility: { ...value.expenseResponsibility }, notes: (value.notes || '').trim(),
    documentId: value.documentId || null, tenantIds: [...value.tenantIds], status: value.status || 'active',
    adjustmentFrequencyMonths: frequency, adjustmentCriterion: criterion === null ? null : criterion.trim() || null, contractKind,
    ...(modality ? { modality } : {}), ...(value.declarationId ? { declarationId: value.declarationId } : {}),
    ...(ivaPercent !== null || value.ivaPercent !== undefined ? { ivaPercent } : {})
  } };
}

/**
 * Active contracts of an asset (or of one declaration), in modality order: locación, comodato, mutuo.
 * Non-overlapping rentals may coexist (e.g. a future one): the earliest rental comes first.
 */
function activeContractsFor(db, userId, scope) {
  const declarationId = scope && typeof scope === 'object' ? scope.id : null;
  const assetId = scope && typeof scope === 'object' ? scope.assetId : scope;
  const contracts = db.findAll('rentalContracts', userId)
    .filter(item => item.assetId === assetId && item.status === 'active' && (!declarationId || item.declarationId === declarationId));
  const firstStart = new Map();
  contracts.forEach(item => {
    if (item.declarationId && (!firstStart.has(item.declarationId) || item.startDate < firstStart.get(item.declarationId))) firstStart.set(item.declarationId, item.startDate);
  });
  const byRental = (a, b) => (a.declarationId && b.declarationId && a.declarationId !== b.declarationId
    ? firstStart.get(a.declarationId).localeCompare(firstStart.get(b.declarationId)) : 0);
  return contracts.sort((a, b) => byRental(a, b) || MODALITIES.indexOf(modalityOf(a)) - MODALITIES.indexOf(modalityOf(b)) || String(a.createdAt).localeCompare(String(b.createdAt)));
}

function activeContractFor(db, userId, assetId) {
  return activeContractsFor(db, userId, assetId)[0] || null;
}

function hasOccurrences(db, userId, contractId) {
  return db.findAll('rentOccurrences', userId).some(item => item.contractId === contractId);
}

/** Keeps the asset in sync with an active contract (usage status and condition). */
function afterContractWrite(db, userId, contract) {
  if (contract.status !== 'active') return;
  const asset = db.findById('assets', contract.assetId, userId);
  if (!asset) return;
  const active = db.findAll('rentalContracts', userId).filter(item => item.assetId === asset.id && item.status === 'active');
  const condition = active.some(item => (item.contractKind || 'rental') !== 'usufruct') ? 'rented' : 'usufruct';
  const patch = {};
  if (asset.usageStatus !== 'rented') patch.usageStatus = 'rented';
  if (asset.condition !== condition) patch.condition = condition;
  if (Object.keys(patch).length) db.update('assets', asset.id, patch, userId);
}

/** Cancels unpaid occurrences after `cutoff` (all of them when cutoff is null). */
function cancelUnpaidOccurrences(db, userId, contractId, cutoff) {
  const today = ledger.localDateForUser(db, userId);
  db.findAll('rentOccurrences', userId).filter(item => item.contractId === contractId && (!cutoff || item.date > cutoff)).forEach(item => {
    if (!occurrenceView(db, userId, item, today).paidMinor) db.update('rentOccurrences', item.id, { cancelled: true, cancelledAt: new Date().toISOString() }, userId);
  });
}

function conditionsFor(db, userId, contractId) {
  return db.findAll('rentalConditions', userId).filter(item => item.contractId === contractId).sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
}

// A rent adjustment may start on one of the last RETRO_DUE_DATES past due dates (collected periods still keep their amount).
const RETRO_DUE_DATES = 3;
function retroDueDates(db, userId, contract, today) {
  return occurrenceDates(contract, today, conditionsFor(db, userId, contract.id)).filter(date => date < today).slice(-RETRO_DUE_DATES);
}

/**
 * Pure plan of a rent adjustment ("Actualizar alquiler"): validates the input and computes the new amount, the
 * uncollected occurrences it supersedes and the collected ones it skips. Writes nothing, so it also backs the
 * read-only preview. Collected periods are never rewritten: they keep their amount and collections.
 */
function planCondition(db, userId, contract, input) {
  const method = input.method;
  if (!CONDITION_METHODS.has(method) || !validDate(input.effectiveDate)) return { error: 'El tipo de ajuste o la fecha efectiva no es válido' };
  if (input.periodicity !== undefined && !PERIODICITIES.has(input.periodicity)) return { error: 'La periodicidad del ajuste no es válida' };
  const dueDates = occurrenceDates(contract, input.effectiveDate, conditionsFor(db, userId, contract.id));
  if (!dueDates.includes(input.effectiveDate)) return { error: 'La fecha efectiva debe coincidir con un vencimiento del contrato' };
  const today = ledger.localDateForUser(db, userId);
  if (input.effectiveDate < today && !retroDueDates(db, userId, contract, today).includes(input.effectiveDate)) {
    return { error: `Solo se puede actualizar de forma retroactiva hasta ${RETRO_DUE_DATES} vencimientos anteriores`, status: 409 };
  }
  const old = conditionsFor(db, userId, contract.id);
  // A condition on the same date is overwritten: a wrong adjustment gets corrected in place.
  const replaced = old.find(item => item.effectiveDate === input.effectiveDate) || null;
  const next = old.find(item => item.effectiveDate > input.effectiveDate) || null;
  const occurrences = db.findAll('rentOccurrences', userId).filter(item => item.contractId === contract.id && item.date >= input.effectiveDate);
  const previous = [...old].filter(item => item.effectiveDate < input.effectiveDate).pop();
  const previousMinor = previous?.rentMinor || contract.initialRentMinor;
  let rentMinor;
  let adjustmentValue = null;
  let indexValue = null;
  let baseIndexValue = null;
  if (method === 'manual') rentMinor = ledger.moneyInput(input.rentAmount, contract.currencyCode);
  if (method === 'percentage') {
    if (typeof input.percentage !== 'number' || !Number.isFinite(input.percentage) || input.percentage < -100 || input.percentage > 100000) return { error: 'El porcentaje ingresado no es válido' };
    adjustmentValue = input.percentage;
    const percentageMinor = decimalScaled(input.percentage, 2);
    rentMinor = percentageMinor === null ? null : ledger.mulDivRound(previousMinor, 10000 + percentageMinor, 10000);
  }
  if (method === 'index') {
    baseIndexValue = previous?.indexValue || input.baseIndexValue;
    if (typeof input.indexValue !== 'number' || !Number.isFinite(input.indexValue) || input.indexValue <= 0 || typeof baseIndexValue !== 'number' || !Number.isFinite(baseIndexValue) || baseIndexValue <= 0) return { error: 'El índice actual y el índice base ingresado deben ser positivos' };
    indexValue = input.indexValue;
    const currentIndexScaled = decimalScaled(indexValue, 6);
    const baseIndexScaled = decimalScaled(baseIndexValue, 6);
    rentMinor = currentIndexScaled === null || baseIndexScaled === null || baseIndexScaled <= 0 ? null : ledger.mulDivRound(previousMinor, currentIndexScaled, baseIndexScaled);
    adjustmentValue = input.indexValue;
  }
  if (!Number.isSafeInteger(rentMinor) || rentMinor < 1) return { error: 'El alquiler resultante no es válido' };
  const live = occurrences.filter(item => !item.cancelled);
  const skipped = live.filter(item => allocatedForOccurrence(db, userId, item.id).length > 0);
  const skippedIds = new Set(skipped.map(item => item.id));
  const supersede = live.filter(item => !skippedIds.has(item.id));
  return { plan: {
    method, effectiveDate: input.effectiveDate, rentMinor, adjustmentValue, indexValue, baseIndexValue,
    periodicity: input.periodicity || previous?.periodicity || contract.periodicity, previousConditionId: previous?.id || null, previousMinor,
    supersede, skipped, replacedConditionId: replaced?.id || null, nextEffectiveDate: next?.effectiveDate || null
  } };
}

/** Dates of the periods an adjustment would touch, for the preview: every future due date minus the collected ones. */
function conditionImpact(db, userId, contract, plan) {
  const horizon = new Date(`${plan.effectiveDate}T00:00:00.000Z`);
  horizon.setUTCMonth(horizon.getUTCMonth() + 12);
  const through = contract.endDate || horizon.toISOString().slice(0, 10);
  const conditions = [...conditionsFor(db, userId, contract.id), { effectiveDate: plan.effectiveDate, periodicity: plan.periodicity }];
  const skippedDates = new Set(plan.skipped.map(item => item.date));
  const dates = occurrenceDates(contract, through, conditions).filter(date => date >= plan.effectiveDate);
  const newAmount = ledger.fromMinorUnits(grossMinor(plan.rentMinor, contract.ivaPercent), contract.currencyCode);
  const collectedPeriods = plan.skipped.map(item => ({
    occurrenceId: item.id, date: item.date, rentAmount: item.rentAmount, newAmount,
    paidAmount: ledger.fromMinorUnits(allocatedForOccurrence(db, userId, item.id).reduce((sum, row) => sum + row.amountMinor, 0), item.currencyCode),
    rewritable: Boolean(rewritableCollection(db, userId, item, plan))
  })).sort((a, b) => a.date.localeCompare(b.date));
  return { affectedDates: dates.filter(date => !skippedDates.has(date)), skippedCollectedDates: [...skippedDates].sort(), collectedPeriods, replacesExisting: Boolean(plan.replacedConditionId) };
}

/**
 * The collection of a collected period that "Actualizar alquiler" may rewrite to the new amount, or null: the period
 * is paid by one collection that pays nothing else, has no dependent movement and is before the next condition.
 */
function rewritableCollection(db, userId, occurrence, plan) {
  if (plan.nextEffectiveDate && occurrence.date >= plan.nextEffectiveDate) return null;
  const allocations = allocatedForOccurrence(db, userId, occurrence.id);
  if (allocations.length !== 1) return null;
  const collection = db.findById('rentCollections', allocations[0].collectionId, userId);
  if (!collection || collection.reversedAt) return null;
  if (db.findAll('rentCollectionAllocations', userId).filter(item => item.collectionId === collection.id).length !== 1) return null;
  const transaction = db.findById('transactions', collection.transactionId, userId);
  const mirror = collection.mirrorTransactionId ? db.findById('transactions', collection.mirrorTransactionId, userId) : null;
  if (!transaction || [transaction, mirror].some(item => item && movementDependents.dependentMovement(db, userId, item, { claims: false }))) return null;
  return { collection, allocation: allocations[0], transaction, mirror };
}

// Moves a collected period to the new rent and its collection (allocation, income and mirror movements) to `amountMinor`.
function rewriteCollectedPeriod(db, userId, contract, occurrence, plan, conditionId, amountMinor) {
  const { collection, allocation, transaction, mirror } = rewritableCollection(db, userId, occurrence, plan);
  const rentMinor = grossMinor(plan.rentMinor, contract.ivaPercent);
  const money = minor => ledger.fromMinorUnits(minor, contract.currencyCode);
  db.update('rentOccurrences', occurrence.id, { rentMinor, rentAmount: money(rentMinor), netMinor: plan.rentMinor, ivaMinor: rentMinor - plan.rentMinor, conditionId }, userId);
  db.update('rentCollectionAllocations', allocation.id, { amountMinor, amount: money(amountMinor) }, userId);
  db.update('rentCollections', collection.id, { amountMinor, amount: money(amountMinor), previousAmountMinor: collection.amountMinor, rewrittenByConditionId: conditionId }, userId);
  [transaction, mirror].filter(Boolean).forEach(item => {
    db.update('transactions', item.id, { amountMinor, monto: money(amountMinor) }, userId);
    // Same rule as "Deshacer cobro": a reconciled account that counted this movement needs a new reconciliation.
    const account = db.findById('accounts', item.accountId, userId);
    if (account && account.reconciled && (account.includedMovementIds || []).includes(item.id)) db.update('accounts', account.id, { reconciled: false }, userId);
  });
}

/** Read-only dry run of "Actualizar alquiler" (the same rule as `applyCondition`). Amounts include IVA. */
function previewCondition(db, userId, contract, input) {
  const planned = planCondition(db, userId, contract, input);
  if (planned.error) return planned;
  const { plan } = planned;
  const impact = conditionImpact(db, userId, contract, plan);
  return { preview: {
    currencyCode: contract.currencyCode, ivaPercent: contract.ivaPercent ?? null,
    previousAmount: ledger.fromMinorUnits(grossMinor(plan.previousMinor, contract.ivaPercent), contract.currencyCode),
    newAmount: ledger.fromMinorUnits(grossMinor(plan.rentMinor, contract.ivaPercent), contract.currencyCode),
    effectiveDate: plan.effectiveDate, ...impact
  } };
}

function applyCondition(db, userId, contract, input) {
  const planned = planCondition(db, userId, contract, input);
  if (planned.error) return planned;
  const { plan } = planned;
  // Collected periods the user chose to correct: [{ occurrenceId, amount }], all validated before any write.
  const requested = input.rewriteCollections ?? [];
  if (!Array.isArray(requested)) return { error: 'Los cobros a corregir deben ser una lista' };
  const grossNew = grossMinor(plan.rentMinor, contract.ivaPercent);
  const rewrites = [];
  for (const entry of requested) {
    const occurrence = plan.skipped.find(item => item.id === entry?.occurrenceId);
    if (!occurrence || !rewritableCollection(db, userId, occurrence, plan)) return { error: 'Uno de los cobros a corregir no se puede modificar' };
    if (rewrites.some(item => item.occurrence.id === occurrence.id)) return { error: 'Un cobro a corregir está repetido' };
    const amountMinor = ledger.moneyInput(entry.amount, contract.currencyCode);
    if (amountMinor === null || amountMinor > grossNew) return { error: 'El importe corregido debe ser positivo y no superar el nuevo alquiler' };
    rewrites.push({ occurrence, amountMinor });
  }
  const fields = {
    contractId: contract.id, effectiveDate: plan.effectiveDate, method: plan.method,
    rentMinor: plan.rentMinor, rentAmount: ledger.fromMinorUnits(plan.rentMinor, contract.currencyCode),
    adjustmentValue: plan.adjustmentValue, indexValue: plan.indexValue, baseIndexValue: plan.baseIndexValue, periodicity: plan.periodicity,
    previousConditionId: plan.previousConditionId
  };
  const snapshot = ['rentalConditions', 'rentOccurrences', 'rentCollectionAllocations', 'rentCollections', 'transactions', 'accounts'].map(name => [name, db.findAll(name, userId)]);
  try {
    const condition = plan.replacedConditionId
      ? db.update('rentalConditions', plan.replacedConditionId, { ...fields, replacedAt: new Date().toISOString() }, userId)
      : db.create('rentalConditions', fields, userId);
    plan.supersede.forEach(item => db.update('rentOccurrences', item.id, {
      cancelled: true, cancelledAt: new Date().toISOString(), supersededByConditionId: condition.id
    }, userId));
    rewrites.forEach(item => rewriteCollectedPeriod(db, userId, contract, item.occurrence, plan, condition.id, item.amountMinor));
    const rewritten = new Set(rewrites.map(item => item.occurrence.id));
    return {
      condition, skippedCollectedDates: plan.skipped.filter(item => !rewritten.has(item.id)).map(item => item.date).sort(),
      updatedDates: [...plan.supersede, ...rewrites.map(item => item.occurrence)].map(item => item.date).sort()
    };
  } catch {
    db.clearCache();
    try { snapshot.forEach(([name, rows]) => db.replace(name, userId, rows)); } catch { /* best effort restore */ }
    db.clearCache();
    return { error: 'No se pudo guardar el ajuste', status: 500 };
  }
}

function allocatedForOccurrence(db, userId, occurrenceId) {
  return db.findAll('rentCollectionAllocations', userId).filter(item => item.occurrenceId === occurrenceId);
}

function occurrenceView(db, userId, occurrence, today) {
  const allocations = allocatedForOccurrence(db, userId, occurrence.id);
  const paidMinor = allocations.reduce((sum, item) => sum + item.amountMinor, 0);
  const remainingMinor = Math.max(0, occurrence.rentMinor - paidMinor);
  let status = occurrence.cancelled ? 'cancelled' : paidMinor >= occurrence.rentMinor ? 'collected' : paidMinor > 0 ? 'partially_collected' : occurrence.date < today ? 'overdue' : 'pending';
  const contract = db.findById('rentalContracts', occurrence.contractId, userId);
  return {
    ...occurrence, modality: occurrence.modality || (contract ? modalityOf(contract) : null), status, paidMinor, remainingMinor,
    paidAmount: ledger.fromMinorUnits(paidMinor, occurrence.currencyCode),
    remainingAmount: ledger.fromMinorUnits(remainingMinor, occurrence.currencyCode),
    allocations: allocations.map(item => ({ ...item, collection: db.findById('rentCollections', item.collectionId, userId) })),
    contract: contract ? { id: contract.id, assetId: contract.assetId, type: contract.type, status: contract.status, declarationId: contract.declarationId || null, tenantIds: contract.tenantIds || [] } : null
  };
}

function generateOccurrences(db, userId, contract, throughDate) {
  const conditions = conditionsFor(db, userId, contract.id);
  const existing = db.findAll('rentOccurrences', userId).filter(item => item.contractId === contract.id);
  for (const date of occurrenceDates(contract, throughDate, conditions)) {
    const onDate = existing.filter(item => item.date === date);
    if (onDate.some(item => !item.cancelled)) continue;
    if (onDate.some(item => item.cancelled && !item.supersededByConditionId)) continue;
    const applicable = [...conditions].filter(item => item.effectiveDate <= date).pop();
    const netMinor = applicable?.rentMinor || contract.initialRentMinor;
    const rentMinor = grossMinor(netMinor, contract.ivaPercent);
    const item = db.create('rentOccurrences', {
      contractId: contract.id, date, period: monthDate(date), currencyCode: contract.currencyCode,
      rentMinor, rentAmount: ledger.fromMinorUnits(rentMinor, contract.currencyCode),
      modality: modalityOf(contract), netMinor, ivaPercent: contract.ivaPercent ?? null, ivaMinor: rentMinor - netMinor,
      conditionId: applicable?.id || null, generationKey: applicable ? `${contract.id}:${date}:${applicable.id}` : `${contract.id}:${date}`,
      cancelled: contract.status === 'cancelled' || contract.status === 'ended' && date > (contract.endDate || throughDate),
      generatedAt: new Date().toISOString()
    }, userId);
    existing.push(item);
  }
  return existing.map(item => occurrenceView(db, userId, item, ledger.localDateForUser(db, userId)))
    .sort((a, b) => a.date.localeCompare(b.date) || Number(a.cancelled) - Number(b.cancelled) || a.createdAt.localeCompare(b.createdAt));
}

function validateAllocations(db, userId, input, currencyCode, ignoreCollectionId = null) {
  if (!Array.isArray(input || [])) return { error: 'Las asignaciones deben ser una lista' };
  const pending = new Map();
  const normalized = [];
  for (const entry of input || []) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { error: 'Cada asignación debe indicar un período y un importe' };
    const occurrence = db.findById('rentOccurrences', entry.occurrenceId, userId);
    if (!occurrence || occurrence.currencyCode !== currencyCode || occurrence.cancelled) return { error: 'Una ocurrencia no existe, está cancelada o usa otra moneda' };
    const amountMinor = ledger.moneyInput(entry.amount, currencyCode);
    if (amountMinor === null) return { error: 'Cada asignación debe ser positiva y válida para la moneda' };
    const allocations = db.findAll('rentCollectionAllocations', userId).filter(item => item.occurrenceId === occurrence.id && item.collectionId !== ignoreCollectionId);
    const already = allocations.reduce((sum, item) => sum + item.amountMinor, 0);
    const extra = pending.get(occurrence.id) || 0;
    if (already >= occurrence.rentMinor) return { error: 'No se puede registrar un cobro porque el período ya está cobrado.' };
    if (already + extra + amountMinor > occurrence.rentMinor) return { error: 'La asignación supera el saldo pendiente del período' };
    pending.set(occurrence.id, extra + amountMinor);
    if (entry.clasificacion !== undefined && entry.clasificacion !== null && !['A', 'B'].includes(entry.clasificacion)) return { error: 'La clasificación de cada asignación debe ser A o B' };
    normalized.push({ occurrenceId: occurrence.id, amountMinor, ...(entry.clasificacion ? { clasificacion: entry.clasificacion } : {}) });
  }
  return { allocations: normalized };
}

/**
 * A/B/Mixto classification of one collection. Per allocation: locación -> A (IVA of its contract),
 * comodato/mutuo -> B (never IVA); an allocation or the whole collection may be overridden to A/B.
 * A locación without IVA stays unclassified unless the collection mixes classified lines.
 */
function classifyCollection(db, userId, allocations, amountMinor, override = null) {
  const lines = allocations.map(item => {
    const occurrence = db.findById('rentOccurrences', item.occurrenceId, userId);
    const contract = occurrence && db.findById('rentalContracts', occurrence.contractId, userId);
    const locacion = !contract || modalityOf(contract) === 'locacion';
    const iva = locacion ? Number(contract?.ivaPercent) || 0 : 0;
    // Locación is declared income (A, IVA only when the contract sets it); comodato/mutuo are B.
    const base = locacion ? 'A' : 'B';
    const cls = override || item.clasificacion || base;
    return { amountMinor: item.amountMinor, cls, iva: cls === 'A' ? iva : 0 };
  });
  if (!lines.length) return { clasificacion: override, montoAMinor: null, ivaPercent: null };
  if (!lines.some(line => line.cls)) return { clasificacion: null, montoAMinor: null, ivaPercent: null };
  lines.forEach(line => { if (!line.cls) line.cls = 'A'; });
  const hasA = lines.some(line => line.cls === 'A');
  const hasB = lines.some(line => line.cls === 'B');
  const ivas = [...new Set(lines.filter(line => line.cls === 'A' && line.iva > 0).map(line => line.iva))];
  const ivaPercent = ivas.length === 1 ? ivas[0] : null;
  if (hasA && hasB) return { clasificacion: 'Mixto', montoAMinor: lines.filter(line => line.cls === 'A').reduce((sum, line) => sum + line.amountMinor, 0), ivaPercent };
  return { clasificacion: hasA ? 'A' : 'B', montoAMinor: null, ivaPercent: hasA ? ivaPercent : null };
}

function monthStatus(parts, date, today) {
  if (!parts.length) return 'cancelled';
  if (parts.every(part => part.status === 'collected')) return 'collected';
  if (parts.some(part => part.paidMinor > 0)) return 'partially_collected';
  return date < today ? 'overdue' : 'pending';
}

function collectionMonthKey(contract, date) {
  const rentalKey = contract.declarationId || `contract:${contract.id}`;
  return `${rentalKey}|${monthDate(date)}`;
}

// A settled or cancelled early line must not make a later outstanding line overdue.
function collectionDueDate(parts) {
  const open = parts.filter(part => part.status !== 'cancelled' && part.remainingMinor > 0);
  return (open.length ? open : parts).map(part => part.date).sort()[0];
}

/**
 * Collection groups span a calendar month. Schedules and history can still group by due date.
 * A legacy contract without a declaration belongs to its own group.
 */
function monthViews(occurrenceViews, today, { byCalendarMonth = false } = {}) {
  const groups = new Map();
  occurrenceViews.filter(item => !item.cancelled && item.status !== 'cancelled').forEach(item => {
    const declarationKey = item.contract?.declarationId || `contract:${item.contractId}`;
    const monthKey = collectionMonthKey(item.contract || { id: item.contractId }, item.date);
    const key = byCalendarMonth ? monthKey : `${declarationKey}|${item.date}`;
    if (!groups.has(key)) groups.set(key, { key, monthKey, declarationId: item.contract?.declarationId || null, assetId: item.contract?.assetId || null, date: item.date, period: monthDate(item.date), parts: [] });
    const group = groups.get(key);
    group.parts.push(item);
  });
  return [...groups.values()].map(month => {
    month.date = collectionDueDate(month.parts);
    month.parts.sort((a, b) => MODALITIES.indexOf(a.modality) - MODALITIES.indexOf(b.modality) || a.date.localeCompare(b.date));
    const totals = new Map();
    month.parts.forEach(part => {
      const row = totals.get(part.currencyCode) || { currencyCode: part.currencyCode, rentMinor: 0, paidMinor: 0, remainingMinor: 0 };
      row.rentMinor += part.rentMinor; row.paidMinor += part.paidMinor; row.remainingMinor += part.remainingMinor;
      totals.set(part.currencyCode, row);
    });
    return {
      ...month, status: monthStatus(month.parts, month.date, today),
      totals: [...totals.values()].map(row => ({ ...row, rentAmount: ledger.fromMinorUnits(row.rentMinor, row.currencyCode), paidAmount: ledger.fromMinorUnits(row.paidMinor, row.currencyCode), remainingAmount: ledger.fromMinorUnits(row.remainingMinor, row.currencyCode) })),
      parts: month.parts.map(part => ({
        occurrenceId: part.id, contractId: part.contractId, date: part.date, modality: part.modality, currencyCode: part.currencyCode, status: part.status,
        rentMinor: part.rentMinor, paidMinor: part.paidMinor, remainingMinor: part.remainingMinor, ivaPercent: part.ivaPercent ?? null,
        rentAmount: part.rentAmount, paidAmount: part.paidAmount, remainingAmount: part.remainingAmount, tenantIds: part.contract?.tenantIds || [],
        collectionIds: [...new Set(part.allocations.map(item => item.collectionId))]
      })),
      collectionIds: [...new Set(month.parts.flatMap(part => part.allocations.map(item => item.collectionId)))]
    };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

const NON_TRANSACTION_TARGETS = ['assetId', 'entityId', 'obligationId', 'contractId', 'occurrenceId', 'rentOccurrenceId', 'tenantEntityId'];

/**
 * "Deshacer cobro": restores the state before the collection. The tombstone only guards idempotent
 * replays. A reconciled account is never a blocker; its reconciliation is reset instead. Only a
 * dependent movement (refund, normalization, allocation) blocks the undo. `storage` is optional and
 * is used to delete stored receipt files.
 */
function reverseCollection(db, userId, collectionId, storage = null, reason = null) {
  const collection = db.findById('rentCollections', collectionId, userId);
  if (!collection) {
    // A "Cobrar mes" group id undoes every modality of the month at once.
    const group = db.findById('rentCollectionGroups', collectionId, userId);
    return group ? require('./rent-collections').reverseGroup(db, userId, group, storage, reason) : { status: 404, error: 'Cobro no encontrado' };
  }
  if (collection.reversedAt) return { status: 409, error: 'Ese cobro ya fue deshecho' };
  const group = collection.groupId ? db.findById('rentCollectionGroups', collection.groupId, userId) : null;
  if (group) {
    const result = require('./rent-collections').reverseGroup(db, userId, group, storage, reason);
    return result.error ? result : { ...result, collectionId: collection.id };
  }
  const transaction = db.findById('transactions', collection.transactionId, userId);
  if (transaction) {
    const dependent = movementDependents.dependentMovement(db, userId, transaction, { claims: false });
    if (dependent) return { status: 409, error: `Este cobro tiene ${dependent}; deshacé primero ese movimiento` };
  }
  // The mirror expense of a titular tenant (evolutivo-13) goes away with the collection.
  const mirror = collection.mirrorTransactionId ? db.findById('transactions', collection.mirrorTransactionId, userId) : null;
  const mirrorDependent = mirror && movementDependents.dependentMovement(db, userId, mirror, { claims: false });
  if (mirrorDependent) return { status: 409, error: `El gasto espejo del inquilino tiene ${mirrorDependent}; deshacé primero ese movimiento` };
  const mirrorAccount = mirror && db.findById('accounts', mirror.accountId, userId);
  const resetsMirrorReconciliation = Boolean(mirrorAccount && mirrorAccount.reconciled && (mirrorAccount.includedMovementIds || []).includes(mirror.id));
  const account = transaction && db.findById('accounts', transaction.accountId || collection.accountId, userId);
  const resetsReconciliation = Boolean(account && account.reconciled && account.openingDate && (collection.date < account.openingDate || (account.includedMovementIds || []).includes(transaction.id)));
  const allocations = db.findAll('rentCollectionAllocations', userId).filter(item => item.collectionId === collection.id);
  const documents = transaction ? db.findAll('documents', userId).filter(item => item.transactionId === transaction.id) : [];
  const onlyTarget = item => !NON_TRANSACTION_TARGETS.some(field => item[field]);
  const removedAllocations = [];
  const removedDocuments = [];
  let removedTransaction = null;
  let removedMirror = null;
  try {
    allocations.forEach(item => { db.remove('rentCollectionAllocations', item.id, userId); removedAllocations.push(item); });
    if (transaction) { db.remove('transactions', transaction.id, userId); removedTransaction = transaction; }
    if (mirror) { db.remove('transactions', mirror.id, userId); removedMirror = mirror; }
    db.update('rentCollections', collection.id, {
      reversedAt: new Date().toISOString(), reversedTransactionId: transaction?.id || null, reversedOccurrenceIds: [...new Set(allocations.map(item => item.occurrenceId))],
      ...(mirror ? { reversedMirrorTransactionId: mirror.id } : {}), ...(reason ? { reversalReason: reason } : {})
    }, userId);
    documents.forEach(item => {
      if (onlyTarget(item)) { db.remove('documents', item.id, userId); removedDocuments.push(item); }
      else db.update('documents', item.id, { transactionId: null, detachedFromCollectionId: collection.id }, userId);
    });
    if (resetsReconciliation) db.update('accounts', account.id, { reconciled: false, includedMovementIds: (account.includedMovementIds || []).filter(id => id !== transaction.id) }, userId);
    if (resetsMirrorReconciliation) db.update('accounts', mirrorAccount.id, { reconciled: false, includedMovementIds: mirrorAccount.includedMovementIds.filter(id => id !== mirror.id) }, userId);
  } catch {
    db.clearCache();
    try {
      removedAllocations.forEach(item => { if (!db.findById('rentCollectionAllocations', item.id, userId)) db.create('rentCollectionAllocations', item, userId); });
      if (removedTransaction && !db.findById('transactions', removedTransaction.id, userId)) db.create('transactions', removedTransaction, userId);
      if (removedMirror && !db.findById('transactions', removedMirror.id, userId)) db.create('transactions', removedMirror, userId);
      removedDocuments.forEach(item => { if (!db.findById('documents', item.id, userId)) db.create('documents', item, userId); });
      documents.filter(item => !onlyTarget(item)).forEach(item => { if (db.findById('documents', item.id, userId)) db.update('documents', item.id, { transactionId: item.transactionId, detachedFromCollectionId: item.detachedFromCollectionId ?? null }, userId); });
      if (db.findById('rentCollections', collection.id, userId)?.reversedAt) db.update('rentCollections', collection.id, { reversedAt: null, reversedTransactionId: null, reversalReason: null }, userId);
      if (resetsReconciliation) db.update('accounts', account.id, { reconciled: true, includedMovementIds: account.includedMovementIds || [] }, userId);
      if (resetsMirrorReconciliation) db.update('accounts', mirrorAccount.id, { reconciled: true, includedMovementIds: mirrorAccount.includedMovementIds }, userId);
    } catch { /* best effort restore */ }
    db.clearCache();
    return { status: 500, error: 'No se pudo deshacer el cobro' };
  }
  removedDocuments.forEach(item => { try { storage?.remove(userId, item.storageKey); } catch { /* orphan file is harmless */ } });
  ledger.refreshAlerts(db, userId);
  return {
    ok: true, collectionId: collection.id, reopenedOccurrenceIds: [...new Set(allocations.map(item => item.occurrenceId))],
    reconciliationReset: resetsReconciliation || resetsMirrorReconciliation, deletedDocumentIds: removedDocuments.map(item => item.id),
    deletedMirrorTransactionIds: mirror ? [mirror.id] : []
  };
}

function collectionView(db, userId, collection) {
  const allocations = db.findAll('rentCollectionAllocations', userId).filter(item => item.collectionId === collection.id);
  const allocatedMinor = allocations.reduce((sum, item) => sum + item.amountMinor, 0);
  return {
    ...collection, allocations: allocations.map(item => ({ ...item, occurrence: occurrenceView(db, userId, db.findById('rentOccurrences', item.occurrenceId, userId), ledger.localDateForUser(db, userId)) })),
    allocatedMinor, unappliedMinor: collection.amountMinor - allocatedMinor,
    allocatedAmount: ledger.fromMinorUnits(allocatedMinor, collection.currencyCode),
    unappliedAmount: ledger.fromMinorUnits(collection.amountMinor - allocatedMinor, collection.currencyCode),
    transaction: db.findById('transactions', collection.transactionId, userId)
  };
}

function plusDays(date, days) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/**
 * Raw rent-related alert items for active contracts: pending/overdue rent, contract expiry and
 * scheduled rent adjustments (rental conditions taking effect soon). Pass a read-only db view so
 * lazily generated occurrences are never persisted.
 */
function rentAlerts(db, userId, { today, leadDays = 5, expiryDays = 30, adjustmentDays = 30 } = {}) {
  const rentEnd = plusDays(today, leadDays);
  const expiryEnd = plusDays(today, expiryDays);
  const adjustmentEnd = plusDays(today, adjustmentDays);
  const items = [];
  const activeContracts = db.findAll('rentalContracts', userId).filter(contract => contract.status === 'active');
  const views = activeContracts.flatMap(contract => generateOccurrences(db, userId, contract, rentEnd));
  const contractsById = new Map(activeContracts.map(contract => [contract.id, contract]));
  monthViews(views, today)
    .filter(month => month.date <= rentEnd)
    .forEach(month => {
      month.parts.filter(part => part.remainingMinor > 0).forEach(part => {
        const contract = contractsById.get(part.contractId);
        items.push({
          contractId: contract.id, assetId: contract.assetId, tenantIds: contract.tenantIds || [],
          modality: part.modality, type: 'rent_due', id: `rent:contract:${contract.id}:${month.date}`,
          date: month.date, period: month.period, monthKey: month.monthKey, declarationId: month.declarationId,
          rentOccurrenceId: String(part.occurrenceId).startsWith('virtual:') ? null : part.occurrenceId,
          amountMinor: part.remainingMinor, amount: part.remainingAmount, expectedAmount: part.rentAmount, currencyCode: part.currencyCode,
          status: month.date < today ? 'overdue' : part.status
        });
      });
    });
  activeContracts.forEach(contract => {
    const base = { contractId: contract.id, assetId: contract.assetId, tenantIds: contract.tenantIds || [] };
    if (contract.endDate && contract.endDate >= today && contract.endDate <= expiryEnd) {
      items.push({ ...base, type: 'contract_expiry', id: `expiry:${contract.id}`, date: contract.endDate, status: 'expiring', currencyCode: contract.currencyCode });
    }
    conditionsFor(db, userId, contract.id).filter(item => item.effectiveDate >= today && item.effectiveDate <= adjustmentEnd).forEach(item => items.push({
      ...base, type: 'rent_adjustment_due', id: `adjust:${item.id}`, date: item.effectiveDate, amount: item.rentAmount,
      currencyCode: contract.currencyCode, status: 'scheduled'
    }));
  });
  return items;
}

module.exports = {
  rentAlerts,
  CONTRACT_TYPES, CONTRACT_STATES, PERIODICITIES, CONDITION_METHODS, validDate, hash,
  validateContract, conditionsFor, applyCondition, planCondition, previewCondition, generateOccurrences, occurrenceView, retroDueDates, RETRO_DUE_DATES,
  validateAllocations, collectionView, reverseCollection, intervalMonths, classifyCollection, collectionMonthKey, collectionDueDate, monthViews,
  CONTRACT_KINDS, MODALITIES, KIND_BY_MODALITY, modalityOf, grossMinor, decimalScaled, activeContractsFor, activeContractFor, hasOccurrences, afterContractWrite, cancelUnpaidOccurrences
};

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { requireAuth } = require('../middleware/auth');
const ledger = require('../services/account-ledger');
const incomeAttribution = require('../services/income-attribution');
const rentals = require('../services/rentals');
const rentCollections = require('../services/rent-collections');
const rentMirror = require('../services/rent-mirror');
const rentSchedule = require('../services/rent-schedule');
const { parseReason, REASON_ERROR } = require('../services/reasons');
const activityLog = require('../services/activity-log');
const { formatDisplayDate } = require('../utils/date-format');
const secretary = require('../services/secretary');
const secretaryRent = require('../services/secretary-rent');

const router = express.Router();
router.use(requireAuth);
router.use('/declarations', require('./rental-declarations'));

function requireSecretary(req, res, next) {
  const userId = req.session.userId;
  res.set('Cache-Control', 'no-store');
  if (!secretary.allowed(userId) || !req.app.locals.db.findUserById(userId)) {
    return res.status(403).json({ error: 'Secretario virtual no está habilitado para esta cuenta.' });
  }
  next();
}

router.get('/secretary-month', requireSecretary, (req, res) => {
  const data = secretaryRent.currentMonth(req.app.locals.db, req.session.userId);
  // The chat only needs scope, date and account choices before the actual preview.
  res.json({ today: data.today, period: data.period, count: data.rows.length, accounts: data.accounts, currencies: data.currencies });
});

router.post('/secretary-collect-preview', requireSecretary, (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const prepared = secretaryRent.preview(db, userId, req.body);
  if (prepared.error) return res.status(prepared.status || 400).json({ error: prepared.error });
  const input = { period: req.body.period, date: req.body.date, method: req.body.method, accounts: { ...req.body.accounts } };
  const proposalId = secretaryRent.remember(req.sessionID, userId, input, prepared);
  return res.json({ proposalId, period: input.period, date: input.date, method: input.method, details: prepared.details, groupCount: prepared.groups.length });
});

router.post('/secretary-collect-confirm', requireSecretary, (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const id = req.body?.proposalId;
  const ticket = secretaryRent.find(req.sessionID, userId, id);
  if (req.body?.confirmed !== true || !ticket) return res.status(409).json({ error: 'Volvé a revisar y confirmar los cobros.' });
  res.locals.activityMeta = { actor: 'secretary' };
  if (ticket.result) {
    if (ticket.result.groups.some(group => !db.findById('rentCollectionGroups', group.id, userId) || db.findById('rentCollectionGroups', group.id, userId).reversedAt)) {
      return res.status(409).json({ error: 'Ya se deshizo al menos un cobro de este conjunto. Volvé a consultar los saldos.' });
    }
    return res.json({ ...ticket.result, replayed: true });
  }
  const current = secretaryRent.preview(db, userId, ticket.input);
  if (current.error || current.fingerprint !== ticket.prepared.fingerprint) {
    return res.status(409).json({ error: current.error || 'Los vencimientos o las cuentas cambiaron. Revisá un nuevo resumen antes de cobrar.' });
  }
  const knownRoute = activityLog.ROUTES.find(item => item.action === 'rental.secretary-collect');
  const batch = () => secretaryRent.resolveGroups(db, userId, current, id);
  const result = rentCollections.createMonthlyBatch(db, userId, batch, saved => {
    saved.filter(group => !group.replayed).forEach(group => {
      const meta = activityLog.deriveMeta(db, userId, 'collection', group.id);
      const label = activityLog.labelFor(db, userId, 'collection', group.id);
      activityLog.append(db, userId, {
        ...meta, actor: 'secretary', method: 'POST', route: knownRoute.pattern, action: knownRoute.action,
        entityType: 'collection', entityId: group.id, entityLabel: label, outcome: 'success', statusCode: 201,
        message: activityLog.buildMessage({ route: knownRoute, label, outcome: 'success' }),
        undo: { type: 'rental.collection', collectionId: group.id }
      });
    });
  });
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  ticket.result = { groups: result.value.map(group => ({
    id: group.id, assetId: group.asset?.id, assetName: group.asset?.name,
    lines: group.lines.map(line => ({
      amount: line.amount, currency: line.currencyCode, modality: line.modality, account: line.accountName
    }))
  })) };
  res.locals.activityHandled = true;
  return res.status(201).json(ticket.result);
});

router.post('/secretary-collect-discard', requireSecretary, (req, res) => {
  secretaryRent.discard(req.sessionID, req.session.userId, req.body?.proposalId);
  res.json({ ok: true });
});

function contractResponse(db, userId, contract, throughDate) {
  const occurrenceEnd = contract.status === 'ended' ? (contract.endDate || ledger.localDateForUser(db, userId)) : throughDate;
  const occurrences = contract.status === 'draft' || contract.status === 'cancelled'
    ? db.findAll('rentOccurrences', userId).filter(item => item.contractId === contract.id).map(item => rentals.occurrenceView(db, userId, item, ledger.localDateForUser(db, userId)))
    : rentals.generateOccurrences(db, userId, contract, occurrenceEnd);
  return {
    ...contract,
    adjustmentFrequencyMonths: contract.adjustmentFrequencyMonths ?? null,
    adjustmentCriterion: contract.adjustmentCriterion ?? null,
    contractKind: contract.contractKind || 'rental',
    modality: rentals.modalityOf(contract),
    ivaPercent: contract.ivaPercent ?? null,
    asset: db.findById('assets', contract.assetId, userId),
    tenants: contract.tenantIds.map(id => db.findById('legalOwners', id, userId)).filter(Boolean),
    conditions: rentals.conditionsFor(db, userId, contract.id),
    occurrences
  };
}

function upperDate(db, userId, queryTo) {
  if (queryTo) return queryTo;
  const today = ledger.localDateForUser(db, userId);
  const future = new Date(`${today}T00:00:00.000Z`);
  future.setUTCMonth(future.getUTCMonth() + 12);
  return future.toISOString().slice(0, 10);
}

router.get('/', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const today = ledger.localDateForUser(db, userId);
  const from = req.query.from;
  const to = req.query.to;
  if ((from && !rentals.validDate(from)) || (to && !rentals.validDate(to)) || (from && to && from > to)) return res.status(400).json({ error: 'El período de consulta no es válido' });
  if (req.query.assetId && !db.findById('assets', req.query.assetId, userId)) return res.status(400).json({ error: 'El inmueble no es válido' });
  const rows = db.findAll('rentalContracts', userId)
    .filter(item => (!req.query.assetId || item.assetId === req.query.assetId) && (!req.query.status || item.status === req.query.status))
    .map(item => contractResponse(db, userId, item, upperDate(db, userId, to)))
    .map(item => ({ ...item, occurrences: item.occurrences.filter(occurrence => (!from || occurrence.date >= from) && (!to || occurrence.date <= to)) }));
  res.json(rows);
});

// Declaration months with each modality's due date, status and collection ids.
router.get('/months', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const assetId = req.query.assetId;
  if (assetId && !db.findById('assets', assetId, userId)) return res.status(400).json({ error: 'El inmueble no es válido' });
  if (req.query.to && !rentals.validDate(req.query.to)) return res.status(400).json({ error: 'El período de consulta no es válido' });
  const today = ledger.localDateForUser(db, userId);
  const through = rentSchedule.lastDayOf(upperDate(db, userId, req.query.to).slice(0, 7));
  const views = db.findAll('rentalContracts', userId).filter(item => (!assetId || item.assetId === assetId) && item.status !== 'draft')
    .flatMap(item => contractResponse(db, userId, item, through).occurrences);
  res.json(rentals.monthViews(views, today, { byCalendarMonth: true }).reverse());
});

// "Próximos vencimientos" and "Pagos atrasados" of one property (rent months and owner obligations).
router.get('/schedule', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const asset = typeof req.query.assetId === 'string' ? db.findById('assets', req.query.assetId, userId) : null;
  if (!asset || asset.type !== 'immovable') return res.status(400).json({ error: 'El inmueble no es válido' });
  res.json(rentSchedule.build(db, userId, asset));
});

router.get('/alerts', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const today = ledger.localDateForUser(db, userId);
  const settings = ledger.getSettings(db, userId, false);
  const lead = settings?.alertLeadDays || 5;
  const reminders = rentals.rentAlerts(db, userId, { today, leadDays: lead })
    .filter(item => item.type === 'contract_expiry' || (item.type === 'rent_due' && item.date >= today))
    .map(item => ({
      ...item, occurrenceId: item.rentOccurrenceId,
      assetName: db.findById('assets', item.assetId, userId)?.name
    }));
  res.json(reminders.sort((a, b) => a.date.localeCompare(b.date)));
});

router.post('/', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const parsed = rentals.validateContract(db, userId, req.body || {});
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const contract = db.create('rentalContracts', parsed.value, userId);
  rentals.afterContractWrite(db, userId, contract);
  const today = ledger.localDateForUser(db, userId);
  const until = new Date(`${today}T00:00:00.000Z`);
  until.setUTCMonth(until.getUTCMonth() + 12);
  res.status(201).json(contractResponse(db, userId, contract, until.toISOString().slice(0, 10)));
});

router.get('/:id', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const contract = db.findById('rentalContracts', req.params.id, userId);
  if (!contract) return res.status(404).json({ error: 'Contrato no encontrado' });
  if ((req.query.from && !rentals.validDate(req.query.from)) || (req.query.to && !rentals.validDate(req.query.to)) || (req.query.from && req.query.to && req.query.from > req.query.to)) return res.status(400).json({ error: 'El período de consulta no es válido' });
  const through = upperDate(db, userId, req.query.to);
  const response = contractResponse(db, userId, contract, through);
  if (req.query.from || req.query.to) response.occurrences = response.occurrences.filter(item => (!req.query.from || item.date >= req.query.from) && (!req.query.to || item.date <= req.query.to));
  res.json(response);
});

router.put('/:id', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const input = req.body || {};
  const existing = db.findById('rentalContracts', req.params.id, userId);
  if (!existing) return res.status(404).json({ error: 'Contrato no encontrado' });
  const hasOccurrences = db.findAll('rentOccurrences', userId).some(item => item.contractId === existing.id);
  if (hasOccurrences && ['assetId', 'startDate', 'initialRent', 'currencyCode', 'periodicity', 'dueDay', 'tenantIds'].some(field => input[field] !== undefined && JSON.stringify(input[field]) !== JSON.stringify(existing[field]))) {
    return res.status(409).json({ error: 'El contrato ya tiene períodos generados; conserva el historial y registra una nueva condición para cambiar el alquiler' });
  }
  const parsed = rentals.validateContract(db, userId, input, existing);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const updated = db.update('rentalContracts', existing.id, parsed.value, userId);
  rentals.afterContractWrite(db, userId, updated);
  if (updated.status === 'ended' || updated.status === 'cancelled' || (input.endDate !== undefined && input.endDate !== existing.endDate)) {
    const cancelled = updated.status === 'cancelled';
    const cutoff = cancelled ? null : (updated.endDate || (updated.status === 'ended' ? ledger.localDateForUser(db, userId) : null));
    if (cancelled || cutoff) rentals.cancelUnpaidOccurrences(db, userId, updated.id, cutoff);
  }
  res.json(contractResponse(db, userId, updated, upperDate(db, userId)));
});

// Read-only dry run of "Actualizar alquiler": the new amount, the periods it updates and the collected ones it skips.
router.get('/:id/conditions/preview', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const contract = db.findById('rentalContracts', req.params.id, userId);
  if (!contract) return res.status(404).json({ error: 'Contrato no encontrado' });
  const number = value => (value === undefined || value === '' ? undefined : Number(value));
  const input = {
    method: req.query.method, effectiveDate: req.query.effectiveDate, rentAmount: number(req.query.rentAmount), percentage: number(req.query.percentage),
    indexValue: number(req.query.indexValue), baseIndexValue: number(req.query.baseIndexValue), ...(req.query.periodicity ? { periodicity: req.query.periodicity } : {})
  };
  const result = rentals.previewCondition(db, userId, contract, input);
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json(result.preview);
});

router.post('/:id/conditions', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const contract = db.findById('rentalContracts', req.params.id, userId);
  if (!contract) return res.status(404).json({ error: 'Contrato no encontrado' });
  const result = rentals.applyCondition(db, userId, contract, req.body || {});
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.status(201).json({ ...result.condition, skippedCollectedDates: result.skippedCollectedDates, updatedDates: result.updatedDates });
});

router.post('/:id/occurrences/:occurrenceId/cancel', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const contract = db.findById('rentalContracts', req.params.id, userId);
  const occurrence = db.findById('rentOccurrences', req.params.occurrenceId, userId);
  if (!contract || !occurrence || occurrence.contractId !== contract.id) return res.status(404).json({ error: 'Período de alquiler no encontrado' });
  if (rentals.occurrenceView(db, userId, occurrence, ledger.localDateForUser(db, userId)).paidMinor > 0) return res.status(409).json({ error: 'No se puede cancelar este período porque tiene cobros registrados.' });
  const updated = db.update('rentOccurrences', occurrence.id, { cancelled: true, cancelledAt: new Date().toISOString() }, userId);
  res.json(rentals.occurrenceView(db, userId, updated, ledger.localDateForUser(db, userId)));
});

router.get('/collections/list', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const collections = db.findAll('rentCollections', userId)
    .filter(item => !item.reversedAt)
    .filter(item => !req.query.contractId || (db.findAll('rentCollectionAllocations', userId).some(allocation => allocation.collectionId === item.id && db.findById('rentOccurrences', allocation.occurrenceId, userId)?.contractId === req.query.contractId)))
    .sort((a, b) => b.date.localeCompare(a.date));
  res.json(collections.map(item => {
    const view = rentals.collectionView(db, userId, item);
    if (!req.query.contractId) return view;
    const allocations = view.allocations.filter(allocation => allocation.occurrence?.contractId === req.query.contractId);
    const contractAllocatedMinor = allocations.reduce((sum, allocation) => sum + allocation.amountMinor, 0);
    return {
      ...view, allocations, contractAllocatedMinor,
      contractAllocatedAmount: ledger.fromMinorUnits(contractAllocatedMinor, view.currencyCode)
    };
  }));
});

router.post('/collections', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const input = req.body || {};
  const key = input.idempotencyKey;
  if (typeof key !== 'string' || key.length < 8 || key.length > 120) return res.status(400).json({ error: 'Se requiere una clave de idempotencia válida' });
  const keyHash = rentals.hash(key);
  const fingerprint = rentals.hash(JSON.stringify({ amount: input.amount, accountId: input.accountId, date: input.date, method: input.method || '', clasificacion: input.clasificacion || null, allocations: input.allocations || [], ...(input.tenantAccountId ? { tenantAccountId: input.tenantAccountId } : {}) }));
  const prior = db.findAll('rentCollections', userId).find(item => item.idempotencyKey === keyHash);
  if (prior) {
    if (prior.reversedAt) return res.status(409).json({ error: 'Ese cobro fue deshecho; registrá uno nuevo' });
    if (prior.fingerprint !== fingerprint) return res.status(409).json({ error: 'La clave de idempotencia ya se utilizó para otro cobro' });
    return res.json({ ...rentals.collectionView(db, userId, prior), replayed: true });
  }
  const amount = input.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'El importe cobrado debe ser positivo' });
  const date = input.date || ledger.localDateForUser(db, userId);
  if (!rentals.validDate(date) || date > ledger.localDateForUser(db, userId)) return res.status(400).json({ error: 'La fecha de cobro debe ser válida y no futura' });
  const paymentMethod = input.paymentMethodId ? db.findById('paymentMethods', input.paymentMethodId, userId) : null;
  if (input.paymentMethodId && !paymentMethod) return res.status(400).json({ error: 'El medio de cobro no es válido' });
  const methodLabel = typeof input.method === 'string' ? input.method.trim() : '';
  if (methodLabel.length > 100) return res.status(400).json({ error: 'El medio de cobro no puede superar los 100 caracteres' });
  if (input.clasificacion !== undefined && input.clasificacion !== null && !['A', 'B'].includes(input.clasificacion)) return res.status(400).json({ error: 'La clasificación debe ser A o B' });
  ledger.ensureSetup(db, userId);
  const account = db.findById('accounts', input.accountId, userId);
  if (!account || !account.activo) return res.status(400).json({ error: 'Seleccioná una cuenta activa' });
  const amountMinor = ledger.moneyInput(amount, account.currency);
  if (amountMinor === null) return res.status(400).json({ error: 'El importe no es válido para la moneda de la cuenta' });
  const allocationResult = rentals.validateAllocations(db, userId, input.allocations || [], account.currency);
  if (allocationResult.error) return res.status(400).json({ error: allocationResult.error });
  const allocatedMinor = allocationResult.allocations.reduce((sum, item) => sum + item.amountMinor, 0);
  if (allocatedMinor > amountMinor) return res.status(400).json({ error: 'Las asignaciones superan el importe real cobrado' });
  const classification = rentals.classifyCollection(db, userId, allocationResult.allocations, amountMinor, input.clasificacion || null);
  const { clasificacion, ivaPercent } = classification;
  const ivaApplies = ivaPercent !== null && (clasificacion === 'A' || clasificacion === 'Mixto');
  const montoAMinor = clasificacion === 'Mixto' ? classification.montoAMinor : null;
  // Titular tenant (evolutivo-13): the whole amount is also its expense. Only a fully A collection carries the IVA
  // to the mirror (an expense has no A/B split, so a Mixto collection mirrors without IVA).
  const firstOccurrence = allocationResult.allocations.length ? db.findById('rentOccurrences', allocationResult.allocations[0].occurrenceId, userId) : null;
  const mirrorIva = ivaApplies && clasificacion === 'A';
  const mirrorPlan = firstOccurrence ? rentMirror.plan(db, userId, {
    contract: db.findById('rentalContracts', firstOccurrence.contractId, userId), occurrence: firstOccurrence, currency: account.currency,
    accountId: input.tenantAccountId, amountMinor, ivaPercent: mirrorIva ? ivaPercent : null, ivaIncluded: mirrorIva, date,
    paymentMethodId: paymentMethod?.id || null, method: methodLabel || paymentMethod?.name || ''
  }) : { value: null };
  if (mirrorPlan.error) return res.status(400).json({ error: mirrorPlan.error });
  const collectionId = uuidv4();
  let transaction;
  let collection;
  let mirror;
  const savedAllocations = [];
  try {
    transaction = db.create('transactions', {
      userId, tipo: 'income', monto: ledger.fromMinorUnits(amountMinor, account.currency), amountMinor,
      accountId: account.id, currencyCode: account.currency, titulo: 'Cobro de alquiler',
      ...incomeAttribution.incomeHolderSnapshot(db, userId, account),
      categoryId: null, refundSourceId: null, fecha: date, recurrente: false, frecuencia: null, fechaFin: null,
      clasificacion, montoA: montoAMinor === null ? null : ledger.fromMinorUnits(montoAMinor, account.currency), montoB: montoAMinor === null ? null : ledger.fromMinorUnits(amountMinor - montoAMinor, account.currency), ivaPorcentaje: ivaApplies ? ivaPercent : null, ivaIncluded: ivaApplies,
      rentCollectionId: collectionId, rentCollectionIdempotencyKey: keyHash,
      paymentMethodId: paymentMethod?.id || null, paymentMethod: methodLabel || paymentMethod?.name || ''
    }, userId);
    collection = db.create('rentCollections', {
      id: collectionId, transactionId: transaction.id, amountMinor, amount: ledger.fromMinorUnits(amountMinor, account.currency),
      currencyCode: account.currency, accountId: account.id, date, method: methodLabel || paymentMethod?.name || '', paymentMethodId: paymentMethod?.id || null, clasificacion,
      idempotencyKey: keyHash, fingerprint
    }, userId);
    allocationResult.allocations.forEach(item => savedAllocations.push(db.create('rentCollectionAllocations', {
      collectionId: collection.id, occurrenceId: item.occurrenceId, amountMinor: item.amountMinor,
      amount: ledger.fromMinorUnits(item.amountMinor, account.currency), currencyCode: account.currency
    }, userId)));
    if (mirrorPlan.value) {
      mirror = rentMirror.write(db, userId, mirrorPlan.value, { incomeTransactionId: transaction.id, collectionId });
      collection = db.update('rentCollections', collection.id, { mirrorTransactionId: mirror.id }, userId);
    }
  } catch {
    savedAllocations.forEach(item => db.remove('rentCollectionAllocations', item.id, userId));
    if (mirror) db.remove('transactions', mirror.id, userId);
    if (transaction) db.remove('transactions', transaction.id, userId);
    if (collection) db.remove('rentCollections', collection.id, userId);
    db.clearCache();
    return res.status(500).json({ error: 'No se pudo registrar el cobro' });
  }
  res.locals.activityMeta = {
    facts: { amount: collection.amount, currencyCode: collection.currencyCode, details: mirror ? [`con el gasto espejo de ${mirrorPlan.value.tenant.name}`] : [] },
    undo: { type: 'rental.collection', collectionId: collection.id }
  };
  res.status(201).json(rentals.collectionView(db, userId, collection));
});

// "Cobrar mes" split by modality: one transaction per modality, grouped in one collection.
router.post('/collections/month', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const result = rentCollections.createMonthCollection(db, userId, req.body || {});
  if (result.error) return res.status(result.status).json({ error: result.error });
  const balance = rentCollections.pendingAfter(db, userId, result.value);
  const value = { ...result.value, ...balance };
  if (!value.replayed) {
    res.locals.activityMeta = {
      action: balance.partial ? 'rental.collection-partial' : null,
      facts: { amounts: (value.totals || []).map(row => ({ amount: row.amount, currencyCode: row.currencyCode })), details: collectionDetails(value, balance) },
      undo: { type: 'rental.collection', collectionId: value.id }
    };
  }
  res.status(value.replayed ? 200 : 201).json(value);
});

// Log fragments of a month collection: the pending balance of a partial payment and every cheque's collection date.
function collectionDetails(detail, balance) {
  const money = row => `${row.currencyCode} ${activityLog.formatAmount(row.amount)}`;
  const details = [];
  if (balance.partial) details.push(`saldo pendiente ${balance.pending.map(money).join(' + ')}`);
  const cheques = new Map();
  detail.lines.filter(line => line.cheque).forEach(line => cheques.set(line.collectionId, line.cheque));
  cheques.forEach(cheque => details.push(`cheque a ${cheque.days} días, se cobra el ${formatDisplayDate(cheque.dueDate)}`));
  if (detail.mirrorTransactionIds && detail.mirrorTransactionIds.length) details.push(`con el gasto espejo de ${detail.mirrorTenant || 'el inquilino'}`);
  return details;
}

// "Marcar cheque como cobrado" and its undo (with a required reason). Only touches the cheque state:
// the income was already recorded on the cheque's collection date.
router.post('/collections/:id/cheque-cashed', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const result = rentCollections.setChequeCashed(db, userId, req.params.id, true);
  if (result.error) return res.status(result.status).json({ error: result.error });
  const collections = result.value.collections;
  res.locals.activityMeta = {
    facts: { amounts: collections.map(item => ({ amount: item.amount, currencyCode: item.currencyCode })) },
    undo: { type: 'rental.cheque', collectionId: result.value.id }
  };
  res.json({ id: result.value.id, collectionIds: result.value.collectionIds, cashedAt: result.value.cashedAt });
});

router.post('/collections/:id/cheque-cashed/undo', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const reason = parseReason((req.body || {}).reason);
  if (!reason) return res.status(400).json({ error: REASON_ERROR });
  const result = rentCollections.setChequeCashed(db, userId, req.params.id, false);
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.locals.activityNote = reason;
  res.locals.activityMeta = { facts: { amounts: result.value.collections.map(item => ({ amount: item.amount, currencyCode: item.currencyCode })) } };
  res.json({ id: result.value.id, collectionIds: result.value.collectionIds, cashedAt: null });
});

// "Ver": read-only detail of a collection (group, child collection or transaction id; legacy collections too).
router.get('/collections/:id/view', (req, res) => {
  const detail = rentCollections.collectionDetail(req.app.locals.db, req.session.userId, req.params.id);
  if (!detail) return res.status(404).json({ error: 'Cobro no encontrado' });
  res.json(detail);
});

function reverseCollection(req, res) {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const reason = parseReason((req.body || {}).reason);
  if (!reason) return res.status(400).json({ error: REASON_ERROR });
  const result = rentals.reverseCollection(db, userId, req.params.id, req.app.locals.documentStorage, reason);
  if (result.error) return res.status(result.status || 409).json({ error: result.error });
  res.locals.activityNote = reason;
  if (result.deletedMirrorTransactionIds && result.deletedMirrorTransactionIds.length) {
    res.locals.activityMeta = { ...res.locals.activityMeta, facts: { details: ['también se eliminó el gasto espejo del inquilino'] } };
  }
  if (res.locals.activityMeta?.actor === 'secretary') {
    const today = ledger.localDateForUser(db, userId);
    result.pending = result.reopenedOccurrenceIds.map(id => db.findById('rentOccurrences', id, userId)).filter(Boolean)
      .map(item => rentals.occurrenceView(db, userId, item, today))
      .map(item => ({ amount: item.remainingAmount, modality: item.modality, date: item.date, currency: item.currencyCode }));
  }
  res.json(result);
}

router.post('/collections/:id/reverse', reverseCollection);
router.post('/collections/:id/secretary-undo', requireSecretary, (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const entry = db.findAll('activityLogs', userId).find(item =>
    item.actor === 'secretary' && item.outcome === 'success' && item.undo?.type === 'rental.collection' && item.undo.collectionId === req.params.id);
  if (!entry) return res.status(409).json({ error: 'Ese cobro no está disponible para deshacer desde este chat.' });
  res.locals.activityMeta = { actor: 'secretary' };
  const detail = rentCollections.collectionDetail(db, userId, req.params.id);
  if (detail) {
    const transactions = new Set([...detail.transactionIds, ...detail.mirrorTransactionIds]);
    if (db.findAll('documents', userId).some(item => transactions.has(item.transactionId))) {
      return res.status(409).json({ error: 'El cobro tiene comprobantes asociados. Revisalos en Períodos antes de deshacerlo.' });
    }
  }
  return reverseCollection(req, res);
});

router.post('/collections/:id/allocations', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const collection = db.findById('rentCollections', req.params.id, userId);
  if (!collection) return res.status(404).json({ error: 'Cobro no encontrado' });
  const input = req.body || {};
  const key = input.idempotencyKey;
  if (typeof key !== 'string' || key.length < 8 || key.length > 120) return res.status(400).json({ error: 'Se requiere una clave de idempotencia válida' });
  const keyHash = rentals.hash(key);
  const fingerprint = rentals.hash(JSON.stringify(input.allocations || []));
  const previous = db.findAll('rentCollectionAllocations', userId).find(item => item.collectionId === collection.id && item.idempotencyKey === keyHash);
  if (previous) return previous.fingerprint === fingerprint ? res.json({ ...rentals.collectionView(db, userId, collection), replayed: true }) : res.status(409).json({ error: 'La clave de idempotencia ya se utilizó para otras asignaciones' });
  const current = rentals.collectionView(db, userId, collection);
  const normalized = rentals.validateAllocations(db, userId, input.allocations || [], collection.currencyCode);
  if (normalized.error) return res.status(400).json({ error: normalized.error });
  const additional = normalized.allocations.reduce((sum, item) => sum + item.amountMinor, 0);
  if (additional > current.unappliedMinor) return res.status(400).json({ error: 'Las asignaciones superan el saldo no aplicado del cobro' });
  const created = [];
  try {
    normalized.allocations.forEach(item => created.push(db.create('rentCollectionAllocations', {
      collectionId: collection.id, occurrenceId: item.occurrenceId, amountMinor: item.amountMinor,
      amount: ledger.fromMinorUnits(item.amountMinor, collection.currencyCode), currencyCode: collection.currencyCode,
      idempotencyKey: keyHash, fingerprint
    }, userId)));
  } catch {
    created.forEach(item => db.remove('rentCollectionAllocations', item.id, userId));
    db.clearCache();
    return res.status(500).json({ error: 'No se pudieron aplicar los importes al alquiler' });
  }
  res.status(201).json(rentals.collectionView(db, userId, collection));
});

module.exports = router;

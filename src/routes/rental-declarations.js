const express = require('express');
const ledger = require('../services/account-ledger');
const declarations = require('../services/rental-declarations');
const rentalPeriods = require('../services/rental-periods');
const secretary = require('../services/secretary');
const { createProposalStore } = require('../services/secretary-proposals');

const router = express.Router();
const proposals = createProposalStore();

function requireSecretary(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const userId = req.session.userId;
  if (!secretary.allowed(userId) || !req.app.locals.db.findUserById(userId)) {
    return res.status(403).json({ error: 'Secretario virtual no está habilitado para esta cuenta.' });
  }
  next();
}

function describeProposal(db, userId, input) {
  const planned = declarations.plan(db, userId, input, null);
  if (planned.error) return planned;
  const { asset, tenantIds, entries, notes, responsibilities } = planned.value;
  if (new Set(responsibilities.map(item => item.obligationId)).size !== responsibilities.length) {
    return { status: 400, error: 'Una obligación aparece más de una vez en la propuesta.' };
  }
  const obligations = responsibilities.map(item => {
    const obligation = db.findById('obligations', item.obligationId, userId);
    return { ...item, title: obligation.title, previous: obligation.responsibilityType || 'owner' };
  });
  if (obligations.some(item => !['owner', 'tenant'].includes(item.previous))) {
    return { status: 409, error: 'Revisá la responsabilidad de las obligaciones. Esta declaración admite cambios entre Titular e Inquilino.' };
  }
  return { value: {
    asset: { id: asset.id, name: asset.name },
    tenants: tenantIds.map(id => ({ id, name: db.findById('legalOwners', id, userId).name })),
    modalities: entries.map(({ kind, value }) => ({
      kind, startDate: value.startDate, endDate: value.endDate, amount: value.initialRent,
      currencyCode: value.currencyCode, ivaPercent: value.ivaPercent ?? null,
      adjustmentFrequencyMonths: value.adjustmentFrequencyMonths, adjustmentCriterion: value.adjustmentCriterion
    })),
    notes, obligations
  } };
}

router.post('/secretary-preview', requireSecretary, (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const { assetId, tenantIds, modalities, notes, obligationResponsibilities } = req.body || {};
  const input = { assetId, tenantIds, modalities, notes, obligationResponsibilities };
  const result = describeProposal(db, userId, input);
  if (result.error) return failed(res, result);
  const proposalId = proposals.remember(req.sessionID, userId, { input, details: result.value });
  res.json({ proposalId, details: result.value });
});

router.post('/secretary-confirm', requireSecretary, (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const ticket = proposals.find(req.sessionID, userId, req.body?.proposalId);
  if (!ticket || req.body?.confirmed !== true) return res.status(409).json({ error: 'Volvé a revisar y confirmar la declaración.' });
  if (ticket.result) {
    if (!db.findById('rentalDeclarations', ticket.result.id, userId)) return res.status(409).json({ error: 'La declaración ya no está disponible.' });
    return res.json({ ...ticket.result, replayed: true });
  }
  const current = describeProposal(db, userId, ticket.input);
  if (current.error || JSON.stringify(current.value) !== JSON.stringify(ticket.details)) {
    return res.status(409).json({ error: current.error || 'Los datos cambiaron. Volvé a revisar la declaración.' });
  }
  const result = declarations.create(db, userId, ticket.input);
  if (result.error) return failed(res, result);
  ticket.result = { id: result.value.id, ...current.value };
  res.locals.activityMeta = { actor: 'secretary', assetId: current.value.asset.id, tenantIds: current.value.tenants.map(item => item.id) };
  res.status(201).json(ticket.result);
});

router.post('/secretary-discard', requireSecretary, (req, res) => {
  proposals.discard(req.sessionID, req.session.userId, req.body?.proposalId);
  res.json({ ok: true });
});

function respond(res, db, userId, declaration, status = 200) {
  return res.status(status).json(declarations.view(db, userId, declaration));
}

router.get('/', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  if (req.query.assetId && !db.findById('assets', req.query.assetId, userId)) return res.status(400).json({ error: 'El inmueble no es válido' });
  ledger.ensureSetup(db, userId);
  declarations.backfillDeclarations(db, userId);
  const rows = db.findAll('rentalDeclarations', userId)
    .filter(item => !req.query.assetId || item.assetId === req.query.assetId)
    .map(item => (req.query.summary === '1' ? declarations.summary(db, userId, item) : declarations.view(db, userId, item)));
  res.json(req.query.summary === '1' ? rows.sort((a, b) => String(b.from).localeCompare(String(a.from))) : rows);
});

function findDeclaration(req, res) {
  const declaration = req.app.locals.db.findById('rentalDeclarations', req.params.id, req.session.userId);
  if (!declaration) res.status(404).json({ error: 'Declaración de alquiler no encontrada' });
  return declaration;
}

// The rental with its modalities (and the next 12 months of periods, as the list does).
router.get('/:id', (req, res) => {
  const declaration = findDeclaration(req, res);
  if (!declaration) return;
  respond(res, req.app.locals.db, req.session.userId, declaration);
});

// Header, modality cards, collection progress and alerts. Read-only: generated periods stay in memory.
router.get('/:id/overview', (req, res) => {
  const declaration = findDeclaration(req, res);
  if (!declaration) return;
  const result = rentalPeriods.overview(req.app.locals.db, req.session.userId, declaration, { year: req.query.year });
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json(result.value);
});

// One row per month: modalities, owner and tenant obligations, collections, receipts and notes. Read-only.
router.get('/:id/periods', (req, res) => {
  const declaration = findDeclaration(req, res);
  if (!declaration) return;
  const result = rentalPeriods.periods(req.app.locals.db, req.session.userId, declaration, { from: req.query.from, to: req.query.to });
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json(result.value);
});

function failed(res, result) {
  return res.status(result.status).json({ error: result.error, ...(result.conflict ? { conflict: result.conflict } : {}) });
}

router.post('/', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const result = declarations.create(db, userId, req.body);
  if (result.error) return failed(res, result);
  respond(res, db, userId, result.value, 201);
});

router.put('/:id', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const declaration = db.findById('rentalDeclarations', req.params.id, userId);
  if (!declaration) return res.status(404).json({ error: 'Declaración de alquiler no encontrada' });
  const result = declarations.update(db, userId, declaration, req.body);
  if (result.error) return failed(res, result);
  respond(res, db, userId, result.value);
});

// Read-only previews: the periods that ending the rental (or one modality) would cancel. Never logged.
router.get('/:id/end-preview', (req, res) => {
  const declaration = findDeclaration(req, res);
  if (!declaration) return;
  const result = declarations.endPreview(req.app.locals.db, req.session.userId, declaration, { endDate: req.query.endDate });
  if (result.error) return failed(res, result);
  res.json(result.value);
});

router.get('/:id/modalities/:contractId/end-preview', (req, res) => {
  const declaration = findDeclaration(req, res);
  if (!declaration) return;
  const result = declarations.endPreview(req.app.locals.db, req.session.userId, declaration, { contractId: req.params.contractId, endDate: req.query.endDate });
  if (result.error) return failed(res, result);
  res.json(result.value);
});

// "Finalizar contrato": ends one modality of the rental.
router.post('/:id/modalities/:contractId/end', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const declaration = findDeclaration(req, res);
  if (!declaration) return;
  const result = declarations.endModality(db, userId, declaration, req.params.contractId, req.body || {});
  if (result.error) return failed(res, result);
  respond(res, db, userId, result.value);
});

// Deletes a finished rental (confirmed in the UI). The files of removed documents go after the commit.
router.delete('/:id', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const declaration = findDeclaration(req, res);
  if (!declaration) return;
  const result = declarations.remove(db, userId, declaration);
  if (result.error) return failed(res, result);
  const { removedDocuments, detachedDocumentIds, deletedAt } = result.value;
  removedDocuments.forEach(item => { try { req.app.locals.documentStorage?.remove(userId, item.storageKey); } catch { /* an orphan file is harmless */ } });
  ledger.refreshAlerts(db, userId);
  res.json({ deleted: true, deletedAt, deletedDocumentIds: removedDocuments.map(item => item.id), detachedDocumentIds });
});

router.post('/:id/end', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const declaration = db.findById('rentalDeclarations', req.params.id, userId);
  if (!declaration) return res.status(404).json({ error: 'Declaración de alquiler no encontrada' });
  const result = declarations.end(db, userId, declaration, req.body || {});
  if (result.error) return failed(res, result);
  respond(res, db, userId, result.value);
});

module.exports = router;

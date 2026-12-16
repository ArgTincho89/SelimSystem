const express = require('express');
const { requireAuth } = require('../middleware/auth');
const economicOverview = require('../services/economic-overview');
const assetFile = require('../services/asset-file');
const assetForm = require('../services/asset-form');
const { ageFor } = require('../services/asset-age');
const ledger = require('../services/account-ledger');
const assetHistory = require('../services/asset-history');
const rentalDeclarations = require('../services/rental-declarations');
const assetKinds = require('../services/asset-kinds');
const secretary = require('../services/secretary');
const secretaryAssets = require('../services/secretary-assets');
const { validateOwnershipSet } =require('../utils/ownership-overlap');

const router = express.Router();
router.use(requireAuth);

const TYPES = new Set(['movable', 'immovable']);
const USAGE_STATUSES = new Set(['rented', 'family_home', 'own_use', 'vacant', 'renovation', 'own_commercial', 'other']);
const SENSITIVE_DETAIL_KEY = /(card|bank|account|credential|password|secret|token|cvv|pin|iban|routing)/i;

function validDate(value, optional = true) {
  if ((value === undefined || value === null || value === '') && optional) return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function boundedString(value, max, required = false) {
  if (value === undefined || value === null) return !required;
  return typeof value === 'string' && value.trim().length <= max && (!required || value.trim().length > 0);
}

function safeDetails(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > 50) return null;
  for (const [key, detail] of entries) {
    if (!key.trim() || key.length > 80 || SENSITIVE_DETAIL_KEY.test(key)) return null;
    if (!['string', 'number', 'boolean'].includes(typeof detail)) return null;
    if (typeof detail === 'string' && detail.length > 500) return null;
    if (typeof detail === 'number' && !Number.isFinite(detail)) return null;
  }
  return Object.fromEntries(entries);
}

const VEHICLE_TYPES = new Set(['automovil']);
const PROPERTY_KINDS = new Set(['departamento', 'casa', 'galpon', 'local', 'lote']);
const CONDITIONS = new Set(['rented', 'not_rented', 'usufruct']);

function pick(body, existing, field, fallback) {
  if (body[field] !== undefined) return body[field];
  return existing && existing[field] !== undefined ? existing[field] : fallback;
}

function validateMovableFields(body, existing) {
  const vehicleType = pick(body, existing, 'vehicleType', 'automovil');
  if (!VEHICLE_TYPES.has(vehicleType)) return { error: 'El tipo de mueble no es válido' };
  const limits = { brand: 80, plate: 20, mileage: 20, color: 40 };
  const value = { vehicleType };
  for (const [field, max] of Object.entries(limits)) {
    const raw = pick(body, existing, field, '');
    if (!boundedString(raw, max)) return { error: `El campo ${field} no es válido` };
    value[field] = (raw || '').trim();
  }
  value.plate = value.plate.toUpperCase();
  return { value };
}

function nonNegativeInt(value, max) {
  if (value === undefined || value === null || value === '') return { value: null };
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) return { error: true };
  return { value };
}

function validateImmovableFields(body, existing, usageStatus, db, userId) {
  const propertyKind = pick(body, existing, 'propertyKind', null);
  if (propertyKind !== null && propertyKind !== '' && !assetKinds.isValidKey(db, userId, propertyKind)) return { error: 'El tipo de inmueble no es válido' };
  const characteristics = pick(body, existing, 'characteristics', '');
  if (!boundedString(characteristics, 2000)) return { error: 'Las características no son válidas' };
  const value = { propertyKind: propertyKind || null, characteristics: (characteristics || '').trim() };
  const numeric = { coveredAreaM2: Infinity, freeAreaM2: Infinity, ageYears: 500 };
  for (const [field, max] of Object.entries(numeric)) {
    const parsed = nonNegativeInt(pick(body, existing, field, null), max);
    if (parsed.error) return { error: `El campo ${field} debe ser un entero igual o mayor que cero` };
    value[field] = parsed.value;
  }
  const cadastral = pick(body, existing, 'cadastralId', null);
  if (cadastral !== null && !boundedString(cadastral, 100)) return { error: 'La identificación catastral no puede superar los 100 caracteres' };
  value.cadastralId = typeof cadastral === 'string' && cadastral.trim() ? cadastral.trim() : null;
  const deedNumber = pick(body, existing, 'deedNumber', null);
  if (deedNumber !== null && !boundedString(deedNumber, 100)) return { error: 'El número de escritura no puede superar los 100 caracteres' };
  value.deedNumber = typeof deedNumber === 'string' && deedNumber.trim() ? deedNumber.trim() : null;
  const deedDate = pick(body, existing, 'deedDate', null);
  if (deedDate !== null && deedDate !== '' && !validDate(deedDate, false)) return { error: 'La fecha de escritura no es válida' };
  value.deedDate = deedDate || null;
  const registryNumber = pick(body, existing, 'registryNumber', null);
  if (registryNumber !== null && !boundedString(registryNumber, 100)) return { error: 'El número de matrícula no puede superar los 100 caracteres' };
  value.registryNumber = typeof registryNumber === 'string' && registryNumber.trim() ? registryNumber.trim() : null;
  const constructionEndDate = pick(body, existing, 'constructionEndDate', null);
  if (constructionEndDate !== null && constructionEndDate !== '' && !validDate(constructionEndDate, false)) return { error: 'La fecha de final de obra no es válida' };
  value.constructionEndDate = constructionEndDate || null;
  const built = pick(body, existing, 'constructionDate', null);
  if (built !== null && built !== '') {
    if (!validDate(built, false)) return { error: 'La fecha de construcción no es válida' };
    if (built > ledger.localDateForUser(db, userId)) return { error: 'La fecha de construcción no puede ser futura' };
  }
  value.constructionDate = built || null;
  let condition = body.condition !== undefined ? body.condition : existing?.condition;
  if (condition === undefined || condition === null) condition = usageStatus === 'rented' ? 'rented' : 'not_rented';
  if (!CONDITIONS.has(condition)) return { error: 'La condición no es válida' };
  value.condition = condition;
  if (body.condition !== undefined) {
    if (condition !== 'not_rented') value.usageStatus = 'rented';
    else if (usageStatus === 'rented') value.usageStatus = 'vacant';
  }
  return { value };
}

function validateAsset(body, existing, db, userId) {
  const type = existing ? existing.type : body.type;
  if (!TYPES.has(type)) return { error: 'El tipo debe ser mueble o inmueble' };
  if (existing && body.type !== undefined && body.type !== existing.type) return { error: 'No se puede cambiar la clasificación del bien' };
  const name = body.name === undefined && existing ? existing.name : body.name;
  if (!boundedString(name, 160, true)) return { error: 'El nombre debe tener entre 1 y 160 caracteres' };
  const fields = ['description', 'subtype', 'propertyType', 'notes', 'location', 'address', 'locality', 'province', 'country'];
  for (const field of fields) {
    const max = field === 'description' || field === 'notes' ? 4000 : (field === 'location' ? 300 : 160);
    if (body[field] !== undefined && !boundedString(body[field], max)) {
      return { error: `El campo ${field} no es válido` };
    }
  }
  const acquisitionDate = body.acquisitionDate === undefined && existing ? existing.acquisitionDate : (body.acquisitionDate || null);
  if (!validDate(acquisitionDate)) return { error: 'La fecha de adquisición no es válida' };
  const acquisitionValue = body.acquisitionValue === undefined && existing ? existing.acquisitionValue : body.acquisitionValue;
  if (acquisitionValue !== undefined && acquisitionValue !== null && (typeof acquisitionValue !== 'number' || !Number.isFinite(acquisitionValue) || acquisitionValue < 0)) {
    return { error: 'El valor de adquisición debe ser un número igual o mayor que cero' };
  }
  const status = body.status === undefined ? (existing ? existing.status : 'active') : body.status;
  if (!boundedString(status, 40, true)) return { error: 'El estado debe tener entre 1 y 40 caracteres' };
  const result = {
    name: name.trim(), type,
    description: body.description === undefined ? (existing?.description || '') : body.description.trim(),
    acquisitionDate: acquisitionDate || null,
    acquisitionValue: acquisitionValue == null ? null : acquisitionValue,
    status: status.trim(), notes: body.notes === undefined ? (existing?.notes || '') : body.notes.trim(),
    location: body.location === undefined ? (existing?.location || '') : body.location.trim()
  };
  if (type === 'movable') {
    const details = safeDetails(body.details === undefined ? existing?.details : body.details);
    if (!details) return { error: 'Los detalles no son válidos o contienen campos sensibles' };
    result.subtype = body.subtype === undefined ? (existing?.subtype || '') : body.subtype.trim();
    result.details = details;
    const typed = validateMovableFields(body, existing);
    if (typed.error) return { error: typed.error };
    Object.assign(result, typed.value);
  } else {
    const propertyType = body.propertyType === undefined ? existing?.propertyType : body.propertyType;
    const usageStatus = body.usageStatus === undefined ? (existing?.usageStatus || 'vacant') : body.usageStatus;
    if (!boundedString(propertyType, 120)) return { error: 'El tipo de inmueble no es válido' };
    if (!USAGE_STATUSES.has(usageStatus)) return { error: 'El estado de uso del inmueble no es válido' };
    for (const field of ['address', 'locality', 'province', 'country']) {
      result[field] = body[field] === undefined ? (existing?.[field] || '') : body[field].trim();
    }
    const area = body.area === undefined ? existing?.area : body.area;
    if (area !== undefined && area !== null && (typeof area !== 'number' || !Number.isFinite(area) || area < 0)) return { error: 'La superficie debe ser un número igual o mayor que cero' };
    result.propertyType = propertyType || '';
    result.area = area == null ? null : area;
    result.usageStatus = usageStatus;
    const typed = validateImmovableFields(body, existing, usageStatus, db, userId);
    if (typed.error) return { error: typed.error };
    Object.assign(result, typed.value);
  }
  if (body.status === undefined && existing) result.status = existing.status;
  if (body.statusNotes !== undefined && !boundedString(body.statusNotes, 2000)) return { error: 'La nota del cambio de estado no es válida' };
  return { value: result };
}

function validateOwnership(body, db, userId) {
  const owner = body && typeof body.ownerId === 'string' ? db.findById('legalOwners', body.ownerId, userId) : null;
  if (!owner || (Array.isArray(owner.roles) && !owner.roles.includes('owner'))) return { error: 'Titular legal no encontrado' };
  const startDate = body.startDate || new Date().toISOString().slice(0, 10);
  const endDate = body.endDate || null;
  if (!validDate(startDate, false) || !validDate(endDate) || (endDate && endDate < startDate)) return { error: 'El período de titularidad no es válido' };
  if (body.percentage !== undefined && body.percentage !== null && (typeof body.percentage !== 'number' || !Number.isFinite(body.percentage) || body.percentage < 0 || body.percentage > 100)) return { error: 'El porcentaje debe estar entre 0 y 100' };
  if (body.notes !== undefined && !boundedString(body.notes, 2000)) return { error: 'Las notas de titularidad no son válidas' };
  return { value: { ownerId: body.ownerId, startDate, endDate, percentage: body.percentage == null ? null : body.percentage, notes: body.notes || '' } };
}

function ownershipsForAsset(db, userId, assetId) {
  return db.findAll('assetOwnerships', userId).filter(record => record.assetId === assetId).map(record => ({
    ...record,
    owner: db.findById('legalOwners', record.ownerId, userId)
  }));
}

function assetResponse(db, userId, asset) {
  const described = assetForm.describe(db, userId, asset);
  return {
    ...asset,
    age: ageFor(asset, ledger.localDateForUser(db, userId)),
    ownerships: ownershipsForAsset(db, userId, asset.id),
    ...described,
    activeDeclarationId: described.declaration ? described.declaration.id : null,
    statusHistory: db.findAll('assetStatusHistory', userId).filter(event => event.assetId === asset.id).sort((a, b) => a.changedAt.localeCompare(b.changedAt))
  };
}

function matchesFilter(asset, query, owners, assetOwnerships) {
  const ownerIds = assetOwnerships.filter(item => item.assetId === asset.id).map(item => item.ownerId);
  const locationText = [asset.location, asset.address, asset.locality, asset.province, asset.country].join(' ').toLocaleLowerCase();
  const ownerNames = owners.filter(owner => ownerIds.includes(owner.id)).map(owner => owner.name.toLocaleLowerCase()).join(' ');
  const searchText = [asset.name, asset.description, asset.subtype, asset.propertyType, asset.status, asset.usageStatus, asset.plate, asset.brand, locationText, ownerNames].join(' ').toLocaleLowerCase();
  return (!query.q || searchText.includes(query.q.toLocaleLowerCase()))
    && (!query.type || asset.type === query.type)
    && (!query.ownerId || ownerIds.includes(query.ownerId))
    && (!query.status || asset.status === query.status)
    && (!query.usage || asset.usageStatus === query.usage)
    // "No alquilado" covers every asset without an active rental (movables, usufruct or no condition yet).
    && (!query.condition || (query.condition === 'not_rented' ? asset.condition !== 'rented' : asset.condition === query.condition))
    && (!query.propertyKind || asset.propertyKind === query.propertyKind)
    && (!query.location || locationText.includes(query.location.toLocaleLowerCase()));
}

// User-defined card order: assets with an `order` first (ascending), then the rest in creation order.
function sortByOrder(assets) {
  return assets
    .map((asset, index) => ({ asset, index, ordered: Number.isFinite(asset.order) }))
    .sort((a, b) => (a.ordered === b.ordered ? 0 : a.ordered ? -1 : 1)
      || (a.ordered ? a.asset.order - b.asset.order : 0)
      || a.index - b.index)
    .map(item => item.asset);
}

// Reorders the given ids (possibly a filtered subset): they keep the slots they occupy in the full
// list, refilled in the new sequence; every asset is then renumbered 0..n-1.
router.put('/order', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const ids = req.body && req.body.ids;
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) {
    return res.status(400).json({ error: 'Enviá la lista de bienes a ordenar' });
  }
  const full = sortByOrder(db.findAll('assets', userId));
  const known = new Set(full.map(asset => asset.id));
  if (ids.some(id => !known.has(id))) return res.status(400).json({ error: 'Bien no encontrado' });
  const moving = new Set(ids);
  const queue = ids.map(id => full.find(asset => asset.id === id));
  const next = full.map(asset => (moving.has(asset.id) ? queue.shift() : asset)).map((asset, order) => ({ ...asset, order }));
  db.replace('assets', userId, next);
  res.json({ ids: next.map(asset => asset.id) });
});

router.get('/', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const filters = {
    q: String(req.query.q || '').trim(), type: req.query.type, ownerId: req.query.ownerId,
    status: req.query.status, usage: req.query.usage, condition: req.query.condition, propertyKind: req.query.propertyKind, location: String(req.query.location || '').trim()
  };
  const assets = sortByOrder(db.findAll('assets', userId));
  const owners = db.findAll('legalOwners', userId);
  const ownerships = db.findAll('assetOwnerships', userId);
  const today = ledger.localDateForUser(db, userId);
  res.json(assets.filter(asset => matchesFilter(asset, filters, owners, ownerships)).map(asset => ({
    ...asset,
    age: ageFor(asset, today),
    owners: ownershipsForAsset(db, userId, asset.id).filter(record => !record.endDate).map(record => record.owner).filter(Boolean),
    // "Vigente": a declaration with at least one active modality (`condition` alone can be usufruct).
    activeDeclarationId: asset.type === 'immovable' ? (rentalDeclarations.activeDeclarationFor(db, userId, asset.id)?.id || null) : null
  })));
});

router.post('/', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const parsed = validateAsset(req.body || {}, null, db, userId);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const ownershipInputs = req.body.ownerships === undefined ? [] : req.body.ownerships;
  if (!Array.isArray(ownershipInputs)) return res.status(400).json({ error: 'Los titulares deben ser una lista' });
  const ownershipRecords = [];
  for (const item of ownershipInputs) {
    const ownership = validateOwnership(item, db, userId);
    if (ownership.error) return res.status(400).json({ error: ownership.error });
    ownershipRecords.push(ownership.value);
  }
  const overlap = validateOwnershipSet(ownershipRecords);
  if (overlap.error) return res.status(400).json({ error: overlap.error });
  const asset = db.create('assets', parsed.value, userId);
  ownershipRecords.forEach(record => db.create('assetOwnerships', { ...record, assetId: asset.id }, userId));
  db.create('assetStatusHistory', { assetId: asset.id, status: asset.status, changedAt: asset.createdAt, notes: 'Estado inicial' }, userId);
  res.status(201).json(assetResponse(db, userId, asset));
});

function saveForm(req, res, existing) {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const parsed = assetForm.validate(db, userId, req.body, existing, validateAsset);
  if (parsed.error) return res.status(parsed.status || 400).json({ error: parsed.error });
  let asset;
  try {
    asset = assetForm.apply(db, userId, existing, parsed.value);
  } catch (error) {
    db.clearCache();
    return res.status(500).json({ error: 'No se pudo guardar el bien' });
  }
  return res.status(existing ? 200 : 201).json(assetResponse(db, userId, asset));
}

router.post('/form', (req, res) => saveForm(req, res, null));

function requireSecretary(req, res, next) {
  const userId = req.session.userId;
  if (!secretary.allowed(userId) || !req.app.locals.db.findUserById(userId)) {
    return res.status(403).json({ error: 'Secretario virtual no está habilitado para esta cuenta.' });
  }
  next();
}

router.get('/secretary-options', requireSecretary, (req, res) => {
  res.set('Cache-Control', 'no-store').json(secretaryAssets.choices(req.app.locals.db, req.session.userId));
});

router.post('/secretary-preview', requireSecretary, (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const draft = secretaryAssets.preview(db, userId, req.body);
  if (draft.error) return res.status(draft.status || 400).json({ error: draft.error });
  const parsed = assetForm.validate(db, userId, draft.payload, null, validateAsset);
  if (parsed.error) return res.status(parsed.status || 400).json({ error: parsed.error });
  const input = { name: draft.details.name, location: draft.details.location, propertyKind: draft.payload.asset.propertyKind, ownerId: draft.payload.owners[0].ownerId, details: draft.details.extra };
  const proposalId = secretaryAssets.remember(req.sessionID, userId, input, draft);
  res.set('Cache-Control', 'no-store').json({ proposalId, details: draft.details });
});

router.post('/secretary-confirm', requireSecretary, (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const ticket = secretaryAssets.find(req.sessionID, userId, req.body?.proposalId);
  if (req.body?.confirmed !== true || !ticket) {
    return res.status(409).json({ error: 'La propuesta ya no está disponible. Revisá el inmueble y confirmalo de nuevo.' });
  }
  res.locals.activityMeta = { actor: 'secretary' };
  if (ticket.result) {
    if (!db.findById('assets', ticket.result.id, userId)) return res.status(409).json({ error: 'El inmueble de esa propuesta ya no está disponible.' });
    return res.json({ ...ticket.result, replayed: true });
  }
  const draft = secretaryAssets.preview(db, userId, ticket.input);
  if (draft.error || JSON.stringify(draft.details) !== JSON.stringify(ticket.details)) {
    return res.status(409).json({ error: draft.error || 'Los datos cambiaron. Revisá la propuesta antes de confirmar.' });
  }
  const parsed = assetForm.validate(db, userId, draft.payload, null, validateAsset);
  if (parsed.error) return res.status(parsed.status || 400).json({ error: parsed.error });
  let asset;
  try { asset = assetForm.apply(db, userId, null, parsed.value); }
  catch { db.clearCache(); return res.status(500).json({ error: 'No se pudo guardar el inmueble.' }); }
  res.locals.activityMeta.undo = { type: 'asset.secretary-create', assetId: asset.id, snapshot: secretaryAssets.snapshot(db, userId, asset.id) };
  ticket.result = { id: asset.id, name: asset.name };
  return res.status(201).json(ticket.result);
});

router.post('/secretary-discard', requireSecretary, (req, res) => {
  secretaryAssets.discard(req.sessionID, req.session.userId, req.body?.proposalId);
  res.json({ ok: true });
});

router.put('/:id/form', (req, res) => {
  const asset = req.app.locals.db.findById('assets', req.params.id, req.session.userId);
  if (!asset) return res.status(404).json({ error: 'Bien no encontrado' });
  return saveForm(req, res, asset);
});

router.get('/:id', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const asset = db.findById('assets', req.params.id, userId);
  if (!asset) return res.status(404).json({ error: 'Bien no encontrado' });
  res.json(assetResponse(db, userId, asset));
});

router.get('/:id/economics', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const asset = db.findById('assets', req.params.id, userId);
  if (!asset) return res.status(404).json({ error: 'Bien no encontrado' });
  const result = economicOverview.assetEconomics(db, userId, asset, {
    period: req.query.period || 'acquisition', month: req.query.month,
    year: req.query.year, from: req.query.from, to: req.query.to
  });
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result);
});

router.get('/:id/monthly-view', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const asset = db.findById('assets', req.params.id, userId);
  if (!asset) return res.status(404).json({ error: 'Bien no encontrado' });
  const result = economicOverview.monthlyView(db, userId, asset, { from: req.query.from, to: req.query.to });
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result);
});

router.get('/:id/obligation-history', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const asset = db.findById('assets', req.params.id, userId);
  if (!asset) return res.status(404).json({ error: 'Bien no encontrado' });
  res.json(economicOverview.obligationHistory(db, userId, asset));
});

router.get('/:id/history', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const asset = db.findById('assets', req.params.id, userId);
  if (!asset) return res.status(404).json({ error: 'Bien no encontrado' });
  const { year, month, from, to } = req.query;
  const result = assetHistory.build(db, userId, asset, { year, month, from, to });
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json(result.value);
});

router.get('/:id/file', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const asset = db.findById('assets', req.params.id, userId);
  if (!asset) return res.status(404).json({ error: 'Bien no encontrado' });
  const horizon = assetFile.parseHorizon(req.query.horizonDays);
  if (horizon.error) return res.status(400).json({ error: horizon.error });
  res.json(assetFile.build(db, userId, asset, { horizonDays: horizon.value }));
});

router.put('/:id', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const asset = db.findById('assets', req.params.id, userId);
  if (!asset) return res.status(404).json({ error: 'Bien no encontrado' });
  const parsed = validateAsset(req.body || {}, asset, db, userId);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const updated = db.update('assets', asset.id, parsed.value, userId);
  if (updated.status !== asset.status) {
    db.create('assetStatusHistory', { assetId: asset.id, status: updated.status, changedAt: new Date().toISOString(), notes: req.body.statusNotes || '' }, userId);
  }
  res.json(assetResponse(db, userId, updated));
});

router.post('/:id/ownerships', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const asset = db.findById('assets', req.params.id, userId);
  if (!asset) return res.status(404).json({ error: 'Bien no encontrado' });
  const parsed = validateOwnership(req.body || {}, db, userId);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const existing = ownershipsForAsset(db, userId, asset.id);
  const overlap = validateOwnershipSet([...existing, parsed.value]);
  if (overlap.error) return res.status(400).json({ error: overlap.error });
  const record = db.create('assetOwnerships', { ...parsed.value, assetId: asset.id }, userId);
  res.status(201).json({ ...record, owner: db.findById('legalOwners', record.ownerId, userId) });
});

router.patch('/:id/ownerships/:ownershipId', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const asset = db.findById('assets', req.params.id, userId);
  if (!asset) return res.status(404).json({ error: 'Bien no encontrado' });
  const ownership = db.findById('assetOwnerships', req.params.ownershipId, userId);
  if (!ownership || ownership.assetId !== asset.id) return res.status(404).json({ error: 'Período de titularidad no encontrado' });
  if (ownership.endDate) return res.status(409).json({ error: 'El período de titularidad ya está cerrado' });
  const endDate = req.body.endDate;
  if (!validDate(endDate, false) || endDate < ownership.startDate) return res.status(400).json({ error: 'La fecha de finalización no es válida' });
  res.json(db.update('assetOwnerships', ownership.id, { endDate }, userId));
});

// Collections that make an asset undeletable, grouped under the Spanish label shown in the 409 reason.
const DELETE_REFERENCES = [
  ['transactions', 'movimientos', item => item.assetId],
  ['movementAllocations', 'movimientos', item => item.assetId],
  ['obligations', 'obligaciones', item => item.assetId],
  ['obligationResolutions', 'obligaciones', item => item.assetId],
  ['rentalContracts', 'alquileres', item => item.assetId],
  ['rentalDeclarations', 'alquileres', item => item.assetId],
  ['documents', 'documentos', item => item.assetId],
  ['wealthNotes', 'notas', item => (item.targetType === 'asset' ? item.targetId : null)],
  ['recoverableExpenseClaims', 'gastos a recuperar', item => item.assetId],
  ['creditCardInstallmentPlans', 'planes de cuotas', item => item.assetId]
];
// Rows owned by the asset itself: removed together with it.
const DELETE_CASCADE = ['assetOwnerships', 'assetStatusHistory'];

function deleteAsset(req, res) {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const asset = db.findById('assets', req.params.id, userId);
  if (!asset) return res.status(404).json({ error: 'Bien no encontrado' });
  const references = DELETE_REFERENCES
    .map(([collection, label, assetOf]) => ({ collection, label, count: db.findAll(collection, userId).filter(item => assetOf(item) === asset.id).length }))
    .filter(item => item.count > 0);
  if (references.length) {
    const labels = [...new Set(references.map(item => item.label))];
    return res.status(409).json({ error: `No se puede eliminar el bien porque tiene ${labels.join(', ')} asociados`, references });
  }
  const touched = ['assets', ...DELETE_CASCADE];
  const snapshots = touched.map(collection => [collection, db.findAll(collection, userId)]);
  try {
    snapshots.forEach(([collection, rows]) => {
      db.replace(collection, userId, rows.filter(item => (collection === 'assets' ? item.id : item.assetId) !== asset.id));
    });
  } catch (error) {
    snapshots.forEach(([collection, rows]) => { try { db.replace(collection, userId, rows); } catch { /* best effort */ } });
    db.clearCache();
    return res.status(500).json({ error: 'No se pudo eliminar el bien' });
  }
  res.json({ ok: true });
}

function undoSecretaryAsset(req, res) {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!reason || reason.length > 500) return res.status(400).json({ error: 'Indicá el motivo (hasta 500 caracteres)' });
  const entry = db.findAll('activityLogs', userId).find(item =>
    item.actor === 'secretary' && item.outcome === 'success' && item.undo?.type === 'asset.secretary-create' && item.undo.assetId === req.params.id);
  if (!entry || !secretaryAssets.canUndo(db, userId, entry.undo)) {
    return res.status(409).json({ error: 'No se puede deshacer el alta. El inmueble cambió o ya no está disponible.' });
  }
  res.locals.activityNote = reason;
  return deleteAsset(req, res);
}

router.post('/:id/secretary-undo', requireSecretary, undoSecretaryAsset);
router.post('/:id/secretary-chat-undo', requireSecretary, (req, res) => {
  res.locals.activityMeta = { actor: 'secretary' };
  return undoSecretaryAsset(req, res);
});

router.delete('/:id', deleteAsset);

module.exports = router;

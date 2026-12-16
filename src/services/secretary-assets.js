const crypto = require('node:crypto');
const assetKinds = require('./asset-kinds');
const { createProposalStore } = require('./secretary-proposals');
const propertyFields = require('../../public/js/components/secretaryAssetFields');

const proposals = createProposalStore();

function choices(db, userId) {
  return {
    kinds: [...assetKinds.BUILT_IN, ...assetKinds.list(db, userId).map(item => [item.key, item.name])]
      .map(([id, label]) => ({ id, label })),
    owners: db.findAll('legalOwners', userId).filter(owner => (owner.roles || ['owner']).includes('owner'))
      .map(owner => ({ id: owner.id, label: owner.name })).sort((a, b) => a.label.localeCompare(b.label, 'es')),
    sampleAllowed: db.findUserById(userId)?.nombre === 'prueba123'
  };
}

function preview(db, userId, input) {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  const location = typeof input?.location === 'string' ? input.location.trim() : '';
  if (!name || name.length > 160 || location.length > 300) return { error: 'Revisá el título y la ubicación del inmueble.' };
  const kind = [...assetKinds.BUILT_IN, ...assetKinds.list(db, userId).map(item => [item.key, item.name])]
    .find(([key]) => key === input.propertyKind);
  if (!kind) return { error: 'Elegí un tipo de inmueble.' };
  const owner = typeof input.ownerId === 'string' && db.findById('legalOwners', input.ownerId, userId);
  if (!owner || !(owner.roles || ['owner']).includes('owner')) return { error: 'Elegí un titular válido.' };
  if (db.findAll('assets', userId).some(item => item.type === 'immovable' && assetKinds.normalize(item.name) === assetKinds.normalize(name))) {
    return { status: 409, error: 'Ya hay un inmueble con ese nombre. Revisalo en Bienes antes de crear otro.' };
  }
  const extra = Object.fromEntries(Object.keys(propertyFields).filter(key => input.details?.[key] != null).map(key => [key, input.details[key]]));
  return {
    details: { name, propertyKind: kind[1], owner: owner.name, location, ...(Object.keys(extra).length ? { extra } : {}) },
    payload: { asset: { type: 'immovable', name, propertyKind: kind[0], location, ...extra }, owners: [{ ownerId: owner.id }] }
  };
}

function remember(sessionId, userId, input, draft) {
  return proposals.remember(sessionId, userId, { input, details: draft.details });
}

function snapshot(db, userId, assetId) {
  const asset = db.findById('assets', assetId, userId);
  if (!asset) return null;
  // Sorting by ID keeps the snapshot stable even if collection order changes.
  const rows = collection => db.findAll(collection, userId).filter(item => item.assetId === assetId).sort((a, b) => a.id.localeCompare(b.id));
  return crypto.createHash('sha256').update(JSON.stringify([asset, rows('assetOwnerships'), rows('assetStatusHistory')])).digest('hex');
}

function canUndo(db, userId, undo) {
  return Boolean(undo?.snapshot && snapshot(db, userId, undo.assetId) === undo.snapshot);
}

module.exports = { choices, preview, remember, find: proposals.find.bind(proposals), discard: proposals.discard.bind(proposals), snapshot, canUndo };

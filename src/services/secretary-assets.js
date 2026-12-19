// Undo of the assets the former Secretary created (kept so old entries in Logs can still be undone).
const crypto = require('node:crypto');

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

module.exports = { snapshot, canUndo };

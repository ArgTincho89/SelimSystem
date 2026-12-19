'use strict';

// Read-only lookups for the Secretary agent. Rows are short Spanish lines without internal ids: the agent plans with
// names and the screen resolves them. Anything that could lazily generate records reads through alerts.readOnlyView.
const alerts = require('./alerts');
const ledger = require('./account-ledger');
const secretaryRent = require('./secretary-rent');
const { formatDisplayDate } = require('../utils/date-format');

const MAX_ROWS = 40;
const KINDS = ['bienes', 'personas', 'cuentas', 'categorias', 'obligaciones', 'alquileres_pendientes', 'movimientos', 'avisos'];
const norm = text => String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const money = (amount, currency) => `${currency || 'ARS'} ${new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(Number(amount) || 0)}`;
const ROLE = { owner: 'titular', tenant: 'inquilino', provider: 'proveedor' };

function today(db, userId) {
  return ledger.localDateForUser(db, userId);
}

function assets(db, userId) {
  const owners = new Map(db.findAll('legalOwners', userId).map(item => [item.id, item.name]));
  const now = today(db, userId);
  const holders = assetId => db.findAll('assetOwnerships', userId)
    .filter(item => item.assetId === assetId && (!item.endDate || item.endDate >= now))
    .map(item => owners.get(item.ownerId)).filter(Boolean);
  const declarations = db.findAll('rentalDeclarations', userId).filter(item => !item.endedAt);
  return db.findAll('assets', userId).map(asset => {
    const rented = declarations.find(item => item.assetId === asset.id);
    const tenants = rented ? (rented.tenantIds || []).map(id => owners.get(id)).filter(Boolean) : [];
    return [
      asset.name,
      asset.type === 'immovable' ? `inmueble${asset.propertyKind ? ` (${asset.propertyKind})` : ''}` : 'vehículo',
      asset.location ? `en ${asset.location}` : '',
      `titular: ${holders(asset.id).join(', ') || 'sin titular'}`,
      rented ? `alquilado a ${tenants.join(', ') || 'inquilino'}` : 'sin alquiler vigente'
    ].filter(Boolean).join(' · ');
  });
}

function people(db, userId) {
  return db.findAll('legalOwners', userId).map(item =>
    `${item.name} · ${(item.roles || ['owner']).map(role => ROLE[role] || role).join(', ')}`);
}

function accounts(db, userId) {
  const all = db.findAll('accounts', userId);
  const names = new Map(all.map(item => [item.id, item.nombre]));
  return all.filter(item => item.activo !== false).map(item =>
    `${item.nombre} · ${item.currency}${item.parentId ? ` · sub-cuenta de ${names.get(item.parentId) || '?'}` : ''}${item.primary ? ' · principal' : ''}`);
}

function categories(db, userId) {
  const all = db.findAll('categories', userId);
  const names = new Map(all.map(item => [item.id, item.nombre]));
  return all.map(item => `${item.nombre}${item.parentId ? ` (dentro de ${names.get(item.parentId) || '?'})` : ''}`);
}

function obligations(db, userId) {
  const assetNames = new Map(db.findAll('assets', userId).map(item => [item.id, item.name]));
  return db.findAll('obligations', userId).filter(item => item.status !== 'cancelled').map(item => [
    item.title,
    item.assetId ? `de ${assetNames.get(item.assetId) || 'bien'}` : 'sin bien',
    item.estimatedAmount != null ? `estimado ${money(item.estimatedAmount, item.currencyCode)}` : '',
    item.recurrenceFrequency ? `frecuencia ${item.recurrenceFrequency}` : '',
    `paga: ${item.responsibilityType === 'tenant' ? 'inquilino' : 'titular'}`
  ].filter(Boolean).join(' · '));
}

function pendingRents(db, userId) {
  const { rows, period } = secretaryRent.currentMonth(db, userId);
  return rows.map(row => `${row.assetName || 'Sin bien'} · ${row.modality} · mes ${period} · vence ${formatDisplayDate(row.date)} · pendiente ${money(row.remainingAmount, row.currencyCode)}`);
}

function movements(db, userId, month) {
  const period = /^\d{4}-\d{2}$/.test(month || '') ? month : today(db, userId).slice(0, 7);
  const accountNames = new Map(db.findAll('accounts', userId).map(item => [item.id, item.nombre]));
  const categoryNames = new Map(db.findAll('categories', userId).map(item => [item.id, item.nombre]));
  const kind = { expense: 'gasto', income: 'ingreso', refund: 'reembolso' };
  return ledger.getMonthMovements(db, userId, db.findAll('transactions', userId), period)
    .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)))
    .map(item => [formatDisplayDate(item.fecha), kind[item.tipo] || item.tipo, money(item.monto, item.currencyCode), item.titulo || '',
      categoryNames.get(item.categoryId) || '', accountNames.get(item.accountId) || ''].filter(Boolean).join(' · '));
}

function notices(db, userId) {
  return alerts.list(db, userId, { limit: MAX_ROWS }).map(item =>
    `${formatDisplayDate(item.date)} · ${[item.title, item.message].filter(Boolean).join(': ')}`);
}

// Returns { total, rows } with at most MAX_ROWS rows, filtered by an optional text.
function consult(db, userId, { what, text, month } = {}) {
  const load = {
    bienes: () => assets(db, userId),
    personas: () => people(db, userId),
    cuentas: () => accounts(db, userId),
    categorias: () => categories(db, userId),
    obligaciones: () => obligations(db, userId),
    alquileres_pendientes: () => pendingRents(db, userId),
    movimientos: () => movements(db, userId, month),
    avisos: () => notices(db, userId)
  }[what];
  if (!load) return { error: `Consulta desconocida. Opciones: ${KINDS.join(', ')}.` };
  const words = norm(text).split(/\s+/).filter(word => word.length > 1);
  const rows = load().filter(row => words.every(word => norm(row).includes(word)));
  return { total: rows.length, rows: rows.slice(0, MAX_ROWS) };
}

module.exports = { consult, KINDS, MAX_ROWS };

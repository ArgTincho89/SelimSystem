const ledger = require('./account-ledger');
const { readOnlyView } = require('./alerts');
const rentals = require('./rentals');
const collections = require('./rent-collections');
const { lastDayOf } = require('./rent-schedule');
const { createProposalStore } = require('./secretary-proposals');

const proposals = createProposalStore();

function currentMonth(db, userId, view = readOnlyView(db)) {
  const today = ledger.localDateForUser(db, userId);
  const period = today.slice(0, 7);
  const end = lastDayOf(period);
  const contracts = db.findAll('rentalContracts', userId).filter(contract => ['active', 'ended'].includes(contract.status));
  const occurrences = contracts.flatMap(contract => rentals.generateOccurrences(view, userId, contract,
    contract.status === 'ended' && contract.endDate && contract.endDate < end ? contract.endDate : end)
    .filter(row => row.date.startsWith(period + '-') && (!contract.endDate || row.date <= contract.endDate)));
  const months = rentals.monthViews(occurrences, today, { byCalendarMonth: true });
  const rows = months.flatMap(month => month.parts.filter(part => part.remainingMinor > 0).map(part => ({
    ...part, monthKey: month.key, assetId: month.assetId, assetName: db.findById('assets', month.assetId, userId)?.name || null
  })));
  const currencies = [...new Set(rows.map(row => row.currencyCode))].sort();
  const accounts = db.findAll('accounts', userId).filter(account => account.activo && currencies.includes(account.currency))
    .map(account => ({ id: account.id, label: account.nombre, currency: account.currency }));
  return { today, period, rows, currencies, accounts };
}

function preview(db, userId, input) {
  const view = readOnlyView(db);
  const overview = currentMonth(db, userId, view);
  const { today, period, rows, accounts, currencies } = overview;
  if (input?.period !== period) return { status: 409, error: 'Cambió el mes. Volvé a consultar los alquileres pendientes.' };
  if (!rows.length) return { status: 409, error: 'No quedan alquileres con saldo pendiente de este mes.' };
  if (rows.some(row => !row.assetName)) {
    return { status: 409, error: 'Hay vencimientos sin un bien asociado. Revisá Períodos antes de registrar todos.' };
  }
  if (!rentals.validDate(input.date) || input.date > today) return { error: 'Indicá una fecha de cobro válida, sin adelantarla.' };
  if (!['Transferencia', 'Efectivo'].includes(input.method)) return { error: 'Para registrar juntos, elegí Efectivo o Transferencia. Si hubo otros medios, revisá los cobros por separado.' };
  const byCurrency = new Map(currencies.map(currency => [
    currency, accounts.find(account => account.currency === currency && account.id === input.accounts?.[currency])
  ]));
  if ([...byCurrency.values()].some(account => !account)) return { error: 'Elegí una cuenta activa para cada moneda.' };
  const groups = new Map();
  const details = [];
  const projected = [];
  const occurrenceKeys = new Map();
  for (const row of rows.sort((a, b) => a.assetName.localeCompare(b.assetName, 'es') || a.monthKey.localeCompare(b.monthKey) || a.date.localeCompare(b.date) || a.occurrenceId.localeCompare(b.occurrenceId))) {
    const account = byCurrency.get(row.currencyCode);
    const line = { occurrenceId: row.occurrenceId, amount: row.remainingAmount, accountId: account.id, date: input.date, method: input.method };
    const checked = collections.validateLine(view, userId, line, today);
    if (checked.error) return checked;
    if (!groups.has(row.monthKey)) groups.set(row.monthKey, []);
    const group = groups.get(row.monthKey);
    if (group.some(item => item.modality === row.modality)) {
      return { status: 409, error: 'Hay modalidades repetidas dentro de un alquiler. Revisá Períodos antes de cobrar el mes.' };
    }
    group.push({ line, modality: row.modality });
    const occurrence = view.findById('rentOccurrences', row.occurrenceId, userId);
    occurrenceKeys.set(occurrence.id, occurrence.generationKey || occurrence.id);
    if (row.occurrenceId.startsWith('virtual:')) {
      projected.push({ id: occurrence.id, generationKey: occurrence.generationKey, contractId: occurrence.contractId, date: occurrence.date });
    }
    const { mirror, clasificacion, ivaPercent, ivaApplies } = checked.value;
    details.push({
      assetId: row.assetId, assetName: row.assetName, modality: row.modality, dueDate: row.date,
      amount: row.remainingAmount, currency: row.currencyCode, account: account.label, clasificacion, ivaPercent: ivaApplies ? ivaPercent : null,
      mirror: mirror ? { account: mirror.account.nombre, accountId: mirror.account.id, tenant: mirror.tenant.name } : null
    });
  }
  const linesByGroup = [...groups.values()].map(lines => lines.map(item => item.line));
  // Standard screen navigation may persist a projected date between review and confirmation.
  const fingerprint = JSON.stringify([details, linesByGroup.map(lines => lines.map(line => ({
    ...line, occurrenceId: occurrenceKeys.get(line.occurrenceId)
  })))]);
  return { details, projected, groups: linesByGroup, fingerprint };
}

function resolveGroups(db, userId, prepared, proposalId) {
  const realIds = new Map();
  const throughByContract = new Map();
  for (const row of prepared.projected) {
    if (row.date > (throughByContract.get(row.contractId) || '')) throughByContract.set(row.contractId, row.date);
  }
  for (const [contractId, through] of throughByContract) {
    const contract = db.findById('rentalContracts', contractId, userId);
    rentals.generateOccurrences(db, userId, contract, through);
    const stored = db.findAll('rentOccurrences', userId).filter(row => row.contractId === contractId && !row.cancelled);
    for (const row of prepared.projected.filter(row => row.contractId === contractId)) {
      const match = stored.find(item => item.generationKey === row.generationKey && item.date === row.date);
      if (!match) throw new Error('Projected occurrence could not be resolved');
      realIds.set(row.id, match.id);
    }
  }
  return prepared.groups.map((lines, index) => ({
    idempotencyKey: `secretary-${proposalId}-${index}`,
    lines: lines.map(line => ({ ...line, occurrenceId: realIds.get(line.occurrenceId) || line.occurrenceId }))
  }));
}

function remember(sessionId, userId, input, prepared) {
  return proposals.remember(sessionId, userId, { input, prepared });
}

module.exports = { currentMonth, preview, resolveGroups, remember, find: proposals.find.bind(proposals), discard: proposals.discard.bind(proposals) };

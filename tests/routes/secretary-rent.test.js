const { setupRentFixture } = require('../helpers/rent-fixture');
const { cleanupTestDb } = require('../helpers/setup');
const ledger = require('../../src/services/account-ledger');

describe('Secretary current-calendar-month rent batch', () => {
  let f, input;
  const previous = process.env.SECRETARY_USER_IDS;
  const list = collection => f.db.findAll(collection, f.userId);
  const proposal = async () => f.agent.post('/api/rentals/secretary-collect-preview').send(input);
  const confirm = (proposalId, confirmed = true) => f.agent.post('/api/rentals/secretary-collect-confirm').send({ proposalId, confirmed });

  beforeEach(async () => {
    f = await setupRentFixture('secretary-current-rent');
    process.env.SECRETARY_USER_IDS = f.userId;
    const today = ledger.localDateForUser(f.db, f.userId);
    const period = today.slice(0, 7);
    const other = await f.agent.post('/api/assets').send({ type: 'immovable', name: 'Casa Norte' });
    expect(other.status).toBe(201);
    await f.createContract({ startDate: `${period}-01`, endDate: null });
    await f.createContract({ assetId: other.body.id, startDate: `${period}-01`, endDate: null, initialRent: 25000 });
    input = { date: today, period, accounts: { ARS: f.accountId }, method: 'Transferencia' };
  });

  afterAll(() => {
    if (previous === undefined) delete process.env.SECRETARY_USER_IDS;
    else process.env.SECRETARY_USER_IDS = previous;
    cleanupTestDb();
  });

  it('reads and previews without writes, confirms both declarations once and attaches separate undo entries', async () => {
    const initial = list('rentOccurrences');
    expect((await f.other.get('/api/rentals/secretary-month')).status).toBe(403);
    expect((await f.agent.get('/api/rentals/secretary-month')).body).toMatchObject({ period: input.period, count: 2, currencies: ['ARS'] });
    const preview = await proposal();
    expect(preview.status).toBe(200);
    expect(preview.body.details.map(row => [row.assetName, row.amount, row.account])).toEqual([
      ['Casa Centro', 100000, 'Rent ARS'], ['Casa Norte', 25000, 'Rent ARS']
    ]);
    expect(list('rentOccurrences')).toEqual(initial);
    expect(list('transactions')).toHaveLength(0);

    expect((await confirm(preview.body.proposalId, false)).status).toBe(409);
    expect(list('transactions')).toHaveLength(0);
    const result = await confirm(preview.body.proposalId);
    expect(result.status).toBe(201);
    expect(result.body.groups.map(group => group.assetName)).toEqual(['Casa Centro', 'Casa Norte']);
    expect((await confirm(preview.body.proposalId)).body).toMatchObject({ ...result.body, replayed: true });
    expect(list('transactions')).toHaveLength(2);
    const entries = list('activityLogs').filter(log => log.actor === 'secretary' && log.outcome === 'success');
    expect(entries.map(entry => entry.undo.collectionId)).toEqual(result.body.groups.map(group => group.id));
    const undo = await f.agent.post(`/api/rentals/collections/${result.body.groups[0].id}/reverse`).send({ reason: 'Test only' });
    expect(undo.status).toBe(200);
    expect(list('transactions')).toHaveLength(1);
    const chatUndoPath = `/api/rentals/collections/${result.body.groups[1].id}/secretary-undo`;
    const receipt = f.db.create('documents', { transactionId: list('transactions')[0].id }, f.userId);
    expect((await f.agent.post(chatUndoPath).send({ reason: 'Chat test' })).status).toBe(409);
    expect(list('transactions')).toHaveLength(1);
    f.db.remove('documents', receipt.id, f.userId);
    const chatUndo = await f.agent.post(chatUndoPath).send({ reason: 'Chat test' });
    expect(chatUndo.status).toBe(200);
    expect(chatUndo.body.pending).toEqual([{ amount: 25000, modality: 'locacion', date: `${input.period}-01`, currency: 'ARS' }]);
    expect(list('transactions')).toHaveLength(0);
    expect(list('activityLogs')).toEqual(expect.arrayContaining([
      expect.objectContaining({ actor: 'user', action: 'rental.collection-undo' }),
      expect.objectContaining({ actor: 'secretary', action: 'rental.secretary-undo' })
    ]));
  });

  it('rejects an invalidated proposal if the account changes or the user cancels', async () => {
    const first = await proposal();
    f.db.update('accounts', f.accountId, { nombre: 'Changed' }, f.userId);
    expect((await confirm(first.body.proposalId)).status).toBe(409);
    const second = await proposal();
    expect((await f.agent.post('/api/rentals/secretary-collect-discard').send({ proposalId: second.body.proposalId })).status).toBe(200);
    expect((await confirm(second.body.proposalId)).status).toBe(409);
    expect(list('transactions')).toHaveLength(0);
  });

  it('keeps separate receiving accounts and amounts when the month has different currencies', async () => {
    const asset = await f.agent.post('/api/assets').send({ type: 'immovable', name: 'Casa Oeste' });
    expect(asset.status).toBe(201);
    const account = await f.agent.post('/api/accounts').send({ name: 'Rent USD', currency: 'USD' });
    expect(account.status).toBe(201);
    await f.createContract({ assetId: asset.body.id, currencyCode: 'USD', startDate: `${input.period}-01`, endDate: null, initialRent: 280 });
    expect((await proposal()).status).toBe(400);
    input.accounts.USD = account.body.id;
    const preview = await proposal();
    expect(preview.status).toBe(200);
    expect(preview.body.details.map(row => [row.currency, row.amount, row.account])).toEqual([
      ['ARS', 100000, 'Rent ARS'], ['ARS', 25000, 'Rent ARS'], ['USD', 280, 'Rent USD']
    ]);
    expect((await confirm(preview.body.proposalId)).status).toBe(201);
    expect(list('transactions').find(row => row.currencyCode === 'USD')).toMatchObject({ accountId: account.body.id, amountMinor: 28000 });
  });

  it('records approved due dates of the same month even if they are still projections', async () => {
    const initial = list('rentOccurrences').filter(row => row.date.startsWith(input.period));
    initial.forEach(row => f.db.remove('rentOccurrences', row.id, f.userId));
    const preview = await proposal();
    expect(preview.status).toBe(200);
    expect(list('rentOccurrences').some(row => row.date.startsWith(input.period))).toBe(false);
    const result = await confirm(preview.body.proposalId);
    expect(result.status).toBe(201);
    expect(list('rentOccurrences').filter(row => row.date.startsWith(input.period))).toHaveLength(2);
    expect(result.body.groups[0].lines).toEqual([{ amount: 100000, currency: 'ARS', account: 'Rent ARS', modality: 'locacion' }]);
    expect(list('rentCollectionAllocations').every(row => !row.occurrenceId.startsWith('virtual:'))).toBe(true);
  });

  it('rolls back the first declaration when a later declaration fails to save', async () => {
    list('rentOccurrences').filter(row => row.date.startsWith(input.period)).forEach(row => f.db.remove('rentOccurrences', row.id, f.userId));
    const occurrences = list('rentOccurrences');
    const preview = await proposal();
    expect(preview.status).toBe(200);
    const original = f.db.create.bind(f.db);
    let groups = 0;
    const spy = jest.spyOn(f.db, 'create').mockImplementation((collection, ...args) => {
      if (collection === 'rentCollectionGroups' && ++groups === 2) throw new Error('Simulated disk failure');
      return original(collection, ...args);
    });
    try {
      expect((await confirm(preview.body.proposalId)).status).toBe(500);
      ['transactions', 'rentCollections', 'rentCollectionAllocations', 'rentCollectionGroups'].forEach(collection => {
        expect(list(collection)).toHaveLength(0);
      });
      expect(list('rentOccurrences')).toEqual(occurrences);
      expect(list('activityLogs').filter(log => log.actor === 'secretary' && log.outcome === 'success')).toHaveLength(0);
    } finally { spy.mockRestore(); }
  });
});

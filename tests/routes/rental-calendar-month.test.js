const { setupRentFixture } = require('../helpers/rent-fixture');
const { cleanupTestDb } = require('../helpers/setup');

describe('Monthly rent groups across different due days', () => {
  let f;
  let declaration;
  let sequence = 0;
  const february = '2025-02';
  const part = (kind, date) => declaration.modalities.find(item => item.kind === kind).occurrences.find(item => item.date === date);
  const line = (occurrence, accountId = f.accountId) => ({ occurrenceId: occurrence.id, amount: occurrence.rentAmount, accountId });
  const collect = lines => f.agent.post('/api/rentals/collections/month').send({ idempotencyKey: `calendar-month-${++sequence}`, lines });
  const declare = async modalities => {
    const result = await f.declare(modalities);
    expect(result.status).toBe(201);
    declaration = result.body;
  };
  const declareMixed = () => declare([f.modality('locacion'), f.modality('mutuo', { startDate: '2025-01-10' })]);
  const months = async () => (await f.agent.get('/api/rentals/months').query({ assetId: f.assetId })).body.filter(item => item.period === february);
  const periods = async () => (await f.agent.get(`/api/rentals/declarations/${declaration.id}/periods`).query({ from: february, to: february })).body[0];

  beforeEach(async () => { f = await setupRentFixture('rental-calendar-month'); });
  afterAll(() => cleanupTestDb());

  it('collects an unpaid calendar month in one group with each due day and currency intact', async () => {
    await declare([
      f.modality('locacion'),
      f.modality('mutuo', { startDate: '2025-01-31', currencyCode: 'USD', amount: 500 })
    ]);
    const usd = (await f.agent.post('/api/accounts').send({ name: 'Rent USD', currency: 'USD' })).body.id;
    const first = part('locacion', '2025-02-01');
    const last = part('mutuo', '2025-02-28');
    const rows = await months();
    expect(rows).toHaveLength(1);
    const [before] = rows;
    expect(before.key).toBe((await periods()).monthKey);
    expect(before.parts.map(item => [item.occurrenceId, item.date, item.currencyCode, item.remainingAmount])).toEqual([
      [first.id, '2025-02-01', 'ARS', 121000], [last.id, '2025-02-28', 'USD', 500]
    ]);
    const registered = await collect([line(first), line(last, usd)]);
    expect(registered.status).toBe(201);
    expect(registered.body.periods).toEqual([february]);
    const [after] = await months();
    expect(after).toMatchObject({ key: before.key, status: 'collected' });
    expect(after.parts.map(item => item.remainingMinor)).toEqual([0, 0]);
  });

  it.each(['locacion', 'mutuo'])('keeps the other modality collectible after fully paying %s', async paid => {
    await declareMixed();
    const locacion = part('locacion', '2025-02-01');
    const mutuo = part('mutuo', '2025-02-10');
    const [full, pending] = paid === 'locacion' ? [locacion, mutuo] : [mutuo, locacion];
    const [before] = await months();
    const alerts = await f.agent.get('/api/alerts').query({ type: 'rent_due', limit: 200 });
    expect(alerts.body.filter(alert => alert.period === february).map(alert => [alert.date, alert.contractId, alert.monthKey]).sort()).toEqual([
      ['2025-02-01', locacion.contractId, before.key], ['2025-02-10', mutuo.contractId, before.key]
    ]);
    expect((await collect([line(full), { ...line(pending), amount: 20000 }])).status).toBe(201);
    const period = await periods();
    expect(period).toMatchObject({ monthKey: before.key, dueDate: pending.date, state: 'partial', actions: expect.arrayContaining(['collect']) });
    const [remaining] = await months();
    expect(remaining.date).toBe(pending.date);
    const [between] = require('../../src/services/rental-periods').rentPeriods(f.db, f.userId, declaration, {
      from: '2025-02-01', to: '2025-02-28', today: '2025-02-05'
    });
    expect(between.overdue).toBe(pending.date < '2025-02-05');
    expect(remaining.parts.filter(item => item.remainingMinor > 0)).toEqual([
      expect.objectContaining({ occurrenceId: pending.id, date: pending.date, remainingAmount: pending.rentAmount - 20000 })
    ]);
    expect((await collect([{ ...line(pending), amount: pending.rentAmount - 20000 }])).status).toBe(201);
    expect((await periods()).state).toBe('collected');
  });

  it('preserves historical debt and leaves only the active modality actionable in Períodos', async () => {
    await declareMixed();
    const mutuo = part('mutuo', '2025-02-10');
    const ended = await f.agent.post(`/api/rentals/declarations/${declaration.id}/modalities/${mutuo.contractId}/end`).send({ endDate: '2025-02-12' });
    expect(ended.status).toBe(200);
    const period = await periods();
    expect(period.actions).toContain('collect');
    expect(period.parts.map(item => [item.modality, item.actionable])).toEqual([['locacion', true], ['mutuo', false]]);
    expect((await months())[0].parts.find(item => item.contractId === mutuo.contractId).remainingAmount).toBe(mutuo.rentAmount);
  });

  it('rejects mixed months, mixed declarations and repeated modalities before writing', async () => {
    await declareMixed();
    const first = part('locacion', '2025-02-01');
    const second = part('mutuo', '2025-02-10');
    const next = part('mutuo', '2025-03-10');
    const stored = f.db.findById('rentOccurrences', first.id, f.userId);
    const { id: _oldId, ...details } = stored;
    const duplicate = f.db.create('rentOccurrences', { ...details, date: '2025-02-12' }, f.userId);
    const collections = ['transactions', 'rentCollections', 'rentCollectionGroups', 'rentCollectionAllocations'];
    const snapshot = () => collections.map(name => f.db.findAll(name, f.userId).length);
    const before = snapshot();

    expect((await collect([line(first), line(next)])).body.error).toMatch(/mismo alquiler y mes/);
    expect((await collect([line(first), line(duplicate)])).body.error).toMatch(/modalidad está repetida/);
    const other = f.db.create('rentalDeclarations', { assetId: f.assetId, tenantIds: [f.tenantId] }, f.userId);
    f.db.update('rentalContracts', second.contractId, { declarationId: other.id }, f.userId);
    expect((await collect([line(first), line(second)])).body.error).toMatch(/mismo alquiler y mes/);
    expect(snapshot()).toEqual(before);
    expect((await f.collectModality(declaration, 'mutuo', [second.date, next.date])).status).toBe(201);
  });

  it('accepts a single occurrence from a legacy contract with no declaration', async () => {
    const contract = await f.createContract();
    expect(contract.declarationId).toBeFalsy();
    const occurrence = contract.occurrences.find(item => item.date === '2025-02-01');
    expect((await collect([line(occurrence)])).status).toBe(201);
  });
});

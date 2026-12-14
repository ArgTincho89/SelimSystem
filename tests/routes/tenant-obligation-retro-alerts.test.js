const { setupRentFixture } = require('../helpers/rent-fixture');
const { cleanupTestDb } = require('../helpers/setup');
const ledger = require('../../src/services/account-ledger');
const obligationsService = require('../../src/services/obligations');

// A rental declared after its start date: the obligation's unpaid due dates inside the rental belong to
// the tenant, so "Avisos" must not chase them as owner obligations.
describe('Tenant obligations of a retroactive rental', () => {
  let f;
  beforeEach(async () => { f = await setupRentFixture('tenant-retro-alerts'); });
  afterAll(() => cleanupTestDb());

  const monthStart = delta => {
    const value = new Date(`${ledger.localDateForUser(f.db, f.userId).slice(0, 7)}-01T00:00:00.000Z`);
    value.setUTCMonth(value.getUTCMonth() + delta);
    return value.toISOString().slice(0, 10);
  };
  const ownerAlerts = async obligationId => (await f.agent.get('/api/alerts')).body
    .filter(item => item.obligationId === obligationId && item.responsibility === 'owner');
  const newObligation = startDate => f.agent.post('/api/obligations').send({
    title: 'ABL', type: 'tax', assetId: f.assetId, currencyCode: 'ARS', estimatedAmount: 1000, startDate, recurrenceFrequency: 'monthly', reminderLeadDays: 5
  });

  test('declaring the rental leaves no owner alert for due dates inside the rental', async () => {
    const obligation = (await newObligation(monthStart(-4))).body;
    const declared = await f.declare([f.modality('locacion', { startDate: monthStart(-3), endDate: monthStart(24) })], { obligationResponsibilities: [{ obligationId: obligation.id, responsibilityType: 'tenant' }] });
    expect(declared.status).toBe(201);
    const owner = await ownerAlerts(obligation.id);
    // Only the due date before the rental start stays with the owner.
    expect(owner.map(item => item.date)).toEqual([monthStart(-4)]);
  });

  test('maintenance releases owner pins already stored inside the rental', async () => {
    const obligation = (await newObligation(monthStart(-2))).body;
    expect((await f.declare([f.modality('locacion', { startDate: monthStart(-3), endDate: monthStart(24) })], { obligationResponsibilities: [{ obligationId: obligation.id, responsibilityType: 'tenant' }] })).status).toBe(201);
    // Data saved by the previous rule: past due dates pinned to the owner.
    f.db.findAll('obligationOccurrences', f.userId).filter(item => item.obligationId === obligation.id).forEach(item => f.db.update('obligationOccurrences', item.id, { responsibilityType: 'owner' }, f.userId));
    expect((await ownerAlerts(obligation.id)).length).toBeGreaterThan(0);
    expect(obligationsService.runResponsibilityMaintenance(f.db)).toBeGreaterThan(0);
    expect(await ownerAlerts(obligation.id)).toEqual([]);
  });
});

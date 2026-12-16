const { setupRentFixture } = require('../helpers/rent-fixture');
const { cleanupTestDb } = require('../helpers/setup');

describe('Secretary rental declarations', () => {
  const endpoint = '/api/rentals/declarations/secretary-';
  const original = process.env.SECRETARY_USER_IDS;
  let fixture;

  beforeAll(async () => {
    fixture = await setupRentFixture('secretary-declaration');
    process.env.SECRETARY_USER_IDS = fixture.userId;
  });

  afterAll(() => {
    if (original === undefined) delete process.env.SECRETARY_USER_IDS;
    else process.env.SECRETARY_USER_IDS = original;
    cleanupTestDb();
  });

  it('validates all modalities, requires confirmation, rechecks current records and writes the declaration only once', async () => {
    const { agent, other, db, userId, assetId, tenantId, modality } = fixture;
    const obligation = await agent.post('/api/obligations').send({
      title: 'ABL', type: 'tax', assetId, currencyCode: 'ARS', estimatedAmount: 1000, startDate: '2025-01-10', recurrenceFrequency: 'monthly'
    });
    expect(obligation.status).toBe(201);
    const input = { assetId, tenantIds: [tenantId], modalities: [modality(), modality('comodato', { amount: 35000 })],
      obligationResponsibilities: [{ obligationId: obligation.body.id, responsibilityType: 'tenant' }] };
    expect((await other.post(`${endpoint}preview`).send(input)).status).toBe(403);
    expect((await agent.post(`${endpoint}preview`).send({ ...input, modalities: [modality(), { kind: 'comodato' }] })).status).toBe(400);
    const proposed = await agent.post(`${endpoint}preview`).send(input);
    expect(proposed.status).toBe(200);
    expect(proposed.body.details.modalities).toEqual([
      expect.objectContaining({ kind: 'locacion', amount: 100000, ivaPercent: 21 }),
      expect.objectContaining({ kind: 'comodato', amount: 35000, ivaPercent: null })
    ]);
    expect(db.findAll('rentalDeclarations', userId)).toHaveLength(0);
    expect(db.findById('obligations', obligation.body.id, userId).responsibilityType).toBe('owner');
    const confirm = proposalId => agent.post(`${endpoint}confirm`).send({ proposalId, confirmed: true });
    expect((await agent.post(`${endpoint}confirm`).send({ proposalId: proposed.body.proposalId })).status).toBe(409);
    await agent.post(`${endpoint}discard`).send({ proposalId: proposed.body.proposalId });
    expect((await confirm(proposed.body.proposalId)).status).toBe(409);

    const stale = await agent.post(`${endpoint}preview`).send(input);
    db.update('legalOwners', tenantId, { name: 'Renamed tenant' }, userId);
    expect((await confirm(stale.body.proposalId)).status).toBe(409);
    const review = await agent.post(`${endpoint}preview`).send(input);
    const saved = await confirm(review.body.proposalId);
    expect(saved.status).toBe(201);
    expect((await confirm(review.body.proposalId)).body).toMatchObject({ id: saved.body.id, replayed: true });
    expect(db.findAll('rentalDeclarations', userId)).toHaveLength(1);
    expect(db.findAll('rentalContracts', userId).filter(item => item.declarationId === saved.body.id)).toHaveLength(2);
    expect(db.findAll('rentCollections', userId)).toHaveLength(0);
    expect(db.findById('obligations', obligation.body.id, userId).responsibilityType).toBe('tenant');
    expect(db.findAll('activityLogs', userId).filter(item => item.action === 'rental.secretary-declare' && item.outcome === 'success'))
      .toEqual([expect.objectContaining({ actor: 'secretary', entityId: saved.body.id, assetId })]);
  });
});

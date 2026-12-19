// Assets created by the former Secretary (before evolutivo-17) can still be undone from Logs.
const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../../src/app');
const secretaryAssets = require('../../src/services/secretary-assets');
const activityLog = require('../../src/services/activity-log');
const { setupTestDb, cleanupTestDb, createTestUser } = require('../helpers/setup');

describe('Undo of assets created by the former Secretario virtual', () => {
  const original = process.env.SECRETARY_USER_IDS;
  let allowed, denied, userId;

  beforeAll(async () => {
    app.locals.db = setupTestDb();
    const password = bcrypt.hashSync('isolated-pass', 4);
    createTestUser(app.locals.db, { nombre: 'Secretary fixture', email: 'allowed@example.test', password });
    createTestUser(app.locals.db, { nombre: 'Other fixture', email: 'denied@example.test', password });
    allowed = request.agent(app);
    denied = request.agent(app);
    userId = app.locals.db.findUserByName('Secretary fixture').id;
    process.env.SECRETARY_USER_IDS = userId;
    expect((await allowed.post('/api/auth/login').send({ nombre: 'Secretary fixture', password: 'isolated-pass' })).status).toBe(200);
    expect((await denied.post('/api/auth/login').send({ nombre: 'Other fixture', password: 'isolated-pass' })).status).toBe(200);
  });

  afterAll(() => {
    if (original === undefined) delete process.env.SECRETARY_USER_IDS;
    else process.env.SECRETARY_USER_IDS = original;
    cleanupTestDb();
  });

  // The Log entry the old confirm route wrote.
  async function legacyAsset(name) {
    const db = app.locals.db;
    const owner = db.create('legalOwners', { name: `${name} holder`, roles: ['owner'] }, userId);
    const asset = db.create('assets', { type: 'immovable', name, propertyKind: 'casa' }, userId);
    db.create('assetOwnerships', { assetId: asset.id, ownerId: owner.id, percentage: 100, startDate: '2026-01-01' }, userId);
    activityLog.append(db, userId, { actor: 'secretary', outcome: 'success', action: 'asset.secretary-create', entityId: asset.id, method: 'POST', statusCode: 201,
      undo: { type: 'asset.secretary-create', assetId: asset.id, snapshot: secretaryAssets.snapshot(db, userId, asset.id) } });
    return asset.id;
  }

  it('undoes the exact asset with a reason, only for the Secretary account', async () => {
    const id = await legacyAsset('Casa de prueba');
    expect((await denied.post(`/api/assets/${id}/secretary-undo`).send({ reason: 'x' })).status).toBe(403);
    expect((await allowed.post(`/api/assets/${id}/secretary-undo`).send({})).status).toBe(400);
    const undone = await allowed.post(`/api/assets/${id}/secretary-undo`).send({ reason: 'Duplicate test' });
    expect(undone.body).toEqual({ ok: true });
    expect(app.locals.db.findById('assets', id, userId)).toBeFalsy();
  });

  it('blocks the undo after a later edit', async () => {
    const id = await legacyAsset('Edited record');
    app.locals.db.update('assets', id, { name: 'Edited again' }, userId);
    expect((await allowed.post(`/api/assets/${id}/secretary-undo`).send({ reason: 'Stale' })).status).toBe(409);
    expect(app.locals.db.findById('assets', id, userId).name).toBe('Edited again');
  });

  it('logs a write sent while the Secretary runs a plan (X-Selim-Actor) with actor "secretary"', async () => {
    const byPlan = await allowed.post('/api/categories').set('X-Selim-Actor', 'secretary').send({ nombre: 'Plan category', color: '#F00' });
    const byHand = await allowed.post('/api/categories').set('X-Selim-Actor', 'other').send({ nombre: 'Hand category', color: '#F00' });
    const actorOf = id => app.locals.db.findAll('activityLogs', userId).find(entry => entry.entityId === id).actor;
    expect(actorOf(byPlan.body.id)).toBe('secretary');
    expect(actorOf(byHand.body.id)).toBe('user');
  });

  it('refuses to undo an asset with new linked records', async () => {
    const id = await legacyAsset('Property with note');
    app.locals.db.create('wealthNotes', { targetType: 'asset', targetId: id }, userId);
    const undone = await allowed.post(`/api/assets/${id}/secretary-undo`).send({ reason: 'Check dependency' });
    expect(undone.status).toBe(409);
    expect(app.locals.db.findById('assets', id, userId)).toBeTruthy();
  });
});

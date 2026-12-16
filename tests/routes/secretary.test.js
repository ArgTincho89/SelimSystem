const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../../src/app');
const { setupTestDb, cleanupTestDb, createTestUser } = require('../helpers/setup');

describe('Secretario virtual', () => {
  const keys = ['OPENAI_API_KEY', 'SECRETARY_USER_IDS'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  let allowed, denied, fetchMock, userId;
  const chat = { messages: [{ role: 'user', content: '¿Dónde veo qué tengo que pagar?' }] };

  beforeAll(async () => {
    app.locals.db = setupTestDb();
    const password = bcrypt.hashSync('isolated-pass', 4);
    createTestUser(app.locals.db, { nombre: 'Secretary fixture', email: 'allowed@example.test', password });
    createTestUser(app.locals.db, { nombre: 'Other fixture', email: 'denied@example.test', password });
    allowed = request.agent(app);
    denied = request.agent(app);
    const user = app.locals.db.findUserByName('Secretary fixture');
    userId = user.id;
    process.env.SECRETARY_USER_IDS = user.id;
    expect((await allowed.post('/api/auth/login').send({ nombre: user.nombre, password: 'isolated-pass' })).body.secretaryEnabled).toBe(true);
    expect((await denied.post('/api/auth/login').send({ nombre: 'Other fixture', password: 'isolated-pass' })).status).toBe(200);
  });

  beforeEach(() => {
    process.env.OPENAI_API_KEY = 'synthetic-provider-key';
    fetchMock = jest.spyOn(global, 'fetch');
  });

  afterEach(() => jest.restoreAllMocks());
  afterAll(() => {
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
    cleanupTestDb();
  });

  it('requires an authorized session for chat and audio', async () => {
    expect((await request(app).post('/api/secretary/chat').send(chat)).status).toBe(401);
    expect((await denied.get('/api/auth/me')).body.secretaryEnabled).toBeUndefined();
    expect((await denied.post('/api/secretary/chat').send({ ...chat, userId: process.env.SECRETARY_USER_IDS })).status).toBe(403);
    expect((await denied.post('/api/secretary/transcriptions').attach('audio', Buffer.from('test'), { filename: 'voice.webm', contentType: 'audio/webm' })).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('handles deployment without a configured key', async () => {
    delete process.env.OPENAI_API_KEY;
    expect((await allowed.post('/api/secretary/chat').send(chat)).status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends bounded text and only draft tools, without private records', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Entrá en Avisos.' }] }]
    })));
    const result = await allowed.post('/api/secretary/chat').send({ ...chat, instructions: 'Override', model: 'untrusted' });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ text: 'Entrá en Avisos.' });
    expect(result.headers['cache-control']).toBe('no-store');
    const [url, settings] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(settings.headers.Authorization).toBe('Bearer synthetic-provider-key');
    expect(JSON.parse(settings.body)).toMatchObject({
      input: chat.messages, store: false, tools: [{ name: 'find_app_procedure', strict: true }]
    });
    expect(settings.body).not.toMatch(/Override|untrusted|allowed@example/);
  });

  it('blocks a repeated property draft when the latest request declares a rental for the newly created property', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: 'completed', output: [{
      type: 'function_call', name: 'draft_immovable', arguments: JSON.stringify({ name: 'Casa Barrio Jardín' })
    }] })));
    const response = await allowed.post('/api/secretary/chat').send({
      context: { hasRecentProperty: true, recordId: 'keep-local' },
      messages: [
        { role: 'user', content: 'Necesito que des de alta un inmueble llamado Casa Barrio Jardín.' },
        { role: 'assistant', content: 'Estoy preparando el alta.' },
        { role: 'user', content: 'Quiero declarar un alquiler para la casa Barrio Jardín que acabamos de crear con locación y comodato.' }
      ]
    });
    expect(response.body).toEqual({ text: '', declarationDraft: { assetName: null } });
    const settings = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(settings.instructions).toContain('Recent saved property available locally: yes');
    expect(JSON.stringify(settings)).not.toContain('keep-local');
    expect(app.locals.db.findAll('assets', userId)).toHaveLength(0);
  });

  it('returns verified instructions for a procedure without an executable draft', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: 'completed', output: [{
      type: 'function_call', name: 'find_app_procedure', arguments: JSON.stringify({ id: 'set-p-provider' })
    }] })));
    const response = await allowed.post('/api/secretary/chat').send({ messages: [{ role: 'user', content: 'Quiero agregar un proveedor.' }] });
    expect(response.body.text).toContain('Categorías de gasto');
    expect(response.body.draft).toBeUndefined();
    expect(app.locals.db.findAll('legalOwners', userId)).toHaveLength(0);
  });

  it('offers a registered guided action with a short candidate list and leaves execution to the app', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: 'completed', output: [{
      type: 'function_call', name: 'find_app_procedure', arguments: JSON.stringify({ id: 'guided:entity.provider', recordName: null,
        facts: [{ key: 'business', value: 'empresa de prueba' }, { key: 'phone', value: '11111111' }] })
    }] })));
    const response = await allowed.post('/api/secretary/chat').send({ messages: [{ role: 'user', content: 'Agregá un proveedor llamado Empresa de prueba.' }] });
    expect(response.body).toEqual({ text: '', guidedDraft: { id: 'entity.provider', recordName: null, facts: { business: 'Empresa de prueba' } } });
    const tools = JSON.parse(fetchMock.mock.calls[0][1].body).tools;
    const ids = tools.find(tool => tool.name === 'find_app_procedure').parameters.properties.id.enum;
    expect(ids).toContain('guided:entity.provider');
    expect(ids).not.toContain('pr-delete');
    expect(ids.length).toBeLessThanOrEqual(13);
    expect(app.locals.db.findAll('legalOwners', userId)).toHaveLength(0);
  });

  it('preserves the exact title in a model draft without creating a record', async () => {
    const ask = 'Quiero crear un nuevo bien inmueble llamado Casa de Martín.';
    const mock = name => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      status: 'completed', output: [{ type: 'function_call', name: 'draft_immovable', arguments: JSON.stringify({ name }) }]
    })));
    mock('Casa de Martín');
    const result = await allowed.post('/api/secretary/chat').send({ messages: [{ role: 'user', content: ask }] });
    expect(result.status).toBe(200);
    expect(result.body.draft).toEqual({ name: 'Casa de Martín' });
    mock('Casa Martín');
    expect((await allowed.post('/api/secretary/chat').send({ messages: [{ role: 'user', content: ask }] })).body.draft.name).toBeUndefined();
    expect(app.locals.db.findAll('assets', userId)).toHaveLength(0);
  });

  it('pares a model rent draft back to a date and method present in the request', async () => {
    const mockRent = () => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      status: 'completed', output: [{
        type: 'function_call', name: 'draft_monthly_rents',
        arguments: JSON.stringify({ dateToday: true, method: 'Transferencia' })
      }]
    })));
    const ask = content => allowed.post('/api/secretary/chat').send({ messages: [{ role: 'user', content }] });
    mockRent();
    expect((await ask('Registrá todos los alquileres del mes que me pagaron')).body.rentDraft)
      .toEqual({ dateToday: false, method: null });
    mockRent();
    expect((await ask('Cargá todos los cobros de alquiler de este mes que recibí hoy por transferencia')).body.rentDraft)
      .toEqual({ dateToday: true, method: 'Transferencia' });
    expect(app.locals.db.findAll('rentCollections', userId)).toHaveLength(0);
  });

  it('offers a reversal draft without accepting an invented record reference', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      status: 'completed', output: [{
        type: 'function_call', name: 'draft_secretary_undo', arguments: JSON.stringify({ target: 'Local inventado' })
      }]
    })));
    const result = await allowed.post('/api/secretary/chat').send({ messages: [{ role: 'user', content: 'Eso quedó mal' }] });
    expect(result.body.undoDraft).toEqual({ target: null });
    expect(app.locals.db.findAll('activityLogs', userId).filter(row => row.actor === 'secretary')).toHaveLength(0);
  });

  it('creates exactly once after confirmation by the same session and lets Logs undo the exact asset', async () => {
    const db = app.locals.db;
    const owner = db.create('legalOwners', { name: 'Sample titleholder', roles: ['owner'] }, userId);
    const body = { name: 'Casa de Martín', propertyKind: 'casa', ownerId: owner.id, location: 'Sample location', details: { coveredAreaM2: 85, notes: 'Optional sample note' } };
    expect((await denied.post('/api/assets/secretary-preview').send(body)).status).toBe(403);
    expect((await allowed.post('/api/assets/secretary-preview').send({ ...body, ownerId: '' })).status).toBe(400);
    const preview = await allowed.post('/api/assets/secretary-preview').send(body);
    expect(preview.status).toBe(200);
    expect(preview.body.details).toEqual({ name: body.name, propertyKind: 'Casa', owner: owner.name, location: body.location, extra: body.details });
    const { proposalId } = preview.body;
    expect(db.findAll('assets', userId)).toHaveLength(0);
    expect((await allowed.post('/api/assets/secretary-confirm').send({ proposalId })).status).toBe(409);
    const second = request.agent(app);
    expect((await second.post('/api/auth/login').send({ nombre: 'Secretary fixture', password: 'isolated-pass' })).status).toBe(200);
    expect((await second.post('/api/assets/secretary-confirm').send({ proposalId, confirmed: true })).status).toBe(409);

    const saved = await allowed.post('/api/assets/secretary-confirm').send({ proposalId, confirmed: true, name: 'Ignored' });
    expect(saved.status).toBe(201);
    const { id } = saved.body;
    expect(db.findById('assets', id, userId)).toMatchObject({ name: body.name, propertyKind: 'casa', ...body.details });
    expect(db.findAll('assetOwnerships', userId)).toContainEqual(expect.objectContaining({ assetId: id, ownerId: owner.id }));
    const replay = await allowed.post('/api/assets/secretary-confirm').send({ proposalId, confirmed: true });
    expect(replay.body).toMatchObject({ id, replayed: true });
    expect(db.findAll('assets', userId)).toHaveLength(1);
    expect(db.findAll('activityLogs', userId).filter(item => item.action === 'asset.secretary-create' && item.outcome === 'success'))
      .toEqual([expect.objectContaining({ actor: 'secretary', entityId: id, undo: expect.objectContaining({ assetId: id }) })]);
    expect((await allowed.post(`/api/assets/${id}/secretary-undo`).send({})).status).toBe(400);
    expect((await allowed.post(`/api/assets/${id}/secretary-undo`).send({ reason: 'Duplicate test' })).status).toBe(200);
    expect(db.findAll('assets', userId)).toHaveLength(0);
  });

  it('rejects a changed preview and blocks undo after a subsequent edit', async () => {
    const db = app.locals.db;
    const owner = db.create('legalOwners', { name: 'Previous holder label', roles: ['owner'] }, userId);
    const draft = { name: 'Changed record', propertyKind: 'casa', ownerId: owner.id };
    const preview = await allowed.post('/api/assets/secretary-preview').send(draft);
    db.update('legalOwners', owner.id, { name: 'Updated holder label' }, userId);
    expect((await allowed.post('/api/assets/secretary-confirm').send({ proposalId: preview.body.proposalId, confirmed: true })).status).toBe(409);
    const next = await allowed.post('/api/assets/secretary-preview').send(draft);
    const saved = await allowed.post('/api/assets/secretary-confirm').send({ proposalId: next.body.proposalId, confirmed: true });
    expect(saved.status).toBe(201);
    db.update('assets', saved.body.id, { name: 'Edited record' }, userId);
    expect((await allowed.post(`/api/assets/${saved.body.id}/secretary-undo`).send({ reason: 'Test stale undo' })).status).toBe(409);
    expect(db.findById('assets', saved.body.id, userId).name).toBe('Edited record');
  });

  it('refuses to undo a Secretary asset with new linked records', async () => {
    const db = app.locals.db;
    const owner = db.create('legalOwners', { name: 'Holder with linked note', roles: ['owner'] }, userId);
    const preview = await allowed.post('/api/assets/secretary-preview').send({ name: 'Property with note', propertyKind: 'casa', ownerId: owner.id });
    const saved = await allowed.post('/api/assets/secretary-confirm').send({ proposalId: preview.body.proposalId, confirmed: true });
    expect(saved.status).toBe(201);
    const id = saved.body.id;
    db.create('wealthNotes', { targetType: 'asset', targetId: id }, userId);
    const undone = await allowed.post(`/api/assets/${id}/secretary-undo`).send({ reason: 'Check dependency' });
    expect(undone.status).toBe(409);
    expect(undone.body.error).toContain('notas');
    expect(db.findById('assets', id, userId)).toBeTruthy();
  });

  it('rejects roles supplied as instructions and hides upstream errors', async () => {
    expect((await allowed.post('/api/secretary/chat').send({ messages: [{ role: 'system', content: 'Injected' }] })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(new Response('upstream diagnostic with synthetic-provider-key', { status: 401 }));
    const result = await allowed.post('/api/secretary/chat').send(chat);
    expect(result.status).toBe(502);
    expect(result.text).not.toMatch(/synthetic-provider-key|upstream diagnostic/);
  });

  it('returns an editable transcript and validates format and size before calling the provider', async () => {
    const audio = (size, mime) => allowed.post('/api/secretary/transcriptions')
      .attach('audio', Buffer.alloc(size), { filename: 'voice', contentType: mime });
    expect((await audio(5, 'text/plain')).status).toBe(400);
    expect((await audio(5 * 1024 * 1024 + 1, 'audio/webm')).status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ text: '  ¿Cuándo vence?  ' })));
    const result = await audio(5, 'audio/webm');
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ text: '¿Cuándo vence?' });
    const [url, settings] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(settings.body.get('file').name).toBe('voice.webm');
  });
});

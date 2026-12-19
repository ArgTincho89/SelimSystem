const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../../src/app');
const { setupTestDb, cleanupTestDb, createTestUser } = require('../helpers/setup');

// Synthetic OpenAI Responses payloads.
const said = text => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 100, output_tokens: 10, input_tokens_details: { cached_tokens: 80 } } });
const called = (name, args, callId = `call-${name}`) => ({ status: 'completed', output: [{ type: 'function_call', id: 'fc_1', call_id: callId, name, arguments: JSON.stringify(args) }], usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 60 } } });
const respond = body => new Response(JSON.stringify(body));
const sent = (mock, index) => JSON.parse(mock.mock.calls[index][1].body);

const FIRST = 'Crea un bien inmueble nuevo llamado "casa Martin" con Martin Miles como titular y de tipo "Casa".';
const CREATE_PLAN = {
  intro: 'Te preparo el alta de casa Martin.',
  pasos: [{ action: 'asset.create', data: [
    { key: 'kind', value: 'Una propiedad (inmueble)' }, { key: 'owner', value: 'Martin Miles' },
    { key: 'title', value: 'casa Martin' }, { key: 'propertyKind', value: 'Casa' }
  ] }]
};

describe('Secretario virtual agent', () => {
  const keys = ['OPENAI_API_KEY', 'SECRETARY_USER_IDS'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  let allowed, denied, fetchMock, userId;

  beforeAll(async () => {
    app.locals.db = setupTestDb();
    const password = bcrypt.hashSync('isolated-pass', 4);
    createTestUser(app.locals.db, { nombre: 'Secretary fixture', email: 'allowed@example.test', password });
    createTestUser(app.locals.db, { nombre: 'Other fixture', email: 'denied@example.test', password });
    allowed = request.agent(app);
    denied = request.agent(app);
    userId = app.locals.db.findUserByName('Secretary fixture').id;
    process.env.SECRETARY_USER_IDS = userId;
    expect((await allowed.post('/api/auth/login').send({ nombre: 'Secretary fixture', password: 'isolated-pass' })).body.secretaryEnabled).toBe(true);
    expect((await denied.post('/api/auth/login').send({ nombre: 'Other fixture', password: 'isolated-pass' })).status).toBe(200);
    app.locals.db.create('legalOwners', { name: 'Martin Miles', roles: ['owner'] }, userId);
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

  const conversation = id => app.locals.db.findById('secretary_conversations', id, userId);

  it('requires an enabled session and a configured provider', async () => {
    expect((await request(app).post('/api/secretary/chat').send({ text: 'Hola' })).status).toBe(401);
    expect((await denied.post('/api/secretary/chat').send({ text: 'Hola' })).status).toBe(403);
    expect((await denied.get('/api/secretary/conversations/export')).status).toBe(403);
    delete process.env.OPENAI_API_KEY;
    expect((await allowed.post('/api/secretary/chat').send({ text: 'Hola' })).status).toBe(503);
    expect((await allowed.get('/api/secretary/conversations')).status).toBe(200);
    expect((await allowed.post('/api/secretary/chat').send({ text: '' })).status).toBe(503);
    process.env.OPENAI_API_KEY = 'synthetic-provider-key';
    expect((await allowed.post('/api/secretary/chat').send({ text: '' })).status).toBe(400);
    expect((await allowed.post('/api/secretary/chat').send({ text: 'x'.repeat(2001) })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('turns the failing request of the report into a plan after reading the holders', async () => {
    fetchMock
      .mockResolvedValueOnce(respond(called('consultar', { que: 'personas', texto: 'Martin', mes: null })))
      .mockResolvedValueOnce(respond(called('proponer_plan', CREATE_PLAN)));
    const result = await allowed.post('/api/secretary/chat').send({ text: FIRST, source: 'voice', state: { screen: '/home' }, instructions: 'Override', model: 'untrusted' });
    expect(result.status).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body.plan.lines).toEqual(['1. Agregar un bien — Es una propiedad o un vehículo: Una propiedad (inmueble) · Quién es el titular: Martin Miles · Cómo lo llamamos: casa Martin · Qué tipo de inmueble es: Casa']);
    expect(result.body.run).toBeUndefined();

    const first = sent(fetchMock, 0);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/responses');
    expect(first).toMatchObject({ store: false, parallel_tool_calls: false });
    expect(first.tools.map(tool => tool.name)).toEqual(['consultar', 'proponer_plan', 'confirmar_plan', 'cancelar_plan', 'responder_campo']);
    expect(first.instructions).toContain('asset.create | Agregar un bien');
    expect(first.input[0]).toEqual({ role: 'user', content: FIRST });
    expect(JSON.stringify(first.input) + first.model).not.toMatch(/Override|untrusted|allowed@example/);
    const second = sent(fetchMock, 1);
    expect(second.instructions).toBe(first.instructions);
    expect(second.input.at(-1)).toMatchObject({ type: 'function_call_output', call_id: 'call-consultar' });
    expect(second.input.at(-1).output).toContain('Martin Miles · titular');

    const stored = conversation(result.body.conversationId);
    expect(stored.entries.map(entry => entry.kind)).toEqual(['user', 'lookup', 'assistant', 'plan']);
    expect(stored.entries[0]).toMatchObject({ text: FIRST, source: 'voice' });
    expect(stored.entries[3]).toMatchObject({ status: 'pending', planId: result.body.plan.id, steps: [{ action: 'asset.create', data: { kind: 'immovable', owner: 'Martin Miles' } }] });
    expect(stored.usage).toEqual({ calls: 2, input: 200, cached: 120, output: 40 });
    expect(app.locals.db.findAll('assets', userId)).toHaveLength(0);
  });

  it('keeps the whole conversation and binds confirmation to the pending plan', async () => {
    fetchMock.mockResolvedValueOnce(respond(called('proponer_plan', CREATE_PLAN)));
    const planned = await allowed.post('/api/secretary/chat').send({ text: FIRST });
    const { conversationId } = planned.body;
    const planId = planned.body.plan.id;

    fetchMock
      .mockResolvedValueOnce(respond(called('confirmar_plan', { plan_id: 'other' })))
      .mockResolvedValueOnce(respond(called('confirmar_plan', { plan_id: planId })));
    const confirmed = await allowed.post('/api/secretary/chat').send({ conversationId, text: 'Te dije que lo crees' });
    expect(confirmed.status).toBe(200);
    const input = sent(fetchMock, 1).input;
    expect(input[0]).toEqual({ role: 'user', content: FIRST });
    expect(input.some(item => item.role === 'assistant' && item.content.includes(`[Plan ${planId}, estado pending]`))).toBe(true);
    expect(input.at(-1).content).toContain(`Plan ${planId}: esperando su confirmación`);
    expect(sent(fetchMock, 2).input.at(-1).output).toContain('No hay un plan pendiente');
    expect(confirmed.body.run).toEqual({ planId, steps: [expect.objectContaining({ action: 'asset.create' })] });
    expect((await allowed.post(`/api/secretary/conversations/${conversationId}/plans/${planId}/confirm`)).status).toBe(409);
    expect(conversation(conversationId).entries.find(entry => entry.kind === 'plan').status).toBe('confirmed');
  });

  it('confirms with the button, records execution events and supersedes older plans', async () => {
    fetchMock.mockResolvedValueOnce(respond(called('proponer_plan', CREATE_PLAN)));
    const first = await allowed.post('/api/secretary/chat').send({ text: FIRST });
    const { conversationId } = first.body;
    fetchMock.mockResolvedValueOnce(respond(called('proponer_plan', { ...CREATE_PLAN, intro: 'Corregido.' })));
    const second = await allowed.post('/api/secretary/chat').send({ conversationId, text: 'Mejor que el titular sea Martin Miles' });
    const url = id => `/api/secretary/conversations/${conversationId}/plans/${id}/confirm`;
    expect((await allowed.post(url(first.body.plan.id))).status).toBe(409);
    expect((await denied.post(url(second.body.plan.id))).status).toBe(403);
    const run = await allowed.post(url(second.body.plan.id));
    expect(run.status).toBe(200);
    expect(run.body.steps).toHaveLength(1);

    const events = `/api/secretary/conversations/${conversationId}/events`;
    expect((await allowed.post(events).send({ type: 'hack' })).status).toBe(400);
    expect((await allowed.post(events).send({ type: 'step-done', planId: second.body.plan.id, step: 1, detail: 'Listo: agregué «casa Martin»' })).status).toBe(200);
    expect((await allowed.post(events).send({ type: 'plan-done', planId: second.body.plan.id })).status).toBe(200);
    const plans = conversation(conversationId).entries.filter(entry => entry.kind === 'plan');
    expect(plans.map(plan => plan.status)).toEqual(['superseded', 'done']);

    fetchMock.mockResolvedValueOnce(respond(said('Ya quedó guardada.')));
    await allowed.post('/api/secretary/chat').send({ conversationId, text: '¿Quedó?' });
    const input = sent(fetchMock, fetchMock.mock.calls.length - 1).input;
    expect(input).toContainEqual({ role: 'developer', content: '[App] step-done paso 1: Listo: agregué «casa Martin»' });
  });

  it('returns validation errors to the model so it can fix the plan in the same turn', async () => {
    fetchMock
      .mockResolvedValueOnce(respond(called('proponer_plan', { intro: 'x', pasos: [{ action: 'asset.create', data: [{ key: 'colour', value: 'rojo' }] }] })))
      .mockResolvedValueOnce(respond(called('proponer_plan', { intro: 'x', pasos: [{ action: 'asset.fly', data: [] }] })))
      .mockResolvedValueOnce(respond(said('¿De qué tipo es el inmueble?')));
    const result = await allowed.post('/api/secretary/chat').send({ text: 'Creá la casa' });
    expect(result.body).toMatchObject({ text: '¿De qué tipo es el inmueble?' });
    expect(result.body.plan).toBeUndefined();
    expect(sent(fetchMock, 1).input.at(-1).output).toMatch(/«colour» no existe\. Campos válidos: kind, owner, title/);
    expect(sent(fetchMock, 2).input.at(-1).output).toContain('«asset.fly» no existe');
  });

  it('answers a waiting field and cancels a plan only through its tools', async () => {
    fetchMock.mockResolvedValueOnce(respond(called('responder_campo', { valor: '500000' })))
      .mockResolvedValueOnce(respond(said('Ok.')));
    const noField = await allowed.post('/api/secretary/chat').send({ text: 'quinientos mil' });
    expect(noField.body.field).toBeUndefined();
    expect(sent(fetchMock, 1).input.at(-1).output).toContain('no está esperando');

    fetchMock.mockResolvedValueOnce(respond(called('responder_campo', { valor: '500000' })));
    const state = { waitingField: { question: '¿Cuánto se cobra por mes?', type: 'money', options: [] } };
    const field = await allowed.post('/api/secretary/chat').send({ conversationId: noField.body.conversationId, text: 'quinientos mil', state });
    expect(field.body.field).toBe('500000');
    expect(sent(fetchMock, 2).input.at(-1).content).toContain('La app espera un valor: "¿Cuánto se cobra por mes?" (tipo money)');

    fetchMock.mockResolvedValueOnce(respond(called('proponer_plan', CREATE_PLAN)));
    const planned = await allowed.post('/api/secretary/chat').send({ conversationId: noField.body.conversationId, text: FIRST });
    fetchMock.mockResolvedValueOnce(respond(called('cancelar_plan', {})));
    const cancelled = await allowed.post('/api/secretary/chat').send({ conversationId: noField.body.conversationId, text: 'Mejor no' });
    expect(cancelled.body).toMatchObject({ cancel: true, text: 'Listo, lo dejo sin hacer.' });
    expect(conversation(planned.body.conversationId).entries.findLast(entry => entry.kind === 'plan').status).toBe('cancelled');
  });

  it('hides provider errors, keeps the conversation and records the failure', async () => {
    fetchMock.mockResolvedValue(new Response('upstream diagnostic with synthetic-provider-key', { status: 401 }));
    const result = await allowed.post('/api/secretary/chat').send({ text: 'Hola' });
    expect(result.status).toBe(502);
    expect(result.text).not.toMatch(/synthetic-provider-key|upstream diagnostic/);
    expect(conversation(result.body.conversationId).entries.map(entry => entry.kind)).toEqual(['user', 'error']);
    expect((await allowed.post('/api/secretary/chat').send({ conversationId: 'missing', text: 'Hola' })).status).toBe(404);
  });

  it('stores feedback, exports JSONL and deletes exactly the exported conversations', async () => {
    fetchMock.mockResolvedValue(respond(said('Hola, Eduardo.')));
    const chat = await allowed.post('/api/secretary/chat').send({ text: 'Hola' });
    const feedback = `/api/secretary/conversations/${chat.body.conversationId}/feedback`;
    expect((await allowed.post(feedback).send({ note: 'x'.repeat(1001) })).status).toBe(400);
    expect((await allowed.post(feedback).send({ note: 'No entendió que quería crear la casa' })).status).toBe(200);
    expect((await denied.post(feedback).send({ note: 'x' })).status).toBe(403);

    const list = await allowed.get('/api/secretary/conversations');
    expect(list.body.find(item => item.id === chat.body.conversationId)).toMatchObject({ first: 'Hola', feedback: 1 });
    const exported = await allowed.get('/api/secretary/conversations/export');
    const lines = exported.body.jsonl.split('\n').map(line => JSON.parse(line));
    expect(lines).toHaveLength(exported.body.ids.length);
    expect(lines.find(item => item.id === chat.body.conversationId).entries.map(entry => entry.kind)).toEqual(['user', 'assistant', 'feedback']);
    expect(exported.body.jsonl).not.toContain(userId);

    const later = await allowed.post('/api/secretary/chat').send({ text: 'Otra' });
    expect((await allowed.delete('/api/secretary/conversations').send({})).status).toBe(400);
    const removed = await allowed.delete('/api/secretary/conversations').send({ ids: exported.body.ids });
    expect(removed.body.deleted).toBe(exported.body.ids.length);
    expect((await allowed.get('/api/secretary/conversations')).body.map(item => item.id)).toEqual([later.body.conversationId]);
    expect(app.locals.db.findAll('activityLogs', userId)).toEqual([]);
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

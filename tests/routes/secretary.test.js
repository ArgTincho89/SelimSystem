const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../../src/app');
const { setupTestDb, cleanupTestDb, createTestUser } = require('../helpers/setup');

describe('Secretario virtual', () => {
  const keys = ['OPENAI_API_KEY', 'SECRETARY_USER_IDS'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  let allowed, denied, fetchMock;
  const chat = { messages: [{ role: 'user', content: '¿Dónde veo qué tengo que pagar?' }] };

  beforeAll(async () => {
    app.locals.db = setupTestDb();
    const password = bcrypt.hashSync('isolated-pass', 4);
    createTestUser(app.locals.db, { nombre: 'Secretary fixture', email: 'allowed@example.test', password });
    createTestUser(app.locals.db, { nombre: 'Other fixture', email: 'denied@example.test', password });
    allowed = request.agent(app);
    denied = request.agent(app);
    const user = app.locals.db.findUserByName('Secretary fixture');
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

  it('sends bounded text and no application tools or private records', async () => {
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
    expect(JSON.parse(settings.body)).toMatchObject({ input: chat.messages, store: false, tools: [] });
    expect(settings.body).not.toMatch(/Override|untrusted|allowed@example/);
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

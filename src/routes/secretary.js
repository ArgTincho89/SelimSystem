const express = require('express');
const multer = require('multer');
const { requireAuth } = require('../middleware/auth');
const secretary = require('../services/secretary');
const agent = require('../services/secretary-agent');
const conversations = require('../services/secretary-conversations');

const router = express.Router();
const requests = new Map();
const WINDOW = 60 * 60 * 1000;
const LIMIT = 60;
const SOURCES = new Set(['text', 'voice']);
const EVENTS = new Set(['plan-started', 'step-done', 'step-asked', 'step-failed', 'plan-done', 'plan-cancelled', 'undo-done']);
const PLAN_STATUS = { 'plan-done': 'done', 'plan-cancelled': 'cancelled', 'step-failed': 'failed' };
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: secretary.MAX_AUDIO_BYTES, files: 1, fields: 0, parts: 2 }
}).single('audio');

router.use(requireAuth, (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const userId = req.session.userId;
  if (!secretary.allowed(userId) || !req.app.locals.db.findUserById(userId)) {
    return res.status(403).json({ error: 'Secretario virtual no está habilitado para esta cuenta.' });
  }
  next();
});

function requireProvider(req, res, next) {
  if (!secretary.configured()) return res.status(503).json({ error: 'Todavía falta configurar el servicio de Secretario virtual.' });
  next();
}

// One request at a time per account and at most LIMIT per hour (each chat turn counts once).
async function respond(req, res, operation, unavailable) {
  const userId = req.session.userId;
  const now = Date.now();
  for (const [id, state] of requests) {
    if (!state.running && state.until <= now) requests.delete(id);
  }
  const state = requests.get(userId) || { count: 0, until: now + WINDOW, running: false };
  if (state.running || state.count >= LIMIT) return res.status(429).json({ error: 'Esperá antes de volver a usar Secretario virtual.' });
  requests.set(userId, state);
  state.running = true;
  state.count++;
  try {
    const result = await operation();
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (error) {
    if (error instanceof multer.MulterError) {
      return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: 'La grabación no es válida o supera el tamaño permitido.' });
    }
    return res.status(502).json({ error: unavailable, ...(error.conversationId ? { conversationId: error.conversationId } : {}) });
  } finally {
    state.running = false;
  }
}

function conversationFor(req) {
  const db = req.app.locals.db;
  const id = req.body?.conversationId;
  if (id === undefined || id === null) return conversations.create(db, req.session.userId, agent.model());
  return conversations.get(db, req.session.userId, id);
}

function cleanState(state) {
  if (!state || typeof state !== 'object') return {};
  const waiting = state.waitingField;
  return {
    screen: typeof state.screen === 'string' ? state.screen.slice(0, 60) : undefined,
    waitingField: waiting && typeof waiting.question === 'string' ? {
      question: waiting.question.slice(0, 200), type: String(waiting.type || 'text').slice(0, 20),
      options: Array.isArray(waiting.options) ? waiting.options.filter(item => typeof item === 'string').slice(0, 30) : []
    } : null
  };
}

function confirmPlan(db, userId, conversation, planId, source) {
  const plan = conversations.lastPlan(conversation);
  if (!plan || plan.planId !== planId || plan.status !== 'pending') return null;
  let updated = conversations.setPlanStatus(db, userId, conversation, planId, 'confirmed');
  updated = conversations.append(db, userId, updated, [{ kind: 'event', type: 'plan-confirmed', planId, detail: source }]);
  return { updated, run: { planId, steps: plan.steps } };
}

router.post('/chat', requireProvider, (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  const source = SOURCES.has(req.body?.source) ? req.body.source : 'text';
  if (!text || text.length > secretary.MAX_MESSAGE_LENGTH) return res.status(400).json({ error: 'Revisá el mensaje y volvé a enviarlo.' });
  const db = req.app.locals.db;
  const userId = req.session.userId;
  return respond(req, res, async () => {
    let conversation = conversationFor(req);
    if (!conversation) return { status: 404, error: 'La conversación ya no está disponible. Cerrá y volvé a abrir el Secretario.' };
    conversation = conversations.append(db, userId, conversation, [{ kind: 'user', text, source }]);
    let reply;
    try {
      reply = await agent.turn(db, userId, conversation, cleanState(req.body.state));
    } catch (error) {
      conversations.append(db, userId, conversation, [{ kind: 'error', text: error.message }]);
      throw Object.assign(error, { conversationId: conversation.id });
    }
    const entries = [...reply.entries];
    const pending = conversation.entries.findLast(entry => entry.kind === 'plan' && entry.status === 'pending');
    if (reply.plan && pending) conversation = conversations.setPlanStatus(db, userId, conversation, pending.planId, 'superseded');
    if (reply.cancel && pending) conversation = conversations.setPlanStatus(db, userId, conversation, pending.planId, 'cancelled');
    if (reply.text) entries.push({ kind: 'assistant', text: reply.text });
    if (reply.plan) entries.push({ kind: 'plan', status: 'pending', ...reply.plan });
    conversation = conversations.append(db, userId, conversation, entries, reply.usage);
    const response = { conversationId: conversation.id, text: reply.text || '' };
    if (reply.plan) response.plan = { id: reply.plan.planId, intro: reply.plan.intro, lines: reply.plan.lines };
    if (reply.cancel) response.cancel = true;
    if (reply.field !== undefined) response.field = reply.field;
    if (reply.confirm) {
      const confirmed = confirmPlan(db, userId, conversation, reply.confirm, 'chat');
      if (confirmed) response.run = confirmed.run;
    }
    return response;
  }, 'Por ahora no pude responder. Probá de nuevo en un rato.');
});

router.post('/conversations/:id/plans/:planId/confirm', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const conversation = conversations.get(db, userId, req.params.id);
  const confirmed = conversation && confirmPlan(db, userId, conversation, req.params.planId, 'button');
  if (!confirmed) return res.status(409).json({ error: 'Ese plan ya no está disponible. Pedile al Secretario que lo arme de nuevo.' });
  return res.json(confirmed.run);
});

router.post('/conversations/:id/events', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const conversation = conversations.get(db, userId, req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Conversación no encontrada' });
  const { type, planId, step, detail } = req.body || {};
  if (!EVENTS.has(type)) return res.status(400).json({ error: 'Evento desconocido' });
  let updated = conversations.append(db, userId, conversation, [{
    kind: 'event', type, planId: typeof planId === 'string' ? planId.slice(0, 20) : null,
    step: Number.isInteger(step) && step > 0 && step <= 20 ? step : null,
    detail: typeof detail === 'string' ? detail.slice(0, 1000) : ''
  }]);
  const plan = conversations.lastPlan(updated);
  if (PLAN_STATUS[type] && plan && plan.planId === planId && ['pending', 'confirmed'].includes(plan.status)) {
    updated = conversations.setPlanStatus(db, userId, updated, planId, PLAN_STATUS[type]);
  }
  return res.json({ ok: true });
});

router.post('/conversations/:id/feedback', (req, res) => {
  const db = req.app.locals.db;
  const userId = req.session.userId;
  const conversation = conversations.get(db, userId, req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Conversación no encontrada' });
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  if (note.length > 1000) return res.status(400).json({ error: 'La nota puede tener hasta 1000 caracteres.' });
  conversations.append(db, userId, conversation, [{ kind: 'feedback', text: note }]);
  return res.json({ ok: true });
});

router.get('/conversations', (req, res) => {
  res.json(conversations.list(req.app.locals.db, req.session.userId));
});

router.get('/conversations/export', (req, res) => {
  res.json({ exportedAt: new Date().toISOString(), ...conversations.exportAll(req.app.locals.db, req.session.userId) });
});

router.delete('/conversations', (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 5000) return res.status(400).json({ error: 'Indicá qué conversaciones borrar.' });
  res.json({ deleted: conversations.remove(req.app.locals.db, req.session.userId, ids) });
});

router.post('/transcriptions', requireProvider, (req, res) => {
  // Acquire the per-account slot before buffering the upload.
  return respond(req, res, async () => {
    const file = await new Promise((resolve, reject) => upload(req, res, error => error ? reject(error) : resolve(req.file)));
    if (!file?.size || !Object.hasOwn(secretary.AUDIO_EXTENSIONS, file.mimetype)) {
      return { error: 'No se recibió un audio compatible. Podés volver a grabar o escribir el mensaje.' };
    }
    return { text: await secretary.transcribe(file) };
  }, 'No pude transcribir el audio. Podés volver a grabar o escribir el mensaje.');
});

module.exports = router;

const express = require('express');
const multer = require('multer');
const { requireAuth } = require('../middleware/auth');
const secretary = require('../services/secretary');

const router = express.Router();
const requests = new Map();
const WINDOW = 60 * 60 * 1000;
const LIMIT = 60;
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
  if (!secretary.configured()) return res.status(503).json({ error: 'Todavía falta configurar el servicio de Secretario virtual.' });
  next();
});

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
    if (result.error) return res.status(400).json({ error: result.error });
    return res.json(result);
  } catch (error) {
    if (error instanceof multer.MulterError) {
      return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: 'La grabación no es válida o supera el tamaño permitido.' });
    }
    res.status(502).json({ error: unavailable });
  } finally {
    state.running = false;
  }
}

router.post('/chat', (req, res) => {
  const input = secretary.chatInput(req.body?.messages);
  if (!input) return res.status(400).json({ error: 'Revisá el mensaje y volvé a enviarlo.' });
  return respond(req, res, async () => ({ text: await secretary.reply(input) }), 'Por ahora no pude responder. Probá de nuevo en un rato.');
});

router.post('/transcriptions', (req, res) => {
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

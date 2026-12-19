'use strict';

// Access and voice for the Secretario virtual. The conversation itself lives in secretary-agent.js.
const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const MAX_MESSAGE_LENGTH = 2000;
const AUDIO_EXTENSIONS = { 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg' };

function allowed(userId) {
  return Boolean(userId && (process.env.SECRETARY_USER_IDS || '').split(',').map(id => id.trim()).includes(userId));
}

function configured() {
  return Boolean(process.env.OPENAI_API_KEY?.trim());
}

async function transcribe(file) {
  const form = new FormData();
  form.append('file', new Blob([file.buffer], { type: file.mimetype }), `voice.${AUDIO_EXTENSIONS[file.mimetype]}`);
  form.append('model', process.env.SECRETARY_AUDIO_MODEL || 'gpt-transcribe');
  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY.trim()}` },
    body: form,
    redirect: 'error',
    signal: AbortSignal.timeout(45000)
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`OpenAI request failed (${response.status})`);
  }
  const result = await response.json();
  return typeof result.text === 'string' ? result.text.trim().slice(0, MAX_MESSAGE_LENGTH) : '';
}

module.exports = { allowed, configured, transcribe, MAX_AUDIO_BYTES, MAX_MESSAGE_LENGTH, AUDIO_EXTENSIONS };

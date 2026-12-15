const { randomUUID } = require('node:crypto');

const TTL = 10 * 60 * 1000;

// The server owns the canonical plan. Each action gets a distinct proposal store.
function createProposalStore() {
  const entries = new Map();
  return {
    remember(sessionId, userId, payload) {
      const now = Date.now();
      for (const [id, entry] of entries) {
        if (entry.expires <= now || (entry.sessionId === sessionId && !entry.result)) entries.delete(id);
      }
      const id = randomUUID();
      entries.set(id, { ...payload, sessionId, userId, expires: now + TTL });
      return id;
    },
    find(sessionId, userId, id) {
      const entry = typeof id === 'string' && entries.get(id);
      return entry && entry.sessionId === sessionId && entry.userId === userId && entry.expires > Date.now() ? entry : null;
    },
    discard(sessionId, userId, id) {
      const entry = this.find(sessionId, userId, id);
      if (entry && !entry.result) entries.delete(id);
    }
  };
}

module.exports = { createProposalStore };

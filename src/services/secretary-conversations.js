'use strict';

// Archive of Secretary conversations, per user: what Eduardo said, what the agent read and proposed, what the app ran
// and how it ended. It is the input for reviewing failures and for training/evaluation exports.
// shortcut: each append rewrites the user's whole collection file (JsonDB); move to one file per conversation if
// the archive grows to thousands of long conversations between exports.
const COLLECTION = 'secretary_conversations';
const MAX_ENTRIES = 2000;
const LIMITS = { user: 2000, assistant: 4000, lookup: 4000, error: 1000, feedback: 1000, event: 1000 };
const KINDS = new Set(['user', 'assistant', 'lookup', 'plan', 'event', 'error', 'feedback']);

const clip = (value, max) => (typeof value === 'string' ? value.slice(0, max) : value);

function create(db, userId, model) {
  const now = new Date().toISOString();
  return db.create(COLLECTION, { userId, startedAt: now, updatedAt: now, model, usage: { calls: 0, input: 0, cached: 0, output: 0 }, entries: [] }, userId);
}

function get(db, userId, id) {
  return typeof id === 'string' ? db.findById(COLLECTION, id, userId) : null;
}

function bounded(entry) {
  if (!KINDS.has(entry.kind)) throw new Error(`Unknown conversation entry ${entry.kind}`);
  const max = LIMITS[entry.kind] || 1000;
  return { at: new Date().toISOString(), ...entry, ...(entry.text !== undefined ? { text: clip(String(entry.text), max) } : {}) };
}

// Appends entries (and token usage) to a conversation and returns the updated record.
function append(db, userId, conversation, entries, usage) {
  const next = [...conversation.entries, ...entries.map(bounded)];
  const total = { ...conversation.usage };
  if (usage) for (const key of Object.keys(total)) total[key] += Number(usage[key]) || 0;
  return db.update(COLLECTION, conversation.id, {
    entries: next.length > MAX_ENTRIES ? next.slice(next.length - MAX_ENTRIES) : next,
    usage: total,
    updatedAt: new Date().toISOString()
  }, userId);
}

function lastPlan(conversation) {
  return conversation.entries.findLast(entry => entry.kind === 'plan') || null;
}

// Plans are immutable entries; status changes rewrite that entry in place.
function setPlanStatus(db, userId, conversation, planId, status) {
  const entries = conversation.entries.map(entry => (entry.kind === 'plan' && entry.planId === planId ? { ...entry, status } : entry));
  return db.update(COLLECTION, conversation.id, { entries, updatedAt: new Date().toISOString() }, userId);
}

function list(db, userId) {
  return db.findAll(COLLECTION, userId)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map(item => ({
      id: item.id, startedAt: item.startedAt, updatedAt: item.updatedAt, model: item.model, usage: item.usage,
      entries: item.entries.length,
      first: item.entries.find(entry => entry.kind === 'user')?.text?.slice(0, 120) || '',
      feedback: item.entries.filter(entry => entry.kind === 'feedback').length
    }));
}

// One conversation per JSONL line, oldest first.
function exportAll(db, userId) {
  const all = db.findAll(COLLECTION, userId).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  return { ids: all.map(item => item.id), jsonl: all.map(({ userId: owner, ...item }) => JSON.stringify(item)).join('\n') };
}

function remove(db, userId, ids) {
  const wanted = new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []);
  const all = db.findAll(COLLECTION, userId);
  const keep = all.filter(item => !wanted.has(item.id));
  if (keep.length !== all.length) db.replace(COLLECTION, userId, keep);
  return all.length - keep.length;
}

module.exports = { COLLECTION, MAX_ENTRIES, create, get, append, lastPlan, setPlanStatus, list, exportAll, remove };

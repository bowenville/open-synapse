// Portable schema: TEXT ids, BIGINT millisecond timestamps set by the app, no engine-specific defaults.
// The only difference between engines is how a vector is stored (only used by the sqlite memory store).
export function SCHEMA(kind) {
  const blob = kind === 'postgres' ? 'BYTEA' : 'BLOB';
  return [
    `CREATE TABLE IF NOT EXISTS users (
      id         TEXT PRIMARY KEY,
      email      TEXT UNIQUE NOT NULL,
      password   TEXT NOT NULL,
      name       TEXT NOT NULL DEFAULT '',
      role       TEXT NOT NULL DEFAULT 'user',
      token_version INTEGER NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS messages (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL,
      role       TEXT NOT NULL,
      content    TEXT NOT NULL,
      created_at BIGINT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(user_id, conversation_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS conversations (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title      TEXT NOT NULL DEFAULT '',
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at)`,
    // Source of truth for long-term memory. The vector index (sqlite column or Qdrant) can always be
    // rebuilt from this table. Superseded rows are KEPT as history and skipped by recall.
    `CREATE TABLE IF NOT EXISTS memories (
      id            TEXT PRIMARY KEY,
      user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text          TEXT NOT NULL,
      source        TEXT NOT NULL DEFAULT 'exchange',
      created_at    BIGINT NOT NULL,
      superseded_at BIGINT,
      superseded_reason TEXT,
      embedding     ${blob}
    )`,
    `CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS images (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      prompt     TEXT NOT NULL,
      file       TEXT NOT NULL,
      created_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS documents (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      filename   TEXT NOT NULL,
      chunks     INTEGER NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL
    )`,
    // Outbox for clients that can miss a reply (a phone that loses the stream): every reply waits
    // here until the client acknowledges it, so nothing is ever lost.
    `CREATE TABLE IF NOT EXISTS pending_replies (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text       TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      delivered  INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_pending_user ON pending_replies(user_id, delivered, created_at)`,
    // Sign in with Apple: Apple's stable user id -> our account.
    `CREATE TABLE IF NOT EXISTS apple_accounts (
      sub        TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS journal_entries (
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date       TEXT NOT NULL,
      content    TEXT NOT NULL DEFAULT '',
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, date)
    )`,
  ];
}

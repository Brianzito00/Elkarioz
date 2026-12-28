CREATE TABLE IF NOT EXISTS fichas (
  id_unico TEXT PRIMARY KEY,
  uid_sala TEXT NOT NULL DEFAULT '',
  dados TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fichas_uid_sala ON fichas(uid_sala);
import { pool } from "./pool.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id           BIGSERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  currency     TEXT NOT NULL DEFAULT 'USD',
  balance      BIGINT NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS transfers (
  id               BIGSERIAL PRIMARY KEY,
  idempotency_key  TEXT UNIQUE,
  amount           BIGINT NOT NULL CHECK (amount > 0),
  currency         TEXT NOT NULL DEFAULT 'USD',
  from_account     BIGINT NOT NULL REFERENCES accounts(id),
  to_account       BIGINT NOT NULL REFERENCES accounts(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_account <> to_account)
);

CREATE TABLE IF NOT EXISTS entries (
  id           BIGSERIAL PRIMARY KEY,
  transfer_id  BIGINT NOT NULL REFERENCES transfers(id),
  account_id   BIGINT NOT NULL REFERENCES accounts(id),
  delta        BIGINT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS entries_account_idx ON entries(account_id);
`;

async function migrate() {
  await pool.query(SCHEMA);
  console.log("Migration complete.");
  await pool.end();
}

migrate().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});

import { pool, withTransaction } from "../db/pool.js";

export async function createAccount({ name, currency = "USD" }) {
  if (!name || typeof name !== "string") {
    throw new ApiError(400, "name is required");
  }
  const { rows } = await pool.query(
    "INSERT INTO accounts (name, currency) VALUES ($1, $2) RETURNING *",
    [name, currency]
  );
  return rows[0];
}

export async function getAccount(id) {
  const { rows } = await pool.query("SELECT * FROM accounts WHERE id = $1", [id]);
  if (rows.length === 0) throw new ApiError(404, "account not found");
  return rows[0];
}

export async function createTransfer({
  fromAccount,
  toAccount,
  amount,
  currency = "USD",
  idempotencyKey = null,
}) {
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new ApiError(400, "amount must be a positive integer (minor units)");
  }
  if (fromAccount === toAccount) {
    throw new ApiError(400, "fromAccount and toAccount must differ");
  }

  return withTransaction(async (client) => {
    if (idempotencyKey) {
      const existing = await client.query(
        "SELECT * FROM transfers WHERE idempotency_key = $1",
        [idempotencyKey]
      );
      if (existing.rows.length > 0) return existing.rows[0];
    }

    // ORDER BY id is what actually prevents deadlock: concurrent transfers in
    // opposite directions (A->B and B->A) must grab their row locks in the same
    // order, or they deadlock holding one lock each. Sorting the parameters is
    // not enough -- IN (...) leaves lock order up to the scan.
    const locked = await client.query(
      "SELECT id, balance, currency FROM accounts WHERE id IN ($1, $2) ORDER BY id FOR UPDATE",
      [fromAccount, toAccount]
    );
    const byId = new Map(locked.rows.map((r) => [Number(r.id), r]));
    const src = byId.get(fromAccount);
    const dst = byId.get(toAccount);
    if (!src || !dst) throw new ApiError(404, "one or both accounts not found");

    if (src.currency !== currency || dst.currency !== currency) {
      throw new ApiError(400, "currency mismatch between accounts and transfer");
    }

    if (BigInt(src.balance) < BigInt(amount)) {
      throw new ApiError(422, "insufficient funds");
    }

    const { rows: tRows } = await client.query(
      `INSERT INTO transfers (idempotency_key, amount, currency, from_account, to_account)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [idempotencyKey, amount, currency, fromAccount, toAccount]
    );
    const transfer = tRows[0];

    await client.query(
      `INSERT INTO entries (transfer_id, account_id, delta) VALUES ($1, $2, $3), ($1, $4, $5)`,
      [transfer.id, fromAccount, -amount, toAccount, amount]
    );

    await client.query("UPDATE accounts SET balance = balance - $1 WHERE id = $2", [
      amount,
      fromAccount,
    ]);
    await client.query("UPDATE accounts SET balance = balance + $1 WHERE id = $2", [
      amount,
      toAccount,
    ]);

    return transfer;
  });
}

export async function getEntries(accountId) {
  const { rows } = await pool.query(
    "SELECT * FROM entries WHERE account_id = $1 ORDER BY id DESC",
    [accountId]
  );
  return rows;
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

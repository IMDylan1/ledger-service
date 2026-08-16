import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { pool } from "../src/db/pool.js";
import {
  createAccount,
  getAccount,
  createTransfer,
  getEntries,
  ApiError,
} from "../src/services/ledger.js";

// Accounts open at a zero balance and money can only move between existing
// accounts, so there is no API path that puts the first dollar into the system.
// Tests seed balances directly.
async function fund(id, amount) {
  await pool.query("UPDATE accounts SET balance = $1 WHERE id = $2", [amount, id]);
}

async function balanceOf(id) {
  const account = await getAccount(id);
  return BigInt(account.balance);
}

let suffix;

before(() => {
  suffix = `test-${Date.now()}-${Math.random().toString(16).slice(2)}`;
});

after(async () => {
  await pool.end();
});

async function pair({ srcBalance = 0, currency = "USD" } = {}) {
  const src = await createAccount({ name: `src-${suffix}-${Math.random()}`, currency });
  const dst = await createAccount({ name: `dst-${suffix}-${Math.random()}`, currency });
  if (srcBalance > 0) await fund(src.id, srcBalance);
  return [Number(src.id), Number(dst.id)];
}

test("a new account opens at a zero balance", async () => {
  const account = await createAccount({ name: `open-${suffix}` });
  assert.equal(BigInt(account.balance), 0n);
  assert.equal(account.currency, "USD");
});

test("a transfer moves the money and conserves the total", async () => {
  const [src, dst] = await pair({ srcBalance: 10_000 });

  const before = (await balanceOf(src)) + (await balanceOf(dst));
  await createTransfer({ fromAccount: src, toAccount: dst, amount: 3000 });

  assert.equal(await balanceOf(src), 7000n);
  assert.equal(await balanceOf(dst), 3000n);
  assert.equal((await balanceOf(src)) + (await balanceOf(dst)), before);
});

test("a transfer writes two entries that sum to zero", async () => {
  const [src, dst] = await pair({ srcBalance: 5000 });
  const transfer = await createTransfer({
    fromAccount: src,
    toAccount: dst,
    amount: 1250,
  });

  const srcEntries = await getEntries(src);
  const dstEntries = await getEntries(dst);
  const mine = [...srcEntries, ...dstEntries].filter(
    (e) => Number(e.transfer_id) === Number(transfer.id)
  );

  assert.equal(mine.length, 2);
  assert.equal(
    mine.reduce((sum, e) => sum + BigInt(e.delta), 0n),
    0n
  );
});

test("an overdraft is rejected and leaves both balances untouched", async () => {
  const [src, dst] = await pair({ srcBalance: 500 });

  await assert.rejects(
    () => createTransfer({ fromAccount: src, toAccount: dst, amount: 1000 }),
    (err) => err instanceof ApiError && err.status === 422
  );

  assert.equal(await balanceOf(src), 500n);
  assert.equal(await balanceOf(dst), 0n);
});

test("replaying an idempotency key returns the first transfer without moving money twice", async () => {
  const [src, dst] = await pair({ srcBalance: 10_000 });
  const key = `idem-${suffix}-${Math.random()}`;

  const first = await createTransfer({
    fromAccount: src,
    toAccount: dst,
    amount: 2500,
    idempotencyKey: key,
  });
  const replay = await createTransfer({
    fromAccount: src,
    toAccount: dst,
    amount: 2500,
    idempotencyKey: key,
  });

  assert.equal(Number(replay.id), Number(first.id));
  assert.equal(await balanceOf(src), 7500n);
  assert.equal(await balanceOf(dst), 2500n);
});

test("a currency mismatch between accounts and transfer is rejected", async () => {
  const [src, dst] = await pair({ srcBalance: 5000, currency: "EUR" });

  await assert.rejects(
    () => createTransfer({ fromAccount: src, toAccount: dst, amount: 100, currency: "USD" }),
    (err) => err instanceof ApiError && err.status === 400
  );
});

test("a transfer to the same account is rejected", async () => {
  const [src] = await pair({ srcBalance: 5000 });

  await assert.rejects(
    () => createTransfer({ fromAccount: src, toAccount: src, amount: 100 }),
    (err) => err instanceof ApiError && err.status === 400
  );
});

test("non-positive and fractional amounts are rejected", async () => {
  const [src, dst] = await pair({ srcBalance: 5000 });

  for (const amount of [0, -100, 19.99]) {
    await assert.rejects(
      () => createTransfer({ fromAccount: src, toAccount: dst, amount }),
      (err) => err instanceof ApiError && err.status === 400
    );
  }
});

test("a transfer against an unknown account is rejected", async () => {
  const [src] = await pair({ srcBalance: 5000 });

  await assert.rejects(
    () => createTransfer({ fromAccount: src, toAccount: 2_147_483_000, amount: 100 }),
    (err) => err instanceof ApiError && err.status === 404
  );
});

test("an unknown account id is a 404, not a crash", async () => {
  await assert.rejects(
    () => getAccount(2_147_483_000),
    (err) => err instanceof ApiError && err.status === 404
  );
});

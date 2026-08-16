# ledger-service

A double-entry accounting ledger API in Node/Express on PostgreSQL, with atomic
transfers, idempotent writes, and balance integrity enforced in the database.

## Why double-entry

Every transfer writes **two** rows to `entries` — a negative delta on the source
account and an equal positive delta on the destination. The two always sum to
zero, so the total money in the system is invariant: you can recompute any
balance by summing that account's entries, and a bug that loses or invents money
shows up immediately as a non-zero system-wide sum. This is how real ledgers are
built, and it's why `accounts.balance` is a cache of the entry history rather
than the source of truth.

## Design decisions worth defending

**Money is stored as `BIGINT` minor units (cents), never floats.** `0.1 + 0.2`
is not `0.3` in IEEE 754, and rounding drift in a ledger is unrecoverable.
The API accepts and returns integer cents; `2500` means $25.00.

**Transfers are atomic.** The balance check, the `transfers` insert, the two
`entries` inserts, and both balance updates happen inside a single transaction
(`withTransaction` in `src/db/pool.js`). A crash halfway through rolls back
entirely — there is no state where one account was debited and the other was
never credited.

**Rows are locked in a consistent order.** The transfer selects both account
rows `ORDER BY id FOR UPDATE`. Two simultaneous transfers in opposite directions
(A→B and B→A) would otherwise each hold one row lock and wait forever on the
other — a deadlock. Sorting the *parameters* is not sufficient, because
`WHERE id IN ($1, $2)` leaves lock acquisition up to the scan order; the
`ORDER BY` is what actually forces it.

**Writes are idempotent.** Clients pass an `Idempotency-Key` header. If a key
has been seen, the original transfer is returned and no money moves again — the
correct behavior when a client times out and retries a request that actually
succeeded. A `UNIQUE` constraint on `idempotency_key` is the backstop, so
correctness does not depend on the application-level check winning a race.

**Integrity is enforced in the schema, not just the code.** `CHECK (amount > 0)`,
`CHECK (from_account <> to_account)`, and foreign keys on every account
reference mean a bug in the service layer still cannot write a corrupt ledger.

## Setup

Requires Node 18+ and PostgreSQL 14+.

This machine runs Postgres via [Postgres.app](https://postgresapp.com) rather
than Homebrew, because macOS Ventura has aged out of Homebrew's support window —
`brew install postgresql@16` finds no prebuilt bottle and compiles from source
(over an hour, CMake included).

```bash
# Start the database (Postgres.app binaries are not on PATH by default)
export PATH="/Applications/Postgres.app/Contents/Versions/latest/bin:$PATH"
pg_ctl -D "$HOME/Library/Application Support/Postgres/var-16" start

createdb ledger
npm install
npm run migrate
npm test
npm start          # listens on :3000
```

Connection settings live in `.env` and are loaded by Node's native
`--env-file-if-exists` flag — there is no `dotenv` dependency. Without that flag
the pool silently falls back to user `postgres`, a role that does not exist on a
Mac install, and every query fails with a confusing connection error.

## API

| Method | Path                         | Notes                                    |
| ------ | ---------------------------- | ---------------------------------------- |
| GET    | `/health`                    | liveness                                 |
| POST   | `/api/accounts`              | `{ name, currency? }`                    |
| GET    | `/api/accounts/:id`          | 404 if unknown                           |
| GET    | `/api/accounts/:id/entries`  | that account's half of every transfer    |
| POST   | `/api/transfers`             | `{ fromAccount, toAccount, amount }`, honors `Idempotency-Key` |

Errors return `{ "error": "..." }` with a meaningful status: `400` invalid
request, `404` unknown account, `422` insufficient funds.

```bash
# Create, transfer, and prove the retry does not double-spend
curl -s -X POST localhost:3000/api/accounts \
  -H 'Content-Type: application/json' -d '{"name":"Alice"}'

curl -s -X POST localhost:3000/api/transfers \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: key-001' \
  -d '{"fromAccount":1,"toAccount":2,"amount":3000}'
```

## Tests

`npm test` runs 10 integration tests against a live database using Node's
built-in test runner. They exercise the real service layer — money conservation,
the two entries summing to zero, overdraft rejection leaving both balances
untouched, idempotent replay, currency mismatch, self-transfer, fractional and
non-positive amounts, and unknown accounts.

The tests intentionally hit a real Postgres rather than a mock. The properties
worth testing here — transaction atomicity, `FOR UPDATE` lock ordering, the
`UNIQUE` idempotency constraint — live in the database, and a mocked `pg` client
would assert only that the code calls the functions it calls.

## Known gaps

**There is no deposit path.** Accounts open at a zero balance and money can only
move between existing accounts, so no first dollar can enter the system. A real
implementation adds an equity/funding account permitted to hold a negative
balance, so that a deposit is still a balanced two-sided entry. The tests seed
balances with direct SQL to work around this.

**Idempotency does not verify request equivalence.** Reusing a key with a
different amount returns the original transfer instead of rejecting the
mismatch. Stripe fingerprints the request body and returns a `422` on conflict.

**No auth, no pagination, no rate limiting** — out of scope for a ledger core.

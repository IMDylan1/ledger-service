import { Router } from "express";
import {
  createAccount,
  getAccount,
  createTransfer,
  getEntries,
  ApiError,
} from "../services/ledger.js";

export const router = Router();

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

router.post(
  "/accounts",
  wrap(async (req, res) => {
    const account = await createAccount(req.body);
    res.status(201).json(account);
  })
);

router.get(
  "/accounts/:id",
  wrap(async (req, res) => {
    const account = await getAccount(Number(req.params.id));
    res.json(account);
  })
);

router.get(
  "/accounts/:id/entries",
  wrap(async (req, res) => {
    const entries = await getEntries(Number(req.params.id));
    res.json(entries);
  })
);

router.post(
  "/transfers",
  wrap(async (req, res) => {
    const transfer = await createTransfer({
      fromAccount: Number(req.body.fromAccount),
      toAccount: Number(req.body.toAccount),
      amount: Number(req.body.amount),
      currency: req.body.currency,
      idempotencyKey: req.get("Idempotency-Key") || req.body.idempotencyKey || null,
    });
    res.status(201).json(transfer);
  })
);

router.use((err, _req, res, _next) => {
  if (err instanceof ApiError) {
    return res.status(err.status).json({ error: err.message });
  }
  console.error(err);
  res.status(500).json({ error: "internal server error" });
});

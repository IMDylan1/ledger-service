import express from "express";
import { router } from "./routes/index.js";

const app = express();
app.use(express.json());

app.get("/health", (_req, res) => res.json({ status: "ok" }));
app.use("/api", router);

const PORT = Number(process.env.PORT) || 3000;

if (process.env.NODE_ENV !== "test") {
  app.listen(PORT, () => console.log(`Ledger service listening on :${PORT}`));
}

export { app };

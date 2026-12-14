// GET /api/health -> which models the server can use (no keys or secrets are returned).

import { availableModels, modelChain } from "./_lib/providers.js";

export default function handler(req, res) {
  const models = availableModels().map(({ id, label, price }) => ({ id, label, paid: !!price?.[0] }));
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ ok: true, aiEnabled: models.length > 0, models, defaultModel: modelChain(null)[0] || null });
}

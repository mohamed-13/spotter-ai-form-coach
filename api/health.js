// GET /api/health -> which models the server can use, plus the public Supabase config for sign-in.
// Never returns secrets: the Supabase anon key is public by design (row-level security protects the data).

import { availableModels, modelChain } from "./_lib/providers.js";

export default function handler(req, res) {
  const models = availableModels().map(({ id, label, price }) => ({ id, label, paid: !!price?.[0] }));
  // Accept the URL with or without a trailing /rest/v1/ (both are shown in the Supabase dashboard).
  const url = (process.env.SUPABASE_URL || "").trim().replace(/\/(rest\/v1\/?)?$/, "").replace(/\/+$/, "");
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || "").trim();
  // Guard: a secret / service-role key must never reach the browser. It bypasses row-level security.
  const isSecret = /^sb_secret_/.test(anonKey) || jwtRole(anonKey) === "service_role";
  if (isSecret) console.error("SUPABASE_ANON_KEY holds a secret key. Use the publishable (anon) key. Accounts are disabled.");
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({
    ok: true,
    aiEnabled: models.length > 0,
    models,
    defaultModel: modelChain(null)[0] || null,
    supabase: url && anonKey && !isSecret ? { url, anonKey } : null,
  });
}

function jwtRole(key) {
  try {
    return JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString()).role;
  } catch {
    return null;
  }
}

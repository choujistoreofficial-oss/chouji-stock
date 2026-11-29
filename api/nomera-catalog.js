import { method, send, handleError } from "./_lib/http.js";
import { nomera } from "./_lib/nomera.js";
export default async function handler(req, res) {
  if (!method(req, res, ["GET"])) return;
  try { const r = await nomera("/otp/catalog"); res.setHeader("X-Nomera-Request-Id", r.requestId || ""); return send(res, 200, r.data); }
  catch (e) { return handleError(res, e); }
}

export function send(res, status, payload) {
  return res.status(status).json(payload);
}
export function method(req, res, allowed) {
  if (!allowed.includes(req.method)) {
    res.setHeader("Allow", allowed.join(", "));
    send(res, 405, { success: false, code: "METHOD_NOT_ALLOWED" });
    return false;
  }
  res.setHeader("Cache-Control", "no-store");
  return true;
}
export function readBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
  const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : req.body;
  if (typeof raw === "string" && raw.trim()) {
    try { return JSON.parse(raw); }
    catch { throw Object.assign(new Error("JSON body tidak valid."), { status: 400, code: "INVALID_JSON" }); }
  }
  return {};
}
export function handleError(res, error) {
  const status = Number.isInteger(error?.status) ? error.status : 502;
  const payload = { success: false, code: error?.code || "BACKEND_ERROR", message: error?.message || "Permintaan gagal." };
  if (error?.requestId) payload.requestId = error.requestId;
  if (error?.retryAfterSeconds) payload.retryAfterSeconds = error.retryAfterSeconds;
  return send(res, status, payload);
}

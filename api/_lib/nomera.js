const BASE = "https://nomera.cloud/api/v1";

function key() {
  const value = process.env.NOMERA_API_KEY;
  if (!value || value.startsWith("ISI_")) {
    throw Object.assign(new Error("NOMERA_API_KEY belum diatur di environment backend."), { status: 500, code: "KEY_NOT_CONFIGURED" });
  }
  return value;
}
export async function nomera(path, { method = "GET", body } = {}) {
  if (!/^\/(otp|deposits)\//.test(path) || /[\r\n#]/.test(path)) {
    throw Object.assign(new Error("Path API tidak valid."), { status: 400, code: "INVALID_PATH" });
  }
  const url = new URL(BASE + path);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18000);
  try {
    const response = await fetch(url, {
      method, signal: controller.signal, redirect: "error",
      headers: {
        Authorization: `Bearer ${key()}`,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    const requestId = response.headers.get("x-nomera-request-id") || undefined;
    let data;
    try { data = await response.json(); }
    catch { throw Object.assign(new Error("Respons Nomera bukan JSON."), { status: 502, code: "INVALID_RESPONSE", requestId }); }
    if (!response.ok || data?.success !== true) {
      const retryAfterSeconds = Number(data?.retryAfterSeconds || response.headers.get("retry-after") || 0);
      throw Object.assign(new Error(data?.message || "Permintaan Nomera gagal."), {
        status: response.status === 429 ? 429 : (response.status >= 400 && response.status < 500 ? response.status : 502),
        code: data?.code || "NOMERA_API_ERROR", requestId,
        retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : 0
      });
    }
    return { data, requestId };
  } catch (error) {
    if (controller.signal.aborted) throw Object.assign(new Error("Request timeout. Untuk create-order, ulangi dengan idempotencyKey yang sama."), { status: 504, code: "REQUEST_TIMEOUT" });
    if (error?.code) throw error;
    throw Object.assign(new Error("Koneksi ke Nomera gagal."), { status: 502, code: "NETWORK_ERROR" });
  } finally { clearTimeout(timer); }
}
export function validIdempotencyKey(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(value);
}

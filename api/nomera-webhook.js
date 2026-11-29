import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { send } from "./_lib/http.js";
export const config = { api: { bodyParser: false } };

async function getRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}
function validSignature(raw, header, secret) {
  if (!secret || !/^sha256=[a-f0-9]{64}$/.test(String(header || ""))) return false;
  const expected = Buffer.from("sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex"));
  const received = Buffer.from(String(header));
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
}
export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return send(res, 405, { received: false }); }
  try {
    const secret = process.env.NOMERA_WEBHOOK_SECRET;
    if (!secret || secret.startsWith("ISI_")) return send(res, 500, { received: false, code: "WEBHOOK_SECRET_NOT_CONFIGURED" });
    const raw = await getRawBody(req);
    if (raw.length > 256 * 1024) return send(res, 413, { received: false, code: "BODY_TOO_LARGE" });
    if (!validSignature(raw, req.headers["x-nomera-signature"], secret)) return send(res, 401, { received: false, code: "INVALID_SIGNATURE" });
    let event;
    try { event = JSON.parse(raw.toString("utf8")); } catch { return send(res, 400, { received: false, code: "INVALID_JSON" }); }
    if (!event?.id || !["order.updated", "order.sms_received", "order.otp_received", "deposit.updated"].includes(event.event) || !event.data) {
      return send(res, 400, { received: false, code: "INVALID_EVENT" });
    }
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    // Inbox insert is the ACK boundary. Existing schema uses event_type + payload.
    const { error: insertError } = await db.from("nomera_webhook_events").insert({
      event_id: String(event.id), event_type: String(event.event),
      provider_order_id: event.data.orderId ? String(event.data.orderId) : null,
      payload: event, processing_status: "RECEIVED"
    });
    if (insertError && insertError.code !== "23505") return send(res, 503, { received: false, code: "WEBHOOK_STORAGE_FAILED" });
    if (insertError?.code === "23505") {
      const { data: previous, error: readError } = await db.from("nomera_webhook_events")
        .select("processing_status").eq("event_id", String(event.id)).maybeSingle();
      if (readError) return send(res, 503, { received: false, code: "WEBHOOK_STORAGE_FAILED" });
      if (previous?.processing_status === "PROCESSED") return send(res, 200, { received: true, duplicate: true });
    }
    if (event.data.orderId) {
      const order = event.data;
      const patch = {
        status: order.status || undefined,
        phone_number: order.phoneNumber || undefined,
        otp_code: order.otp?.code || order.otpCode || undefined,
        otp_message: order.otp?.message || order.otpMessage || undefined,
        updated_at: new Date().toISOString()
      };
      Object.keys(patch).forEach(k => patch[k] === undefined && delete patch[k]);
      const { data: saved, error: updateError } = await db.from("nomera_orders")
        .update(patch).eq("provider_order_id", String(event.data.orderId)).select("id").maybeSingle();
      if (updateError) return send(res, 503, { received: false, code: "ORDER_UPDATE_FAILED" });
      const terminal = String(order.status || "");
      if (saved && (event.event === "order.otp_received" || order.otp?.received === true || terminal === "SUCCESS")) {
        const { error: captureError } = await db.rpc("nomera_capture_customer_wallet", {
          p_provider_order_id: String(event.data.orderId)
        });
        if (captureError) return send(res, 503, { received: false, code: "CUSTOMER_CAPTURE_PENDING" });
      }
      if (saved && ["CANCELED", "EXPIRED", "CREATE_FAILED"].includes(terminal) &&
          order.refund?.status === "COMPLETED") {
        const { error: refundError } = await db.rpc("nomera_refund_customer_wallet", {
          p_provider_order_id: String(event.data.orderId)
        });
        if (refundError) return send(res, 503, { received: false, code: "CUSTOMER_REFUND_PENDING" });
      }
    }
    const { error: markProcessedError } = await db.from("nomera_webhook_events")
      .update({ processing_status: "PROCESSED", processed_at: new Date().toISOString(), last_error: null })
      .eq("event_id", String(event.id));
    if (markProcessedError) return send(res, 503, { received: false, code: "WEBHOOK_MARK_PROCESSED_FAILED" });
    return send(res, 200, { received: true, ...(insertError?.code === "23505" ? { duplicate: true } : {}) });
  } catch {
    return send(res, 503, { received: false, code: "WEBHOOK_RECEIVER_ERROR" });
  }
}

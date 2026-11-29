import { method, readBody, send, handleError } from "./_lib/http.js";
import { nomera } from "./_lib/nomera.js";
import { authenticatedUser } from "./_lib/supabase.js";
import { findOwnedOrder, saveSnapshot, finalizePartnerWallet } from "./_lib/order.js";
export default async function handler(req, res) {
  if (!method(req, res, ["POST"])) return;
  try {
    const user = await authenticatedUser(req);
    const { orderId = "" } = readBody(req);
    const id = String(orderId);
    if (!id) return send(res, 400, { success: false, code: "ORDER_ID_REQUIRED" });
    const { db, row } = await findOwnedOrder(user.id, id);
    const result = await nomera("/otp/check-order-status", { method: "POST", body: { orderId: id } });
    const order = result.data.order || result.data;
    await saveSnapshot(db, row, result.data);
    if (order.otp?.received === true || order.otp?.code || order.otpCode || order.status === "SUCCESS") {
      const { error: captureError } = await db.rpc("nomera_capture_customer_wallet", { p_provider_order_id: id });
      if (captureError) throw Object.assign(new Error("Status OTP diterima, tetapi penyelesaian saldo pelanggan tertunda."), { status: 503, code: "CUSTOMER_CAPTURE_PENDING" });
    }
    await finalizePartnerWallet(db, id, String(order.status || ""), String(order.refund?.status || ""));
    res.setHeader("X-Nomera-Request-Id", result.requestId || "");
    return send(res, 200, result.data);
  } catch (e) { return handleError(res, e); }
}

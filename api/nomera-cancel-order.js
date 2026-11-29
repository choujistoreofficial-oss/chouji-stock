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
    const snapshot = await nomera("/otp/my-order/" + encodeURIComponent(id));
    const order = snapshot.data.order || snapshot.data;
    const c = order.cancellation || {};
    if (c.allowed !== true || order.otp?.received === true || ["SMS_RECEIVED", "SUCCESS"].includes(order.status)) {
      await saveSnapshot(db, row, snapshot.data);
      return send(res, 409, { success: false, code: "CANCEL_NOT_ALLOWED", order: snapshot.data });
    }
    const result = await nomera("/otp/cancel-order", { method: "POST", body: { orderId: id } });
    const canceled = result.data.cancellation?.confirmed === true;
    const refunded = result.data.refund?.status === "COMPLETED";
    await saveSnapshot(db, row, result.data);
    if (result.data.success === true && canceled && refunded) {
      await finalizePartnerWallet(db, id, String(result.data.order?.status || "CANCELED"), "COMPLETED");
    }
    res.setHeader("X-Nomera-Request-Id", result.requestId || "");
    return send(res, 200, result.data);
  } catch (e) { return handleError(res, e); }
}

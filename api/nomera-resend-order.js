import { method, readBody, send, handleError } from "./_lib/http.js";
import { nomera } from "./_lib/nomera.js";
import { authenticatedUser } from "./_lib/supabase.js";
import { findOwnedOrder, saveSnapshot } from "./_lib/order.js";
export default async function handler(req, res) {
  if (!method(req, res, ["POST"])) return;
  try {
    const user = await authenticatedUser(req);
    const { orderId = "" } = readBody(req);
    const id = String(orderId);
    if (!id) return send(res, 400, { success: false, code: "ORDER_ID_REQUIRED" });
    const { db, row } = await findOwnedOrder(user.id, id);
    const snap = await nomera("/otp/my-order/" + encodeURIComponent(id));
    const o = snap.data.order || snap.data;
    if (o.canResend !== true && o.nextAction !== "RESEND_AVAILABLE") {
      await saveSnapshot(db, row, snap.data);
      return send(res, 409, { success: false, code: "RESEND_NOT_AVAILABLE", order: snap.data });
    }
    const result = await nomera("/otp/resend-order", { method: "POST", body: { orderId: id } });
    await saveSnapshot(db, row, result.data);
    return send(res, 200, result.data);
  } catch (e) { return handleError(res, e); }
}

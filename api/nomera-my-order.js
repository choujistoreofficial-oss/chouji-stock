import { method, send, handleError } from "./_lib/http.js";
import { authenticatedUser, adminDb } from "./_lib/supabase.js";
import { nomera } from "./_lib/nomera.js";
import { saveSnapshot, finalizePartnerWallet } from "./_lib/order.js";
export default async function handler(req, res) {
  if (!method(req, res, ["GET"])) return;
  try {
    const user = await authenticatedUser(req);
    const orderId = String(req.query?.orderId || "");
    if (!orderId) return send(res, 400, { success: false, code: "ORDER_ID_REQUIRED" });
    const db = adminDb();
    const { data, error } = await db.from("nomera_orders").select("*").eq("user_id", user.id).eq("provider_order_id", orderId).maybeSingle();
    if (error) throw Object.assign(new Error("Gagal membaca pesanan."), { status: 500, code: "DATABASE_ERROR" });
    if (!data) return send(res, 404, { success: false, code: "ORDER_NOT_FOUND" });
    const snapshot = await nomera("/otp/my-order/" + encodeURIComponent(orderId));
    await saveSnapshot(db, data, snapshot.data);
    const order = snapshot.data.order || snapshot.data;
    if (order.otp?.received === true || order.otp?.code || order.otpCode || order.status === "SUCCESS") {
      const { error: captureError } = await db.rpc("nomera_capture_customer_wallet", { p_provider_order_id: orderId });
      if (captureError) throw Object.assign(new Error("Penyelesaian saldo pelanggan tertunda."), { status: 503, code: "CUSTOMER_CAPTURE_PENDING" });
    }
    await finalizePartnerWallet(db, orderId, String(order.status || ""), String(order.refund?.status || ""));
    return send(res, 200, snapshot.data);
  } catch (e) { return handleError(res, e); }
}

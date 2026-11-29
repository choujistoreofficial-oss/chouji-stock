import { method, send, handleError } from "./_lib/http.js";
import { authenticatedUser, adminDb } from "./_lib/supabase.js";
const TERMINAL = ["SUCCESS", "COMPLETED", "FINISHED", "CANCELED", "EXPIRED", "CREATE_FAILED"];
export default async function handler(req, res) {
  if (!method(req, res, ["GET"])) return;
  try {
    const user = await authenticatedUser(req);
    const mode = String(req.query?.mode || "active");
    if (!["active", "history", "all"].includes(mode)) return send(res, 422, { success: false, code: "INVALID_MODE" });
    const db = adminDb();
    const { data, error } = await db.from("nomera_orders").select("id,provider_order_id,service_id,country_id,offer_key,phone_number,status,retail_price,otp_code,otp_message,created_at,updated_at,provider_response")
      .eq("user_id", user.id).order("created_at", { ascending: false }).limit(100);
    if (error) throw Object.assign(new Error("Gagal memuat riwayat."), { status: 500, code: "DATABASE_ERROR" });
    const rows = (data || []).filter(x => mode === "all" || (mode === "active" ? !TERMINAL.includes(x.status) : TERMINAL.includes(x.status)));
    return send(res, 200, { success: true, orders: rows });
  } catch (e) { return handleError(res, e); }
}

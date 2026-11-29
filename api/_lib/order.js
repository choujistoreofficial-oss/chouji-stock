import { adminDb } from "./supabase.js";

export async function findOwnedOrder(userId, orderId) {
  const db = adminDb();
  const { data, error } = await db.from("nomera_orders").select("*")
    .eq("user_id", userId).eq("provider_order_id", String(orderId)).maybeSingle();
  if (error) throw Object.assign(new Error("Gagal membaca pesanan."), { status: 500, code: "DATABASE_ERROR" });
  if (!data) throw Object.assign(new Error("Pesanan tidak ditemukan."), { status: 404, code: "ORDER_NOT_FOUND" });
  return { db, row: data };
}
export async function saveSnapshot(db, row, response) {
  const order = response?.order || response;
  const patch = { provider_response: response, updated_at: new Date().toISOString() };
  if (order?.status) patch.status = String(order.status);
  if (order?.phone_number) patch.phone_number = String(order.phone_number);
  if (order?.otp?.code || order?.otpCode) patch.otp_code = String(order.otp?.code || order.otpCode);
  if (order?.otp?.message || order?.otpMessage) patch.otp_message = String(order.otp?.message || order.otpMessage);
  if (order?.wallet?.chargedAmount != null) patch.charged_price = Number(order.wallet.chargedAmount);
  const { error } = await db.from("nomera_orders").update(patch).eq("id", row.id);
  if (error) throw Object.assign(new Error("Gagal menyimpan status pesanan."), { status: 500, code: "DATABASE_ERROR" });
}
export async function finalizePartnerWallet(db, providerOrderId, terminalStatus, providerRefundStatus) {
  const shouldRefund = ["CANCELED", "EXPIRED", "CREATE_FAILED"].includes(terminalStatus)
    && providerRefundStatus === "COMPLETED";
  if (!shouldRefund) return null;
  const { data, error } = await db.rpc("nomera_refund_customer_wallet", { p_provider_order_id: providerOrderId });
  if (error) throw Object.assign(new Error("Refund saldo pelanggan belum berhasil diproses."), { status: 503, code: "CUSTOMER_REFUND_PENDING" });
  return data;
}

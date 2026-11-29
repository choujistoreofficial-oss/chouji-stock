import { method, readBody, send, handleError } from "./_lib/http.js";
import { nomera, validIdempotencyKey } from "./_lib/nomera.js";
import { adminDb, authenticatedUser } from "./_lib/supabase.js";

export default async function handler(req, res) {
  if (!method(req, res, ["POST"])) return;
  try {
    const user = await authenticatedUser(req);
    const b = readBody(req);
    const productId = Number(b.productId);
    const serviceId = String(b.serviceId || "");
    const countryId = String(b.countryId || "");
    const offerKey = String(b.offerKey || "");
    const idempotencyKey = String(b.idempotencyKey || "");
    if (!Number.isSafeInteger(productId) || productId <= 0 || !/^\d+$/.test(serviceId) ||
        !/^\d+$/.test(countryId) || !offerKey || !validIdempotencyKey(idempotencyKey)) {
      return send(res, 422, { success: false, code: "VALIDATION_ERROR" });
    }

    const db = adminDb();
    const { data: product, error: productError } = await db.from("produk")
      .select("id,nama,harga,kategori,stok").eq("id", productId).maybeSingle();
    if (productError) throw Object.assign(new Error("Gagal memeriksa produk toko."), { status: 500, code: "DATABASE_ERROR" });
    if (!product || String(product.kategori || "").toLowerCase() !== "nokos") {
      return send(res, 404, { success: false, code: "NOKOS_PRODUCT_NOT_FOUND" });
    }
    const retailPrice = Number(product.harga);
    if (!Number.isFinite(retailPrice) || retailPrice <= 0) return send(res, 422, { success: false, code: "INVALID_RETAIL_PRICE" });

    const existing = await db.from("nomera_orders").select("*").eq("idempotency_key", idempotencyKey).maybeSingle();
    if (existing.error) throw Object.assign(new Error("Gagal membaca idempotency key."), { status: 500, code: "DATABASE_ERROR" });
    if (existing.data && existing.data.user_id !== user.id) return send(res, 409, { success: false, code: "IDEMPOTENCY_KEY_CONFLICT" });
    if (existing.data && (existing.data.product_id !== productId || existing.data.service_id !== serviceId ||
        existing.data.country_id !== countryId || existing.data.offer_key !== offerKey)) {
      return send(res, 409, { success: false, code: "IDEMPOTENCY_PAYLOAD_CONFLICT" });
    }
    if (existing.data?.provider_order_id) {
      return send(res, 200, { success: true, replayed: true, order: existing.data.provider_response?.order || existing.data.provider_response });
    }

    // For a fresh transaction, fetch the live quote and require explicit availability.
    let providerPrice;
    if (existing.data) {
      providerPrice = Number(existing.data.expected_price);
    } else {
      const q = await nomera("/otp/quote?" + new URLSearchParams({ serviceId, countryId, offerKey }));
      if (q.data.available !== true) return send(res, 409, { success: false, code: "NO_OFFER_AVAILABLE", quote: q.data });
      providerPrice = Number(q.data.initialPrice);
      if (!Number.isFinite(providerPrice) || providerPrice <= 0) {
        return send(res, 502, { success: false, code: "INVALID_PROVIDER_QUOTE" });
      }
      if (providerPrice > retailPrice) {
        return send(res, 409, { success: false, code: "PROVIDER_COST_EXCEEDS_RETAIL", retailPrice, providerPrice });
      }
      // WhatsApp pricing policy is calculated server-side from the actual live quote.
      // The offer's package_label is not trusted as a client price.
      const isWhatsApp = /whatsapp/i.test(String(product.nama || ""));
      if (isWhatsApp) {
        // WA pricing cannot be bypassed if the live package label cannot be verified.
        const productsResponse = (await nomera("/otp/service-products?" + new URLSearchParams({ serviceId }))).data;
        const selected = productsResponse?.items?.find(x => String(x.country_id) === countryId && String(x.offer_key) === offerKey);
        if (!selected) return send(res, 409, { success: false, code: "LIVE_PACKAGE_NOT_FOUND" });
        const label = String(selected.package_label || "").toLowerCase();
        const margin = label.includes("hemat") ? 900 : label.includes("premium") ? 1300 : label.includes("biasa") ? 1100 : null;
        if (margin === null) return send(res, 409, { success: false, code: "WA_PACKAGE_LABEL_UNRECOGNIZED" });
        const waRetail = Math.max(3000, providerPrice + margin);
        if (Math.round(retailPrice) !== Math.round(waRetail)) {
          return send(res, 409, { success: false, code: "PRICE_APPROVAL_REQUIRED", providerPrice, suggestedRetailPrice: waRetail, message: "Harga WhatsApp berubah atau berbeda dari harga produk. Perbarui harga dan minta persetujuan pelanggan." });
        }
      }
      if (providerPrice > retailPrice) {
        return send(res, 409, { success: false, code: "PROVIDER_COST_EXCEEDS_RETAIL", retailPrice, providerPrice });
      }
      const { data: held, error: holdError } = await db.rpc("nomera_hold_customer_wallet", {
        p_user_id: user.id, p_idempotency_key: idempotencyKey, p_product_id: productId,
        p_service_id: serviceId, p_country_id: countryId, p_offer_key: offerKey,
        p_provider_price: providerPrice, p_retail_price: retailPrice
      });
      if (holdError) {
        const msg = String(holdError.message || "");
        return send(res, msg.toLowerCase().includes("saldo") ? 409 : 500, {
          success: false, code: msg.toLowerCase().includes("saldo") ? "BALANCE_INSUFFICIENT" : "WALLET_HOLD_FAILED"
        });
      }
      if (!held?.success) return send(res, 409, { success: false, code: "WALLET_HOLD_FAILED" });
    }

    // A previous uncertain attempt must be retried with the same idempotencyKey and price.
    const { error: markError } = await db.from("nomera_orders").update({ create_attempted_at: new Date().toISOString() })
      .eq("idempotency_key", idempotencyKey).eq("user_id", user.id);
    if (markError) throw Object.assign(new Error("Gagal menandai percobaan create."), { status: 500, code: "DATABASE_ERROR" });

    let created;
    try {
      created = await nomera("/otp/create-order", {
        method: "POST",
        body: { serviceId, countryId, offerKey, idempotencyKey, expectedPrice: providerPrice }
      });
    } catch (providerError) {
      // Explicit pre-create rejections are safe to release. Pending/timeout/network
      // errors are ambiguous and MUST keep the hold for same-key recovery.
      const definiteNoOrder = ["PRICE_CHANGED", "NO_OFFER_AVAILABLE", "NO_STOCK", "VALIDATION_ERROR", "BALANCE_INSUFFICIENT"].includes(providerError.code);
      if (definiteNoOrder) {
        await db.rpc("nomera_refund_customer_wallet_by_key", { p_idempotency_key: idempotencyKey, p_terminal_status: "CREATE_FAILED" });
      }
      throw providerError;
    }
    const order = created.data.order;
    if (!order?.id) throw Object.assign(new Error("Respons create-order tidak memiliki order.id."), { status: 502, code: "ORDER_ID_MISSING" });
    const { error: saveError } = await db.from("nomera_orders").update({
      provider_order_id: String(order.id), status: String(order.status || "CREATE_PENDING"),
      phone_number: order.phone_number || null, otp_code: order.otp?.code || order.otpCode || null,
      otp_message: order.otp?.message || order.otpMessage || null,
      provider_response: created.data, last_provider_request_id: created.requestId || null,
      updated_at: new Date().toISOString()
    }).eq("idempotency_key", idempotencyKey).eq("user_id", user.id);
    if (saveError) throw Object.assign(new Error("Order provider dibuat tetapi snapshot belum tersimpan. Retry dengan idempotencyKey yang sama."), { status: 503, code: "ORDER_SNAPSHOT_PENDING" });
    res.setHeader("X-Nomera-Request-Id", created.requestId || "");
    return send(res, 200, created.data);
  } catch (e) { return handleError(res, e); }
}

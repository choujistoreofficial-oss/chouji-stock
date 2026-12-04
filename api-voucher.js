
/* =====================================
   CHOUJI STORE - VOUCHER API CONNECTOR
   Supabase Edge Function
===================================== */

(function () {
  "use strict";

  const FUNCTION_URL =
    "https://odkrgjewjavkrkvmyylr.supabase.co/functions/v1/chouji-voucher";

  async function request(action, payload = {}, options = {}) {
    const supabaseUrl = options.supabaseUrl;
    const anonKey = options.anonKey;

    if (!supabaseUrl || !anonKey) {
      throw new Error("Konfigurasi Supabase belum tersedia.");
    }

    const response = await fetch(FUNCTION_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": anonKey,
        "Authorization": `Bearer ${anonKey}`
      },
      body: JSON.stringify({
        action,
        ...payload
      })
    });

    const result = await response.json().catch(() => ({}));

    if (!response.ok || result.ok === false) {
      throw new Error(
        result.message || "Permintaan voucher gagal."
      );
    }

    return result;
  }

  window.ChoujiVoucher = {
    /**
     * Memeriksa voucher sebelum checkout.
     */
    async check(options) {
      if (!options.code) {
        throw new Error("Masukkan kode voucher.");
      }

      if (!options.productId || !Number.isFinite(Number(options.purchaseAmount))) {
        throw new Error("Data produk atau harga tidak valid.");
      }

      return request("check", {
        code: String(options.code).trim().toUpperCase(),
        product_id: Number(options.productId),
        purchase_amount: Number(options.purchaseAmount),
        user_id: options.userId || null,
        guest_id: options.guestId || null,
        device_hash: options.deviceHash || null
      }, options);
    },

    /**
     * Endpoint khusus admin.
     * Memerlukan access token akun admin.
     */
    async admin(action, payload, options) {
      const token = options.accessToken;

      if (!token) {
        throw new Error("Sesi admin tidak ditemukan.");
      }

      const response = await fetch(FUNCTION_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": options.anonKey,
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          action,
          ...payload
        })
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok || result.ok === false) {
        throw new Error(
          result.message || "Permintaan admin gagal."
        );
      }

      return result;
    }
  };

})();

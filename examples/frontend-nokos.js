// Contoh helper frontend. Gunakan dari halaman checkout Nokos.
// Tidak menaruh API key Nomera di browser.
async function callChoujiNomera(path, { method = "GET", body } = {}) {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session?.access_token) throw new Error("Silakan login terlebih dahulu.");
  const response = await fetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const result = await response.json();
  if (!response.ok || result.success === false) {
    const error = new Error(result.message || result.code || "Permintaan gagal.");
    error.code = result.code;
    error.data = result;
    throw error;
  }
  return result;
}

// Contoh:
// const catalog = await callChoujiNomera("/api/nomera-catalog");
// const services = catalog.services; // gunakan service_id asli
// const list = await callChoujiNomera(`/api/nomera-products?serviceId=${encodeURIComponent(serviceId)}`);
// const selected = list.items.find(x => x.country_id === countryId && x.offer_key === offerKey);
// const quote = await callChoujiNomera(`/api/nomera-quote?${new URLSearchParams({serviceId,countryId,offerKey})}`);
// if (quote.available !== true) throw new Error("Paket tidak tersedia.");
// const created = await callChoujiNomera("/api/nomera-create-order", {
//   method: "POST",
//   body: { productId: CHOUJI_PRODUK_ID, serviceId, countryId, offerKey, idempotencyKey: CHOUJI_IDEMPOTENCY_KEY }
// });
// Jangan buat idempotencyKey baru saat retry hasil timeout.
// Cancel hanya jika response.order.cancellation.allowed === true.
// Refund selesai hanya jika refund.status === "COMPLETED".

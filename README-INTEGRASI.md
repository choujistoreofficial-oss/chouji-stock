# Contoh integrasi Nomera Partner API v1 — CHOUJI STOCK

Contoh ini disiapkan untuk stack yang dikonfirmasi: HTML/JavaScript, Vercel Serverless Functions (Node.js >=20.6), Supabase Auth + PostgreSQL.

## Yang disediakan
- Proxy backend untuk katalog, `items[]`, quote, create-order, snapshot, daftar order, check, cancel, resend, dan webhook.
- API key dan webhook secret hanya di environment backend.
- Checkout hanya menerima `productId` dari tabel `produk`; backend membaca kategori dan harga sendiri.
- Customer wallet ditahan secara atomik dengan harga retail CHOUJI STOCK. Biaya provider diambil dari quote Nomera. Jika biaya provider melebihi harga retail, checkout ditolak.
- Refund customer hanya dijalankan setelah status provider mengonfirmasi `refund.status=COMPLETED`.
- Tidak menyentuh endpoint atau tabel deposit existing; tidak mengubah alur produk selain Nokos.

## Penting sebelum dipasang
Ini adalah **contoh integrasi backend + SQL migration**, belum mengganti tampilan checkout di `index.html` secara otomatis. Sambungkan UI ke endpoint backend memakai `examples/frontend-nokos.js` setelah migration dijalankan dan diuji di staging.

Nomera API v1 tidak menyediakan konversi kurs atau biaya tambahan dalam kontrak yang diberikan. Implementasi membandingkan `quote.initialPrice` dengan `produk.harga` sebagai nilai numerik dalam satuan yang sama. Pastikan keduanya memang sama-sama Rupiah pada akun/katalog kamu sebelum mengaktifkan pembelian.

Aturan WhatsApp Hemat/Biasa/Premium pada contoh ini memeriksa label paket dari `items[]`, memakai margin +Rp900/+Rp1.100/+Rp1.300 dan minimum Rp3.000. Harga produk database harus sudah sesuai harga hasil hitung tersebut. Jika berbeda, backend mengembalikan `PRICE_APPROVAL_REQUIRED`; UI harus menampilkan harga baru dan meminta persetujuan ulang, bukan retry otomatis.

## Instalasi manual
1. Pastikan Node.js >=20.6.
2. Salin folder `api/_lib` dan file `api/nomera-*.js` ke root repository Vercel CHOUJI STOCK. Jangan menimpa `api/deposit/*`.
3. Tambahkan dependency `@supabase/supabase-js` bila belum ada.
4. Jalankan SQL `sql/nomera-chouji-migration.sql` di Supabase SQL Editor setelah backup.
5. Set environment di Vercel:
   - `NOMERA_API_KEY` = placeholder key Nomera kamu (isi langsung di Vercel, jangan di file)
   - `NOMERA_WEBHOOK_SECRET` = secret callback Nomera
   - `SUPABASE_URL`
   - `SUPABASE_PUBLISHABLE_KEY`
   - `SUPABASE_SECRET_KEY`
6. Deploy Vercel.
7. Di Nomera Profil → Developer API, pasang URL webhook: `https://DOMAIN-KAMU/api/nomera-webhook`.
8. Uji `GET /api/nomera-catalog` dan `GET /api/nomera-products?serviceId=<ID asli>`; gunakan ID asli dari respons, jangan menyalin contoh.
9. Uji quote. Pastikan `available === true`.
10. Uji checkout pada akun dan saldo uji. Create-order memakai `idempotencyKey` yang sama untuk retry hasil timeout.

## Endpoint frontend CHOUJI
- `GET /api/nomera-catalog`
- `GET /api/nomera-products?serviceId=...`
- `GET /api/nomera-quote?serviceId=...&countryId=...&offerKey=...`
- `POST /api/nomera-create-order` body: `{ productId, serviceId, countryId, offerKey, idempotencyKey }`
- `GET /api/nomera-my-order?orderId=...`
- `GET /api/nomera-my-orders?mode=active|history|all`
- `POST /api/nomera-check-order` body `{ orderId }`
- `POST /api/nomera-cancel-order` body `{ orderId }`
- `POST /api/nomera-resend-order` body `{ orderId }`

Semua endpoint order memerlukan `Authorization: Bearer <Supabase access token>`.

## Status dan polling
Webhook adalah jalur utama. Fallback status dapat dipanggil dengan jeda bertahap 3, 5, 8, 15 detik, lalu hentikan pada status terminal:
`SUCCESS`, `COMPLETED`, `FINISHED`, `CANCELED`, `EXPIRED`, `CREATE_FAILED`.

Cancel ditampilkan hanya setelah `cancellation.allowed === true`; jangan gunakan timer lokal sebagai otoritas. Tampilkan refund sukses hanya jika `success === true`, `cancellation.confirmed === true`, dan `refund.status === "COMPLETED"`.

## Catatan keamanan / batasan
- Jangan commit `.env` atau kredensial.
- `SUPABASE_SECRET_KEY` hanya di Vercel server-side.
- Webhook memverifikasi HMAC dari raw body dan menyimpan event inbox sebelum ACK.
- Deposit Nomera tidak diimplementasikan dalam contoh ini karena CHOUJI STOCK tetap memakai alur deposit yang sudah ada.
- Webhook `deposit.updated` hanya disimpan sebagai event; tidak mengkredit saldo CHOUJI.
- Lakukan review SQL/RLS dan uji staging sebelum produksi. Jangan menguji dengan pembelian provider sungguhan pada akun saldo utama.

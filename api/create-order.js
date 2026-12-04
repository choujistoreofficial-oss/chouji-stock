
import { createClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';
import crypto from 'crypto';

const ADMIN_EMAIL = 'choujistoreofficial@gmail.com';
const MAX_ITEMS = 20;

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function signedIdentity(value, secret) {
  const clean = String(value || '').trim().slice(0, 200);
  if (!clean) return null;
  return crypto.createHmac('sha256', secret).update(clean).digest('hex');
}

function rpcObject(data) {
  if (Array.isArray(data)) return data[0] || {};
  return data && typeof data === 'object' ? data : {};
}

function clientIp(req) {
  const forwarded =
    req.headers['x-vercel-forwarded-for'] ||
    req.headers['x-forwarded-for'] || '';
  return String(forwarded).split(',')[0].trim().slice(0, 100);
}

function money(value) {
  return `Rp${Number(value || 0).toLocaleString('id-ID')}`;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'Method not allowed'
    });
  }

  let supabase = null;
  const reservations = [];
  let insertedOrderIds = [];
  let anyVoucherFinalized = false;

  try {
    const body = typeof req.body === 'string'
      ? JSON.parse(req.body)
      : (req.body || {});

    const action = String(body.action || 'create').toLowerCase();

    if (!['create', 'check'].includes(action)) {
      return res.status(400).json({
        success: false,
        error: 'Aksi tidak valid.'
      });
    }

    const orderId = String(body.orderId || '').trim();

    if (action === 'create' &&
        !/^CHJ-[A-Z0-9_-]{4,90}$/i.test(orderId)) {
      return res.status(400).json({
        success: false,
        error: 'Format ID transaksi tidak valid.'
      });
    }

    const {
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY,
      SMTP_USER,
      SMTP_PASS,
      VOUCHER_ID_SECRET
    } = process.env;

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(500).json({
        success: false,
        error: 'Konfigurasi server database belum lengkap.'
      });
    }

    supabase = createClient(
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY,
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
          detectSessionInUrl: false
        }
      }
    );

    const identitySecret =
      VOUCHER_ID_SECRET || SUPABASE_SERVICE_ROLE_KEY;

    const authorization = req.headers.authorization || '';
    const token = authorization.startsWith('Bearer ')
      ? authorization.slice(7)
      : '';

    let userId = null;
    let customerEmail = null;
    let verifiedBuyerName = '';

    const requestedBuyerName =
      String(body.buyerName || '').trim().slice(0, 120);

    if (token) {
      const { data: userData, error: userError } =
        await supabase.auth.getUser(token);

      if (userError || !userData?.user) {
        return res.status(401).json({
          success: false,
          error: 'Sesi login tidak valid. Silakan login kembali.'
        });
      }

      const account = userData.user;
      userId = account.id;
      customerEmail = account.email || null;

      verifiedBuyerName = String(
        account.user_metadata?.full_name ||
        account.user_metadata?.name ||
        account.user_metadata?.display_name ||
        requestedBuyerName ||
        'Pelanggan'
      ).trim().slice(0, 120) || 'Pelanggan';
    }

    const buyerName =
      verifiedBuyerName || requestedBuyerName || 'Guest';

    const guestId = userId
      ? null
      : signedIdentity(body.guestId, identitySecret);

    const ip = clientIp(req);
    const userAgent =
      String(req.headers['user-agent'] || '').slice(0, 300);

    const deviceHash = !userId && ip
      ? crypto.createHmac('sha256', identitySecret)
          .update(`${ip}|${userAgent}`)
          .digest('hex')
      : null;

    const now = new Date();

    // Aksi CHECK tetap kompatibel dengan pemeriksaan voucher lama.
    if (action === 'check') {
      const productId = Number(body.productId);
      const quantity = Number(body.quantity);
      const voucherCode = String(body.voucherCode || '')
        .trim().toUpperCase().slice(0, 64);

      if (!Number.isSafeInteger(productId) || productId < 1) {
        return res.status(400).json({
          success: false,
          error: 'Produk tidak valid.'
        });
      }

      if (!Number.isSafeInteger(quantity) ||
          quantity < 1 || quantity > 100000) {
        return res.status(400).json({
          success: false,
          error: 'Jumlah pesanan tidak valid.'
        });
      }

      if (!voucherCode) {
        return res.status(400).json({
          success: false,
          error: 'Masukkan kode voucher.'
        });
      }

      const { data: product, error: productError } =
        await supabase
          .from('produk')
          .select('id, nama, harga, kategori, stok')
          .eq('id', productId)
          .maybeSingle();

      if (productError) throw productError;

      if (!product) {
        return res.status(404).json({
          success: false,
          error: 'Produk tidak ditemukan.'
        });
      }

      if (Number(product.stok || 0) < quantity) {
        return res.status(409).json({
          success: false,
          error: 'Stok tidak mencukupi.'
        });
      }

      const { data: flashSale, error: flashError } =
        await supabase
          .from('flash_sales')
          .select('sale_price')
          .eq('product_id', productId)
          .eq('is_active', true)
          .lte('starts_at', now.toISOString())
          .gte('ends_at', now.toISOString())
          .order('id', { ascending: false })
          .limit(1)
          .maybeSingle();

      if (flashError) throw flashError;

      const unitPrice = Number(
        flashSale?.sale_price ?? product.harga ?? 0
      );

      const purchaseAmount = unitPrice * quantity;

      if (!Number.isFinite(unitPrice) ||
          unitPrice < 0 ||
          !Number.isFinite(purchaseAmount) ||
          purchaseAmount > 999999999999) {
        return res.status(400).json({
          success: false,
          error: 'Harga atau total produk tidak valid.'
        });
      }

      const { data, error } = await supabase.rpc('check_voucher', {
        p_code: voucherCode,
        p_product_id: productId,
        p_purchase_amount: purchaseAmount,
        p_user_id: userId,
        p_guest_id: guestId,
        p_device_hash: deviceHash
      });

      if (error) throw error;

      const checked = rpcObject(data);

      if (!checked.ok) {
        return res.status(400).json({
          success: false,
          error: checked.message || 'Voucher tidak dapat digunakan.',
          voucher: checked
        });
      }

      return res.status(200).json({
        success: true,
        voucher: checked,
        unitPrice,
        quantity,
        purchaseAmount,
        discountAmount: Number(checked.discount_amount || 0),
        totalAfterDiscount: Number(
          checked.total_after_discount ?? purchaseAmount
        )
      });
    }

    // Format baru: items[]
    // Format lama: productId + quantity.
    let requestedItems = [];

    if (Array.isArray(body.items)) {
      if (body.items.length < 1 ||
          body.items.length > MAX_ITEMS) {
        return res.status(400).json({
          success: false,
          error: `Keranjang harus berisi 1 sampai ${MAX_ITEMS} produk.`
        });
      }

      requestedItems = body.items.map(item => ({
        productId: Number(item?.productId),
        quantity: Number(item?.quantity),
        voucherCode: String(item?.voucherCode || '')
          .trim().toUpperCase().slice(0, 64),
        detail: String(item?.detail || '')
          .trim().slice(0, 2000)
      }));
    } else {
      requestedItems = [{
        productId: Number(body.productId),
        quantity: Number(body.quantity),
        voucherCode: String(body.voucherCode || '')
          .trim().toUpperCase().slice(0, 64),
        detail: String(body.detail || '')
          .trim().slice(0, 2000)
      }];
    }

    for (const item of requestedItems) {
      if (!Number.isSafeInteger(item.productId) ||
          item.productId < 1) {
        return res.status(400).json({
          success: false,
          error: 'Ada produk dengan ID tidak valid.'
        });
      }

      if (!Number.isSafeInteger(item.quantity) ||
          item.quantity < 1 ||
          item.quantity > 100000) {
        return res.status(400).json({
          success: false,
          error: 'Ada jumlah produk yang tidak valid.'
        });
      }
    }

    // Hitung total kebutuhan stok jika produk yang sama muncul
    // lebih dari satu kali di keranjang.
    const requiredStock = new Map();

    for (const item of requestedItems) {
      requiredStock.set(
        item.productId,
        (requiredStock.get(item.productId) || 0) + item.quantity
      );
    }

    const productIds = [...requiredStock.keys()];

    const { data: products, error: productsError } =
      await supabase
        .from('produk')
        .select('id, nama, harga, kategori, stok')
        .in('id', productIds);

    if (productsError) throw productsError;

    const productMap = new Map(
      (products || []).map(product => [
        Number(product.id),
        product
      ])
    );

    for (const [productId, needed] of requiredStock) {
      const product = productMap.get(productId);

      if (!product) {
        return res.status(404).json({
          success: false,
          error: `Produk dengan ID ${productId} tidak ditemukan.`
        });
      }

      const stock = Number(product.stok || 0);

      if (stock < needed) {
        return res.status(409).json({
          success: false,
          error: `Stok ${product.nama || productId} tidak mencukupi. Tersedia ${stock} unit.`
        });
      }
    }

    // Ambil harga dari database, bukan dari browser pelanggan.
    const preparedItems = [];

    for (const item of requestedItems) {
      const product = productMap.get(item.productId);

      const { data: flashSale, error: flashError } =
        await supabase
          .from('flash_sales')
          .select('sale_price')
          .eq('product_id', item.productId)
          .eq('is_active', true)
          .lte('starts_at', now.toISOString())
          .gte('ends_at', now.toISOString())
          .order('id', { ascending: false })
          .limit(1)
          .maybeSingle();

      if (flashError) throw flashError;

      const unitPrice = Number(
        flashSale?.sale_price ?? product.harga ?? 0
      );

      const purchaseAmount = unitPrice * item.quantity;

      if (!Number.isFinite(unitPrice) ||
          unitPrice < 0 ||
          !Number.isFinite(purchaseAmount) ||
          purchaseAmount > 999999999999) {
        return res.status(400).json({
          success: false,
          error: `Harga ${product.nama || 'produk'} tidak valid.`
        });
      }

      preparedItems.push({
        product,
        productId: item.productId,
        quantity: item.quantity,
        voucherCode: item.voucherCode,
        detail: item.detail,
        unitPrice,
        purchaseAmount,
        discountAmount: 0,
        totalPrice: purchaseAmount,
        voucherInfo: null,
        redemptionId: null
      });
    }

    // Reservasi voucher dilakukan sendiri-sendiri per produk.
    for (const item of preparedItems) {
      if (!item.voucherCode) continue;

      const { data: reserveData, error: reserveError } =
        await supabase.rpc('reserve_voucher', {
          p_code: item.voucherCode,
          p_product_id: item.productId,
          p_purchase_amount: item.purchaseAmount,
          p_user_id: userId,
          p_guest_id: guestId,
          p_device_hash: deviceHash
        });

      if (reserveError) throw reserveError;

      const voucherInfo = rpcObject(reserveData);

      if (!voucherInfo.ok) {
        const error = new Error(
          voucherInfo.message || 'Voucher tidak dapat digunakan.'
        );
        error.statusCode = 400;
        throw error;
      }

      const redemptionId = Number(voucherInfo.redemption_id);

      if (!Number.isSafeInteger(redemptionId) ||
          redemptionId < 1) {
        throw new Error(
          'Reservasi voucher tidak menghasilkan ID yang valid.'
        );
      }

      item.voucherInfo = voucherInfo;
      item.redemptionId = redemptionId;
      item.discountAmount = Number(
        voucherInfo.discount_amount || 0
      );
      item.totalPrice = Number(
        voucherInfo.total_after_discount ??
        (item.purchaseAmount - item.discountAmount)
      );

      if (!Number.isFinite(item.discountAmount) ||
          item.discountAmount < 0 ||
          !Number.isFinite(item.totalPrice) ||
          item.totalPrice < 0 ||
          item.totalPrice > item.purchaseAmount) {
        throw new Error('Perhitungan diskon voucher tidak valid.');
      }

      reservations.push({
        redemptionId,
        orderId: null,
        finalized: false
      });
    }

    const guestCancelToken = userId
      ? null
      : crypto.randomBytes(32).toString('hex');

    const guestCancelTokenHash = guestCancelToken
      ? hashToken(guestCancelToken)
      : null;

    // Satu produk: ID lama tetap dipertahankan.
    // Banyak produk: setiap baris punya ID pesanan sendiri.
    const isSingleItem = preparedItems.length === 1;

    const orderRows = preparedItems.map((item, index) => {
      const itemOrderId = isSingleItem
        ? orderId
        : `${orderId}-${String(index + 1).padStart(2, '0')}`;

      item.orderId = itemOrderId;

      const reservation = reservations.find(
        entry => entry.redemptionId === item.redemptionId
      );

      if (reservation) reservation.orderId = itemOrderId;

      return {
        id_pesanan: itemOrderId,
        id_transaksi: orderId,
        urutan_item: index + 1,
        produk: item.product.nama || 'Produk Digital',
        nama_pesanan: buyerName,
        email_pelanggan: customerEmail,
        garansi: 'Tidak ada garansi',
        dibuat_pada: now.toISOString(),
        kadaluarsa_pada: null,
        harga: item.totalPrice,
        harga_satuan: item.unitPrice,
        jumlah: item.quantity,
        product_id: item.product.id,
        detail_tambahan: item.detail || null,
        status: 'processed',
        user_id: userId,
        guest_cancel_token_hash: guestCancelTokenHash,
        guest_cancel_token_expires_at: null,
        kode_voucher: item.voucherInfo?.code || null,
        diskon_voucher: item.discountAmount,
        voucher_redemption_id: item.redemptionId
      };
    });

    // Semua baris transaksi dimasukkan sekaligus.
    const { data: insertedOrders, error: insertError } =
      await supabase
        .from('pesanan')
        .insert(orderRows)
        .select(`
          id_pesanan,
          id_transaksi,
          urutan_item,
          produk,
          nama_pesanan,
          email_pelanggan,
          dibuat_pada,
          harga,
          harga_satuan,
          jumlah,
          status,
          user_id,
          detail_tambahan,
          product_id,
          kode_voucher,
          diskon_voucher,
          voucher_redemption_id
        `);

    if (insertError) {
      if (insertError.code === '23505') {
        const duplicateError = new Error(
          'ID transaksi atau pesanan sudah digunakan. Silakan ulangi pembelian.'
        );
        duplicateError.statusCode = 409;
        throw duplicateError;
      }

      throw insertError;
    }

    insertedOrderIds = (insertedOrders || []).map(
      order => order.id_pesanan
    );

    // Finalisasi setiap voucher menggunakan ID item masing-masing,
    // bukan ID transaksi bersama.
    const voucherFinalizeErrors = [];

    for (const reservation of reservations) {
      const { data: finalizeData, error: finalizeError } =
        await supabase.rpc('finalize_voucher_redemption', {
          p_redemption_id: reservation.redemptionId,
          p_order_id: reservation.orderId
        });

      const finalized = rpcObject(finalizeData);

      if (finalizeError ||
          !finalized.ok ||
          finalized.status !== 'used') {
        voucherFinalizeErrors.push({
          orderId: reservation.orderId,
          message: finalizeError?.message ||
            finalized.message ||
            'Voucher belum berhasil difinalisasi.'
        });
      } else {
        reservation.finalized = true;
        anyVoucherFinalized = true;
      }
    }

    const totalSubtotal = preparedItems.reduce(
      (sum, item) => sum + item.purchaseAmount, 0
    );

    const totalDiscount = preparedItems.reduce(
      (sum, item) => sum + item.discountAmount, 0
    );

    const grandTotal = preparedItems.reduce(
      (sum, item) => sum + item.totalPrice, 0
    );

    let emailSent = false;
    let emailError = '';

    if (!SMTP_USER || !SMTP_PASS) {
      emailError =
        'SMTP_USER atau SMTP_PASS belum dikonfigurasi di Vercel.';
    } else {
      try {
        const date = now.toLocaleString('id-ID', {
          timeZone: 'Asia/Jakarta'
        });

        const itemRows = preparedItems.map((item, index) => `
          <tr>
            <td style="padding:10px;border-bottom:1px solid #e5e7eb;">
              ${index + 1}. ${escapeHtml(item.product.nama || 'Produk Digital')}
              <br><small>ID: ${escapeHtml(item.orderId)}</small>
              <br><small>Jumlah: ${item.quantity} unit</small>
              <br><small>Harga satuan: ${money(item.unitPrice)}</small>
              <br><small>Subtotal: ${money(item.purchaseAmount)}</small>
              <br><small>Voucher: ${escapeHtml(item.voucherInfo?.code || 'Tidak digunakan')}</small>
              <br><small>Diskon: ${money(item.discountAmount)}</small>
              <br><strong>Total item: ${money(item.totalPrice)}</strong>
              ${item.detail ? `<br><small>Detail: ${escapeHtml(item.detail)}</small>` : ''}
            </td>
          </tr>
        `).join('');

        const summaryRows = [
          ['ID Transaksi', orderId],
          ['Tipe Pembelian', userId ? 'Akun Gmail' : 'Guest'],
          ['Nama Pelanggan', buyerName],
          ['Email Pelanggan', customerEmail || 'Tidak tersedia'],
          ['Jumlah Jenis Produk', preparedItems.length],
          ['Subtotal', money(totalSubtotal)],
          ['Total Diskon', money(totalDiscount)],
          ['Total Pembayaran', money(grandTotal)],
          ['Status', 'PROCESSED'],
          ['Tanggal', `${date} WIB`]
        ];

        const htmlSummary = summaryRows.map(([label, value]) => `
          <tr>
            <td style="padding:9px;border-bottom:1px solid #e5e7eb;color:#6b7280;">
              ${escapeHtml(label)}
            </td>
            <td style="padding:9px;border-bottom:1px solid #e5e7eb;font-weight:600;">
              ${escapeHtml(value)}
            </td>
          </tr>
        `).join('');

        const transporter = nodemailer.createTransport({
          host: 'smtp.gmail.com',
          port: 465,
          secure: true,
          auth: {
            user: SMTP_USER,
            pass: SMTP_PASS.replace(/\s/g, '')
          }
        });

        await transporter.sendMail({
          from: `"CHOUJI STORE" <${SMTP_USER}>`,
          to: ADMIN_EMAIL,
          subject: `Transaksi Baru ${orderId} - CHOUJI STORE`,
          text: [
            `ID Transaksi: ${orderId}`,
            `Nama: ${buyerName}`,
            ...preparedItems.map(item =>
              `${item.product.nama} | ${item.quantity} unit | ${money(item.totalPrice)} | ID ${item.orderId}`
            ),
            `Total: ${money(grandTotal)}`
          ].join('\

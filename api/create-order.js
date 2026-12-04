import { createClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';
import crypto from 'crypto';

const ADMIN_EMAIL = 'choujistoreofficial@gmail.com';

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
  const forwarded = req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || '';
  return String(forwarded).split(',')[0].trim().slice(0, 100);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  let supabase = null;
  let reservedRedemptionId = null;
  let insertedOrderId = null;
  let reservationFinalized = false;

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const action = String(body.action || 'create').toLowerCase();
    const productId = Number(body.productId);
    const quantity = Number(body.quantity);
    const voucherCode = String(body.voucherCode || '').trim().toUpperCase().slice(0, 64);
    const requestedBuyerName = String(body.buyerName || '').trim().slice(0, 120);
    const detail = String(body.detail || '').trim().slice(0, 2000);

    if (!['create', 'check'].includes(action)) {
      return res.status(400).json({ success: false, error: 'Aksi tidak valid.' });
    }
    if (!Number.isSafeInteger(productId) || productId < 1) {
      return res.status(400).json({ success: false, error: 'Produk tidak valid.' });
    }
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100000) {
      return res.status(400).json({ success: false, error: 'Jumlah pesanan tidak valid.' });
    }

    const orderId = String(body.orderId || '').trim();
    if (action === 'create' && !/^CHJ-[A-Z0-9_-]{4,90}$/i.test(orderId)) {
      return res.status(400).json({ success: false, error: 'Format ID pesanan tidak valid.' });
    }

    const {
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY,
      SMTP_USER,
      SMTP_PASS,
      VOUCHER_ID_SECRET
    } = process.env;

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(500).json({ success: false, error: 'Konfigurasi server database belum lengkap.' });
    }

    supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
    });

    const identitySecret = VOUCHER_ID_SECRET || SUPABASE_SERVICE_ROLE_KEY;
    const authorization = req.headers.authorization || '';
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';

    let userId = null;
    let customerEmail = null;
    let verifiedBuyerName = '';

    if (token) {
      const { data: userData, error: userError } = await supabase.auth.getUser(token);
      if (userError || !userData?.user) {
        return res.status(401).json({ success: false, error: 'Sesi login tidak valid. Silakan login kembali.' });
      }
      const account = userData.user;
      userId = account.id;
      customerEmail = account.email || null;
      verifiedBuyerName = String(
        account.user_metadata?.full_name || account.user_metadata?.name ||
        account.user_metadata?.display_name || requestedBuyerName || 'Pelanggan'
      ).trim().slice(0, 120) || 'Pelanggan';
    }

    const buyerName = verifiedBuyerName || requestedBuyerName || 'Guest';
    const now = new Date();

    const { data: product, error: productError } = await supabase
      .from('produk').select('id, nama, harga, kategori, stok').eq('id', productId).maybeSingle();
    if (productError) throw productError;
    if (!product) return res.status(404).json({ success: false, error: 'Produk tidak ditemukan.' });

    const stock = Number(product.stok || 0);
    if (stock < quantity) {
      return res.status(409).json({ success: false, error: `Stok tidak mencukupi. Stok tersedia: ${stock} unit.` });
    }

    const { data: flashSale, error: flashError } = await supabase
      .from('flash_sales').select('sale_price').eq('product_id', productId).eq('is_active', true)
      .lte('starts_at', now.toISOString()).gte('ends_at', now.toISOString())
      .order('id', { ascending: false }).limit(1).maybeSingle();
    if (flashError) throw flashError;

    const unitPrice = Number(flashSale?.sale_price ?? product.harga ?? 0);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      return res.status(400).json({ success: false, error: 'Harga produk tidak valid.' });
    }
    const purchaseAmount = unitPrice * quantity;
    if (!Number.isFinite(purchaseAmount) || purchaseAmount > 999999999999) {
      return res.status(400).json({ success: false, error: 'Total pesanan tidak valid.' });
    }

    const guestId = userId ? null : signedIdentity(body.guestId, identitySecret);
    const ip = clientIp(req);
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 300);
    const deviceHash = !userId && ip
      ? crypto.createHmac('sha256', identitySecret).update(`${ip}|${userAgent}`).digest('hex')
      : null;

    if (action === 'check') {
      if (!voucherCode) return res.status(400).json({ success: false, error: 'Masukkan kode voucher.' });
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
      if (!checked.ok) return res.status(400).json({ success: false, error: checked.message || 'Voucher tidak dapat digunakan.', voucher: checked });
      return res.status(200).json({
        success: true,
        voucher: checked,
        unitPrice,
        quantity,
        purchaseAmount,
        discountAmount: Number(checked.discount_amount || 0),
        totalAfterDiscount: Number(checked.total_after_discount ?? purchaseAmount)
      });
    }

    let voucherInfo = null;
    let discountAmount = 0;
    let totalPrice = purchaseAmount;

    if (voucherCode) {
      const { data: reserveData, error: reserveError } = await supabase.rpc('reserve_voucher', {
        p_code: voucherCode,
        p_product_id: productId,
        p_purchase_amount: purchaseAmount,
        p_user_id: userId,
        p_guest_id: guestId,
        p_device_hash: deviceHash
      });
      if (reserveError) throw reserveError;
      voucherInfo = rpcObject(reserveData);
      if (!voucherInfo.ok) {
        return res.status(400).json({ success: false, error: voucherInfo.message || 'Voucher tidak dapat digunakan.' });
      }
      reservedRedemptionId = Number(voucherInfo.redemption_id);
      if (!Number.isSafeInteger(reservedRedemptionId) || reservedRedemptionId < 1) {
        throw new Error('Reservasi voucher tidak menghasilkan ID yang valid.');
      }
      discountAmount = Number(voucherInfo.discount_amount || 0);
      totalPrice = Number(voucherInfo.total_after_discount ?? (purchaseAmount - discountAmount));
      if (!Number.isFinite(discountAmount) || discountAmount < 0 || !Number.isFinite(totalPrice) || totalPrice < 0 || totalPrice > purchaseAmount) {
        throw new Error('Perhitungan diskon voucher tidak valid.');
      }
    }

    const guestCancelToken = userId ? null : crypto.randomBytes(32).toString('hex');
    const guestCancelTokenHash = guestCancelToken ? hashToken(guestCancelToken) : null;

    const { data: order, error: insertError } = await supabase
      .from('pesanan')
      .insert({
        id_pesanan: orderId,
        produk: product.nama || 'Produk Digital',
        nama_pesanan: buyerName,
        email_pelanggan: customerEmail,
        garansi: 'Tidak ada garansi',
        dibuat_pada: now.toISOString(),
        kadaluarsa_pada: null,
        harga: totalPrice,
        harga_satuan: unitPrice,
        jumlah: quantity,
        product_id: product.id,
        detail_tambahan: detail || null,
        status: 'processed',
        user_id: userId,
        guest_cancel_token_hash: guestCancelTokenHash,
        guest_cancel_token_expires_at: null,
        kode_voucher: voucherInfo?.code || null,
        diskon_voucher: discountAmount,
        voucher_redemption_id: reservedRedemptionId
      })
      .select(`id_pesanan, produk, nama_pesanan, email_pelanggan, dibuat_pada, harga,
        harga_satuan, jumlah, status, user_id, detail_tambahan, product_id,
        kode_voucher, diskon_voucher, voucher_redemption_id`)
      .single();

    if (insertError) {
      if (insertError.code === '23505') {
        const duplicateError = new Error('ID pesanan sudah digunakan. Silakan ulangi pembelian.');
        duplicateError.statusCode = 409;
        throw duplicateError;
      }
      throw insertError;
    }
    insertedOrderId = order.id_pesanan;

    if (reservedRedemptionId) {
      const { data: finalizeData, error: finalizeError } = await supabase.rpc('finalize_voucher_redemption', {
        p_redemption_id: reservedRedemptionId,
        p_order_id: order.id_pesanan
      });
      if (finalizeError) throw finalizeError;
      const finalized = rpcObject(finalizeData);
      if (!finalized.ok || finalized.status !== 'used') throw new Error(finalized.message || 'Voucher gagal difinalisasi.');
      reservationFinalized = true;
    }

    let emailSent = false;
    let emailError = '';
    if (!SMTP_USER || !SMTP_PASS) {
      emailError = 'SMTP_USER atau SMTP_PASS belum dikonfigurasi di Vercel.';
    } else {
      try {
        const date = new Date(order.dibuat_pada).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
        const rows = [
          ['ID Pesanan', order.id_pesanan],
          ['Tipe Pembelian', userId ? 'Akun Gmail' : 'Guest'],
          ['Nama Pelanggan', order.nama_pesanan],
          ['Email Pelanggan', order.email_pelanggan || 'Tidak tersedia'],
          ['Produk', order.produk],
          ['Jumlah', `${order.jumlah} unit`],
          ['Harga Satuan', `Rp${Number(order.harga_satuan).toLocaleString('id-ID')}`],
          ['Subtotal', `Rp${purchaseAmount.toLocaleString('id-ID')}`],
          ['Kode Voucher', order.kode_voucher || 'Tidak digunakan'],
          ['Diskon Voucher', `Rp${Number(order.diskon_voucher || 0).toLocaleString('id-ID')}`],
          ['Total', `Rp${Number(order.harga).toLocaleString('id-ID')}`],
          ['Status', String(order.status).toUpperCase()],
          ['Tanggal', `${date} WIB`]
        ];
        if (order.detail_tambahan) rows.push(['Detail Tambahan', order.detail_tambahan]);
        const htmlRows = rows.map(([label, value]) => `
          <tr><td style="padding:10px;border-bottom:1px solid #e5e7eb;color:#6b7280;">${escapeHtml(label)}</td>
          <td style="padding:10px;border-bottom:1px solid #e5e7eb;color:#111827;font-weight:600;word-break:break-word;">${escapeHtml(value)}</td></tr>
        `).join('');
        const transporter = nodemailer.createTransport({
          host: 'smtp.gmail.com', port: 465, secure: true,
          auth: { user: SMTP_USER, pass: SMTP_PASS.replace(/\s/g, '') }
        });
        await transporter.sendMail({
          from: `"CHOUJI STORE" <${SMTP_USER}>`, to: ADMIN_EMAIL,
          subject: `Pesanan Baru ${order.id_pesanan} - CHOUJI STORE`,
          text: rows.map(([label, value]) => `${label}: ${value}`).join('\n'),
          html: `<div style="font-family:Arial,sans-serif;max-width:620px;margin:auto;padding:24px;color:#111827;">
            <h2 style="color:#7c3aed;">CHOUJI STORE</h2><p>Ada pesanan baru dari pelanggan.</p>
            <table style="width:100%;border-collapse:collapse;">${htmlRows}</table>
            <p style="margin-top:22px;color:#6b7280;font-size:12px;">Email notifikasi otomatis untuk admin CHOUJI STORE.</p></div>`
        });
        emailSent = true;
      } catch (mailError) {
        console.error('Order saved, but admin email failed:', mailError);
        emailError = 'Pesanan tersimpan, tetapi Gmail gagal mengirim. Periksa SMTP_USER dan SMTP_PASS di Vercel.';
      }
    }

    return res.status(201).json({
      success: true, order, emailSent, emailError, guestCancelToken,
      voucher: voucherInfo ? {
        code: voucherInfo.code,
        name: voucherInfo.name,
        discountAmount,
        purchaseAmount,
        totalAfterDiscount: totalPrice
      } : null
    });
  } catch (error) {
    console.error('Create order failed:', error);

    // Compensation: if the order was inserted but voucher finalization failed, remove
    // that order before releasing its reservation so the customer is not charged twice.
    if (supabase && insertedOrderId && !reservationFinalized) {
      try { await supabase.from('pesanan').delete().eq('id_pesanan', insertedOrderId); }
      catch (cleanupError) { console.error('Order cleanup failed:', cleanupError); }
    }
    if (supabase && reservedRedemptionId && !reservationFinalized) {
      try {
        const { error: releaseError } = await supabase.rpc('release_voucher_redemption', {
          p_redemption_id: reservedRedemptionId
        });
        if (releaseError) console.error('Voucher release failed:', releaseError);
      } catch (releaseError) { console.error('Voucher release failed:', releaseError); }
    }

    return res.status(Number(error?.statusCode) || 500).json({
      success: false,
      error: Number(error?.statusCode) === 409
        ? error.message
        : 'Gagal menyimpan pesanan. Silakan coba lagi.'
    });
  }
                                                                                   }


import { createClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';
import crypto from 'crypto';

const ADMIN_EMAIL = 'choujistoreofficial@gmail.com';

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'Method not allowed'
    });
  }

  try {
    const body = typeof req.body === 'string'
      ? JSON.parse(req.body)
      : (req.body || {});

    const orderId = String(body.orderId || '').trim();
    const productId = Number(body.productId);
    const quantity = Number(body.quantity);

    const requestedBuyerName = String(body.buyerName || '')
      .trim().slice(0, 120);

    const requestedBuyerEmail = String(body.buyerEmail || '')
      .trim().toLowerCase().slice(0, 254);

    const detail = String(body.detail || '')
      .trim().slice(0, 2000);

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!/^CHJ-[A-Z0-9_-]{4,90}$/i.test(orderId)) {
      return res.status(400).json({
        success: false,
        error: 'Format ID pesanan tidak valid.'
      });
    }

    if (!Number.isSafeInteger(productId) || productId < 1) {
      return res.status(400).json({
        success: false,
        error: 'Produk tidak valid.'
      });
    }

    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100000) {
      return res.status(400).json({
        success: false,
        error: 'Jumlah pesanan tidak valid.'
      });
    }

    const {
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY,
      SMTP_USER,
      SMTP_PASS
    } = process.env;

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(500).json({
        success: false,
        error: 'Konfigurasi server database belum lengkap.'
      });
    }

    const supabase = createClient(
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

    const authorization = req.headers.authorization || '';
    const token = authorization.startsWith('Bearer ')
      ? authorization.slice(7)
      : '';

    let userId = null;
    let customerEmail = requestedBuyerEmail;
    let verifiedBuyerName = '';

    if (customerEmail && !emailRegex.test(customerEmail)) {
      return res.status(400).json({
        success: false,
        error: 'Format email pelanggan tidak valid.'
      });
    }

    if (token) {
      const {
        data: userData,
        error: userError
      } = await supabase.auth.getUser(token);

      if (userError || !userData?.user) {
        return res.status(401).json({
          success: false,
          error: 'Sesi login tidak valid. Silakan login kembali.'
        });
      }

      const account = userData.user;

      userId = account.id;
      customerEmail = account.email || requestedBuyerEmail;

      verifiedBuyerName = String(
        account.user_metadata?.full_name ||
        account.user_metadata?.name ||
        account.user_metadata?.display_name ||
        requestedBuyerName ||
        'Pelanggan'
      ).trim().slice(0, 120) || 'Pelanggan';
    }

    if (customerEmail && !emailRegex.test(customerEmail)) {
      return res.status(400).json({
        success: false,
        error: 'Email pelanggan tidak valid.'
      });
    }

    const buyerName = verifiedBuyerName || requestedBuyerName || 'Pelanggan';

    if (!userId && !customerEmail) {
      return res.status(400).json({
        success: false,
        error: 'Masukkan email untuk pesanan Guest.'
      });
    }

    const {
      data: product,
      error: productError
    } = await supabase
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

    const stock = Number(product.stok || 0);

    if (stock < quantity) {
      return res.status(409).json({
        success: false,
        error: `Stok tidak mencukupi. Stok tersedia: ${stock} unit.`
      });
    }

    const now = new Date();

    const { data: flashSale } = await supabase
      .from('flash_sales')
      .select('sale_price')
      .eq('product_id', productId)
      .eq('is_active', true)
      .lte('starts_at', now.toISOString())
      .gte('ends_at', now.toISOString())
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle();

    const unitPrice = Number(
      flashSale?.sale_price ?? product.harga ?? 0
    );

    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      return res.status(400).json({
        success: false,
        error: 'Harga produk tidak valid.'
      });
    }

    const totalPrice = unitPrice * quantity;

    if (!Number.isFinite(totalPrice) || totalPrice > 999999999999) {
      return res.status(400).json({
        success: false,
        error: 'Total pesanan tidak valid.'
      });
    }

    // Token pembatalan khusus pesanan Guest.
    const guestCancelToken = userId
      ? null
      : crypto.randomBytes(32).toString('hex');

    const guestCancelTokenHash = guestCancelToken
      ? hashToken(guestCancelToken)
      : null;

    const guestTokenExpiry = guestCancelToken
      ? new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString()
      : null;

    const {
      data: order,
      error: insertError
    } = await supabase
      .from('pesanan')
      .insert({
        id_pesanan: orderId,
        produk: product.nama || 'Produk Digital',
        nama_pesanan: buyerName,
        email_pelanggan: customerEmail || null,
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
        guest_cancel_token_expires_at: guestTokenExpiry
      })
      .select(`
        id_pesanan,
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
        product_id
      `)
      .single();

    if (insertError) {
      if (insertError.code === '23505') {
        return res.status(409).json({
          success: false,
          error: 'ID pesanan sudah digunakan. Silakan ulangi pembelian.'
        });
      }

      throw insertError;
    }

    let emailSent = false;
    let emailError = '';

    if (!SMTP_USER || !SMTP_PASS) {
      emailError = 'SMTP_USER atau SMTP_PASS belum dikonfigurasi di Vercel.';
    } else {
      try {
        const date = new Date(order.dibuat_pada)
          .toLocaleString('id-ID', {
            timeZone: 'Asia/Jakarta'
          });

        const rows = [
          ['ID Pesanan', order.id_pesanan],
          ['Nama Pelanggan', order.nama_pesanan],
          ['Email Pelanggan', order.email_pelanggan || 'Tidak tersedia'],
          ['Produk', order.produk],
          ['Jumlah', `${order.jumlah} unit`],
          ['Harga Satuan', `Rp${Number(order.harga_satuan).toLocaleString('id-ID')}`],
          ['Total', `Rp${Number(order.harga).toLocaleString('id-ID')}`],
          ['Status', String(order.status).toUpperCase()],
          ['Tanggal', `${date} WIB`]
        ];

        if (order.detail_tambahan) {
          rows.push(['Detail Tambahan', order.detail_tambahan]);
        }

        const htmlRows = rows.map(([label, value]) => `
          <tr>
            <td style="padding:10px;border-bottom:1px solid #e5e7eb;color:#6b7280;">
              ${escapeHtml(label)}
            </td>
            <td style="padding:10px;border-bottom:1px solid #e5e7eb;color:#111827;font-weight:600;word-break:break-word;">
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
          subject: `Pesanan Baru ${order.id_pesanan} - CHOUJI STORE`,
          text: rows.map(([label, value]) => `${label}: ${value}`).join('\n'),
          html: `
            <div style="font-family:Arial,sans-serif;max-width:620px;margin:auto;padding:24px;color:#111827;">
              <h2 style="color:#7c3aed;">CHOUJI STORE</h2>
              <p>Ada pesanan baru dari pelanggan.</p>
              <table style="width:100%;border-collapse:collapse;">
                ${htmlRows}
              </table>
              <p style="margin-top:22px;color:#6b7280;font-size:12px;">
                Email notifikasi otomatis untuk admin CHOUJI STORE.
              </p>
            </div>
          `
        });

        emailSent = true;
      } catch (mailError) {
        console.error('Order saved, but admin email failed:', mailError);
        emailError = 'Pesanan tersimpan, tetapi Gmail gagal mengirim. Periksa SMTP_USER dan SMTP_PASS di Vercel.';
      }
    }

    return res.status(201).json({
      success: true,
      order,
      emailSent,
      emailError,
      guestCancelToken
    });

  } catch (error) {
    console.error('Create order failed:', error);

    return res.status(500).json({
      success: false,
      error: 'Gagal menyimpan pesanan. Silakan coba lagi.'
    });
  }
            }

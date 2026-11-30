import { createClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';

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

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const authorization = req.headers.authorization || '';
    const token = authorization.startsWith('Bearer ')
      ? authorization.slice(7)
      : '';

    if (!token) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { orderId } = req.body || {};
    if (typeof orderId !== 'string' || !orderId.trim() || orderId.length > 100) {
      return res.status(400).json({ error: 'Invalid order ID' });
    }

    const {
      SUPABASE_URL,
      SUPABASE_PUBLISHABLE_KEY,
      SMTP_USER,
      SMTP_PASS,
    } = process.env;

    if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
      return res.status(500).json({ error: 'Supabase configuration missing' });
    }

    if (!SMTP_USER || !SMTP_PASS) {
      return res.status(503).json({ error: 'Email belum dikonfigurasi' });
    }

    const supabase = createClient(
      SUPABASE_URL,
      SUPABASE_PUBLISHABLE_KEY,
      {
        global: {
          headers: { Authorization: `Bearer ${token}` },
        },
        auth: {
          autoRefreshToken: false,
          persistSession: false,
          detectSessionInUrl: false,
        },
      }
    );

    const { data: userData, error: userError } =
      await supabase.auth.getUser(token);

    if (userError || !userData?.user) {
      return res.status(401).json({ error: 'Invalid session' });
    }

    const { data: order, error: orderError } = await supabase
      .from('pesanan')
      .select('id_pesanan, produk, nama_pesanan, harga, jumlah, status, dibuat_pada, detail_tambahan, product_id, user_id')
      .eq('id_pesanan', orderId.trim())
      .eq('user_id', userData.user.id)
      .single();

    if (orderError || !order) {
      return res.status(404).json({ error: 'Order not found' });
    }

    let category = '';

    if (order.product_id) {
      const { data: product } = await supabase
        .from('produk')
        .select('kategori')
        .eq('id', order.product_id)
        .maybeSingle();

      category = product?.kategori || '';
    }

    const detailLabel = category === 'sewa-bot'
      ? 'Link Grup WhatsApp'
      : category === 'suntik'
        ? 'Link Target'
        : 'Detail Tambahan';

    const detail = String(order.detail_tambahan || '').trim();

    const date = order.dibuat_pada
      ? new Date(order.dibuat_pada).toLocaleString('id-ID', {
          timeZone: 'Asia/Jakarta',
        })
      : '-';

    const rows = [
      ['ID Pesanan', order.id_pesanan],
      ['Nama Pelanggan', order.nama_pesanan || 'Pelanggan'],
      ['Produk', order.produk || '-'],
      ['Jumlah', `${Math.max(1, Number(order.jumlah) || 1)} unit`],
      ['Total', `Rp${Number(order.harga || 0).toLocaleString('id-ID')}`],
      ['Status', String(order.status || 'processed').toUpperCase()],
      ['Tanggal', `${date} WIB`],
    ];

    if (detail) {
      rows.push([detailLabel, detail]);
    }

    const htmlRows = rows.map(([label, value]) => `
      <tr>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb;color:#6b7280;">
          ${escapeHtml(label)}
        </td>
        <td style="padding:10px;border-bottom:1px solid #e5e7eb;color:#111827;font-weight:600;word-break:break-word;">
          ${label === detailLabel && /^https?:\/\//i.test(String(value))
            ? `<a href="${escapeHtml(value)}">${escapeHtml(value)}</a>`
            : escapeHtml(value)}
        </td>
      </tr>
    `).join('');

    const transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {
        user: SMTP_USER,
        pass: SMTP_PASS.replace(/\s/g, ''),
      },
    });

    await transporter.sendMail({
      from: `"CHOUJI STOCK" <${SMTP_USER}>`,
      to: ADMIN_EMAIL,
      subject: `Pesanan Baru ${order.id_pesanan} - CHOUJI STOCK`,
      text: rows.map(([label, value]) =>
        `${label}: ${value}`
      ).join('\n'),
      html: `
        <div style="font-family:Arial,sans-serif;max-width:620px;margin:auto;padding:24px;color:#111827;">
          <h2 style="color:#dc2626;">CHOUJI STOCK</h2>
          <p>Ada pesanan baru dari pelanggan.</p>
          <table style="width:100%;border-collapse:collapse;">
            ${htmlRows}
          </table>
          <p style="margin-top:22px;color:#6b7280;font-size:12px;">
            Email notifikasi otomatis untuk admin CHOUJI STOCK.
          </p>
        </div>
      `,
    });

    return res.status(200).json({ success: true });

  } catch (error) {
    console.error('Order email notification failed:', error);
    return res.status(500).json({
      error: 'Gagal mengirim notifikasi email',
    });
  }
       }

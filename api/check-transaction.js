import { createClient } from '@supabase/supabase-js';

// Basic per-instance throttling. Keep the response deliberately minimal:
// transaction lookup must not expose customer email, user_id, or private notes.
const attempts = new Map();
const WINDOW_MS = 60 * 1000;
const MAX_ATTEMPTS = 20;

function getClientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || String(req.socket?.remoteAddress || 'unknown');
}

function isRateLimited(ip) {
  const now = Date.now();
  const current = attempts.get(ip);
  if (!current || now - current.startedAt >= WINDOW_MS) {
    attempts.set(ip, { startedAt: now, count: 1 });
    return false;
  }
  current.count += 1;
  return current.count > MAX_ATTEMPTS;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    return res.status(429).json({ success: false, error: 'Terlalu banyak percobaan. Coba lagi satu menit.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const orderId = String(body.orderId || '').trim().toUpperCase();

    if (!/^CHJ-[A-Z0-9_-]{4,90}$/.test(orderId)) {
      return res.status(400).json({ success: false, error: 'Format ID transaksi tidak valid.' });
    }

    const SUPABASE_URL = process.env.SUPABASE_URL;
    const SUPABASE_SERVER_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!SUPABASE_URL || !SUPABASE_SERVER_KEY) {
      console.error('Transaction lookup: server database configuration missing.');
      return res.status(500).json({ success: false, error: 'Layanan cek transaksi belum dikonfigurasi.' });
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVER_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });

    const { data: order, error } = await supabase
      .from('pesanan')
      .select('id_pesanan,produk,status,dibuat_pada')
      .eq('id_pesanan', orderId)
      .maybeSingle();

    if (error) {
      console.error('Transaction lookup database error:', error);
      return res.status(500).json({ success: false, error: 'Gagal mengambil data transaksi. Coba lagi.' });
    }

    if (!order) {
      return res.status(404).json({ success: false, error: 'Transaksi tidak ditemukan.' });
    }

    return res.status(200).json({
      success: true,
      order: {
        order_id: order.id_pesanan,
        product_name: order.produk || '-',
        status: order.status || 'processed',
        created_at: order.dibuat_pada || null,
      },
    });
  } catch (error) {
    console.error('Transaction lookup failed:', error);
    return res.status(400).json({ success: false, error: 'Permintaan cek transaksi tidak valid.' });
  }
}

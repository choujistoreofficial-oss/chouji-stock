import { createClient } from '@supabase/supabase-js';

const WINDOW_MS = 60_000;
const MAX_REQUESTS = 20;
const requests = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const recent = (requests.get(ip) || []).filter(time => now - time < WINDOW_MS);
  if (recent.length >= MAX_REQUESTS) {
    requests.set(ip, recent);
    return true;
  }
  recent.push(now);
  requests.set(ip, recent);
  return false;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed.' });
  }

  const forwarded = String(req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
  if (rateLimited(forwarded)) {
    return res.status(429).json({ success: false, error: 'Terlalu banyak percobaan. Coba lagi satu menit.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const orderId = String(body.orderId || '').trim().toUpperCase();
    if (!/^CHJ-[A-Z0-9_-]{4,90}$/.test(orderId)) {
      return res.status(400).json({ success: false, error: 'Format ID transaksi tidak valid.' });
    }

    const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      console.error('Transaction lookup: Supabase server environment is missing.');
      return res.status(500).json({ success: false, error: 'Layanan cek transaksi belum dikonfigurasi.' });
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });

    const { data, error } = await supabase
      .from('pesanan')
      .select('id_pesanan,produk,nama_pesanan,dibuat_pada,kadaluarsa_pada,garansi,status,harga,jumlah')
      .eq('id_pesanan', orderId)
      .maybeSingle();

    if (error) throw error;
    if (!data) return res.status(404).json({ success: true, order: null });

    return res.status(200).json({
      success: true,
      order: {
        order_id: data.id_pesanan,
        customer_name: data.nama_pesanan || 'Pelanggan',
        product_name: data.produk || 'Produk Digital',
        status: data.status || 'processed',
        created_at: data.dibuat_pada,
      },
    });
  } catch (error) {
    console.error('Transaction lookup failed:', error);
    return res.status(500).json({ success: false, error: 'Terjadi kesalahan saat memeriksa transaksi.' });
  }
}

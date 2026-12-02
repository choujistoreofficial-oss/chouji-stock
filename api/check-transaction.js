import { createClient } from '@supabase/supabase-js';

const ORDER_ID_PATTERN = /^CHJ-[A-Z0-9_-]{4,90}$/;

function json(res, status, body) {
  return res.status(status).setHeader('Cache-Control', 'no-store').json(body);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, { success: false, error: 'Method tidak diizinkan.' });
  }

  const orderId = String(req.body?.orderId || '').trim().toUpperCase();
  if (!ORDER_ID_PATTERN.test(orderId)) {
    return json(res, 400, { success: false, error: 'Format ID transaksi tidak valid.' });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!supabaseUrl || !serviceKey) {
    console.error('check-transaction: missing SUPABASE_URL or service role key');
    return json(res, 500, { success: false, error: 'Konfigurasi server transaksi belum lengkap.' });
  }

  try {
    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });

    const { data, error } = await supabase
      .from('pesanan')
      .select('id_pesanan,produk,nama_pesanan,harga,status,dibuat_pada,kadaluarsa_pada,garansi')
      .eq('id_pesanan', orderId)
      .maybeSingle();

    if (error) {
      console.error('check-transaction query failed:', error.message);
      return json(res, 500, { success: false, error: 'Gagal membaca data transaksi.' });
    }
    if (!data) {
      return json(res, 404, { success: false, error: 'Pesanan tidak ditemukan.' });
    }

    return json(res, 200, {
      success: true,
      order: {
        order_id: data.id_pesanan,
        product_name: data.produk || '-',
        customer_name: data.nama_pesanan && data.nama_pesanan !== '-' ? data.nama_pesanan : 'Pelanggan',
        total_price: data.harga ?? null,
        status: data.status || 'processed',
        created_at: data.dibuat_pada || null,
        warranty_expires_at: data.kadaluarsa_pada || null,
        warranty_used: Boolean(data.garansi),
        source: 'pesanan',
      },
    });
  } catch (error) {
    console.error('check-transaction unexpected error:', error);
    return json(res, 500, { success: false, error: 'Terjadi kesalahan saat mencari transaksi.' });
  }
}

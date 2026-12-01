import { createClient } from '@supabase/supabase-js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const orderId = String(body.orderId || '').trim();
    if (!/^CHJ-[A-Z0-9_-]{4,90}$/i.test(orderId)) {
      return res.status(400).json({ success: false, error: 'Format ID pesanan tidak valid.' });
    }

    const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(500).json({ success: false, error: 'Konfigurasi server database belum lengkap.' });
    }

    const authorization = req.headers.authorization || '';
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!token) {
      return res.status(401).json({ success: false, error: 'Silakan login dengan akun pemesan untuk membatalkan pesanan.' });
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });

    const { data: userData, error: userError } = await supabase.auth.getUser(token);
    if (userError || !userData?.user) {
      return res.status(401).json({ success: false, error: 'Sesi login tidak valid. Silakan login kembali.' });
    }

    const userId = userData.user.id;
    const { data: order, error: findError } = await supabase
      .from('pesanan')
      .select('id_pesanan, status, user_id')
      .eq('id_pesanan', orderId)
      .eq('user_id', userId)
      .maybeSingle();

    if (findError) throw findError;
    if (!order) {
      return res.status(404).json({ success: false, error: 'Pesanan tidak ditemukan pada akun ini.' });
    }

    const status = String(order.status || '').trim().toLowerCase();
    if (['success', 'berhasil', 'paid', 'lunas', 'cancel', 'cancelled', 'canceled', 'dibatalkan'].includes(status)) {
      return res.status(409).json({ success: false, error: 'Pesanan sudah selesai atau sudah dibatalkan.' });
    }
    if (!['processed', 'diproses', 'pending', 'menunggu pembayaran', 'menunggu_pembayaran'].includes(status)) {
      return res.status(409).json({ success: false, error: 'Status pesanan ini tidak mengizinkan pembatalan mandiri.' });
    }

    const { data: updatedOrder, error: updateError } = await supabase
      .from('pesanan')
      .update({ status: 'cancel' })
      .eq('id_pesanan', orderId)
      .eq('user_id', userId)
      .eq('status', order.status)
      .select('id_pesanan, status, user_id')
      .maybeSingle();

    if (updateError) throw updateError;
    if (!updatedOrder) {
      return res.status(409).json({ success: false, error: 'Status pesanan sudah berubah. Muat ulang pesanan lalu coba lagi.' });
    }

    return res.status(200).json({ success: true, order: updatedOrder });
  } catch (error) {
    console.error('Cancel order failed:', error);
    return res.status(500).json({ success: false, error: 'Gagal membatalkan pesanan. Silakan coba lagi.' });
  }
}

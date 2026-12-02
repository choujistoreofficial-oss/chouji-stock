
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';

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
    const guestCancelToken = String(body.guestCancelToken || '').trim();

    if (!/^CHJ-[A-Z0-9_-]{4,90}$/i.test(orderId)) {
      return res.status(400).json({
        success: false,
        error: 'Format ID pesanan tidak valid.'
      });
    }

    const {
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY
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

    let orderQuery = supabase
      .from('pesanan')
      .select('id_pesanan, status, user_id, guest_cancel_token_hash, guest_cancel_token_expires_at')
      .eq('id_pesanan', orderId);

    let userId = null;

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

      userId = userData.user.id;
      orderQuery = orderQuery.eq('user_id', userId);
    } else {
      if (!/^[a-f0-9]{64}$/i.test(guestCancelToken)) {
        return res.status(401).json({
          success: false,
          error: 'Token pembatalan Guest tidak valid.'
        });
      }

      orderQuery = orderQuery.is('user_id', null);
    }

    const {
      data: order,
      error: findError
    } = await orderQuery.maybeSingle();

    if (findError) throw findError;

    if (!order) {
      return res.status(404).json({
        success: false,
        error: 'Pesanan tidak ditemukan atau bukan milik pemesan.'
      });
    }

    if (!userId) {
      const expiry = new Date(order.guest_cancel_token_expires_at || 0).getTime();

      if (
        !order.guest_cancel_token_hash ||
        !Number.isFinite(expiry) ||
        expiry < Date.now() ||
        hashToken(guestCancelToken) !== order.guest_cancel_token_hash
      ) {
        return res.status(403).json({
          success: false,
          error: 'Token pembatalan salah atau sudah kedaluwarsa.'
        });
      }
    }

    const status = String(order.status || '').trim().toLowerCase();

    if ([
      'success',
      'berhasil',
      'paid',
      'lunas',
      'cancel',
      'cancelled',
      'canceled',
      'dibatalkan'
    ].includes(status)) {
      return res.status(409).json({
        success: false,
        error: 'Pesanan sudah selesai atau sudah dibatalkan.'
      });
    }

    if (![
      'processed',
      'diproses',
      'pending',
      'menunggu pembayaran',
      'menunggu_pembayaran'
    ].includes(status)) {
      return res.status(409).json({
        success: false,
        error: 'Status pesanan ini tidak mengizinkan pembatalan mandiri.'
      });
    }

    let updateQuery = supabase
      .from('pesanan')
      .update({
        status: 'cancel',
        guest_cancel_token_hash: null,
        guest_cancel_token_expires_at: null
      })
      .eq('id_pesanan', orderId)
      .eq('status', order.status);

    if (userId) {
      updateQuery = updateQuery.eq('user_id', userId);
    } else {
      updateQuery = updateQuery
        .is('user_id', null)
        .eq('guest_cancel_token_hash', order.guest_cancel_token_hash);
    }

    const {
      data: updatedOrder,
      error: updateError
    } = await updateQuery
      .select('id_pesanan, status, user_id')
      .maybeSingle();

    if (updateError) throw updateError;

    if (!updatedOrder) {
      return res.status(409).json({
        success: false,
        error: 'Status pesanan sudah berubah. Muat ulang pesanan lalu coba lagi.'
      });
    }

    return res.status(200).json({
      success: true,
      order: updatedOrder
    });

  } catch (error) {
    console.error('Cancel order failed:', error);

    return res.status(500).json({
      success: false,
      error: 'Gagal membatalkan pesanan. Silakan coba lagi.'
    });
  }
}

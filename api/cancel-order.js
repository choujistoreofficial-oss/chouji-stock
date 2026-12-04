import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';

function hashToken(token) {
  return crypto.createHash('sha256')
    .update(token)
    .digest('hex');
}

function safeCompare(a, b) {
  const first = Buffer.from(String(a || ''));
  const second = Buffer.from(String(b || ''));

  return first.length === second.length &&
    crypto.timingSafeEqual(first, second);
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

    const transactionId = String(
      body.transactionId || body.orderId || ''
    ).trim();

    const guestCancelToken = String(
      body.guestCancelToken || ''
    ).trim();

    if (!/^CHJ-[A-Z0-9_-]{4,90}$/i.test(transactionId)) {
      return res.status(400).json({
        success: false,
        error: 'Format ID transaksi tidak valid.'
      });
    }

    const {
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY
    } = process.env;

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(500).json({
        success: false,
        error: 'Konfigurasi database belum lengkap.'
      });
    }

    const supabase = createClient(
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY,
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false
        }
      }
    );

    const authorization = req.headers.authorization || '';
    const accessToken = authorization.startsWith('Bearer ')
      ? authorization.slice(7)
      : '';

    let userId = null;

    if (accessToken) {
      const { data, error } =
        await supabase.auth.getUser(accessToken);

      if (error || !data?.user) {
        return res.status(401).json({
          success: false,
          error: 'Sesi login tidak valid.'
        });
      }

      userId = data.user.id;
    }

    const { data: orders, error: orderError } =
      await supabase
        .from('pesanan')
        .select(`
          id_pesanan,
          id_transaksi,
          status,
          user_id,
          guest_cancel_token_hash
        `)
        .eq('id_transaksi', transactionId);

    if (orderError) throw orderError;

    let transactionOrders = orders || [];

    // Kompatibilitas transaksi lama.
    if (transactionOrders.length === 0) {
      const { data: legacyOrder, error: legacyError } =
        await supabase
          .from('pesanan')
          .select(`
            id_pesanan,
            status,
            user_id,
            guest_cancel_token_hash
          `)
          .eq('id_pesanan', transactionId)
          .maybeSingle();

      if (legacyError) throw legacyError;

      if (legacyOrder) {
        transactionOrders = [{
          ...legacyOrder,
          id_transaksi: legacyOrder.id_pesanan
        }];
      }
    }

    if (transactionOrders.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Transaksi tidak ditemukan.'
      });
    }

    // Semua item harus dimiliki akun yang sama.
    if (userId) {
      const ownsAll = transactionOrders.every(
        order => order.user_id === userId
      );

      if (!ownsAll) {
        return res.status(403).json({
          success: false,
          error: 'Kamu tidak memiliki akses ke transaksi ini.'
        });
      }
    } else {
      if (!guestCancelToken ||
          guestCancelToken.length > 200) {
        return res.status(403).json({
          success: false,
          error: 'Token pembatalan Guest tidak valid.'
        });
      }

      const suppliedHash = hashToken(guestCancelToken);

      const ownsAll = transactionOrders.every(order =>
        !order.user_id &&
        order.guest_cancel_token_hash &&
        safeCompare(
          order.guest_cancel_token_hash,
          suppliedHash
        )
      );

      if (!ownsAll) {
        return res.status(403).json({
          success: false,
          error: 'Token pembatalan tidak cocok.'
        });
      }
    }

    const cancellable = transactionOrders.every(order =>
      ['pending', 'processed'].includes(
        String(order.status || '').toLowerCase()
      )
    );

    if (!cancellable) {
      return res.status(409).json({
        success: false,
        error: 'Transaksi tidak dapat dibatalkan karena ada item yang sudah diproses atau dibatalkan.'
      });
    }

    const orderIds = transactionOrders.map(
      order => order.id_pesanan
    );

    const { data: updatedOrders, error: updateError } =
      await supabase
        .from('pesanan')
        .update({
          status: 'cancel',
          guest_cancel_token_hash: null,
          guest_cancel_token_expires_at: null
        })
        .in('id_pesanan', orderIds)
        .in('status', ['pending', 'processed'])
        .select('id_pesanan, status');

    if (updateError) throw updateError;

    if ((updatedOrders || []).length !== orderIds.length) {
      return res.status(409).json({
        success: false,
        error: 'Tidak semua item berhasil dibatalkan. Periksa status transaksi.'
      });
    }

    return res.status(200).json({
      success: true,
      transactionId,
      cancelledCount: updatedOrders.length,
      orders: updatedOrders,
      message: 'Seluruh item transaksi berhasil dibatalkan.'
    });

  } catch (error) {
    console.error('Cancel transaction failed:', error);

    return res.status(500).json({
      success: false,
      error: 'Gagal membatalkan transaksi.'
    });
  }
}


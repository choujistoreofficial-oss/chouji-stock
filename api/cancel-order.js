
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const hashToken = (token) =>
  crypto.createHash('sha256').update(token).digest('hex');

const blockedStatuses = [
  'success',
  'berhasil',
  'paid',
  'lunas',
  'cancel',
  'cancelled',
  'canceled',
  'dibatalkan'
];

const allowedStatuses = [
  'processed',
  'diproses',
  'pending',
  'menunggu pembayaran',
  'menunggu_pembayaran'
];

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      message: 'Method tidak diizinkan.'
    });
  }

  try {
    const { orderId, guestCancelToken } = req.body || {};

    if (!orderId || !/^CHJ-[A-Z0-9-]+$/i.test(orderId)) {
      return res.status(400).json({
        success: false,
        message: 'ID pesanan tidak valid.'
      });
    }

    const authHeader = req.headers.authorization || '';
    const accessToken = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : null;

    let currentUser = null;

    if (accessToken) {
      const { data, error } = await supabase.auth.getUser(accessToken);

      if (error || !data?.user) {
        return res.status(401).json({
          success: false,
          message: 'Sesi login tidak valid.'
        });
      }

      currentUser = data.user;
    }

    const { data: order, error: orderError } = await supabase
      .from('pesanan')
      .select(`
        id_pesanan,
        status,
        user_id,
        guest_cancel_token_hash
      `)
      .eq('id_pesanan', orderId)
      .maybeSingle();

    if (orderError) throw orderError;

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Pesanan tidak ditemukan.'
      });
    }

    // Verifikasi pemilik pesanan atau token Guest
    let updateQuery = supabase
      .from('pesanan')
      .update({
        status: 'cancel',
        guest_cancel_token_hash: null,
        guest_cancel_token_expires_at: null
      })
      .eq('id_pesanan', orderId)
      .eq('status', order.status);

    if (order.user_id) {
      if (!currentUser || currentUser.id !== order.user_id) {
        return res.status(403).json({
          success: false,
          message: 'Kamu tidak memiliki akses ke pesanan ini.'
        });
      }

      updateQuery = updateQuery.eq('user_id', currentUser.id);
    } else {
      if (
        !guestCancelToken ||
        !/^[a-f0-9]{64}$/i.test(guestCancelToken)
      ) {
        return res.status(403).json({
          success: false,
          message: 'Token pembatalan tidak valid.'
        });
      }

      if (
        !order.guest_cancel_token_hash ||
        hashToken(guestCancelToken) !== order.guest_cancel_token_hash
      ) {
        return res.status(403).json({
          success: false,
          message: 'Token pembatalan salah atau tidak berlaku.'
        });
      }

      updateQuery = updateQuery
        .is('user_id', null)
        .eq('guest_cancel_token_hash', order.guest_cancel_token_hash);
    }

    const status = String(order.status || '').toLowerCase();

    if (blockedStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Pesanan sudah selesai atau dibatalkan.'
      });
    }

    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Status pesanan tidak memungkinkan untuk dibatalkan.'
      });
    }

    const { data: updatedOrder, error: updateError } = await updateQuery
      .select()
      .maybeSingle();

    if (updateError) throw updateError;

    if (!updatedOrder) {
      return res.status(409).json({
        success: false,
        message: 'Pesanan sudah berubah. Silakan muat ulang.'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Pesanan berhasil dibatalkan.',
      order: updatedOrder
    });

  } catch (error) {
    console.error('Cancel order error:', error);

    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan saat membatalkan pesanan.'
    });
  }
}

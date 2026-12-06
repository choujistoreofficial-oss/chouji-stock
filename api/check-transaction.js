import { createClient } from '@supabase/supabase-js';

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

    const orderId = String(
      body.transactionId || body.orderId || ''
    ).trim();

    if (!/^CHJ-[A-Z0-9_-]{4,90}$/i.test(orderId)) {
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

    const { data: orders, error } = await supabase
      .from('pesanan')
      .select(`
        id_pesanan,
        id_transaksi,
        urutan_item,
        produk,
        nama_pesanan,
        email_pelanggan,
        dibuat_pada,
        kadaluarsa_pada,
        garansi,
        harga,
        harga_satuan,
        jumlah,
        status,
        user_id,
        detail_tambahan,
        product_id,
        kode_voucher,
        diskon_voucher
      `)
      .eq('id_transaksi', orderId)
      .order('urutan_item', { ascending: true });

    if (error) throw error;

    // Kompatibilitas data transaksi lama.
    let transactionOrders = orders || [];

    if (transactionOrders.length === 0) {
      const { data: legacyOrder, error: legacyError } =
        await supabase
          .from('pesanan')
          .select(`
            id_pesanan,
            produk,
            nama_pesanan,
            email_pelanggan,
            dibuat_pada,
            kadaluarsa_pada,
            garansi,
            harga,
            harga_satuan,
            jumlah,
            status,
            user_id,
            detail_tambahan,
            product_id,
            kode_voucher,
            diskon_voucher
          `)
          .eq('id_pesanan', orderId)
          .maybeSingle();

      if (legacyError) throw legacyError;

      if (legacyOrder) {
        transactionOrders = [{
          ...legacyOrder,
          id_transaksi: legacyOrder.id_pesanan,
          urutan_item: 1
        }];
      }
    }

    if (transactionOrders.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Transaksi tidak ditemukan.'
      });
    }

    const first = transactionOrders[0];

    const items = transactionOrders.map(order => ({
      orderId: order.id_pesanan,
      transactionId: order.id_transaksi || order.id_pesanan,
      sequence: order.urutan_item || 1,
      product: order.produk,
      productId: order.product_id,
      quantity: Number(order.jumlah || 1),
      unitPrice: Number(order.harga_satuan || 0),
      subtotal:
        Number(order.harga_satuan || 0) *
        Number(order.jumlah || 1),
      voucherCode: order.kode_voucher || null,
      discountAmount: Number(order.diskon_voucher || 0),
      price: Number(order.harga || 0),
      status: order.status,
      warranty: order.garansi,
      detail: order.detail_tambahan || null,
      createdAt: order.dibuat_pada,
      expiresAt: order.kadaluarsa_pada
    }));

    const total = items.reduce(
      (sum, item) => sum + item.price,
      0
    );

    const subtotal = items.reduce(
      (sum, item) => sum + item.subtotal,
      0
    );

    const discountAmount = items.reduce(
      (sum, item) => sum + item.discountAmount,
      0
    );

    return res.status(200).json({
      success: true,
      transaction: {
        transactionId: orderId,
        customerName: first.nama_pesanan,
        customerEmail: first.email_pelanggan,
        userId: first.user_id,
        createdAt: first.dibuat_pada,
        status: items.every(item => item.status === 'success')
          ? 'success'
          : items.every(item => item.status === 'cancel')
            ? 'cancel'
            : items.some(item => item.status === 'processed')
              ? 'processed'
              : first.status,
        itemCount: items.length,
        subtotal,
        discountAmount,
        total
      },
      items,
      // Kompatibilitas dengan frontend lama.
      order: {
        ...first,
        // Alias untuk format field yang dibaca halaman cek transaksi.
        order_id: orderId,
        product_name: first.produk || '-',
        customer_name: (first.nama_pesanan && first.nama_pesanan !== '-')
          ? first.nama_pesanan
          : 'Pelanggan',
        created_at: first.dibuat_pada || null,
        warranty_status: first.garansi || 'Tidak ada garansi',
        id_pesanan: orderId,
        harga: total,
        jumlah: items.reduce(
          (sum, item) => sum + item.quantity,
          0
        )
      }
    });

  } catch (error) {
    console.error('Check transaction failed:', error);

    return res.status(500).json({
      success: false,
      error: 'Gagal memeriksa transaksi.'
    });
  }
}

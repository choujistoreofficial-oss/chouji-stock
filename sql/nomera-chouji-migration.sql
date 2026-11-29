-- CHOUJI STOCK x Nomera Partner API v1
-- Jalankan manual di Supabase SQL Editor setelah backup.
-- Tidak mengubah tabel deposit atau alur produk non-Nokos.

alter table public.nomera_orders
  add column if not exists product_id bigint references public.produk(id),
  add column if not exists retail_price numeric(14,2),
  add column if not exists wallet_state text not null default 'HELD',
  add column if not exists create_attempted_at timestamptz;

-- Existing table already uses provider_order_id/status/provider_response.
-- Ensure allowed status set follows the documented Nomera statuses.
alter table public.nomera_orders drop constraint if exists nomera_orders_status_check;
alter table public.nomera_orders add constraint nomera_orders_status_check
  check (status in ('CREATE_PENDING','WAITING_OTP','SMS_RECEIVED','SUCCESS','COMPLETED','FINISHED','CANCELED','EXPIRED','CREATE_FAILED'));

alter table public.nomera_orders drop constraint if exists nomera_orders_wallet_state_check;
alter table public.nomera_orders add constraint nomera_orders_wallet_state_check
  check (wallet_state in ('HELD','CHARGED','REFUNDED'));

create unique index if not exists nomera_orders_provider_order_id_uidx
  on public.nomera_orders(provider_order_id) where provider_order_id is not null;

-- Atomically deduct/hold the CHOUJI retail price and create the order row.
create or replace function public.nomera_hold_customer_wallet(
  p_user_id uuid,
  p_idempotency_key text,
  p_product_id bigint,
  p_service_id text,
  p_country_id text,
  p_offer_key text,
  p_provider_price numeric,
  p_retail_price numeric
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_existing public.nomera_orders%rowtype;
  v_balance numeric(14,2);
  v_after numeric(14,2);
  v_history_id bigint;
  v_product public.produk%rowtype;
begin
  if p_user_id is null or p_idempotency_key !~ '^[A-Za-z0-9_-]{8,128}$'
     or p_provider_price <= 0 or p_retail_price <= 0 then
    raise exception 'Input transaksi tidak valid';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_idempotency_key, 0));
  select * into v_existing from public.nomera_orders where idempotency_key = p_idempotency_key for update;
  if found then
    if v_existing.user_id <> p_user_id or v_existing.product_id <> p_product_id
       or v_existing.service_id <> p_service_id or v_existing.country_id <> p_country_id
       or v_existing.offer_key <> p_offer_key then
      raise exception 'IDEMPOTENCY_PAYLOAD_CONFLICT';
    end if;
    return jsonb_build_object('success', true, 'replayed', true, 'order_id', v_existing.id);
  end if;

  select * into v_product from public.produk where id = p_product_id for update;
  if not found or lower(coalesce(v_product.kategori,'')) <> 'nokos' then
    raise exception 'Produk Nokos tidak ditemukan';
  end if;
  if round(v_product.harga::numeric,2) <> round(p_retail_price,2) then
    raise exception 'Harga produk berubah; muat ulang checkout';
  end if;
  if p_provider_price > p_retail_price then raise exception 'Biaya provider melebihi harga jual'; end if;

  insert into public.saldo_pelanggan(user_id,saldo) values (p_user_id,0)
  on conflict (user_id) do nothing;
  select saldo into v_balance from public.saldo_pelanggan where user_id=p_user_id for update;
  if v_balance < p_retail_price then raise exception 'Saldo tidak mencukupi'; end if;
  v_after := v_balance - p_retail_price;
  update public.saldo_pelanggan set saldo=v_after,updated_at=now() where user_id=p_user_id;

  insert into public.riwayat_saldo(user_id,deposit_id,tipe,jumlah,saldo_sebelum,saldo_sesudah,keterangan)
  values(p_user_id,null,'PEMBELIAN',-p_retail_price,v_balance,v_after,'Saldo ditahan untuk order Nomera '||p_idempotency_key)
  returning id into v_history_id;

  insert into public.nomera_orders(
    user_id,idempotency_key,service_id,country_id,offer_key,expected_price,
    retail_price,product_id,status,wallet_state
  ) values(
    p_user_id,p_idempotency_key,p_service_id,p_country_id,p_offer_key,p_provider_price,
    p_retail_price,p_product_id,'CREATE_PENDING','HELD'
  );

  insert into public.nomera_wallet_movements(nomera_order_id,user_id,movement_type,amount,riwayat_saldo_id)
  values((select id from public.nomera_orders where idempotency_key=p_idempotency_key),p_user_id,'DEBIT',p_retail_price,v_history_id);

  return jsonb_build_object('success',true,'replayed',false,'saldo_tersedia',v_after,'wallet_state','HELD');
end;
$$;

-- Refund only once. Caller must first verify provider-side refund.status=COMPLETED.
create or replace function public.nomera_refund_customer_wallet(p_provider_order_id text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_order public.nomera_orders%rowtype;
  v_balance numeric(14,2);
  v_after numeric(14,2);
  v_history_id bigint;
begin
  select * into v_order from public.nomera_orders
  where provider_order_id=p_provider_order_id for update;
  if not found then raise exception 'Order Nomera tidak ditemukan'; end if;
  if v_order.wallet_state='REFUNDED' then
    return jsonb_build_object('success',true,'already_refunded',true,'amount',v_order.retail_price);
  end if;
  if v_order.wallet_state='CHARGED' then
    raise exception 'Order sudah ditagihkan; refund tidak diizinkan';
  end if;
  select saldo into v_balance from public.saldo_pelanggan where user_id=v_order.user_id for update;
  v_after := v_balance + v_order.retail_price;
  update public.saldo_pelanggan set saldo=v_after,updated_at=now() where user_id=v_order.user_id;
  insert into public.riwayat_saldo(user_id,deposit_id,tipe,jumlah,saldo_sebelum,saldo_sesudah,keterangan)
  values(v_order.user_id,null,'PENYESUAIAN',v_order.retail_price,v_balance,v_after,'Refund order Nomera '||p_provider_order_id)
  returning id into v_history_id;
  insert into public.nomera_wallet_movements(nomera_order_id,user_id,movement_type,amount,riwayat_saldo_id)
  values(v_order.id,v_order.user_id,'REFUND',v_order.retail_price,v_history_id)
  on conflict (nomera_order_id,movement_type) do nothing;
  update public.nomera_orders set wallet_state='REFUNDED',updated_at=now()
  where id=v_order.id and wallet_state='HELD';
  return jsonb_build_object('success',true,'already_refunded',false,'amount',v_order.retail_price,'balance_restored',true);
end;
$$;

-- Capture partner wallet after verified OTP. Debit already occurred as a hold.
create or replace function public.nomera_capture_customer_wallet(p_provider_order_id text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare v_order public.nomera_orders%rowtype;
begin
  select * into v_order from public.nomera_orders where provider_order_id=p_provider_order_id for update;
  if not found then raise exception 'Order Nomera tidak ditemukan'; end if;
  if v_order.wallet_state='CHARGED' then return jsonb_build_object('success',true,'already_charged',true); end if;
  if v_order.wallet_state='REFUNDED' then raise exception 'Saldo sudah direfund'; end if;
  update public.nomera_orders set wallet_state='CHARGED',charged_price=retail_price,updated_at=now() where id=v_order.id;
  update public.riwayat_saldo set keterangan='Pembelian Nokos Nomera berhasil: '||p_provider_order_id
  where id=(select riwayat_saldo_id from public.nomera_wallet_movements where nomera_order_id=v_order.id and movement_type='DEBIT');
  return jsonb_build_object('success',true,'already_charged',false);
end;
$$;


-- Release for explicit pre-create rejection (e.g. PRICE_CHANGED) where no provider order ID exists.
create or replace function public.nomera_refund_customer_wallet_by_key(
  p_idempotency_key text,
  p_terminal_status text default 'CREATE_FAILED'
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_order public.nomera_orders%rowtype;
  v_balance numeric(14,2);
  v_after numeric(14,2);
  v_history_id bigint;
begin
  select * into v_order from public.nomera_orders where idempotency_key=p_idempotency_key for update;
  if not found then raise exception 'Order Nomera tidak ditemukan'; end if;
  if v_order.wallet_state='REFUNDED' then return jsonb_build_object('success',true,'already_refunded',true); end if;
  if v_order.wallet_state='CHARGED' then raise exception 'Saldo sudah ditagihkan'; end if;
  select saldo into v_balance from public.saldo_pelanggan where user_id=v_order.user_id for update;
  v_after := v_balance + v_order.retail_price;
  update public.saldo_pelanggan set saldo=v_after,updated_at=now() where user_id=v_order.user_id;
  insert into public.riwayat_saldo(user_id,deposit_id,tipe,jumlah,saldo_sebelum,saldo_sesudah,keterangan)
  values(v_order.user_id,null,'PENYESUAIAN',v_order.retail_price,v_balance,v_after,'Refund order Nomera gagal dibuat '||p_idempotency_key)
  returning id into v_history_id;
  insert into public.nomera_wallet_movements(nomera_order_id,user_id,movement_type,amount,riwayat_saldo_id)
  values(v_order.id,v_order.user_id,'REFUND',v_order.retail_price,v_history_id)
  on conflict (nomera_order_id,movement_type) do nothing;
  update public.nomera_orders set wallet_state='REFUNDED',status=p_terminal_status,updated_at=now()
  where id=v_order.id and wallet_state='HELD';
  return jsonb_build_object('success',true,'amount',v_order.retail_price,'balance_restored',true);
end;
$$;

revoke all on function public.nomera_refund_customer_wallet_by_key(text,text) from public, anon, authenticated;
grant execute on function public.nomera_refund_customer_wallet_by_key(text,text) to service_role;

revoke all on function public.nomera_hold_customer_wallet(uuid,text,bigint,text,text,text,numeric,numeric) from public, anon, authenticated;
revoke all on function public.nomera_refund_customer_wallet(text) from public, anon, authenticated;
revoke all on function public.nomera_capture_customer_wallet(text) from public, anon, authenticated;
grant execute on function public.nomera_hold_customer_wallet(uuid,text,bigint,text,text,text,numeric,numeric) to service_role;
grant execute on function public.nomera_refund_customer_wallet(text) to service_role;
grant execute on function public.nomera_capture_customer_wallet(text) to service_role;
  

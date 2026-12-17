-- Высота. Выполните файл целиком в Supabase SQL Editor.
begin;
create schema if not exists vysota_private;
revoke all on schema vysota_private from public, anon, authenticated;
create table if not exists vysota_private.admin (
  singleton boolean primary key default true check (singleton),
  email text not null
);
-- В локальной копии адрес уже подставлен. В шаблоне замените ADMIN_EMAIL.
do $setup$
declare admin_email text := 'ADMIN_EMAIL';
begin
  if admin_email not like '%@%.%' then raise exception 'Укажите почту администратора'; end if;
  insert into vysota_private.admin(email) values (lower(trim(admin_email)))
    on conflict (singleton) do update set email = excluded.email;
end $setup$;

create or replace function public.vysota_is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.users u join vysota_private.admin a on lower(u.email) = a.email
    where u.id = auth.uid() and u.email_confirmed_at is not null
  )
$$;
revoke all on function public.vysota_is_admin() from public, anon;
grant execute on function public.vysota_is_admin() to authenticated;

create table if not exists public.vysota_catalog (
  id int primary key, name text not null, sizes text[] not null,
  price int not null check (price between 1 and 999999),
  old_price int not null check (old_price between 0 and 999999),
  discount int not null check (discount between 0 and 99),
  stock int not null default 20 check (stock >= 0)
);
insert into public.vysota_catalog(id,name,sizes,price,old_price,discount) values
  (1,'Рюкзак «Перевал» 45 л',array[''],8490,0,0),
  (2,'Палатка «Восход» 2',array[''],15990,19990,20),
  (3,'Ботинки «Тропа»',array['38','39','40','41','42','43','44'],11990,0,0),
  (4,'Куртка «Шторм»',array['XS','S','M','L','XL'],9990,0,0),
  (5,'Спальник «Тайга»',array[''],7490,0,0),
  (6,'Термос «Север» 1 л',array[''],2490,2990,17),
  (7,'Рюкзак «Река» 30 л',array[''],5990,0,0),
  (8,'Палатка «Поляна» 3',array[''],18490,0,0),
  (9,'Кроссовки «Склон»',array['38','39','40','41','42','43','44'],7990,9990,20)
on conflict (id) do nothing;

create table if not exists public.vysota_orders (
  id bigint generated always as identity primary key,
  buyer uuid not null references auth.users(id),
  request_id text not null check(length(request_id) between 1 and 120),
  name text not null, email text not null,
  created_ms bigint not null,
  status text not null check(status in ('Новый','В сборке','Готов к выдаче','Выдан','Отменён')),
  items jsonb not null, total bigint not null check(total > 0),
  legacy_id bigint, unique (buyer, request_id)
);
create index if not exists vysota_buyer_orders on public.vysota_orders(buyer,id desc);
alter table public.vysota_catalog enable row level security;
alter table public.vysota_orders enable row level security;
revoke all on public.vysota_orders, public.vysota_catalog from public, anon, authenticated;
grant select on public.vysota_catalog to anon, authenticated;
grant select on public.vysota_orders to authenticated;
drop policy if exists vysota_catalog_read on public.vysota_catalog;
create policy vysota_catalog_read on public.vysota_catalog for select to anon, authenticated using (true);
drop policy if exists vysota_orders_read on public.vysota_orders;
create policy vysota_orders_read on public.vysota_orders for select to authenticated
  using (buyer = (select auth.uid()) or (select public.vysota_is_admin()));

-- Цены и остатки проверяются в базе. При ошибке откатывается весь заказ.
create or replace function public.vysota_place(lines jsonb, nonce uuid, legacy jsonb default null)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  buyer_email text; buyer_name text; key_text text; order_id bigint;
  moment bigint := floor(extract(epoch from now()) * 1000);
  old_id bigint; order_status text := 'Новый';
  p public.vysota_catalog%rowtype; line jsonb; snapshot jsonb := '[]';
  quantity int; unit_price int; base int; percent_off int; amount bigint := 0;
begin
  select u.email, left(coalesce(nullif(trim(u.raw_user_meta_data->>'name'),''),'Покупатель'),60)
    into buyer_email, buyer_name from auth.users u
    where u.id=uid and u.email_confirmed_at is not null;
  if buyer_email is null then raise exception 'Подтвердите почту для оформления заказа'; end if;
  if jsonb_typeof(lines) is distinct from 'array' or jsonb_array_length(lines) not between 1 and 80
    then raise exception 'Проверьте состав заказа'; end if;
  if legacy is not null then
    old_id := (legacy->>'id')::bigint;
    moment := (legacy->>'date')::bigint;
    order_status := legacy->>'status';
    if old_id is null or old_id < 1 or moment is null or moment not between 1 and 8640000000000000
      then raise exception 'Некорректные данные старого заказа'; end if;
    key_text := 'legacy:' || old_id || ':' || moment;
  else
    if nonce is null then raise exception 'Укажите ключ заказа'; end if;
    key_text := 'new:' || nonce;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(uid::text || key_text,0));
  select id into order_id from public.vysota_orders where buyer=uid and request_id=key_text;
  if found then return order_id; end if;
  for line in select value from jsonb_array_elements(lines) order by (value->>'id')::int loop
    select * into p from public.vysota_catalog where id=(line->>'id')::int for update;
    quantity := (line->>'qty')::int;
    if p.id is null or quantity is null or quantity not between 1 and 9999 or
       not coalesce((line->>'size') = any(p.sizes), false) then raise exception 'Проверьте товар, количество и размер'; end if;
    if legacy is null then
      if (line->>'price')::int is distinct from p.price then raise exception 'Цена изменилась. Обновите страницу.'; end if;
      if p.stock < quantity then raise exception 'Недостаточно товара на складе'; end if;
      update public.vysota_catalog set stock=stock-quantity where id=p.id;
      unit_price := p.price; base := greatest(p.old_price,p.price); percent_off := p.discount;
    else
      -- Снимки из браузера помечены в кабинете и никогда не меняют склад.
      unit_price := (line->>'price')::int;
      base := coalesce((line->>'basePrice')::int,unit_price);
      percent_off := coalesce((line->>'discount')::int,0);
      if unit_price is null or unit_price not between 1 and 999999 or
        base not between unit_price and 999999 or percent_off not between 0 and 99
        then raise exception 'Проверьте цену в старом заказе'; end if;
    end if;
    amount := amount + quantity::bigint * unit_price;
    snapshot := snapshot || jsonb_build_object('id',p.id,'name',p.name,'size',line->>'size',
      'price',unit_price,'qty',quantity,'basePrice',base,'discount',percent_off);
  end loop;
  insert into public.vysota_orders(buyer,request_id,name,email,created_ms,status,items,total,legacy_id)
    values(uid,key_text,buyer_name,buyer_email,moment,order_status,snapshot,amount,old_id)
    returning id into order_id;
  return order_id;
end $$;

create or replace function public.vysota_status(order_id bigint, new_status text)
returns void language plpgsql security definer set search_path = '' as $$
declare target public.vysota_orders%rowtype; line jsonb;
begin
  if not public.vysota_is_admin() then raise exception 'Нужны права администратора'; end if;
  select * into target from public.vysota_orders where id=order_id for update;
  if not found or target.status in ('Отменён','Выдан') then raise exception 'Нельзя изменить статус заказа'; end if;
  if new_status='Отменён' and target.legacy_id is null then
    for line in select value from jsonb_array_elements(target.items) order by (value->>'id')::int loop
      update public.vysota_catalog set stock=stock+(line->>'qty')::int where id=(line->>'id')::int;
    end loop;
  end if;
  update public.vysota_orders set status=new_status where id=order_id;
end $$;

create or replace function public.vysota_goods(product_id int, base int, percent_off int, available int)
returns void language plpgsql security definer set search_path = '' as $$
declare p public.vysota_catalog%rowtype; sale int;
begin
  if not public.vysota_is_admin() then raise exception 'Нужны права администратора'; end if;
  select * into p from public.vysota_catalog where id=product_id for update;
  if not found or base not between 1 and 999999 or available not between 0 and 9999 or percent_off not between 0 and 99
    then raise exception 'Проверьте цену, остаток и скидку'; end if;
  sale := case when base=greatest(p.price,p.old_price) and percent_off=p.discount
    then p.price else round(base*(100-percent_off)/100.0) end;
  if sale < 1 or (percent_off > 0 and sale=base) then raise exception 'Проверьте размер скидки'; end if;
  update public.vysota_catalog set price=sale,old_price=case when percent_off=0 then 0 else base end,
    discount=percent_off,stock=available where id=product_id;
end $$;

revoke all on function public.vysota_place(jsonb,uuid,jsonb), public.vysota_status(bigint,text),
  public.vysota_goods(int,int,int,int) from public, anon;
grant execute on function public.vysota_place(jsonb,uuid,jsonb), public.vysota_status(bigint,text),
  public.vysota_goods(int,int,int,int) to authenticated;
do $publication$
begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime'
    and schemaname='public' and tablename='vysota_orders') then
    alter publication supabase_realtime add table public.vysota_orders;
  end if;
end $publication$;
notify pgrst, 'reload schema';
commit;
select 'Магазин готов' as result, count(*) as products from public.vysota_catalog;

-- 订单页：最近付款成功的订单（shipany-two 模板的站，比如 demobanana-2.com、seedreamdemo5-5.com、acme3.run、demo3d.ai）
--
-- 先执行过 supabase-stats-reader-shipany.sql（要用到 stats_reader 账号和 __STATS__.since），再执行这一份。
-- 可以重复执行；装过旧版的直接执行这份就换成新版（先 drop 再建）。
-- 占位和那份一样，把全文的
--   __SITE__      换成站点表所在的 schema，带双引号，比如 "seedreamdemo5_5"、"acme-3"、"public"
--   __STATS__     换成这个站的统计 schema，比如 stats_seedreamdemo5_5
--   __AND_SITE__  几个站共用一套表、用 site_id 分时换成  and site_id = 'acme3.run'；否则换成空
--   __SRC__       这个用户第一次来时的来源，按库里有什么拼（~/.config/supabase/orders-install.mjs 会自己看库里有哪些列再填）。
--                 记在 jr_signup_source 的站（2026-12-03 以后的做法）填：
--                   select coalesce(nullif(s.utm_source, ''), nullif(x.utm_source, '')) as source, nullif(s.utm_medium, '') as medium,
--                          nullif(s.utm_campaign, '') as campaign, nullif(s.landing_page, '') as landing, nullif(s.referrer, '') as referrer,
--                          s.first_visit_at as first_visit
--                   from __SITE__."user" x left join __SITE__.jr_signup_source s on s.user_id = x.id where x.id = o.user_id
--                 记在 user 表列上的站（demo3d）把 s. 换成 x.、first_visit 给 null::timestamp；都没有就只给 x.utm_source
-- 不知道当初填的什么：select prosrc from pg_proc where proname = 'daily_signups' and pronamespace = '__STATS__'::regnamespace;
-- 里面 from 后面的就是 __SITE__，since(days) 后面跟着的 and site_id = … 就是 __AND_SITE__。
--
-- 和统计函数不一样的地方，执行前想清楚：
-- 统计函数只给按天汇总的数字；这个函数会把最近付款成功的订单一单一行交给 stats_reader：
--   订单号、付款时间、标价和实付金额、商品和套餐、单次还是订阅还是续费、支付渠道、给的积分、
--   是不是这个用户第一次付款、客户的名字和邮箱（和后台 Orders 页一样）、客户国家、账单链接。
-- 国家是函数在库里从 payment_result / checkout_result 的几个固定位置取的
-- （Stripe 的 customer_details.address.country、customer_address.country，Dodo 的 billing.country、customer.country），
-- 原始的支付返回、卡号信息、用户 ID、订阅 ID 都不给，也还是读不到任何原表。删掉的订单（deleted_at 有值的）不给。
-- 这单里没有国家的（Stripe 续费单不带地址），用同一个客户别的付款单上的；都没有就是空。
-- Stripe 续费单里的 account_country 是收款账户所在地，不是客户的，不用。
-- 账单链接（invoice_url）谁拿到都能打开看账单，和飞书付款通知卡片里的“查看账单”是同一个。
-- 2026-12-06 起每单还带：这个客户的第几单、一共付了几单和多少钱（标价，分）、注册时间、付款前生成了几次（ai_task），
-- 和第一次来时的来源（utm 来源 / 媒介 / 系列、落地页、引荐站、第一次来的时间）。来源只是站点代码记下的那几列，没有 IP、设备。
-- jr-agent 只在本机看，结果在内存里留几分钟，不写进文件。
-- 不想给了：drop function if exists __STATS__.recent_orders(int, int);
--
-- 一单一行，只给已付款的（status = 'paid'），按付款时间（没有就用下单时间）从新到旧。
-- 金额都是“分”：amount / currency 是标价，paid_amount / paid_currency 是实付（可能带税、可能是别的币种）。
-- 参数：
--   days  最近多少天（含今天，最多 365）
--   lim   最多几行（最多 500）
-- 用户表默认在 __SITE__."user"（shipany 的 user 表和 order 在同一个 schema）。

drop function if exists __STATS__.recent_orders(int, int);
create function __STATS__.recent_orders(days int, lim int)
returns table (order_no text, paid_at timestamp, created_at timestamp,
               amount int, currency text, paid_amount int, paid_currency text,
               product text, plan text, pay_type text, pay_interval text, provider text, credits int,
               first_paid boolean, customer_name text, customer_email text, country text, invoice_url text,
               order_seq int, user_orders int, user_paid_cents bigint, signup_at timestamp, tasks_before int,
               src_source text, src_medium text, src_campaign text, src_landing text, src_referrer text, src_first_visit timestamp)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  t0 timestamp := __STATS__.since(least(greatest(coalesce(days, 30), 1), 365));
  n int := least(greatest(coalesce(lim, 100), 1), 500);
begin
  return query
  select left(o.order_no, 100)::text,
         coalesce(o.paid_at, o.created_at)::timestamp,
         o.created_at::timestamp,
         o.amount::int, lower(left(o.currency, 10))::text,
         o.payment_amount::int, lower(left(o.payment_currency, 10))::text,
         left(coalesce(nullif(o.product_name, ''), nullif(o.plan_name, ''), o.product_id), 200)::text,
         left(nullif(o.plan_name, ''), 100)::text,
         left(o.payment_type, 40)::text, left(o.payment_interval, 40)::text, left(o.payment_provider, 40)::text,
         o.credits_amount::int,
         not exists (
           select 1 from __SITE__."order" p
           where p.user_id = o.user_id and p.status = 'paid' and p.deleted_at is null
             and coalesce(p.paid_at, p.created_at) < coalesce(o.paid_at, o.created_at) __AND_SITE__
         ),
         left(coalesce(nullif(u.name, ''), j.pr->'customer_details'->>'name', j.pr->>'customer_name', j.pr->'billing'->>'name'), 200)::text,
         left(coalesce(nullif(o.payment_email, ''), nullif(u.email, ''), o.user_email), 200)::text,
         coalesce(
           (select upper(c) from (values
              (j.pr->'customer_details'->'address'->>'country'),
              (j.pr->'customer_address'->>'country'),
              (j.pr->'billing'->>'country'),
              (j.pr->'customer'->>'country'),
              (j.cr->'customer_details'->'address'->>'country'),
              (j.cr->'billing'->>'country'),
              (j.cr->'customer'->>'country')) v(c)
            where c ~ '^[A-Za-z]{2}$' limit 1),
           -- 这单没有（比如 Stripe 续费单不带地址）：用这个客户别的付款单上的
           (select upper(c) from __SITE__."order" p2
              cross join lateral (select case when pg_input_is_valid(p2.payment_result, 'jsonb') then p2.payment_result::jsonb end as pj) q
              cross join lateral (values (q.pj->'customer_details'->'address'->>'country'), (q.pj->'billing'->>'country'), (q.pj->'customer'->>'country')) v(c)
            where p2.user_id = o.user_id and p2.status = 'paid' and p2.deleted_at is null and p2.order_no <> o.order_no
              and c ~ '^[A-Za-z]{2}$' __AND_SITE__
            order by p2.created_at desc limit 1)
         )::text,
         left(o.invoice_url, 1000)::text,
         h.seq, h.n_all, h.cents, u.created_at::timestamp,
         (select count(*) from __SITE__.ai_task t where t.user_id = o.user_id and t.created_at < coalesce(o.paid_at, o.created_at))::int,
         left(src.source, 200)::text, left(src.medium, 100)::text, left(src.campaign, 200)::text,
         left(src.landing, 500)::text, left(src.referrer, 300)::text, src.first_visit::timestamp
  from __SITE__."order" o
  left join lateral (select x.name, x.email, x.created_at from __SITE__."user" x where x.id = o.user_id) u on true
  -- 这个客户的已付单：一共几单、这是第几单（按付款时间，同一时刻按订单号）、标价加起来多少分
  left join lateral (
    select count(*)::int as n_all,
           count(*) filter (where (coalesce(p.paid_at, p.created_at), p.order_no) <= (coalesce(o.paid_at, o.created_at), o.order_no))::int as seq,
           coalesce(sum(p.amount), 0)::bigint as cents
    from __SITE__."order" p
    where p.user_id = o.user_id and p.status = 'paid' and p.deleted_at is null __AND_SITE__
  ) h on true
  left join lateral (__SRC__) src on true
  left join lateral (
    select case when jsonb_typeof(a) = 'object' then a end as pr,
           case when jsonb_typeof(b) = 'object' then b end as cr
    from (select case when pg_input_is_valid(o.payment_result, 'jsonb') then o.payment_result::jsonb end as a,
                 case when pg_input_is_valid(o.checkout_result, 'jsonb') then o.checkout_result::jsonb end as b) s
  ) j on true
  where o.status = 'paid' and o.deleted_at is null
    and coalesce(o.paid_at, o.created_at) >= t0 __AND_SITE__
  order by coalesce(o.paid_at, o.created_at) desc, o.order_no desc
  limit n;
end
$$;

revoke execute on function __STATS__.recent_orders(int, int) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function __STATS__.recent_orders(int, int) from anon, authenticated';
  end if;
end $$;
grant usage on schema __STATS__ to stats_reader;
grant execute on function __STATS__.recent_orders(int, int) to stats_reader;

-- 自查：第一列 true、第二列 false，第三列是最近 7 天付款成功的单数，第四列是其中取到国家的单数，第五列是记到来源（utm 或引荐站）的单数
select has_function_privilege('stats_reader', '__STATS__.recent_orders(int, int)', 'execute') as orders_reader_can_call,
       exists (select 1 from pg_roles where rolname = 'anon')
         and has_function_privilege('anon', '__STATS__.recent_orders(int, int)', 'execute') as orders_anon_can_call,
       (select count(*) from __STATS__.recent_orders(7, 500)) as paid_7d,
       (select count(*) from __STATS__.recent_orders(7, 500) r where r.country is not null) as with_country_7d,
       (select count(*) from __STATS__.recent_orders(7, 500) r where r.src_source is not null or r.src_referrer is not null) as with_source_7d;

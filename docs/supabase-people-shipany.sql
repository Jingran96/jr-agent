-- 用户页（#/users/<站>）的注册用户和付款记录：最近注册的人、下了单没付成的单（shipany-two 模板的站）
--
-- 先执行过 supabase-stats-reader-shipany.sql（要用到 stats_reader 账号和 __STATS__.since），再执行这一份。
-- 可以重复执行；装过旧版的直接执行这份就换成新版（先 drop 再建）。
-- 占位和 supabase-orders-shipany.sql 一样：
--   __SITE__      站点表所在的 schema，带双引号，比如 "seedreamdemo5_5"、"acme-3"、"public"
--   __STATS__     这个站的统计 schema，比如 stats_seedreamdemo5_5
--   __AND_SITE__  几个站共用一套表、用 site_id 分时换成  and site_id = 'acme3.run'；否则换成空
--   __SRC__       这个人第一次来时的来源，按订单的 o.user_id 取；__SRC_U__ 一样，按用户的 u.id 取
-- 一条命令填好、试跑、装：node ~/.config/supabase/orders-install.mjs [apply] --part people [站名...]
-- （会自己看库里有哪些来源列再拼 __SRC__，填好的存到 ~/.config/supabase/people-sql/<站名>.sql）
--
-- 和统计函数不一样的地方，执行前想清楚：
-- 这三个函数把人一个一行交给 stats_reader，和后台 Users、Payments 页看到的差不多：
--   recent_signups    最近注册的人：注册时间、名字、邮箱、邮箱验证过没有、语言、第一次来的来源，
--                     到现在生成了几次、剩多少积分、下过几单、付了几单和多少钱、最近一单的状态和商品
--   signup_stages     按小时（UTC）汇总：这一小时注册了几个人，其中到现在生成过、下过单、付过钱的各几个。只有数字
--   recent_checkouts  最近下了单、没付成的单（status 不是 paid：pending 还没打开付款页、created 打开了没付、
--                     completed / failed 付款失败）：订单号、时间、状态、金额、商品、支付渠道、客户名字邮箱、
--                     注册时间、下单前生成几次、现在剩多少积分、这个人一共付过几单、后来有没有付（付了的单号、时间、金额、商品）
-- 不给 IP、用户 ID、原始的支付返回和结账链接。只读：不改任何表的结构和数据，stats_reader 也还是读不到原表。
-- 删掉的订单（deleted_at 有值的）不算。剩余积分和站点扣积分时一样算（active 的 grant、没过期、还有剩的加起来）。
-- jr-agent 只在本机看，结果在内存里留几分钟，不写进文件。
-- 不想给了：
--   drop function if exists __STATS__.recent_signups(int, int);
--   drop function if exists __STATS__.signup_stages(int);
--   drop function if exists __STATS__.recent_checkouts(int, int);
--
-- 时间都是库里的 UTC（timestamp 不带时区），参数 days 是最近多少个 UTC 天（含今天，最多 92）。

drop function if exists __STATS__.recent_signups(int, int);
create function __STATS__.recent_signups(days int, lim int)
returns table (signup_at timestamp, name text, email text, email_verified boolean, locale text,
               tasks int, credits_left int, orders_all int, orders_paid int, paid_cents bigint, paid_currency text,
               last_order_at timestamp, last_order_status text, last_order_amount int, last_order_currency text, last_order_product text,
               src_source text, src_medium text, src_campaign text, src_landing text, src_referrer text, src_first_visit timestamp)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  t0 timestamp := __STATS__.since(least(greatest(coalesce(days, 7), 1), 92));
  n int := least(greatest(coalesce(lim, 200), 1), 2000);
begin
  return query
  select u.created_at::timestamp,
         left(u.name, 200)::text,
         left(u.email, 200)::text,
         u.email_verified,
         left(nullif(u.locale, ''), 20)::text,
         (select count(*) from __SITE__.ai_task t where t.user_id = u.id)::int,
         (select coalesce(sum(c.remaining_credits), 0) from __SITE__.credit c
            where c.user_id = u.id and c.transaction_type = 'grant' and c.status = 'active' and c.remaining_credits > 0
              and (c.expires_at is null or c.expires_at > now() at time zone 'utc'))::int,
         h.n_all, h.n_paid, h.cents, h.cur,
         lo.oat, lo.st, lo.amt, lo.cur, lo.prod,
         left(src.source, 200)::text, left(src.medium, 100)::text, left(src.campaign, 200)::text,
         left(src.landing, 500)::text, left(src.referrer, 300)::text, src.first_visit::timestamp
  from __SITE__."user" u
  -- 这个人的单：一共几单（什么状态都算）、付了几单、付的标价加起来多少分
  left join lateral (
    select count(*)::int as n_all,
           (count(*) filter (where p.status = 'paid'))::int as n_paid,
           coalesce(sum(p.amount) filter (where p.status = 'paid'), 0)::bigint as cents,
           lower(left(max(p.currency) filter (where p.status = 'paid'), 10))::text as cur
    from __SITE__."order" p
    where p.user_id = u.id and p.deleted_at is null __AND_SITE__
  ) h on true
  -- 最近一单
  left join lateral (
    select p.created_at::timestamp as oat, left(p.status, 20)::text as st, p.amount::int as amt, lower(left(p.currency, 10))::text as cur,
           left(coalesce(nullif(p.product_name, ''), nullif(p.plan_name, ''), p.product_id), 200)::text as prod
    from __SITE__."order" p
    where p.user_id = u.id and p.deleted_at is null __AND_SITE__
    order by p.created_at desc
    limit 1
  ) lo on true
  left join lateral (__SRC_U__) src on true
  where u.created_at >= t0 __AND_SITE__
  order by u.created_at desc
  limit n;
end
$$;

drop function if exists __STATS__.signup_stages(int);
create function __STATS__.signup_stages(days int)
returns table (hour timestamp, signups int, used int, ordered int, paid int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  t0 timestamp := __STATS__.since(least(greatest(coalesce(days, 7), 1), 92));
begin
  return query
  select date_trunc('hour', u.created_at)::timestamp,
         count(*)::int,
         (count(*) filter (where exists (select 1 from __SITE__.ai_task t where t.user_id = u.id)))::int,
         (count(*) filter (where exists (select 1 from __SITE__."order" p where p.user_id = u.id and p.deleted_at is null __AND_SITE__)))::int,
         (count(*) filter (where exists (select 1 from __SITE__."order" p where p.user_id = u.id and p.status = 'paid' and p.deleted_at is null __AND_SITE__)))::int
  from __SITE__."user" u
  where u.created_at >= t0 __AND_SITE__
  group by 1
  order by 1;
end
$$;

drop function if exists __STATS__.recent_checkouts(int, int);
create function __STATS__.recent_checkouts(days int, lim int)
returns table (order_no text, created_at timestamp, status text,
               amount int, currency text, product text, plan text, pay_type text, pay_interval text, provider text,
               customer_name text, customer_email text, signup_at timestamp, tasks_before int, credits_left int, user_paid int,
               later_paid_at timestamp, later_order_no text, later_amount int, later_currency text, later_product text,
               src_source text, src_medium text, src_campaign text, src_landing text, src_referrer text, src_first_visit timestamp)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  t0 timestamp := __STATS__.since(least(greatest(coalesce(days, 7), 1), 92));
  n int := least(greatest(coalesce(lim, 200), 1), 2000);
begin
  return query
  select left(o.order_no, 100)::text,
         o.created_at::timestamp,
         left(o.status, 20)::text,
         o.amount::int, lower(left(o.currency, 10))::text,
         left(coalesce(nullif(o.product_name, ''), nullif(o.plan_name, ''), o.product_id), 200)::text,
         left(nullif(o.plan_name, ''), 100)::text,
         left(o.payment_type, 40)::text, left(o.payment_interval, 40)::text, left(o.payment_provider, 40)::text,
         left(nullif(u.name, ''), 200)::text,
         left(coalesce(nullif(u.email, ''), nullif(o.payment_email, ''), o.user_email), 200)::text,
         u.created_at::timestamp,
         (select count(*) from __SITE__.ai_task t where t.user_id = o.user_id and t.created_at < o.created_at)::int,
         (select coalesce(sum(c.remaining_credits), 0) from __SITE__.credit c
            where c.user_id = o.user_id and c.transaction_type = 'grant' and c.status = 'active' and c.remaining_credits > 0
              and (c.expires_at is null or c.expires_at > now() at time zone 'utc'))::int,
         (select count(*) from __SITE__."order" p where p.user_id = o.user_id and p.status = 'paid' and p.deleted_at is null __AND_SITE__)::int,
         lp.pat, lp.pno, lp.amt, lp.cur, lp.prod,
         left(src.source, 200)::text, left(src.medium, 100)::text, left(src.campaign, 200)::text,
         left(src.landing, 500)::text, left(src.referrer, 300)::text, src.first_visit::timestamp
  from __SITE__."order" o
  left join lateral (select x.name, x.email, x.created_at from __SITE__."user" x where x.id = o.user_id) u on true
  -- 这一单以后（含同一时刻）这个人第一笔付成的
  left join lateral (
    select coalesce(p.paid_at, p.created_at)::timestamp as pat, left(p.order_no, 100)::text as pno, p.amount::int as amt,
           lower(left(p.currency, 10))::text as cur,
           left(coalesce(nullif(p.product_name, ''), nullif(p.plan_name, ''), p.product_id), 200)::text as prod
    from __SITE__."order" p
    where p.user_id = o.user_id and p.status = 'paid' and p.deleted_at is null
      and coalesce(p.paid_at, p.created_at) >= o.created_at __AND_SITE__
    order by coalesce(p.paid_at, p.created_at), p.order_no
    limit 1
  ) lp on true
  left join lateral (__SRC__) src on true
  where o.status <> 'paid' and o.deleted_at is null and o.created_at >= t0 __AND_SITE__
  order by o.created_at desc, o.order_no desc
  limit n;
end
$$;

revoke execute on function __STATS__.recent_signups(int, int) from public;
revoke execute on function __STATS__.signup_stages(int) from public;
revoke execute on function __STATS__.recent_checkouts(int, int) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function __STATS__.recent_signups(int, int) from anon, authenticated';
    execute 'revoke execute on function __STATS__.signup_stages(int) from anon, authenticated';
    execute 'revoke execute on function __STATS__.recent_checkouts(int, int) from anon, authenticated';
  end if;
end $$;
grant usage on schema __STATS__ to stats_reader;
grant execute on function __STATS__.recent_signups(int, int) to stats_reader;
grant execute on function __STATS__.signup_stages(int) to stats_reader;
grant execute on function __STATS__.recent_checkouts(int, int) to stats_reader;

-- 自查：前两列 true / false；后面是最近 3 天注册的人数、其中下过单的、付了的，和最近 3 天没付成的单数、其中后来付了的
select has_function_privilege('stats_reader', '__STATS__.recent_checkouts(int, int)', 'execute')
         and has_function_privilege('stats_reader', '__STATS__.recent_signups(int, int)', 'execute')
         and has_function_privilege('stats_reader', '__STATS__.signup_stages(int)', 'execute') as people_reader_can_call,
       exists (select 1 from pg_roles where rolname = 'anon')
         and (has_function_privilege('anon', '__STATS__.recent_checkouts(int, int)', 'execute')
              or has_function_privilege('anon', '__STATS__.recent_signups(int, int)', 'execute')) as people_anon_can_call,
       (select coalesce(sum(signups), 0) from __STATS__.signup_stages(3))::int as signups_3d,
       (select coalesce(sum(ordered), 0) from __STATS__.signup_stages(3))::int as ordered_3d,
       (select coalesce(sum(paid), 0) from __STATS__.signup_stages(3))::int as paid_3d,
       (select count(*) from __STATS__.recent_checkouts(3, 2000))::int as unpaid_3d,
       (select count(*) from __STATS__.recent_checkouts(3, 2000) r where r.later_paid_at is not null)::int as unpaid_later_paid_3d;

-- 只读统计账号（shipany-two 模板的站，比如 seedreamdemo5-5.com、acme3.run、demobanana-2.com）
--
-- 和 supabase-stats-reader.sql 是同一套：一样的函数名、一样的返回列，site-stats.mjs 和 jr-agent 不用分模板。
-- 区别只在原表：这个模板是 "user"、"order"、credit、ai_task，而且常常几个站共用一个 Supabase 项目、
-- 每个站一个 schema（seedreamdemo5-5 在 seedreamdemo5_5，demo-lobby 在 "Demo"，imgacme-2 在 public），
-- 有的还是几个站共用一套表、用 site_id 分（acme3.run 和 acme-3.ai 都在 "acme-3"）。
-- 所以函数不放在 stats，而是每个站一个 schema：stats_<站名>，几个站互不覆盖。
--
-- 用法：把全文的
--   __SITE__      换成站点表所在的 schema，带双引号，比如 "seedreamdemo5_5"、"acme-3"、"public"
--   __STATS__     换成这个站的统计 schema，比如 stats_seedreamdemo5_5（小写字母、数字、下划线）
--   __AND_SITE__  表里有 site_id、几个站共用时换成  and site_id = 'acme3.run'（这个站的 site_id）；否则换成空
-- 再把第 1 步 create role 那行的密码占位换成一个新密码（同一个 Supabase 项目里的站共用一个 stats_reader，已经建过就不用管密码），
-- 占位文字全文只出现在那一行，用脚本替换也不会换错地方。
-- 在那个项目的 SQL Editor 里整段执行。可以重复执行。
-- 然后在 ~/.config/supabase/sites.json 里加一项，多写 "schema": "__STATS__" 和 "template": "shipany"
-- （template 告诉脚本成功率是按任务算的，页面就不写“估算”）。
--
-- 表大的站（ai_task、credit 上百 MB）先按 supabase-stats-indexes.sql 末尾给这两张表的 created_at 加索引，
-- 不然按天、按小时的汇总都要扫整张表，页面会等十几秒。
--
-- 效果：stats_reader 只能调用 __STATS__ 里的汇总函数，读不到任何原表，拿不到邮箱、提示词、订单详情。
-- 时间都按 UTC 分天（created_at 是不带时区的 UTC 时间）。
--
-- 这个模板和 mksaas 的口径差别：
-- - 每个生成任务都在 ai_task 里有最终状态（success / failed / canceled），所以成功率按任务算，含免费任务，
--   不是按退款估的：usage_count = 已经结束的任务数，refund_count = 失败和取消的任务数。
--   还没结束的（pending / processing，包括卡住一直没结束的）不进成功率，在模型可用性里算“未结束”
-- - 失败退积分不是新记一笔，而是把那笔 consume 标成 deleted。积分流水里：USAGE = 生成扣的全部 consume（含退回的），
--   REFUND = 被标 deleted 的 consume，两者相加才是实际扣掉的
-- - 管理员收回违规账号的积分（consume，scene = abuse_revoke）单独算 REVOKE，不算消耗
-- - 发放（grant）只算 active 的：有的站（demo3d）注册赠送先记 pending、验证过才 active，
--   同一个 IP 领过的标 deleted，这两种都没真正发出去
-- - 活跃用户 = 当天发起过生成任务的人（含免费任务）

-- 1. 角色 ------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'stats_reader') then
    create role stats_reader login password '<在这里换成你的密码>';
  end if;
end $$;

alter role stats_reader set default_transaction_read_only = on;
alter role stats_reader set statement_timeout = '15s';

-- 2. 汇总函数 --------------------------------------------------------------
-- security definer：以创建者的身份读原表，调用的人只拿到按天汇总的数字。search_path 置空、表名写全。

create schema if not exists __STATS__;

-- 算成功率时不计入的用户（测试号、个别反复失败的用户）。同一个项目里几个站共用这一张，user_id 不会撞。
-- 加人：insert into stats_private.excluded_users (user_id, note)
--       select id, '原因' from __SITE__."user" where email = '用户邮箱' on conflict do nothing;
create schema if not exists stats_private;
create table if not exists stats_private.excluded_users (
  user_id  text primary key,
  note     text,
  added_at timestamptz not null default now()
);
revoke all on schema stats_private from public;

create or replace function __STATS__.since(days int) returns timestamp
language sql stable set search_path = ''
as $$ select (current_date - (least(greatest(coalesce(days, 1), 1), 730) - 1))::timestamp $$;

create or replace function __STATS__.total_users() returns int
language sql stable security definer set search_path = ''
as $$ select count(*)::int from __SITE__."user" where true __AND_SITE__ $$;

create or replace function __STATS__.daily_signups(days int)
returns table (day date, signups int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select created_at::date, count(*)::int
  from __SITE__."user"
  where created_at >= __STATS__.since(days) __AND_SITE__
  group by 1;
end
$$;

-- 成功的生成任务，按图片/视频和模型分。这个模板一个任务一条，outputs 就等于 tasks
create or replace function __STATS__.daily_generations(days int)
returns table (day date, kind text, model text, tasks int, outputs int, users int, excluded_tasks int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select t.created_at::date, t.media_type::text, coalesce(t.model, '(未知)'),
         count(*)::int, count(*)::int, count(distinct t.user_id)::int,
         (count(*) filter (where x.user_id is not null))::int
  from __SITE__.ai_task t
  left join stats_private.excluded_users x on x.user_id = t.user_id
  where t.created_at >= __STATS__.since(days) and t.status = 'success' __AND_SITE__
  group by 1, 2, 3;
end
$$;

-- 积分流水，类型名照 mksaas 的写，jr-agent 的页面认得：
-- USAGE 消耗（生成扣的全部 consume）、REFUND 失败退回（标了 deleted 的 consume，记正数）、REVOKE 收回违规账号的积分、
-- PURCHASE_PACKAGE 买积分、SUBSCRIPTION 订阅开通、SUBSCRIPTION_RENEWAL 续费、GIFT 赠送、REWARD 活动奖励、CHECK_IN 签到活动
create or replace function __STATS__.daily_credits(days int)
returns table (day date, type text, tx_count int, credits int, users int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select c.created_at::date,
         (case when c.transaction_type = 'consume' and c.transaction_scene = 'abuse_revoke' then 'REVOKE'
               when c.transaction_type = 'consume' then 'USAGE'
               else case c.transaction_scene
                      when 'payment' then 'PURCHASE_PACKAGE'
                      when 'subscription' then 'SUBSCRIPTION'
                      when 'renewal' then 'SUBSCRIPTION_RENEWAL'
                      when 'gift' then 'GIFT'
                      when 'reward' then 'REWARD'
                      when 'check_in' then 'CHECK_IN'
                      else upper(coalesce(c.transaction_scene, c.transaction_type))
                    end
          end)::text,
         count(*)::int, coalesce(sum(c.credits), 0)::int, count(distinct c.user_id)::int
  from __SITE__.credit c
  where c.created_at >= __STATS__.since(days)
    and (c.transaction_type = 'consume' or c.status = 'active') __AND_SITE__
  group by 1, 2
  union all
  select c.created_at::date, 'REFUND'::text, count(*)::int, (-coalesce(sum(c.credits), 0))::int, count(distinct c.user_id)::int
  from __SITE__.credit c
  where c.created_at >= __STATS__.since(days) and c.transaction_type = 'consume' and c.status = 'deleted'
    and c.transaction_scene is distinct from 'abuse_revoke' __AND_SITE__
  group by 1;
end
$$;

-- 成功率：按任务的最终状态（含免费任务）。usage_count = 已经结束的任务数，refund_count = 失败和取消的；
-- 还没结束的不算。不含排除名单里的用户，他们的单独放 excluded_* 两列
create or replace function __STATS__.daily_success(days int)
returns table (day date, usage_count int, refund_count int, excluded_usage_count int, excluded_refund_count int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select t.created_at::date,
         (count(*) filter (where x.user_id is null))::int,
         (count(*) filter (where x.user_id is null and t.status in ('failed', 'canceled')))::int,
         (count(*) filter (where x.user_id is not null))::int,
         (count(*) filter (where x.user_id is not null and t.status in ('failed', 'canceled')))::int
  from __SITE__.ai_task t
  left join stats_private.excluded_users x on x.user_id = t.user_id
  where t.created_at >= __STATS__.since(days) and t.status in ('success', 'failed', 'canceled') __AND_SITE__
  group by 1;
end
$$;

-- 当天发起过生成任务的人数（含免费任务）
create or replace function __STATS__.daily_active_users(days int)
returns table (day date, active_users int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select created_at::date, count(distinct user_id)::int
  from __SITE__.ai_task
  where created_at >= __STATS__.since(days) __AND_SITE__
  group by 1;
end
$$;

-- 订单：按付款方式（one-time / subscription / renew）、状态分，paid = 状态是 paid
-- （completed 是“结账走完了但没付成”，不算已付）
create or replace function __STATS__.daily_payments(days int)
returns table (day date, type text, status text, paid boolean, payments int, users int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select created_at::date, coalesce(payment_type, '(未知)')::text, status::text, status = 'paid', count(*)::int, count(distinct user_id)::int
  from __SITE__."order"
  where created_at >= __STATS__.since(days) __AND_SITE__
  group by 1, 2, 3, 4;
end
$$;

-- 每个模型的任务结果：success 算完成，failed 和 canceled 算失败（两种都退积分），其余算还没结束
create or replace function __STATS__.daily_model_status(days int)
returns table (day date, model text, completed int, failed int, pending int, excluded int, excluded_completed int, excluded_failed int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select t.created_at::date,
         coalesce(t.model, '(未知)')::text,
         (count(*) filter (where x.user_id is null and t.status = 'success'))::int,
         (count(*) filter (where x.user_id is null and t.status in ('failed', 'canceled')))::int,
         (count(*) filter (where x.user_id is null and t.status not in ('success', 'failed', 'canceled')))::int,
         (count(*) filter (where x.user_id is not null))::int,
         (count(*) filter (where x.user_id is not null and t.status = 'success'))::int,
         (count(*) filter (where x.user_id is not null and t.status in ('failed', 'canceled')))::int
  from __SITE__.ai_task t
  left join stats_private.excluded_users x on x.user_id = t.user_id
  where t.created_at >= __STATS__.since(days) __AND_SITE__
  group by 1, 2;
end
$$;

-- 今天的走势和“同一时刻”对比用，口径和上面每天的总览一样（最多 31 天）：
--   hourly = true   按小时分，每小时一行，没量的小时也有一行（全是 0），最后一行是现在这个小时
--   hourly = false  按天分，但每天只算到现在这个时刻：现在 UTC 10:25，就是每天的 0:00–10:25。
--                   第二行就是“昨天到同一时刻”，拿来和今天到现在比才公平
create or replace function __STATS__.overview_by(days int, hourly boolean)
returns table (bucket timestamp, signups int, active_users int, generations int, usage_count int, refund_count int, credits_used int, paid_payments int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  t0   timestamp := __STATS__.since(least(greatest(coalesce(days, 1), 1), 31));
  nowu timestamp := now() at time zone 'utc';
  unit text      := case when hourly then 'hour' else 'day' end;
begin
  return query
  with s as (
    select date_trunc(unit, created_at) b, count(*)::int n
    from __SITE__."user"
    where created_at >= t0 and (hourly or created_at::time < nowu::time) __AND_SITE__
    group by 1
  ), tk as (
    select date_trunc(unit, t.created_at) b,
           count(distinct t.user_id)::int act,
           (count(*) filter (where t.status = 'success'))::int gen,
           (count(*) filter (where x.user_id is null and t.status in ('success', 'failed', 'canceled')))::int un,
           (count(*) filter (where x.user_id is null and t.status in ('failed', 'canceled')))::int rn
    from __SITE__.ai_task t
    left join stats_private.excluded_users x on x.user_id = t.user_id
    where t.created_at >= t0 and (hourly or t.created_at::time < nowu::time) __AND_SITE__
    group by 1
  ), c as (
    select date_trunc(unit, created_at) b, (-coalesce(sum(credits), 0))::int used
    from __SITE__.credit
    where created_at >= t0 and (hourly or created_at::time < nowu::time)
      and transaction_type = 'consume' and transaction_scene is distinct from 'abuse_revoke' __AND_SITE__
    group by 1
  ), p as (
    select date_trunc(unit, created_at) b, count(*)::int n
    from __SITE__."order"
    where created_at >= t0 and (hourly or created_at::time < nowu::time) and status = 'paid' __AND_SITE__
    group by 1
  )
  select k.b, coalesce(s.n, 0), coalesce(tk.act, 0), coalesce(tk.gen, 0), coalesce(tk.un, 0), coalesce(tk.rn, 0), coalesce(c.used, 0), coalesce(p.n, 0)
  from generate_series(t0, date_trunc(unit, nowu), case when hourly then interval '1 hour' else interval '1 day' end) k(b)
  left join s on s.b = k.b
  left join tk on tk.b = k.b
  left join c on c.b = k.b
  left join p on p.b = k.b
  order by 1;
end
$$;

-- 3. 权限 ------------------------------------------------------------------

revoke all on all tables in schema __SITE__ from stats_reader;
revoke all on all tables in schema public from stats_reader;

-- 函数默认谁都能调用：收回，包括 Supabase 给网页接口用的 anon / authenticated，只给 stats_reader
revoke execute on all functions in schema __STATS__ from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema __STATS__ from anon, authenticated';
    execute 'revoke execute on all functions in schema __STATS__ from anon, authenticated';
  end if;
end $$;
grant usage on schema __STATS__ to stats_reader;
grant execute on all functions in schema __STATS__ to stats_reader;

-- 4. 自查 ------------------------------------------------------------------
-- 前五列应该都是 false，最后一列是 true。

select has_table_privilege('stats_reader', '__SITE__."user"', 'select')      as can_read_user,
       has_table_privilege('stats_reader', '__SITE__."order"', 'select')     as can_read_order,
       has_table_privilege('stats_reader', '__SITE__.ai_task', 'select')     as can_read_tasks,
       has_table_privilege('stats_reader', 'stats_private.excluded_users', 'select') as can_read_excluded,
       has_function_privilege('anon', '__STATS__.daily_success(integer)', 'execute') as anon_can_call,
       has_function_privilege('stats_reader', '__STATS__.daily_success(integer)', 'execute') as can_read_stats;

-- 以后不想要这个站的了：drop schema __STATS__ cascade;
-- 整个项目都不要了：drop owned by stats_reader; drop role stats_reader; drop schema stats_private cascade;
-- 换密码：alter role stats_reader password '新密码';

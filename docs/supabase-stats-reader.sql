-- 只读统计账号：stats_reader
--
-- 在 Supabase 后台 → SQL Editor 里整段执行一次。可以重复执行。
-- 执行前把第 1 步 create role 那行的密码占位换成一个新密码（建议 30 位以上随机串；占位文字全文只出现在那一行），
-- 同一个密码再填进 ~/.config/supabase/sites.json。
--
-- 效果：stats_reader 只能调用 stats 这个 schema 里的汇总函数。
-- 它读不到任何原表，所以邮箱、提示词、图片地址、session 和 account 里的令牌都拿不到。
-- 函数只返回按天汇总的数字，没有任何单个用户的信息。
--
-- 为了查得快，还要给两张表的 created_at 加索引：见同目录的 supabase-stats-indexes.sql。
--
-- 时间都按 UTC 分天（库里的 created_at 是不带时区的 UTC 时间）。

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
--
-- 每个函数都带一个参数：最近多少天（含今天，最多 730）。函数里先用 created_at 把范围卡住再汇总，
-- 这样能走 created_at 上的索引，只读最近这些天的行。
-- （早先的版本是对整张表汇总的视图，每查一次都要扫完所有历史，表大了就超时，所以换成函数。）
--
-- 函数是 security definer：以创建者的身份读原表，调用的人只拿得到汇总后的数字。
-- search_path 置空、表名全部写全，避免被同名对象顶替。
-- 用 plpgsql 而不是纯 SQL 函数：这样规划查询时知道天数是多少，才会选走索引。

create schema if not exists stats;

drop view if exists stats.daily_signups, stats.daily_generations, stats.daily_credits,
                    stats.daily_success, stats.daily_active_users, stats.daily_payments;

-- 算成功率时不计入的用户（比如反复失败几十次只为成功一次的个别用户，会把整体成功率拉偏）。
-- 名单放在 stats_private 里，stats_reader 读不到，只有函数在汇总时用它。
-- 加人（在 SQL Editor 里执行，把邮箱换成那个用户的）：
--   insert into stats_private.excluded_users (user_id, note)
--   select id, '原因' from public."user" where email = '用户邮箱' on conflict do nothing;
-- 移出：delete from stats_private.excluded_users where user_id = '...';
create schema if not exists stats_private;
create table if not exists stats_private.excluded_users (
  user_id  text primary key,
  note     text,
  added_at timestamptz not null default now()
);
revoke all on schema stats_private from public;

-- 最近 days 天的第一天零点
create or replace function stats.since(days int) returns timestamp
language sql stable set search_path = ''
as $$ select (current_date - (least(greatest(coalesce(days, 1), 1), 730) - 1))::timestamp $$;

-- 累计注册用户数
create or replace function stats.total_users() returns int
language sql stable security definer set search_path = ''
as $$ select count(*)::int from public."user" $$;

-- 每天注册人数
create or replace function stats.daily_signups(days int)
returns table (day date, signups int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select created_at::date, count(*)::int
  from public."user"
  where created_at >= stats.since(days)
  group by 1;
end
$$;

-- 每天成功生成的数量，按图片/视频和模型分
-- tasks = 任务数，outputs = 产出的图片或视频数（一个任务可能出多张图）
-- excluded_tasks = 其中属于排除名单用户的任务数（tasks 含所有用户），用来和任务表对账
drop function if exists stats.daily_generations(int);
create or replace function stats.daily_generations(days int)
returns table (day date, kind text, model text, tasks int, outputs int, users int, excluded_tasks int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select g.created_at::date, 'image'::text, coalesce(g.model, '(未知)'),
         count(distinct g.task_id)::int, count(*)::int, count(distinct g.user_id)::int,
         (count(distinct g.task_id) filter (where x.user_id is not null))::int
  from public.generated_image g
  left join stats_private.excluded_users x on x.user_id = g.user_id
  where g.created_at >= stats.since(days)
  group by 1, 3
  union all
  select g.created_at::date, 'video'::text, coalesce(g.model, '(未知)'),
         count(distinct g.task_id)::int, count(*)::int, count(distinct g.user_id)::int,
         (count(distinct g.task_id) filter (where x.user_id is not null))::int
  from public.generated_video g
  left join stats_private.excluded_users x on x.user_id = g.user_id
  where g.created_at >= stats.since(days)
  group by 1, 3;
end
$$;

-- 每天的积分流水，按类型分（USAGE 消耗、REFUND 失败退款、REGISTER_GIFT 等）
-- credits 是积分合计，消耗是负数
create or replace function stats.daily_credits(days int)
returns table (day date, type text, tx_count int, credits int, users int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select created_at::date, type::text, count(*)::int, coalesce(sum(amount), 0)::int, count(distinct user_id)::int
  from public.credit_transaction
  where created_at >= stats.since(days)
  group by 1, 2;
end
$$;

-- 每天的消耗笔数和退款笔数，用来估算成功率（1 − 退款 ÷ 消耗）。
-- usage_count / refund_count 不含名单里的用户；他们的单独列在 excluded_* 两列，方便对照。
create or replace function stats.daily_success(days int)
returns table (day date, usage_count int, refund_count int, excluded_usage_count int, excluded_refund_count int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select t.created_at::date,
         (count(*) filter (where t.type = 'USAGE'  and x.user_id is null))::int,
         (count(*) filter (where t.type = 'REFUND' and x.user_id is null))::int,
         (count(*) filter (where t.type = 'USAGE'  and x.user_id is not null))::int,
         (count(*) filter (where t.type = 'REFUND' and x.user_id is not null))::int
  from public.credit_transaction t
  left join stats_private.excluded_users x on x.user_id = t.user_id
  where t.created_at >= stats.since(days) and t.type in ('USAGE', 'REFUND')
  group by 1;
end
$$;

-- 每天有消耗积分的用户数（当天活跃）
create or replace function stats.daily_active_users(days int)
returns table (day date, active_users int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select created_at::date, count(distinct user_id)::int
  from public.credit_transaction
  where created_at >= stats.since(days) and type = 'USAGE'
  group by 1;
end
$$;

-- 每天的付费记录，按类型、状态、是否已付分
create or replace function stats.daily_payments(days int)
returns table (day date, type text, status text, paid boolean, payments int, users int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select created_at::date, type::text, status::text, paid, count(*)::int, count(distinct user_id)::int
  from public.payment
  where created_at >= stats.since(days)
  group by 1, 2, 3, 4;
end
$$;

-- 每天每个模型的任务结果：完成、失败、还没结束。用来看各模型的失败率（可用性）。
-- 数据来自 api_generation（带状态的任务表）。只有走这张表的模型才有：
-- 网页端的 nano-banana-pro、nano-banana-pro-demoimg / demoimg2、nano-banana-2-1、gpt-image-2-6，以及开放 API 的全部模型。
-- 其余模型（老的图片模型、视频）失败时只有一笔退款，退款记录里没有模型，分不出来。
-- 完成 / 失败 / 未结束 都不含排除名单里的用户，他们的任务数单独放在 excluded 一列。
-- gpt-image-2-6 的扣费占位行（kind = web-gpt-image-26-charge-v1）不是任务，不算。
-- 库里没有 api_generation 表的站点，这个函数建得出来，调用时会报表不存在，其它函数不受影响。
-- excluded_completed / excluded_failed 是排除名单用户的完成数和失败数，只用来对账，不进失败率。
drop function if exists stats.daily_model_status(int);
create or replace function stats.daily_model_status(days int)
returns table (day date, model text, completed int, failed int, pending int, excluded int, excluded_completed int, excluded_failed int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select g.created_at::date,
         g.model::text,
         (count(*) filter (where x.user_id is null and g.status = 'completed'))::int,
         (count(*) filter (where x.user_id is null and g.status = 'failed'))::int,
         (count(*) filter (where x.user_id is null and g.status not in ('completed', 'failed')))::int,
         (count(*) filter (where x.user_id is not null))::int,
         (count(*) filter (where x.user_id is not null and g.status = 'completed'))::int,
         (count(*) filter (where x.user_id is not null and g.status = 'failed'))::int
  from public.api_generation g
  left join stats_private.excluded_users x on x.user_id = g.user_id
  where g.created_at >= stats.since(days) and g.kind <> 'web-gpt-image-26-charge-v1'
  group by 1, 2;
end
$$;

-- 今天的走势和“同一时刻”对比用，口径和每天的总览一样（最多 31 天）：
--   hourly = true   按小时分，每小时一行，没量的小时也有一行（全是 0），最后一行是现在这个小时
--   hourly = false  按天分，但每天只算到现在这个时刻：现在 UTC 10:25，就是每天的 0:00–10:25。
--                   第二行就是“昨天到同一时刻”，拿来和今天到现在比才公平
create or replace function stats.overview_by(days int, hourly boolean)
returns table (bucket timestamp, signups int, active_users int, generations int, usage_count int, refund_count int, credits_used int, paid_payments int)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  t0   timestamp := stats.since(least(greatest(coalesce(days, 1), 1), 31));
  nowu timestamp := now() at time zone 'utc';
  unit text      := case when hourly then 'hour' else 'day' end;
begin
  return query
  with s as (
    select date_trunc(unit, created_at) b, count(*)::int n
    from public."user"
    where created_at >= t0 and (hourly or created_at::time < nowu::time)
    group by 1
  ), g as (
    select gv.b, sum(gv.n)::int n from (
      select date_trunc(unit, created_at) b, count(distinct task_id) n
      from public.generated_image
      where created_at >= t0 and (hourly or created_at::time < nowu::time)
      group by 1
      union all
      select date_trunc(unit, created_at) b, count(distinct task_id) n
      from public.generated_video
      where created_at >= t0 and (hourly or created_at::time < nowu::time)
      group by 1
    ) gv group by 1
  ), c as (
    select date_trunc(unit, t.created_at) b,
           (count(distinct t.user_id) filter (where t.type = 'USAGE'))::int act,
           (count(*) filter (where t.type = 'USAGE' and x.user_id is null))::int un,
           (count(*) filter (where t.type = 'REFUND' and x.user_id is null))::int rn,
           (-coalesce(sum(t.amount) filter (where t.type = 'USAGE'), 0))::int used
    from public.credit_transaction t
    left join stats_private.excluded_users x on x.user_id = t.user_id
    where t.created_at >= t0 and (hourly or t.created_at::time < nowu::time) and t.type in ('USAGE', 'REFUND')
    group by 1
  ), p as (
    select date_trunc(unit, created_at) b, count(*)::int n
    from public.payment
    where created_at >= t0 and (hourly or created_at::time < nowu::time) and paid
    group by 1
  )
  select k.b, coalesce(s.n, 0), coalesce(c.act, 0), coalesce(g.n, 0), coalesce(c.un, 0), coalesce(c.rn, 0), coalesce(c.used, 0), coalesce(p.n, 0)
  from generate_series(t0, date_trunc(unit, nowu), case when hourly then interval '1 hour' else interval '1 day' end) k(b)
  left join s on s.b = k.b
  left join g on g.b = k.b
  left join c on c.b = k.b
  left join p on p.b = k.b
  order by 1;
end
$$;

-- 3. 权限 ------------------------------------------------------------------

-- 确保它碰不到原表（新角色本来就没有权限，这里再明确收一次）
revoke all on all tables in schema public from stats_reader;

-- 函数默认谁都能调用，先收回，再只给 stats_reader
revoke execute on all functions in schema stats from public;
grant usage on schema stats to stats_reader;
grant execute on all functions in schema stats to stats_reader;

-- 4. 自查 ------------------------------------------------------------------
-- 执行完看这一行结果：前五列应该都是 false，最后一列是 true。

select has_table_privilege('stats_reader', 'public."user"', 'select')            as can_read_user,
       has_table_privilege('stats_reader', 'public.session', 'select')           as can_read_session,
       has_table_privilege('stats_reader', 'public.account', 'select')           as can_read_account,
       has_table_privilege('stats_reader', 'public.generated_image', 'select')   as can_read_images,
       has_table_privilege('stats_reader', 'stats_private.excluded_users', 'select') as can_read_excluded,
       has_function_privilege('stats_reader', 'stats.daily_success(integer)', 'execute') as can_read_stats;

-- 以后不想要了：
--   drop owned by stats_reader; drop role stats_reader; drop schema stats cascade; drop schema stats_private cascade;
-- 换密码：
--   alter role stats_reader password '新密码';

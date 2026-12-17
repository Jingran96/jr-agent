-- 注册来源（shipany 模板的站；2026-11-29 加，先在 demo3d 用）
--
-- 前提：这个站的代码已经在 user 表加了 landing_page、referrer、utm_medium、utm_campaign、country、
-- first_visit_at 几列（demo3d 的 migrations/attribution/0000_source_tracking.sql）。
-- 没有这些列的站执行这份会报错，不影响别的函数。
--
-- 用法：和 supabase-stats-reader-shipany.sql 一样，把 __SITE__（表所在 schema，带双引号）、
-- __STATS__（这个站的统计 schema）换掉；按站填好的在 ~/.config/supabase/sources-sql/<站名>.sql。
-- 在那个项目的 SQL Editor 整段执行，可以重复执行。
--
-- 只给按组合计的数字：signup_sources 按（来源、落地页、引荐站、国家）分组，不带用户 id、邮箱。
-- stats_reader 仍然读不到原表。
-- 时间按 UTC 分天。

create or replace function __STATS__.signup_sources(days int)
returns table (source text, landing_page text, referrer text, country text,
               signups int, generators int, payers int, paid_orders int, revenue_cents int)
language sql stable security definer set search_path = ''
as $$
  with u as (
    select id,
           coalesce(nullif(utm_source, ''), '(none)')      as source,
           coalesce(nullif(landing_page, ''), '(unknown)') as landing_page,
           coalesce(nullif(referrer, ''), '(none)')        as referrer,
           coalesce(nullif(country, ''), '(unknown)')      as country
    from __SITE__."user"
    where created_at >= __STATS__.since(days)
  ),
  p as (
    select o.user_id, count(*)::int as n, coalesce(sum(o.amount), 0)::int as cents
    from __SITE__."order" o
    where o.status = 'paid' and o.user_id in (select id from u)
    group by o.user_id
  )
  select u.source, u.landing_page, u.referrer, u.country,
         count(*)::int,
         count(*) filter (where exists (select 1 from __SITE__.ai_task t where t.user_id = u.id))::int,
         count(p.user_id)::int,
         coalesce(sum(p.n), 0)::int,
         coalesce(sum(p.cents), 0)::int
  from u left join p on p.user_id = u.id
  group by 1, 2, 3, 4
$$;

revoke execute on function __STATS__.signup_sources(int) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function __STATS__.signup_sources(int) from anon, authenticated';
  end if;
end $$;
grant execute on function __STATS__.signup_sources(int) to stats_reader;

-- 自查：第一列 true，后两列 false
select has_function_privilege('stats_reader', '__STATS__.signup_sources(int)', 'execute') as reader_sources,
       has_table_privilege('stats_reader', '__SITE__."user"', 'select')                  as reader_reads_table,
       exists (select 1 from pg_roles where rolname = 'anon')
         and has_function_privilege('anon', '__STATS__.signup_sources(int)', 'execute')  as anon_can_call;

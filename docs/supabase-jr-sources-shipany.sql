-- 注册来源：jr-agent 要读的数据单独建表（shipany 模板的站；2026-12-03 起新装都用这份）
--
-- 规矩（README“网站数据”）：不往模板原有的表加列，jr-agent 加的表一律 jr_ 开头，一看就知道是后加的，
-- 不要了删掉 jr_ 开头的表、再删 __STATS__ 里的 signup_sources 函数就干净。
--
--   jr_signup_source  一个用户一行：第一次来时的 utm、落地页、引荐站域名、国家、第一次来的时间。
--                     站点代码在“用户建好之后”另写一行，写失败只少这一行，不挡注册。
--
-- 只装这份 SQL、站点代码还没改的时候也有用：模板本来就把链接上的 utm_source 存在 "user".utm_source，
-- 统计函数在 jr_signup_source 没有这个人时退回用它，所以带 utm 的来源（chatgpt.com 这类）马上能分出来，
-- 而且能往回算；没带 utm 的人（Google、Bing、直接打开）在代码装上之前归“没记到来源”。
--
-- 用法：把 __SITE__（表所在 schema，带双引号，比如 "public"、"sample2"）、__STATS__（这个站的统计 schema，
-- 比如 stats_sample_2）换掉，按站填好的放在 ~/.config/supabase/sources-sql/<站名>.sql；
-- 在那个 Supabase 项目里用有建表权限的账号整段执行，可以重复执行。先要装过 supabase-stats-reader-shipany.sql
-- （用到里面的 __STATS__.since 和 stats_reader 角色）。
--
-- 只给按组合计的数字：signup_sources 按（来源、落地页、引荐站、国家）分组，不带用户 id、邮箱。
-- stats_reader 仍然读不到任何表。时间按 UTC 分天。
-- 函数名和返回列跟老做法（demo3d 往 user 表加列的那版，supabase-sources-shipany.sql）一样，jr-agent 不用分。

-- ---------- 表 ----------
create table if not exists __SITE__.jr_signup_source (
  user_id        text primary key references __SITE__."user"(id) on delete cascade,
  utm_source     text not null default '',
  utm_medium     text not null default '',
  utm_campaign   text not null default '',
  landing_page   text not null default '',
  referrer       text not null default '',
  country        text not null default '',
  first_visit_at timestamp,
  created_at     timestamp not null default now()
);
comment on table __SITE__.jr_signup_source is 'jr-agent：用户第一次来时的来源，注册后另写一行；删掉不影响网站';

-- 和别的业务表一样只让服务端（postgres / service role）读写；开着 RLS、不加策略，anon 和登录用户都读不到
alter table __SITE__.jr_signup_source enable row level security;

-- ---------- 统计函数（stats_reader 调用） ----------
create or replace function __STATS__.signup_sources(days int)
returns table (source text, landing_page text, referrer text, country text,
               signups int, generators int, payers int, paid_orders int, revenue_cents int)
language sql stable security definer set search_path = ''
as $$
  with u as (
    select usr.id,
           coalesce(nullif(s.utm_source, ''), nullif(usr.utm_source, ''), '(none)') as source,
           coalesce(nullif(s.landing_page, ''), '(unknown)')                        as landing_page,
           coalesce(nullif(s.referrer, ''), '(none)')                               as referrer,
           coalesce(nullif(s.country, ''), '(unknown)')                             as country
    from __SITE__."user" usr
    left join __SITE__.jr_signup_source s on s.user_id = usr.id
    where usr.created_at >= __STATS__.since(days)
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
       has_table_privilege('stats_reader', '__SITE__.jr_signup_source', 'select')        as reader_reads_sources,
       exists (select 1 from pg_roles where rolname = 'anon')
         and has_function_privilege('anon', '__STATS__.signup_sources(int)', 'execute')  as anon_can_call;

-- 数据页的“失败原因”：shipany-two 模板的站（demobanana-2.com、seedreamdemo5-5.com、acme3.run、demo3d.ai、sample-2.run）
--
-- 先执行过 supabase-stats-reader-shipany.sql（要用到 stats_reader、__STATS__.since 和 stats_private.excluded_users），再执行这一份。
-- 只加一个函数，不动数据，可以重复执行。占位和那份一样：
--   __SITE__      站点表所在的 schema，带双引号，比如 "seedreamdemo5_5"、"acme-3"、"public"
--   __STATS__     这个站的统计 schema，比如 stats_seedreamdemo5_5
--   __AND_SITE__  几个站共用一套表、用 site_id 分时换成  and site_id = 'acme3.run'；否则换成空
-- 已经按站填好的在 ~/.config/supabase/fail-sql/<站名>.sql。
--
-- 给 stats_reader 的是：最近 days 天失败、取消的任务，按（失败原因, 模型, 状态）数个数，和每组最近一次的时间。
-- 失败原因从 task_info（没有再看 task_result）里挑 errorMessage 这类键的字符串，不解析 JSON（坏 JSON 也不会让查询报错）：
--   先找专门写原因的键（errorMessage、error_msg、failReason、relay_failure_reason 这类：以 error message / error msg / fail(ure) msg / message / reason 结尾的），
--   没有再找 error / message / msg / reason / detail；
--   task_info 不是 JSON 的（直接存了一句话）就用那句话；task_info 是空的、task_result 是一句话的也用它
--   （demosong2.app 失败时 task_info 是空的，task_result 存 GENERATION_FAILED、COPYRIGHT_MATCH 这类代码）。
--   地址只留域名，20 位以上、带数字的串（任务 id、请求 id）换成 …，这样同一种失败能并成一组。最多 300 字，JSON 转义（\" \u4e2d）jr-agent 自己还原。
-- 不给提示词、用户、结果地址。上游的报错偶尔会带一小段用户的输入，介意的话不装这个函数，数据页就不显示失败原因。
-- 不计入 stats_private.excluded_users 里的用户（和成功率一个口径），他们的单独数在 excluded 列。
-- 不想给了：drop function if exists __STATS__.fail_reasons(int);

create or replace function __STATS__.fail_reasons(days int)
returns table (reason text, model text, status text, tasks int, excluded int, last_at timestamp)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select r.reason, r.model, r.status,
         (count(*) filter (where not r.ex))::int, (count(*) filter (where r.ex))::int, max(r.created_at)
  from (
    select coalesce(t.model, '(未知)')::text as model, t.status::text as status, t.created_at, x.user_id is not null as ex,
           left(regexp_replace(regexp_replace(
             coalesce(
               substring(t.task_info from '"[A-Za-z_]*(?:[Ee]rror_?(?:[Mm]essage|[Mm]sg)|[Ff]ail(?:ure)?_?(?:[Mm]sg|[Mm]essage|[Rr]eason))"\s*:\s*"((?:[^"\\]|\\.)+)"'),
               substring(t.task_result from '"[A-Za-z_]*(?:[Ee]rror_?(?:[Mm]essage|[Mm]sg)|[Ff]ail(?:ure)?_?(?:[Mm]sg|[Mm]essage|[Rr]eason))"\s*:\s*"((?:[^"\\]|\\.)+)"'),
               substring(t.task_info from '"(?:error|message|msg|reason|detail)"\s*:\s*"((?:[^"\\]|\\.)+)"'),
               substring(t.task_result from '"(?:error|message|msg|reason|detail)"\s*:\s*"((?:[^"\\]|\\.)+)"'),
               case when t.task_info !~ '^\s*[\[{]' then left(t.task_info, 1000) end,
               case when t.task_result !~ '^\s*[\[{]' then left(t.task_result, 1000) end,
               ''),
             'https?://([^/\s"\\]+)[^\s"\\]*', '\1', 'g'),
             '(?=[A-Za-z_-]*[0-9])[0-9A-Za-z_-]{20,}', '…', 'g'), 300)::text as reason
    from __SITE__.ai_task t
    left join stats_private.excluded_users x on x.user_id = t.user_id
    where t.created_at >= __STATS__.since(least(greatest(coalesce(days, 7), 1), 730))
      and t.status in ('failed', 'canceled') and t.deleted_at is null __AND_SITE__
  ) r
  group by 1, 2, 3;
end
$$;

-- 权限：只给 stats_reader
revoke execute on function __STATS__.fail_reasons(int) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function __STATS__.fail_reasons(int) from anon, authenticated';
  end if;
end $$;
grant usage on schema __STATS__ to stats_reader;
grant execute on function __STATS__.fail_reasons(int) to stats_reader;

-- 自查：第一列 true、第二列 false，第三列是最近 7 天失败、取消的任务数，第四列是其中挑不出原因的有几个
select has_function_privilege('stats_reader', '__STATS__.fail_reasons(int)', 'execute') as reader_can_call,
       exists (select 1 from pg_roles where rolname = 'anon')
         and has_function_privilege('anon', '__STATS__.fail_reasons(int)', 'execute') as anon_can_call,
       (select coalesce(sum(f.tasks + f.excluded), 0) from __STATS__.fail_reasons(7) f) as failed_7d,
       (select coalesce(sum(f.tasks + f.excluded), 0) from __STATS__.fail_reasons(7) f where f.reason = '') as no_reason_7d;

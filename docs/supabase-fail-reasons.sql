-- 数据页的“失败原因”：mksaas 模板的站（demoimg.ai 这类，任务表是 public.api_generation）
--
-- 先执行过 supabase-stats-reader.sql（要用到 stats_reader、stats.since 和 stats_private.excluded_users），再执行这一份。
-- 只加一个函数，不动数据，可以重复执行，没有占位要换。
--
-- 给 stats_reader 的是：最近 days 天失败的任务（和 daily_model_status 一个口径，不算 web-gpt-image-26-charge-v1），
-- 按（失败原因, 模型, 状态）数个数，和每组最近一次的时间。失败原因是 error_message，没有就用 error_code。
-- 地址只留域名，20 位以上、带数字的串（任务 id、请求 id）换成 …，这样同一种失败能并成一组，最多 300 字。
-- 不给提示词、用户、结果地址。上游的报错偶尔会带一小段用户的输入，介意的话不装这个函数，数据页就不显示失败原因。
-- 不计入 stats_private.excluded_users 里的用户（和失败率一个口径），他们的单独数在 excluded 列。
-- 不想给了：drop function if exists stats.fail_reasons(int);

create or replace function stats.fail_reasons(days int)
returns table (reason text, model text, status text, tasks int, excluded int, last_at timestamp)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  select r.reason, r.model, r.status,
         (count(*) filter (where not r.ex))::int, (count(*) filter (where r.ex))::int, max(r.created_at)
  from (
    select g.model::text as model, g.status::text as status, g.created_at, x.user_id is not null as ex,
           left(regexp_replace(regexp_replace(
             coalesce(nullif(btrim(g.error_message), ''), nullif(btrim(g.error_code), ''), ''),
             'https?://([^/\s"\\]+)[^\s"\\]*', '\1', 'g'),
             '(?=[A-Za-z_-]*[0-9])[0-9A-Za-z_-]{20,}', '…', 'g'), 300)::text as reason
    from public.api_generation g
    left join stats_private.excluded_users x on x.user_id = g.user_id
    where g.created_at >= stats.since(least(greatest(coalesce(days, 7), 1), 730))
      and g.status = 'failed' and g.kind <> 'web-gpt-image-26-charge-v1'
  ) r
  group by 1, 2, 3;
end
$$;

-- 权限：只给 stats_reader
revoke execute on function stats.fail_reasons(int) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function stats.fail_reasons(int) from anon, authenticated';
  end if;
end $$;
grant usage on schema stats to stats_reader;
grant execute on function stats.fail_reasons(int) to stats_reader;

-- 自查：第一列 true、第二列 false，第三列是最近 7 天失败的任务数，第四列是其中没写原因的有几个
select has_function_privilege('stats_reader', 'stats.fail_reasons(int)', 'execute') as reader_can_call,
       exists (select 1 from pg_roles where rolname = 'anon')
         and has_function_privilege('anon', 'stats.fail_reasons(int)', 'execute') as anon_can_call,
       (select coalesce(sum(f.tasks + f.excluded), 0) from stats.fail_reasons(7) f) as failed_7d,
       (select coalesce(sum(f.tasks + f.excluded), 0) from stats.fail_reasons(7) f where f.reason = '') as no_reason_7d;

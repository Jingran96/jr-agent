-- 作品页：最近成功的生成结果（shipany-two 模板的站，比如 demobanana-2.com、seedreamdemo5-5.com、acme3.run、demo3d.ai）
--
-- 先执行过 supabase-stats-reader-shipany.sql（要用到 stats_reader 账号和 __STATS__.since），再执行这一份。
-- 可以重复执行；装过旧版的直接执行这份就换成新版（返回的列变了，所以先 drop 再建，整段是一个事务）。
-- 占位和那份一样，把全文的
--   __SITE__      换成站点表所在的 schema，带双引号，比如 "seedreamdemo5_5"、"acme-3"、"public"
--   __STATS__     换成这个站的统计 schema，比如 stats_seedreamdemo5_5
--   __AND_SITE__  几个站共用一套表、用 site_id 分时换成  and site_id = 'acme3.run'；否则换成空
-- 不知道当初填的什么：select prosrc from pg_proc where proname = 'daily_signups' and pronamespace = '__STATS__'::regnamespace;
-- 里面 from 后面的就是 __SITE__，since(days) 后面跟着的 and site_id = … 就是 __AND_SITE__。
--
-- 和统计函数不一样的地方，执行前想清楚：
-- 统计函数只给按天汇总的数字；这个函数会把最近成功任务的这些东西交给 stats_reader：
--   提示词（前 2000 字）、任务结果（task_info、task_result，里面是生成出来的图片、视频、3D 模型地址）、
--   生成参数（options）、服务商、扣的积分、场景，
--   和生成它的用户的名字、邮箱、头像地址（和后台 AI Tasks 页一样）。
-- 不带用户 ID、令牌、支付信息，也还是读不到任何原表。用户自己删掉的（deleted_at 有值的）不给。
-- jr-agent 只在本机看，结果在内存里留几分钟，不写进文件；从结果里挑出图片和视频地址也是 jr-agent 在本机做的。
-- 不想给了：drop function if exists __STATS__.recent_works(int, int, timestamp, text, text, text);
--
-- 一个任务一行，只给成功的（status = 'success'），按 created_at 从新到旧。
-- task_info、task_result 超过 2 万字、options 超过 4000 字的给 null（有的接口把整段原始返回存进来），jr-agent 照样能显示提示词。
-- 参数：
--   days        最近多少天（含今天，最多 365）
--   lim         最多几行（最多 200）
--   before_at, before_id   翻页：上一页最后一行的 created_at 和 id；第一页给 null
--   want_kind   media_type，比如 'image'、'video'、'model'（3D），null 是全部
--   want_model  只看这个模型，null 是全部
-- ai_task 大的站（几万行以上）按 supabase-stats-indexes.sql 末尾给 created_at 加索引，翻页才快。
-- 用户表默认在 __SITE__."user"（shipany 的 user 表和 ai_task 在同一个 schema）。

drop function if exists __STATS__.recent_works(int, int, timestamp, text, text, text);
create function __STATS__.recent_works(days int, lim int, before_at timestamp, before_id text, want_kind text, want_model text)
returns table (id text, task_id text, created_at timestamp, kind text, model text, prompt text, url text, aspect_ratio text, info text, result text, options text,
               user_name text, user_email text, user_image text, provider text, credits int, scene text)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  t0 timestamp := __STATS__.since(least(greatest(coalesce(days, 30), 1), 365));
  n  int       := least(greatest(coalesce(lim, 60), 1), 200);
begin
  return query
  select t.id, t.id, t.created_at, t.media_type::text, coalesce(t.model, '(未知)')::text, left(t.prompt, 2000),
         null::text, null::text,
         case when length(t.task_info) <= 20000 then t.task_info end,
         case when length(t.task_result) <= 20000 then t.task_result end,
         case when length(t.options) <= 4000 then t.options end,
         left(u.name, 200)::text, left(u.email, 320)::text,
         case when length(u.image) <= 2048 then u.image::text end,
         left(t.provider, 100)::text, t.cost_credits::int, left(t.scene, 100)::text
  from __SITE__.ai_task t
  -- lateral 子查询只带出这三列，按站过滤时不带表名的 site_id 不会和用户表的列撞名
  left join lateral (select x.name, x.email, x.image from __SITE__."user" x where x.id = t.user_id) u on true
  where t.created_at >= t0 and t.status = 'success' and t.deleted_at is null __AND_SITE__
    and (want_kind is null or t.media_type = want_kind)
    and (want_model is null or t.model = want_model)
    and (before_at is null or (t.created_at <= before_at and (t.created_at < before_at or t.id < before_id)))
  order by t.created_at desc, t.id desc
  limit n;
end
$$;

-- 权限：只给 stats_reader
revoke execute on function __STATS__.recent_works(int, int, timestamp, text, text, text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function __STATS__.recent_works(int, int, timestamp, text, text, text) from anon, authenticated';
  end if;
end $$;
grant usage on schema __STATS__ to stats_reader;
grant execute on function __STATS__.recent_works(int, int, timestamp, text, text, text) to stats_reader;

-- 自查：第一列 true、第二列 false，第三列是最近 7 天的前 5 个成功任务有几个（有生成就是 5），第四列是其中带上了用户名字或邮箱的有几个
select has_function_privilege('stats_reader', '__STATS__.recent_works(int, int, timestamp, text, text, text)', 'execute') as reader_can_call,
       exists (select 1 from pg_roles where rolname = 'anon')
         and has_function_privilege('anon', '__STATS__.recent_works(int, int, timestamp, text, text, text)', 'execute') as anon_can_call,
       (select count(*) from __STATS__.recent_works(7, 5, null, null, null, null)) as sample_rows,
       (select count(*) from __STATS__.recent_works(7, 5, null, null, null, null) w where w.user_name is not null or w.user_email is not null) as with_user;

-- ---------------------------------------------------------------------------
-- 作品页的“失败”“全部”：recent_tasks，和 recent_works 一样的列，多一列 status（success / failed / canceled / pending / processing）。
-- 2026-11-28 加的，recent_works 不动，没装这个的站照旧只看成功的。失败原因在 info（task_info）里，jr-agent 自己挑出来（errorMessage 这类键）。
--   want_status  'failed' = 失败和取消的；'running' = 还没结束的（pending、processing）；null = 全部；其余照原样比（比如 'success'）
-- 不想给了：drop function if exists __STATS__.recent_tasks(int, int, timestamp, text, text, text, text);
drop function if exists __STATS__.recent_tasks(int, int, timestamp, text, text, text, text);
create function __STATS__.recent_tasks(days int, lim int, before_at timestamp, before_id text, want_kind text, want_model text, want_status text)
returns table (id text, task_id text, created_at timestamp, kind text, model text, prompt text, url text, aspect_ratio text, info text, result text, options text,
               user_name text, user_email text, user_image text, provider text, credits int, scene text, status text)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  t0 timestamp := __STATS__.since(least(greatest(coalesce(days, 30), 1), 365));
  n  int       := least(greatest(coalesce(lim, 60), 1), 200);
begin
  return query
  select t.id, t.id, t.created_at, t.media_type::text, coalesce(t.model, '(未知)')::text, left(t.prompt, 2000),
         null::text, null::text,
         case when length(t.task_info) <= 20000 then t.task_info end,
         case when length(t.task_result) <= 20000 then t.task_result end,
         case when length(t.options) <= 4000 then t.options end,
         left(u.name, 200)::text, left(u.email, 320)::text,
         case when length(u.image) <= 2048 then u.image::text end,
         left(t.provider, 100)::text, t.cost_credits::int, left(t.scene, 100)::text, left(t.status, 40)::text
  from __SITE__.ai_task t
  left join lateral (select x.name, x.email, x.image from __SITE__."user" x where x.id = t.user_id) u on true
  where t.created_at >= t0 and t.deleted_at is null __AND_SITE__
    and (want_status is null
         or (want_status = 'failed' and t.status in ('failed', 'canceled'))
         or (want_status = 'running' and t.status in ('pending', 'processing'))
         or (want_status not in ('failed', 'running') and t.status = want_status))
    and (want_kind is null or t.media_type = want_kind)
    and (want_model is null or t.model = want_model)
    and (before_at is null or (t.created_at <= before_at and (t.created_at < before_at or t.id < before_id)))
  order by t.created_at desc, t.id desc
  limit n;
end
$$;

revoke execute on function __STATS__.recent_tasks(int, int, timestamp, text, text, text, text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function __STATS__.recent_tasks(int, int, timestamp, text, text, text, text) from anon, authenticated';
  end if;
end $$;
grant execute on function __STATS__.recent_tasks(int, int, timestamp, text, text, text, text) to stats_reader;

-- 自查：第一列 true、第二列 false，第三列是最近 7 天的前 5 个失败任务有几个
select has_function_privilege('stats_reader', '__STATS__.recent_tasks(int, int, timestamp, text, text, text, text)', 'execute') as tasks_reader_can_call,
       exists (select 1 from pg_roles where rolname = 'anon')
         and has_function_privilege('anon', '__STATS__.recent_tasks(int, int, timestamp, text, text, text, text)', 'execute') as tasks_anon_can_call,
       (select count(*) from __STATS__.recent_tasks(7, 5, null, null, null, null, 'failed')) as failed_rows;

-- 作品页：最近成功的生成结果（mksaas 模板的站，比如 demoimg.ai）
--
-- 先执行过 supabase-stats-reader.sql（要用到 stats_reader 账号和 stats.since），再在同一个项目的 SQL Editor 里整段执行这一份。
-- 可以重复执行；装过旧版的直接执行这份就换成新版（返回的列变了，所以先 drop 再建，整段是一个事务）。
-- shipany 模板的站用 supabase-works-shipany.sql。
--
-- 和统计函数不一样的地方，执行前想清楚：
-- 统计函数只给按天汇总的数字；这个函数会把最近的提示词（前 2000 字）、图片和视频地址、生成参数（比例、格式、用时、时长），
-- 和生成它的用户的名字、邮箱、头像地址交给 stats_reader（和后台看到的一样）。
-- 不带用户 ID、令牌、支付信息，也还是读不到任何原表。jr-agent 只在本机看，结果在内存里留几分钟，不写进文件。
-- 不想给了：drop function if exists stats.recent_works(int, int, timestamp, text, text, text);
--
-- 每张图、每个视频一行（一个任务出 4 张图就是 4 行，task_id 相同），按 created_at 从新到旧，
-- 走 generated_image / generated_video 上本来就有的 created_at 索引。
--
-- 参数：
--   days        最近多少天（含今天，最多 365）
--   lim         最多几行（最多 200）
--   before_at, before_id   翻页：上一页最后一行的 created_at 和 id；第一页给 null
--   want_kind   'image' 或 'video'，null 是全部
--   want_model  只看这个模型，null 是全部
-- 和 shipany 的同名函数返回一样的列：info、result、provider、credits、scene 这个模板没有，恒为 null；
-- options 是从表里的比例、格式、张数、用时（generation_time）、时长拼出来的 JSON。

drop function if exists stats.recent_works(int, int, timestamp, text, text, text);
create function stats.recent_works(days int, lim int, before_at timestamp, before_id text, want_kind text, want_model text)
returns table (id text, task_id text, created_at timestamp, kind text, model text, prompt text, url text, aspect_ratio text, info text, result text, options text,
               user_name text, user_email text, user_image text, provider text, credits int, scene text)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  t0 timestamp := stats.since(least(greatest(coalesce(days, 30), 1), 365));
  n  int       := least(greatest(coalesce(lim, 60), 1), 200);
begin
  return query
  select w.wid, w.wtask, w.wat, w.wkind, w.wmodel, w.wprompt, w.wurl, w.wratio, null::text, null::text, w.woptions,
         left(u.name, 200)::text, left(u.email, 320)::text,
         case when length(u.image) <= 2048 then u.image::text end,
         null::text, null::int, null::text
  from (
    (select g.id as wid, g.task_id as wtask, g.created_at as wat, 'image'::text as wkind, coalesce(g.model, '(未知)')::text as wmodel,
            left(g.prompt, 2000) as wprompt, g.image_url as wurl, g.aspect_ratio as wratio,
            json_strip_nulls(json_build_object('aspect_ratio', g.aspect_ratio, 'output_format', g.output_format,
              'number_of_images', g.number_of_images, 'generation_time', g.generation_time))::text as woptions,
            g.user_id as wuser
     from public.generated_image g
     where g.created_at >= t0
       and (want_kind is null or want_kind = 'image')
       and (want_model is null or g.model = want_model)
       and (before_at is null or (g.created_at <= before_at and (g.created_at < before_at or g.id < before_id)))
     order by g.created_at desc, g.id desc
     limit n)
    union all
    (select v.id, v.task_id, v.created_at, 'video'::text, coalesce(v.model, '(未知)')::text,
            left(v.prompt, 2000), v.video_url, v.aspect_ratio,
            json_strip_nulls(json_build_object('aspect_ratio', v.aspect_ratio, 'duration', v.duration,
              'generation_time', v.generation_time))::text,
            v.user_id
     from public.generated_video v
     where v.created_at >= t0
       and (want_kind is null or want_kind = 'video')
       and (want_model is null or v.model = want_model)
       and (before_at is null or (v.created_at <= before_at and (v.created_at < before_at or v.id < before_id)))
     order by v.created_at desc, v.id desc
     limit n)
  ) w
  left join lateral (select x.name, x.email, x.image from public."user" x where x.id = w.wuser) u on true
  order by w.wat desc, w.wid desc
  limit n;
end
$$;

-- 权限：只给 stats_reader，收回默认给所有人的、和 Supabase 网页接口用的 anon / authenticated
revoke execute on function stats.recent_works(int, int, timestamp, text, text, text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function stats.recent_works(int, int, timestamp, text, text, text) from anon, authenticated';
  end if;
end $$;
grant execute on function stats.recent_works(int, int, timestamp, text, text, text) to stats_reader;

-- 自查：第一列 true、第二列 false，第三列是最近 7 天的前 5 行有几行（有生成就是 5），第四列是其中带上了用户名字或邮箱的有几行
select has_function_privilege('stats_reader', 'stats.recent_works(int, int, timestamp, text, text, text)', 'execute') as reader_can_call,
       exists (select 1 from pg_roles where rolname = 'anon')
         and has_function_privilege('anon', 'stats.recent_works(int, int, timestamp, text, text, text)', 'execute') as anon_can_call,
       (select count(*) from stats.recent_works(7, 5, null, null, null, null)) as sample_rows,
       (select count(*) from stats.recent_works(7, 5, null, null, null, null) w where w.user_name is not null or w.user_email is not null) as with_user;

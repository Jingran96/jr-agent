-- 给统计用的两个索引：让“最近 N 天”的汇总只读最近的行，不用扫整张表。
--
-- 在 Supabase 后台 → SQL Editor 里【一条一条】执行（选中一条再点 Run），不要两条一起跑：
-- concurrently 是不锁表的建法，建的时候网站照常读写，但它不能和别的语句放在同一个事务里。
-- 表大的话每条要跑几十秒到几分钟，等它跑完再执行下一条。可以重复执行。
--
-- generated_image、generated_video 本来就有 created_at 的索引，不用加。

create index concurrently if not exists credit_transaction_created_at_idx on public.credit_transaction (created_at);

create index concurrently if not exists user_created_at_idx on public."user" (created_at);

-- 如果中途断了，会留下一个不可用的索引，先删掉再重建：
--   drop index concurrently if exists public.credit_transaction_created_at_idx;
--   drop index concurrently if exists public.user_created_at_idx;

-- shipany 模板的站（supabase-stats-reader-shipany.sql）：表是 ai_task 和 credit，在这个站自己的 schema 里。
-- 把 __SITE__ 换成那个 schema（带双引号，比如 "public"、"seedreamdemo5_5"），同样一条一条执行。
-- 表小（几万行以内）可以不加；demobanana-2 的 ai_task 137MB、credit 60MB，不加时按小时汇总要 18 秒，加了 1 秒。
-- 先看有没有：select indexname, indexdef from pg_indexes where tablename in ('ai_task', 'credit') and indexdef like '%(created_at)%';

-- create index concurrently if not exists idx_ai_task_created_at on __SITE__.ai_task (created_at);

-- create index concurrently if not exists idx_credit_created_at on __SITE__.credit (created_at);

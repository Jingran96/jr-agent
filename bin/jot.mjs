#!/usr/bin/env node
// jot：不依赖服务进程，直接落盘。Grok、Codex、Claude 和终端都用这一条命令。
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATA, isDate, JOT_CMD, localDate, PORT, ROOT } from '../src/config.mjs';
import { autostartOff, autostartOn, autostartStatus } from '../src/autostart.mjs';
import { redact, redactDeep } from '../src/redact.mjs';
import { LESSON_KIND_CN, LESSON_STATUS_CN, lessonCounts, lessonLine, lessonsSection, listLessons, pickLessons, readLesson, TAG_CN } from '../src/lessons.mjs';
import { focusText, pickRules, readFocus, ruleLine, rulesSection } from '../src/focus.mjs';
import { projectOfDir } from '../src/projects.mjs';
import { registryFile } from '../src/registry.mjs';
import { PAY_CN, suggestTags, TEMPLATE_CN } from '../src/sitetags.mjs';
import { siteCheck, siteOfUrl } from '../src/pagecheck.mjs';
import { addAuditItem, auditAll, auditBoard, auditCandidates, auditItems, auditItemView, auditSite, auditTask, auditText, auditView, PHASES as AUDIT_PHASES, STATUS_CN as AUDIT_STATUS_CN, tickAudit } from '../src/audit.mjs';
import { addBacklink, checkAll, checkBacklink, FREE_KINDS, FREE_VIEWS, importChannels, importFree, importOffers, listBacklinks, listChannels, listFree, listOffers, readBacklink, readFree, STATUS_CN as BL_STATUS_CN, updateBacklink, updateFree, VIEWS as BL_VIEWS } from '../src/backlinks.mjs';
import { addEntry, capturedDate, entryUrl, firstLine, Index } from '../src/store.mjs';
import {
  blockTask, briefTask, claimTask, EXECUTOR_CN, finishTask, KIND_CN, mergeTask, migrateLegacyTodos, noteTask, proposeTask, readiness, readTask, releaseTask, reviewTask, setTask, STATE_CN,
} from '../src/tasks.mjs';

// --json 的输出也全部脱敏：别的 agent 读的就是这个，原文可能有密钥（完成证据、卡在哪、备注）
const printJson = (obj, replacer, indent) => console.log(JSON.stringify(redactDeep(obj), replacer, indent));

const JOT = JOT_CMD;
const HELP = `jr-agent 命令行（下面的 jot 指 ${JOT}）

记录（写入成功会返回一行 JSON，含 id 和链接；可安全重复调用）
  jot add "文字"                       记一条
  jot add --stdin                      从标准输入读，多行、带引号和 $ 的内容用这个
  jot add --file 路径                  从文本文件读
  jot add --image 图片路径 [--image …]  带图片（可和文字一起）
    选项：--source grok|codex|claude|cli  来源（默认 cli）
          --key 唯一键                    幂等键，同一个键只记一次（建议用消息 id）
          --date YYYY-MM-DD               事情发生的日期（默认当天）

agent 干完活写记录，按这个格式（用 --stdin 和单引号 heredoc）：
  做了什么：<一两句>
  结果和证据：<PR 链接 / 提交号 / 线上核对结果 / 数字>
  下一步：
  - [agent] <动词开头的一件事>｜在哪：<网址、后台路径或命令>｜完成标准：<怎么核对>
  - [我] <只有用户能做的事>｜等：<要等的事或日期>
  做完了已有的任务就写编号，比如“T-0042 已完成：……”，整理时会核对原话把它关掉。
  学到了下次同类站用得上的：经验：在<什么情况>，要<怎么做>，因为<发生了什么>
  用上了执行说明里的经验：L-0007 用上了；发现不对：L-0007 不对：<原因>

读取（输出已脱敏，可以安全交给云端助手）
  jot today [--date YYYY-MM-DD]        某天的记录和待办
  jot search 关键词                     全文搜索，也搜图片里的文字
  jot get <id>                         一条的完整内容

任务（从记录里整理出来的要做的事，一件一张卡，别的 agent 从这里接活）
  jot tasks [--project 项目名]          没做完的任务，按“能直接做 / 缺信息 / 在等 / 只有用户能做”分开
  jot tasks --ready                    只列 agent 现在就能做的
  jot task <编号>                       一张卡的全部字段，比如 jot task T-0042
  jot task brief <编号>                 执行说明：目标、仓库、完成标准、来源原文、做完怎么回报。接活先看这个
  jot task claim <编号> --by 名字 [--hours 2]   领取；到时间没做完自动放回去，别人领不走
  jot task done <编号> --by 名字 --evidence "PR 链接 / 提交号 / 核对结果"   做完，必须带证据
  jot task review <编号> --by 名字 --evidence "提交号 / 线上地址 / 要用户看哪里"   做好了交用户验收，用户在待办页点“确认做完了”才关
  jot task block <编号> --by 名字 --reason "卡在哪、要用户给什么"
  jot task note <编号> --by 名字 "查到的信息、做到哪了"   写进卡里，下一个接手的能看到
  jot task release <编号> --by 名字      放回去，不做了
  jot task merge <编号> --into <编号>    两张卡是同一件事，前一张并进后一张
  jot task set <编号> [--done-when …] [--where …] [--repo 路径] [--executor agent|human|either]
                     [--kind do|check|research|decide] [--due 日期] [--wait-until 日期] [--wait-for …]
                     [--project …] [--title …] [--status open|dropped|proposed]   补字段，传空字符串表示清掉
  jot task propose --title "…" --by 名字 [--executor agent] [--kind do] [--repo 路径] [--where …] [--done-when …] [--project …] [--stdin]
                                       提一件新任务给用户批：状态是“等你批”，用户在待办页点“批准”后才能领，点“不做”就关掉。
                                       做什么、为什么、价格成本这些细节从 --stdin 读进正文。agent 不能自己把它改成 open
  jot todos                            旧名字，等于 jot tasks

经验（以前做同类站学到的坑和打法，从记录里的“经验：”行来，你确认过的排前面）
  jot lessons --here                   按当前目录认是哪个站，先列你的准则，再挑最相关的几条经验；不是登记过的站就什么都不输出
  jot lessons --here --q 主题词          再按主题跨站找（比如 --q GEO）：别的站在这件事上学到的也会列出来。调研、看数据这类不改代码的活也先跑
  jot lessons --project 项目名 [--q 关键词]   查某个站、某件事的经验，最多 10 条
  jot lessons [--all]                  全部经验，按状态分开（--all 连过时和划掉的也列）
  jot lesson <编号>                     一条的全部内容和出处，比如 jot lesson L-0007

站点标签（模板、支付、语言、品类；经验卡挑“同类站”按模板和支付对。档案在哪看 jr-agent 的“接数据”页，jot 只读不写）
  jot sites                            每个站档案里写的标签，和按代码、线上设置猜的建议；缺的字段最后列成档案里的写法
    选项：--offline                       不连线上（默认会 GET 一下每个 ShipAny 站的公开设置 /api/config/public 看用哪家支付）
          --json                          机器读的格式

  jot page-check <域名|网址>             页面体检：正文字数、H1–H3、没写 alt 的图、结构化数据、标题和描述长短、noindex、canonical
                                       给域名查首页和 GSC 近 28 天点击最多的 4 页；给网址只查那一页。只查站点档案里的站，只 GET
    选项：--json

站点审查（每个站照一张清单逐项核对：能打开、法务页和邮箱、收录、统计、外链、标题有没有乱改；看得到的自动打勾，看不到的人来勾）
  jot audit                            所有站上次的审查结果：每站完成度和现在该做哪一项，好几个站都没过的项，最近新冒出来的和修好了的
  jot audit <域名>                      重新审查这个站，按阶段列出每一项、没过的怎么做、相关经验
    选项：--only 项[,项]                   只查这几项（项的名字见 jot audit items），别的沿用上次的结果
          --cached                        不重新查，看上次的结果
          --json
  jot audit --all                      所有在运营的站都重新审查一遍（30 个站约半分钟；服务开着时每天会自动跑一次）
  jot audit --item <项>                 一项在所有站上的情况，比如 jot audit --item legal
  jot audit items                      整张清单（内置的和你加的）和还没进清单的建议
  jot audit task <域名> <项> --by <名字>   没过的一项建成任务卡；完成标准就是这一项复查过了，复查过了卡会自动关
  jot audit tick <域名> <项> --by <名字> [--note 说明] [--undo]   要人看的项核对过了就勾上（GEO、外链、标题改动确认）
  jot audit off <域名> <项> --by <名字> --note "为什么" [--undo]   这一项对这个站不适用
  jot audit add --title 要核对什么 [--why …] [--how …] [--phase base|live|pages|index|data|grow|ops]
                [--type manual|page|contains|absent|file] [--path /pricing] [--text 页面里的话] [--file public/llms.txt]
                [--projects 项目,项目] [--recheck 天数]      加一个检查项（用户用；agent 想加就在记录里写“检查项候选：……”）

外链（买来的外链：发在哪、给哪个站、花了多少、Google 收没收、链接还在不在；数据在 data/backlinks.json）
  jot backlinks [--site 域名] [--view 档] [--q 关键词]   列外链，档是 all|ordered|published|unindexed|problem|unpaid
  jot backlink <编号>                   一条的全部字段，比如 jot backlink B-0007
  jot backlink add --media 发布站 --site 我们的站 [--article 文章地址] [--published 日期] [--ordered 日期]
                   [--price 30] [--paid yes|no] [--vendor 卖家] [--channel Telegram] [--anchor 锚文字] [--note …]
  jot backlink set <编号> [上面的字段] [--indexed yes|no] [--link-ok yes|no] [--status cancelled]
                   [--dr 50] [--traffic 20K] [--link-type dofollow]   改字段，传空字符串表示清掉
    查收录：用浏览器打开 Google 搜 site:文章地址（去掉 https://），搜到了 --indexed yes，没有 --indexed no
  jot backlink check [编号]             读文章核对链接还在不在（不写编号就核对全部已发的）
  jot backlink offers [--q 关键词] [--sort dr|traffic|price|bought]   卖家报价单，带买过几次、收了几篇
  jot backlink offers-import --file 表.json --vendor 卖家 [--date 日期]
                   表是 [{"media":"x.com","price":30,"dr":60,"traffic":"20K","as":40,"ref_domains":"5K","link_type":"dofollow"}]

免费外链（不是买来的：Semrush 导出的外链总表，一个域名一行；和能免费发外链的平台）
  jot backlink free [--view 档] [--kind 类型] [--q 关键词] [--limit 50]   档是 all|high（AS 40+）|mid（20–39）|low|none（没分数）|spam|paid（其实是买的）
                   类型是 article|comment|forum|profile|directory|platform（看网址猜的）
  jot backlink F-0001                   一个域名的全部页面
  jot backlink set F-0001 [--site 我们的站 [--url 只改这一页]] [--kind comment] [--spam yes|no] [--as 30] [--note …]
                   --kind、--spam 传空字符串回到猜的
  jot backlink free-import --file 表.json [--source semrush] [--label 说明] [--date 日期]
                   表是 [{"domain":"x.com","as":30,"url":"https://x.com/p","title":"…","follow":"nofollow","site":"example.com"}]
                   按域名合并、同一网址只记一次；只带 url 和 site 的表就是给已有的页面对上项目
  jot backlink channels                 能免费发外链的平台（Product Hunt、dev.to……），带总表里已经有几个页面
  jot backlink channels-import --file 表.json [--date 日期]
                   表是 [{"name":"Product Hunt","domain":"producthunt.com","kind":"产品发布","cost":"免费","link":"Nofollow","use":"…","note":"…"}]

其他
  jot open                            打开 jr-agent 窗口（没启动就先启动，已开着就跳回去）
  jot demo                            打开一份编好的示例看看（假的站、任务、记录，和你自己的数据分开放）；jot demo stop 关掉
  jot start                           只在前台开本机服务，不开窗口（Ctrl+C 停）
  jot autostart on|off|status         开机自动在后台开服务：装到桌面的图标点开就能用
  jot status                           数据位置和条数
  加 --json 输出 JSON`;

function parseArgs(argv) {
  const flags = { image: [] };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      rest.push(a);
      continue;
    }
    const k = a.slice(2);
    if (['stdin', 'json', 'help', 'ready', 'here', 'all', 'allow-dup', 'offline', 'cached', 'undo'].includes(k)) flags[k] = true;
    else if (k === 'image') flags.image.push(argv[++i]);
    else flags[k] = argv[++i];
  }
  return { flags, rest };
}

function fail(msg, json = true) {
  if (json) printJson({ ok: false, error: msg });
  else console.error(msg);
  process.exit(1);
}

const safe = (s) => redact(s).text;

function publicEntry(e, { full = false } = {}) {
  return {
    id: e.id,
    date: capturedDate(e),
    event_date: e.event_date,
    source: e.source,
    status: e.status,
    type: e.type,
    project: e.project,
    title: safe(e.title || firstLine(e.text)),
    summary: e.summary ? safe(e.summary) : null,
    todos: (e.todos || []).map((t) => ({ id: t.id, text: safe(t.text), due: t.due, done: !!t.done })),
    url: entryUrl(e.id),
    ...(full ? { text: safe(e.text), ocr: e.ocr ? safe(e.ocr) : null, images: (e.images || []).map((r) => path.join(DATA, 'assets', r)) } : {}),
  };
}

function printEntries(list) {
  if (!list.length) return console.log('（没有内容）');
  for (const raw of list) {
    const e = publicEntry(raw);
    const time = String(raw.captured_at || '').slice(11, 16);
    const head = [time, e.type && `[${e.type}]`, e.project && `(${e.project})`, e.title].filter(Boolean).join(' ');
    console.log(`- ${head}${e.status === 'pending' ? ' （待整理）' : ''}  #${e.id}`);
    if (e.summary) console.log(`    ${e.summary}`);
    for (const t of e.todos) console.log(`    ${t.done ? '☑' : '☐'} ${t.id ? `${t.id} ` : ''}${t.text}${t.due ? `（${t.due}）` : ''}`);
  }
}

// 找到已开的 jr-agent 窗口就跳过去。标题不对说明卡在空白页或出错页，顺手刷新。
// 这几句的写法和顺序是实测过的：无条件设 minimized 或还原后马上排序，窗口都到不了最前
const FOCUS_WINDOW = `on run argv
  set base to item 1 of argv
  if application "Google Chrome" is not running then return "none"
  tell application "Google Chrome"
    repeat with w in windows
      set i to 0
      repeat with t in tabs of w
        set i to i + 1
        if URL of t starts with base then
          if title of t does not contain "jr-agent" then reload t
          if active tab index of w is not i then set active tab index of w to i
          if minimized of w then
            set minimized of w to false
            delay 1.2
          end if
          set index of w to 1
          activate
          return "found"
        end if
      end repeat
    end repeat
  end tell
  return "none"
end run`;

// 第一次 macOS 会问能不能控制 Chrome。不同意或一直没回答，就照旧开新窗口
function focusExisting(url) {
  return new Promise((resolve) => {
    execFile('osascript', ['-e', FOCUS_WINDOW, `${url}/`], { timeout: 60_000 }, (err, out) => resolve(!err && out.trim() === 'found'));
  });
}

// 开窗口：macOS 优先用 Chrome 的应用窗口（没有 Chrome 就用默认浏览器）；Windows、Linux 用默认浏览器。
// 已经“添加到桌面”的，直接点桌面图标也一样
function launchBrowser(url) {
  if (process.platform === 'darwin') {
    execFile('open', ['-na', 'Google Chrome', '--args', `--app=${url}`, '--window-size=1400,900'], (err) => {
      if (err) execFile('open', [url]);
    });
  } else if (process.platform === 'win32') {
    execFile('cmd', ['/c', 'start', '', url], { windowsHide: true }, () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

function openWindow() {
  const url = `http://localhost:${PORT}`;
  const launch = async () => {
    const found = process.platform === 'darwin' && (await focusExisting(url));
    if (!found) launchBrowser(url);
    console.log(url);
  };
  const ping = () => fetch(`${url}/api/overview`, { signal: AbortSignal.timeout(800) });
  ping()
    .then(launch)
    .catch(async () => {
      fs.mkdirSync(path.join(DATA, 'state'), { recursive: true });
      const out = fs.openSync(path.join(DATA, 'state', 'server.log'), 'a');
      spawn(process.execPath, [path.join(ROOT, 'src', 'server.mjs')], { detached: true, stdio: ['ignore', out, out], cwd: ROOT, windowsHide: true }).unref();
      // 等服务就绪再开窗口，否则冷启动时窗口会停在连接失败页
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 250));
        if (await ping().then(() => true, () => false)) break;
      }
      launch();
    });
}

const [cmd, ...args] = process.argv.slice(2);
const { flags, rest } = parseArgs(args);

if (!cmd || cmd === 'help' || flags.help) {
  console.log(HELP);
  process.exit(0);
}

const loadIndex = () => {
  const i = new Index();
  i.refresh();
  // 以前的待办存在记录里：第一次用到时搬成任务卡（服务启动时也会搬，有锁，不会搬两遍）
  try {
    migrateLegacyTodos(i);
  } catch {}
  return i;
};

// ---------- 任务 ----------

const md = (d) => (d ? d.slice(5) : '');
function taskLine(t, r) {
  const bits = [
    EXECUTOR_CN[t.executor] && t.executor !== 'agent' ? EXECUTOR_CN[t.executor] : null,
    t.due && `截止 ${md(t.due)}`,
    r.state === 'claimed' && `${t.claimed_by} 在做，到 ${String(t.claim_until).slice(11, 16)}`,
    r.state === 'waiting' && (t.wait_for ? `等：${safe(t.wait_for)}` : `等到 ${md(t.wait_until)}`),
    r.state === 'blocked' && `卡在：${safe(t.blocked_reason || '')}`,
    t.maybe_done && `可能已完成：“${safe(t.maybe_done.evidence)}”`,
    !r.ready && r.missing.length && `缺：${r.missing.join('、')}`,
  ].filter(Boolean);
  return `  ${t.id} ${t.project ? `[${t.project}] ` : ''}${safe(t.title)}${bits.length ? `  · ${bits.join(' · ')}` : ''}`;
}

function listTasks(idx) {
  const list = idx.allTasks()
    .filter((t) => !['done', 'dropped'].includes(t.status))
    .filter((t) => !flags.project || t.project === flags.project)
    .map((t) => ({ t, r: readiness(t) }));
  const groups = [
    ['可以直接做', (x) => x.r.ready],
    ['agent 提的，等用户批（批了才能领）', (x) => x.r.state === 'proposed'],
    ['可能已完成，等用户确认', (x) => x.t.maybe_done],
    ['有人在做', (x) => x.r.state === 'claimed'],
    ['卡住了', (x) => x.r.state === 'blocked'],
    ['在等', (x) => x.r.state === 'waiting'],
    ['只有用户能做 / 要用户拍板', (x) => x.t.executor === 'human' || x.t.kind === 'decide'],
    ['缺信息，补上才能交给 agent', () => true],
  ];
  const placed = new Set();
  const out = groups.map(([name, fit]) => {
    const rows = list.filter((x) => !placed.has(x) && fit(x));
    rows.forEach((x) => placed.add(x));
    return [name, rows];
  });
  if (flags.json) {
    const rows = (flags.ready ? out[0][1] : list).map(({ t, r }) => ({
      id: t.id, title: safe(t.title), project: t.project, kind: t.kind, executor: t.executor, state: r.state, ready: r.ready, missing: r.missing,
      due: t.due || null, wait_until: t.wait_until || null, wait_for: t.wait_for ? safe(t.wait_for) : null, claimed_by: r.state === 'claimed' ? t.claimed_by : null,
    }));
    return printJson(rows, null, 1);
  }
  const shown = flags.ready ? out.slice(0, 1) : out;
  if (!shown.some(([, rows]) => rows.length)) {
    console.log(flags.ready ? '（现在没有 agent 能直接做的任务）' : '（没有没做完的任务）');
  }
  for (const [name, rows] of shown) {
    if (!rows.length) continue;
    console.log(`${name}（${rows.length}）`);
    for (const { t, r } of rows) console.log(taskLine(t, r));
  }
  if (list.length) console.log(`\n接活先看执行说明：jot task brief <编号>`);
}

function showTask(t) {
  const r = readiness(t);
  if (flags.json) return printJson({ ...t, title: safe(t.title), context: safe(t.context), readiness: r }, null, 1);
  const rows = [
    ['项目', t.project], ['类型', KIND_CN[t.kind]], ['谁来做', EXECUTOR_CN[t.executor]], ['状态', STATE_CN[r.state]],
    ['在哪', t.where && safe(t.where)], ['仓库', r.repo.path || (r.repo.choices.length ? `没定，候选：${r.repo.choices.join('、')}` : null)],
    ['完成标准', t.done_when && safe(t.done_when)], ['截止', t.due], ['等到', t.wait_until], ['等', t.wait_for && safe(t.wait_for)],
    ['领取', r.state === 'claimed' ? `${t.claimed_by}，到 ${t.claim_until}` : null], ['卡在', t.blocked_reason && safe(t.blocked_reason)],
    ['可能已完成', t.maybe_done && `“${safe(t.maybe_done.evidence)}”（记录 ${t.maybe_done.entry_id}）`],
    ['做完', t.status === 'done' ? `${t.done_at} ${t.done_by || ''}：${safe(t.evidence || '')}` : null],
    ['缺', r.missing.length ? r.missing.join('、') : null], ['能直接做', r.ready ? '能' : '不能'], ['来源记录', t.sources.join(' ')],
  ].filter(([, v]) => v);
  console.log(`${t.id} ${safe(t.title)}`);
  for (const [k, v] of rows) console.log(`  ${k}：${v}`);
  if (t.context) console.log(`\n${safe(t.context)}`);
}

function taskCmd(idx) {
  const [sub, id, ...more] = rest;
  const one = (x) => printJson({ ok: true, id: x.id, title: safe(x.title), status: x.status, ...(x.claim_until ? { claim_until: x.claim_until } : {}) });
  const run = (fn) => {
    try {
      one(fn());
    } catch (e) {
      fail(e.message);
    }
  };
  if (/^T-\d+$/.test(sub || '')) {
    try {
      return showTask(readTask(sub));
    } catch (e) {
      return fail(e.message, false);
    }
  }
  // agent 提一件新任务，等用户在待办页点“批准”。细节（做什么、为什么、花多少）用 --stdin 写进正文
  if (sub === 'propose') {
    const context = flags.stdin ? fs.readFileSync(0, 'utf8') : flags.context;
    const fields = { title: flags.title, context, project: flags.project, kind: flags.kind, executor: flags.executor, where: flags.where, repo: flags.repo, done_when: flags['done-when'], due: flags.due };
    return run(() => proposeTask(fields, { by: flags.by || 'cli' }));
  }
  if (!/^T-\d+$/.test(id || '')) fail(`要写任务编号，比如 jot task ${sub || 'brief'} T-0042`, false);
  const by = flags.by;
  switch (sub) {
    case 'brief':
      try {
        return console.log(briefTask(readTask(id), idx));
      } catch (e) {
        return fail(e.message, false);
      }
    case 'claim':
      return run(() => claimTask(id, { by, hours: flags.hours || 2 }));
    case 'release':
      return run(() => releaseTask(id, { by: by || '我', reason: flags.reason }));
    case 'done':
      return run(() => finishTask(id, { evidence: flags.evidence, by: by || 'cli' }));
    case 'review':
      return run(() => reviewTask(id, { evidence: flags.evidence, by: by || 'cli' }));
    case 'block':
      return run(() => blockTask(id, { reason: flags.reason, by: by || 'cli' }));
    case 'note': {
      let text = more.join(' ');
      if (flags.stdin) text = [text, fs.readFileSync(0, 'utf8')].filter(Boolean).join('\n');
      return run(() => noteTask(id, text, { by: by || 'cli' }));
    }
    case 'merge':
      if (!/^T-\d+$/.test(flags.into || '')) fail('要写并到哪张：--into T-0042', false);
      return run(() => mergeTask(id, flags.into, { by: by || 'cli' }));
    case 'set': {
      const map = { title: 'title', project: 'project', kind: 'kind', executor: 'executor', where: 'where', repo: 'repo', 'done-when': 'done_when', due: 'due', 'wait-until': 'wait_until', 'wait-for': 'wait_for', status: 'status' };
      const fields = {};
      for (const [flag, key] of Object.entries(map)) if (flag in flags) fields[key] = flags[flag] ?? '';
      return run(() => setTask(id, fields, { by: by || 'cli' }));
    }
    default:
      fail(`不认识 task ${sub}，看 jot help`, false);
  }
}

// ---------- 主线：要事和准则 ----------

function focusCmd({ rulesOnly = false } = {}) {
  const project = flags.here ? projectOfDir(process.cwd()) : flags.project || null;
  if (flags.here && !project) return; // 没登记的仓库：什么都不输出
  if (rulesOnly) {
    const list = pickRules({ project, text: flags.q || '', all: !project && !flags.q, limit: 50, chars: 8000 });
    if (flags.json) return printJson(list.map((r) => ({ id: r.id, area: r.area, projects: r.projects, text: safe(r.text), why: r.why ? safe(r.why) : null, used: r.used_in.length, line: ruleLine(r) })), null, 1);
    if (!list.length) return flags.here ? undefined : console.log('（还没有准则）');
    return console.log(rulesSection(list));
  }
  const idx = loadIndex();
  if (flags.json) {
    const d = readFocus();
    return printJson({ goals: d.goals.filter((g) => g.status === 'active').map(({ log, ...g }) => g), rules: d.rules.filter((r) => r.status === 'active').map(({ log, ...r }) => r) }, null, 1);
  }
  console.log(focusText(idx, { project }));
}

// ---------- 经验 ----------

function lessonsCmd() {
  if (flags.here || flags.project || flags.q) {
    const project = flags.here ? projectOfDir(process.cwd()) : flags.project || null;
    // 在没登记的仓库里跑 --here：什么都不输出，agent 直接往下干
    if (flags.here && !project) return;
    const q = typeof flags.q === 'string' ? flags.q : '';
    const list = pickLessons({ project, text: q, q, limit: flags.here && !q ? 5 : 10, chars: flags.here && !q ? 1200 : 3000 });
    // 你确认过的准则（主线页）放在最前面：管所有项目的和管这个项目的
    const rules = pickRules({ project, text: q });
    if (flags.json) return printJson({ rules: rules.map((r) => ({ id: r.id, area: r.area, line: ruleLine(r) })), lessons: list.map((l) => ({ id: l.id, kind: l.kind, status: l.status, line: lessonLine(l) })) }, null, 1);
    if (!list.length && !rules.length) return flags.here ? undefined : console.log('（没找到对得上的经验）');
    return console.log([rulesSection(rules), lessonsSection(list, { heading: `## 以前的经验（${[project, q && `讲到“${q}”的`].filter(Boolean).join('，')}）` })].filter(Boolean).join('\n\n'));
  }
  const all = listLessons();
  const n = lessonCounts(all);
  if (flags.json) return printJson(all.map((l) => ({ id: l.id, title: safe(l.title), kind: l.kind, status: l.status, projects: l.projects, tags: l.tags, line: lessonLine(l) })), null, 1);
  if (!all.length) return console.log('（还没有经验。agent 写记录时加一行“经验：在…，要…，因为…”就会记进来）');
  console.log(`经验 ${all.length} 条：确认 ${n.confirmed}，候选 ${n.candidate}，有疑问 ${n.doubted}，过时 ${n.stale}，划掉 ${n.rejected}`);
  const groups = flags.all ? ['confirmed', 'candidate', 'doubted', 'stale', 'rejected'] : ['confirmed', 'candidate', 'doubted'];
  let shown = 0;
  for (const s of groups) {
    const rows = all.filter((l) => l.status === s);
    if (!rows.length) continue;
    console.log(`\n${LESSON_STATUS_CN[s]}（${rows.length}）`);
    for (const l of rows) {
      if (!flags.all && shown >= 40) break;
      console.log(`  ${l.id} [${LESSON_KIND_CN[l.kind] || '坑'}] ${safe(l.title)}${l.projects.length ? `  · ${l.projects.slice(0, 3).join('、')}` : ''}`);
      shown++;
    }
  }
  if (!flags.all && shown >= 40) console.log('\n只列了前 40 条，全部用 jot lessons --all');
  console.log('\n看一条的内容和出处：jot lesson <编号>；按站挑：jot lessons --project 项目名');
}

function showLesson(id) {
  let l;
  try {
    l = readLesson(id);
  } catch (e) {
    return fail(e.message, false);
  }
  if (flags.json) return printJson({ ...l, title: safe(l.title), when: safe(l.when || ''), do: safe(l.do), why: safe(l.why || ''), notes: safe(l.notes) }, null, 1);
  const rows = [
    ['类型', LESSON_KIND_CN[l.kind]], ['状态', LESSON_STATUS_CN[l.status]],
    ['在什么情况', l.when && safe(l.when)], ['要怎么做', safe(l.do)], ['因为', l.why && safe(l.why)],
    ['从哪些站学来', l.projects.join('、')], ['讲的是', l.tags.map((t) => TAG_CN[t] || t).join('、')],
    ['碰到过', `${l.sources.length} 次（${l.sources.join(' ')}）`], ['用上过', l.used_in.length ? `${l.used_in.length} 次` : null],
    ['被说不对', l.wrong_in.length ? l.wrong_in.map((w) => `${w.entry}：${safe(w.reason)}`).join('；') : null],
    ['谁提的', l.by],
  ].filter(([, v]) => v);
  console.log(`${l.id} ${safe(l.title)}`);
  for (const [k, v] of rows) console.log(`  ${k}：${v}`);
  if (l.notes) console.log(`\n${safe(l.notes)}`);
}

// ---------- 外链 ----------

const money = (n, cur = 'USD') => (n === null || n === undefined ? '没记价' : `${cur === 'USD' ? '$' : `${cur} `}${Number(n).toLocaleString('en-US')}`);
function backlinkLine(x) {
  const bits = [
    x.state === 'ordered' ? `${md(x.ordered_at)} 下单，等了 ${x.waiting_days ?? '?'} 天` : x.state === 'published' ? `${md(x.published_at) || '?'} 发出` : '不做了',
    money(x.price, x.currency) + (x.state === 'cancelled' ? '' : x.paid === 'paid' ? ' 已付' : x.paid === 'unpaid' || x.price ? ' 没付' : ''),
    x.state === 'published' && `收录：${x.index?.state === 'yes' ? '是' : x.index?.state === 'no' ? '没有' : '没查'}${x.index?.at ? `（${md(x.index.at)} 查）` : ''}`,
    x.check?.blocked && !x.manual && '核对被拦了',
    x.problem && `问题：${x.problem}`,
  ].filter(Boolean);
  return `  ${x.id} [${BL_STATUS_CN[x.state]}] ${x.media} → ${x.site || '?'}  · ${bits.join(' · ')}`;
}

const BL_FIELDS = {
  media: 'media', site: 'site', article: 'article_url', target: 'target_url', anchor: 'anchor', vendor: 'vendor', channel: 'channel', price: 'price',
  currency: 'currency', paid: 'paid', 'paid-at': 'paid_at', ordered: 'ordered_at', published: 'published_at', status: 'status', note: 'note', source: 'source',
  indexed: 'indexed', 'indexed-at': 'indexed_at', 'link-ok': 'link_ok', dr: 'dr', da: 'da', as: 'as', traffic: 'traffic', 'ref-domains': 'ref_domains',
  'link-type': 'link_type', theme: 'theme',
};
const blFields = () => Object.fromEntries(Object.entries(BL_FIELDS).filter(([f]) => f in flags).map(([f, k]) => [k, flags[f] ?? '']));
const blOne = (x) => printJson({ ok: true, id: x.id, media: x.media, site: x.site, state: x.state, index: x.index?.state || null, problem: x.problem || null });

function backlinksCmd() {
  const view = flags.view || 'all';
  if (!BL_VIEWS.includes(view)) fail(`--view 写 ${BL_VIEWS.join('、')} 之一`, false);
  const d = listBacklinks({ site: flags.site || '', view, q: flags.q || '' });
  if (flags.json) return printJson({ totals: d.totals, views: d.views, items: d.items }, null, 1);
  const t = d.totals;
  const spent = Object.entries(t.spent).map(([c, n]) => money(n, c)).join(' + ') || '$0';
  const unpaid = Object.entries(t.unpaid).map(([c, n]) => money(n, c)).join(' + ');
  const owe = [unpaid, t.unpaid_no_price && `${t.unpaid_no_price} 条没记价`].filter(Boolean).join('，');
  console.log(`外链 ${t.count} 条：已发 ${t.published}，等发 ${t.ordered}；收录 ${t.indexed}、没收 ${t.not_indexed}、没查 ${t.index_unknown}；花了 ${spent}${t.no_price ? `（${t.no_price} 条没记价）` : ''}${t.unpaid_count ? `；没付 ${t.unpaid_count} 条${owe ? `（${owe}）` : ''}` : ''}${t.problems ? `；有问题 ${t.problems} 条` : ''}`);
  if (!d.items.length) return console.log('（这一档没有）');
  for (const x of d.items) console.log(backlinkLine(x));
}

function freeLine(x) {
  const pages = x.pages.length ? `${x.pages.length} 个页面` : '没有网址';
  const flags2 = [x.spam && '像垃圾', x.paid_ids.length && `其实是买的（${x.paid_ids.join('、')}）`, x.sites.length ? `给 ${x.sites.join('、')}` : '没对上项目'].filter(Boolean).join(' · ');
  return `  ${x.id} ${x.domain}  AS ${x.as ?? '—'}  ${FREE_KINDS[x.kind]}${x.kind_guessed ? '（猜的）' : ''}  ${pages}  · ${flags2}`;
}

function freeCmd() {
  const view = flags.view || 'all';
  if (!FREE_VIEWS.includes(view)) fail(`--view 写 ${FREE_VIEWS.join('、')} 之一`, false);
  if (flags.kind && !FREE_KINDS[flags.kind]) fail(`--kind 写 ${Object.keys(FREE_KINDS).join('、')} 之一`, false);
  const d = listFree({ view, kind: flags.kind || '', q: flags.q || '' });
  if (flags.json) return printJson({ totals: d.totals, views: d.views, kinds: d.kinds, items: d.items }, null, 1);
  const t = d.totals;
  const v = d.views;
  if (!t.domains) return console.log('（还没有免费外链。jot backlink free-import --file 表.json）');
  console.log(`免费外链 ${t.domains} 个域名、${t.pages} 个页面：AS 40+ ${v.high}、20–39 ${v.mid}、20 以下 ${v.low}、没分数 ${v.none}；像垃圾 ${t.spam}；其实是买的 ${t.paid}；对上项目的 ${t.mapped}`);
  console.log(`  类型（看网址猜的）：${Object.entries(d.kinds).filter(([, n]) => n).map(([k, n]) => `${FREE_KINDS[k]} ${n}`).join('、')}`);
  if (!d.items.length) return console.log('（这一档没有）');
  const limit = Number(flags.limit) > 0 ? Number(flags.limit) : 50;
  for (const x of d.items.slice(0, limit)) console.log(freeLine(x));
  if (d.items.length > limit) console.log(`  ……还有 ${d.items.length - limit} 个，加 --limit 看更多`);
}

const readJsonRows = (file) => {
  if (!file) fail('要写 --file 表.json', false);
  try {
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(rows) ? rows : rows.rows || [];
  } catch (e) {
    return fail(`读不了 ${file}：${e.message}`);
  }
};

async function backlinkCmd() {
  const [sub, id] = rest;
  const tryRun = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      return fail(e.message);
    }
  };
  if (/^F-\d+$/.test(sub || '')) {
    let x;
    try {
      x = readFree(sub);
    } catch (e) {
      return fail(e.message, false);
    }
    if (flags.json) return printJson(x, null, 1);
    console.log(freeLine(x).trim());
    console.log(`  来源：${x.source_label || x.source || '?'}${x.imported_at ? `（${x.imported_at} 导入）` : ''}`);
    if (x.note) console.log(`  备注：${safe(x.note)}`);
    for (const p of x.pages) console.log(`  - ${p.url}${p.title ? `  「${safe(p.title)}」` : ''}${p.follow ? `  ${p.follow}` : ''}${p.site ? `  → ${p.site}` : ''}`);
    return;
  }
  if (/^B-\d+$/.test(sub || '')) {
    let x;
    try {
      x = readBacklink(sub);
    } catch (e) {
      return fail(e.message, false);
    }
    if (flags.json) return printJson(x, null, 1);
    const c = x.check;
    const checkText = x.manual
      ? `自己看过：${x.manual.found ? '链接在' : '链接不在'}`
      : !c ? '没核对'
      : c.blocked ? `被拦了（${c.http}），要自己点开看`
      : c.error ? `没读到：${c.error}`
      : `${c.found ? (c.broken ? `有链接但写错了（${c.broken}）` : '链接在') : '没找到链接'}${c.rel ? `，${c.rel}` : ''}${c.via ? `（${c.via}）` : ''}，${String(c.at).slice(0, 10)}`;
    const q = Object.entries(x.quality).map(([k, v]) => `${k} ${v}`).join('，');
    const rows = [
      ['文章', x.article_url], ['链到', x.target_url], ['锚文字', x.anchor], ['卖家', [x.vendor, x.channel].filter(Boolean).join(' · ')],
      ['付款', x.paid === 'paid' ? `已付${x.paid_at ? `（${x.paid_at}）` : ''}` : x.paid === 'unpaid' ? '没付' : null],
      ['质量', q && q + (x.quality_from ? `（来自 ${x.quality_from.vendor} ${x.quality_from.at} 的报价单）` : '')],
      ['核对', checkText], ['Google 查收录', x.google_url], ['备注', x.note && safe(x.note)], ['出处', x.source && safe(x.source)],
    ].filter(([, v]) => v);
    console.log(backlinkLine(x).trim());
    for (const [k, v] of rows) console.log(`  ${k}：${v}`);
    return;
  }
  switch (sub) {
    case 'add':
      return tryRun(() => blOne(addBacklink({ ...blFields(), ...(flags['allow-dup'] ? { allow_dup: true } : {}) })));
    case 'set':
      if (/^F-\d+$/.test(id || '')) {
        const p = Object.fromEntries(['site', 'url', 'kind', 'spam', 'as', 'note'].filter((f) => f in flags).map((f) => [f, flags[f] ?? '']));
        return tryRun(() => {
          const x = updateFree(id, p);
          printJson({ ok: true, id: x.id, domain: x.domain, kind: x.kind, spam: x.spam, sites: x.sites });
        });
      }
      if (!/^B-\d+$/.test(id || '')) fail('要写外链编号，比如 jot backlink set B-0007 --indexed yes', false);
      return tryRun(() => blOne(updateBacklink(id, blFields())));
    case 'check':
      if (id) return tryRun(async () => blOne(await checkBacklink(id)));
      return tryRun(async () => {
        const r = checkAll();
        if (!r.started) return fail('已经在核对了');
        const results = await r.done;
        const d = listBacklinks({ view: 'published' });
        printJson({
          ok: true,
          checked: results.length,
          blocked: d.items.filter((x) => x.check?.blocked && !x.manual).map((x) => x.id),
          problems: d.items.filter((x) => x.problem).map((x) => ({ id: x.id, problem: x.problem })),
        }, null, 1);
      });
    case 'offers': {
      const d = listOffers({ q: flags.q || '', sort: flags.sort || 'dr' });
      if (flags.json) return printJson(d, null, 1);
      if (!d.offers.length) return console.log('（还没有报价单。jot backlink offers-import --file 表.json --vendor 卖家）');
      console.log(`报价单 ${d.offers.length} 个站，最近更新 ${d.updated_at || '?'}`);
      for (const o of d.offers) {
        const q = [o.dr !== undefined && `DR ${o.dr}`, o.traffic !== undefined && `流量 ${o.traffic}`, o.as !== undefined && `AS ${o.as}`, o.link_type].filter(Boolean).join(' ');
        const b = o.bought ? `买过 ${o.bought.n} 次（${o.bought.sites.join('、')}），收录 ${o.bought.indexed}/${o.bought.published}${o.bought.last_price ? `，上次 $${o.bought.last_price}` : ''}` : '';
        console.log(`  ${o.media}  ${money(o.price, o.currency)}  ${q}${o.vendor ? `  · ${o.vendor}` : ''}${b ? `  · ${b}` : ''}`);
      }
      return;
    }
    case 'offers-import': {
      if (!flags.file) fail('要写 --file 表.json', false);
      let rows;
      try {
        rows = JSON.parse(fs.readFileSync(flags.file, 'utf8'));
      } catch (e) {
        return fail(`读不了 ${flags.file}：${e.message}`);
      }
      return tryRun(() => printJson({ ok: true, ...importOffers(Array.isArray(rows) ? rows : rows.rows || [], { vendor: flags.vendor || '', at: flags.date || '', source: flags.source || '' }) }));
    }
    case 'free':
      return freeCmd();
    case 'free-import': {
      const rows = readJsonRows(flags.file);
      return tryRun(() => printJson({ ok: true, ...importFree(rows, { source: flags.source || '', label: flags.label || '', at: flags.date || '' }) }));
    }
    case 'channels': {
      const d = listChannels();
      if (flags.json) return printJson(d, null, 1);
      if (!d.channels.length) return console.log('（还没有免费平台。jot backlink channels-import --file 表.json）');
      console.log(`能免费发外链的平台 ${d.channels.length} 个，最近更新 ${d.updated_at || '?'}`);
      for (const c of d.channels) {
        const have = c.in_free ? `总表里有 ${c.in_free.pages} 个页面` : '总表里还没有';
        console.log(`  ${c.name || c.domain}（${c.domain}）  ${c.link_type || '链接属性没写'}  ${c.cost || ''}  · ${have}${c.entry_urls?.length ? `  · 入口 ${c.entry_urls.join(' ')}` : ''}`);
      }
      return;
    }
    case 'channels-import': {
      const rows = readJsonRows(flags.file);
      return tryRun(() => printJson({ ok: true, ...importChannels(rows, { at: flags.date || '' }) }));
    }
    default:
      fail(`不认识 backlink ${sub || ''}，看 jot help`, false);
  }
}

// ---------- 站点标签 ----------

async function sitesCmd() {
  const rows = await suggestTags({ offline: Boolean(flags.offline) });
  if (flags.json) return printJson(rows, null, 1);
  if (!rows.length) return console.log(`站点档案是空的或读不到：${registryFile() || '（测试环境不读真实档案）'}`);
  const pay = (list) => (list ? (list.length ? list.map((p) => PAY_CN[p] || p).join('+') : '不收款') : '');
  const cell = (now, sug, extra = '') => (now ? `${now}${extra}` : sug ? `（建议 ${sug}${extra}）` : '—');
  console.log('域名 | 模板 | 支付 | 语言 | 品类');
  for (const r of rows) {
    const p = r.payment;
    const payCell = p.now
      ? `${pay(p.now)}${p.differs ? `（${p.from}是 ${pay(p.suggest)}，对一下）` : ''}`
      : p.suggest ? `（${p.unsure ? '不确定' : '建议'} ${pay(p.suggest)}，${p.from}）` : '—';
    const lc = r.locales;
    const locCell = lc.now ? `${lc.now.length} 种${lc.differs ? `（代码里是 ${lc.code.length} 种，对一下）` : ''}` : lc.code ? `（代码里 ${lc.code.length} 种：${lc.code.join(' ')}）` : '—';
    const tpl = r.template ? TEMPLATE_CN[r.template] : r.template_raw || '—';
    console.log([`${r.domain}${r.status === 'paused' ? '（暂停）' : ''}`, tpl, payCell, locCell, cell(r.category.now, r.category.guess)].join(' | '));
  }
  const todo = rows.filter((r) => Object.keys(r.todo).length);
  if (!todo.length) return console.log('\n档案里该写的标签都写了。');
  console.log(`\n档案里还缺、能给建议的（${todo.length} 个站）。核对过就把这些字段加进 ${registryFile()} 对应那条；jot 不改档案，要 agent 写先跟用户说：`);
  for (const r of todo) console.log(`  ${r.domain}: ${JSON.stringify(r.todo)}`);
  console.log('支付是“不确定”的（.env 里几家都填了）和没给建议的，要你到后台看默认哪家；品类是按名字猜的。语言不用写，每次照代码读。');
}

async function pageCheckCmd() {
  const arg = String(rest[0] || '').trim();
  if (!arg) fail('要给域名或网址：jot page-check example.com 或 jot page-check https://example.com/pricing', false);
  const isUrl = /^https?:\/\//i.test(arg);
  const site = isUrl ? siteOfUrl(arg) : null;
  if (isUrl && !site) fail('只查站点档案里的站（域名或旧域名）', false);
  let r;
  try {
    r = await siteCheck(isUrl ? site.domain : arg.toLowerCase().replace(/^www\./, ''), { url: isUrl ? arg : null, fresh: true });
  } catch (e) {
    fail(e.message, false);
  }
  if (flags.json) return printJson(r, null, 1);
  for (const p of r.pages) {
    console.log(`\n${p.url}（${p.why}）${p.http ? ` HTTP ${p.http}` : ''}`);
    if (p.title !== undefined) {
      console.log(`  标题 ${p.title_len} 字：${p.title || '—'}`);
      console.log(`  描述 ${p.description_len} 字 · 正文 ${p.words} 字 · H1 ${p.h1.length} 个${p.h1[0] ? `（${p.h1[0]}）` : ''} · H2 ${p.h2_count} · H3 ${p.h3_count}`);
      console.log(`  图 ${p.images} 张，没写 alt ${p.no_alt} 张${p.no_alt_src.length ? `（${p.no_alt_src.slice(0, 3).join('、')}）` : ''} · 结构化数据：${p.schema.length ? p.schema.join('、') : '没有'} · lang ${p.lang || '没写'} · hreflang ${p.hreflang} 个`);
    }
    console.log(p.issues.length ? p.issues.map((i) => `  ${i.level === 'bad' ? '✖' : '△'} ${i.msg}`).join('\n') : '  没发现问题');
  }
}

const AUDIT_MARK = { pass: '✓', fail: '✖', warn: '△', wait: '…', manual: '○', blocked: '·', skip: '–', error: '?' };
const auditBy = () => {
  const by = String(flags.by || '').trim();
  if (!by) fail('要写 --by <你的名字>（codex / claude / 我）', false);
  return by;
};

async function auditCmd() {
  const sub = rest[0];
  const run = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      fail(e.message, false);
    }
  };
  if (sub === 'items') {
    const list = auditItems();
    if (flags.json) return printJson({ items: list.map(({ run: _r, applies: _a, ...x }) => x), candidates: auditCandidates(loadIndex()) }, null, 1);
    for (const p of AUDIT_PHASES) {
      const items = list.filter((x) => x.phase === p.key);
      if (!items.length) continue;
      console.log(`\n【${p.title}】${p.note || ''}`);
      for (const x of items) console.log(`  ${x.key.padEnd(14)} ${x.title}${x.manual ? '（人看）' : ''}${x.custom ? '（你加的）' : ''}${x.recheck ? `，${x.recheck} 天复查` : ''}`);
    }
    const cands = auditCandidates(loadIndex());
    if (cands.length) {
      console.log(`\n还没进清单的建议（${cands.length} 条，在审查页点采纳才算数）：`);
      for (const c of cands.slice(0, 15)) console.log(`  - ${c.title}${c.kind === 'rule' ? `（准则 ${c.rule}）` : `（${c.source} ${c.at} 的记录）`}`);
    }
    return;
  }
  if (sub === 'task') {
    const by = auditBy();
    const out = await run(() => auditTask(rest[1], rest[2], { by }));
    if (flags.json) return printJson(out, null, 1);
    return console.log(`${out.existed ? '已经有卡' : '建好了'}：${out.task.id} ${out.task.title}\n完成标准：${out.task.done_when}`);
  }
  if (sub === 'tick' || sub === 'off') {
    const by = auditBy();
    if (sub === 'off' && !flags.undo && !String(flags.note || '').trim()) fail('标不适用要写 --note "为什么"', false);
    const out = await run(() => tickAudit(rest[1], rest[2], { by, note: flags.note || '', off: sub === 'off', undo: flags.undo }));
    if (flags.json) return printJson(out, null, 1);
    return console.log(`${flags.undo ? '撤销了' : sub === 'off' ? '标了不适用' : '勾上了'}：${out.domain} ${out.key}。下次审查（jot audit ${out.domain}）会按这个算`);
  }
  if (sub === 'add') {
    const out = await run(() => addAuditItem({
      title: flags.title, why: flags.why, how: flags.how, fix: flags.fix, phase: flags.phase, who: flags.who, recheck: flags.recheck,
      check: { type: flags.type || 'manual', path: flags.path, text: flags.text, file: flags.file },
      projects: String(flags.projects || '').split(/[,，、]/).map((x) => x.trim()).filter(Boolean),
      templates: String(flags.templates || '').split(/[,，、]/).map((x) => x.trim()).filter(Boolean),
    }, { by: flags.by || '我' }));
    if (flags.json) return printJson(out, null, 1);
    return console.log(`加好了：${out.id} ${out.title}（${out.check.type}）。下次审查每个站都会查这一项`);
  }
  if (flags.item) {
    const out = await run(() => auditItemView(flags.item));
    if (flags.json) return printJson(out, null, 1);
    console.log(`${out.item.title}（${out.item.key}）\n为什么：${out.item.why || '—'}\n怎么做：${out.item.how || '—'}\n`);
    for (const s of out.sites) console.log(`  ${AUDIT_MARK[s.status] || ' '} ${s.domain.padEnd(24)} ${s.status_cn}${s.detail ? ` · ${s.detail}` : ''}${s.task ? ` · 任务 ${s.task.id}` : ''}`);
    return;
  }
  if (flags.all && !sub) {
    console.error('正在审查所有在运营的站（几个站同时查，要几分钟）…');
    const out = await auditAll({ onSite: (d) => console.error(`  查完 ${d}`) });
    if (flags.json) return printJson(out, null, 1);
    for (const r of out.sort((a, b) => (a.score ?? 0) - (b.score ?? 0))) console.log(r.error ? `  ${r.domain} 查不了：${r.error}` : `  ${String(r.score).padStart(3)}% ${r.domain.padEnd(24)} 没过 ${r.counts.fail}、要看看 ${r.counts.warn}、要人看 ${r.counts.manual}`);
    return console.log('\n看全貌：jot audit；看一个站：jot audit <域名> --cached');
  }
  if (sub) {
    const domain = sub.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    const only = flags.only ? String(flags.only).split(/[,，]/).map((x) => x.trim()).filter(Boolean) : null;
    let v;
    if (flags.cached) {
      v = await run(() => auditView(domain));
      if (!v) fail(`${domain} 还没审查过：jot audit ${domain}`, false);
    } else {
      await run(() => auditSite(domain, { only }));
      v = auditView(domain);
    }
    if (flags.json) return printJson(v, null, 1);
    return console.log(auditText(v));
  }
  const b = auditBoard({ index: loadIndex() });
  if (flags.json) return printJson(b, null, 1);
  if (!b.sites.length) return console.log(`还没审查过。先跑 jot audit --all（所有站）或 jot audit <域名>（一个站）`);
  console.log(`站点审查：${b.sites.length} 个站${b.never.length ? `，${b.never.length} 个还没查过（${b.never.map((x) => x.domain).join('、')}）` : ''}${b.last_full_at ? `；上次全部审查 ${b.last_full_at.slice(0, 16).replace('T', ' ')}` : ''}\n`);
  for (const s of b.sites) console.log(`  ${String(s.score).padStart(3)}% ${s.domain.padEnd(24)} 没过 ${s.counts.fail}、要看看 ${s.counts.warn}、要人看 ${s.counts.manual}${s.next ? ` · 现在做：${s.next.title}` : ''}`);
  if (b.common.length) {
    console.log('\n好几个站都没过的（适合一起修，审查页能一键给每个站建一张卡）：');
    for (const x of b.common) console.log(`  ${x.title}（${x.key}）：${x.fail.length} 个站，${x.fail.join('、')}${x.goal ? ` · 已在要事 ${x.goal.id}` : ''}`);
  }
  if (b.broke.length) {
    console.log('\n最近两周新冒出来的：');
    for (const h of b.broke.slice(0, 10)) console.log(`  ${h.at.slice(5, 10)} ${h.domain} ${h.title}：${AUDIT_STATUS_CN[h.to]} · ${h.detail}`);
  }
  if (b.fixed.length) {
    console.log('\n最近两周修好了的：');
    for (const h of b.fixed.slice(0, 10)) console.log(`  ${h.at.slice(5, 10)} ${h.domain} ${h.title}`);
  }
  if (b.candidates) console.log(`\n还有 ${b.candidates} 条检查项建议没处理：jot audit items`);
}

switch (cmd) {
  case 'audit':
    await auditCmd();
    break;
  case 'page-check':
    await pageCheckCmd();
    break;
  case 'sites':
    await sitesCmd();
    break;
  case 'backlinks':
    backlinksCmd();
    break;
  case 'backlink':
    await backlinkCmd();
    break;
  case 'lessons':
    lessonsCmd();
    break;
  case 'focus':
    focusCmd();
    break;
  case 'rules':
    focusCmd({ rulesOnly: true });
    break;
  case 'lesson':
    showLesson(rest[0] || '');
    break;
  case 'add': {
    let text = rest.join(' ');
    try {
      if (flags.stdin) text = [text, fs.readFileSync(0, 'utf8')].filter(Boolean).join('\n');
      if (flags.file) text = [text, fs.readFileSync(flags.file, 'utf8')].filter(Boolean).join('\n');
      for (const p of flags.image) if (!fs.existsSync(p)) fail(`图片不存在：${p}`);
      const out = addEntry({
        text,
        images: flags.image.map((p) => ({ path: p })),
        source: flags.source || 'cli',
        key: flags.key,
        eventDate: flags.date,
      });
      printJson({ ok: true, ...out });
    } catch (e) {
      fail(e.message);
    }
    break;
  }
  case 'today':
  case 'day': {
    const date = flags.date || rest[0] || localDate();
    if (!isDate(date)) fail(`日期格式不对：${date}`, false);
    const idx = loadIndex();
    const list = idx.onDate(date);
    if (flags.json) {
      printJson({ date, entries: list.map((e) => publicEntry(e)) }, null, 1);
    } else {
      console.log(`${date} 共 ${list.length} 条`);
      printEntries(list);
    }
    break;
  }
  case 'search': {
    const list = loadIndex().search(rest.join(' '), { limit: 30 });
    if (flags.json) printJson(list.map((e) => publicEntry(e)), null, 1);
    else printEntries(list);
    break;
  }
  case 'todos':
  case 'tasks':
    listTasks(loadIndex());
    break;
  case 'task':
    taskCmd(loadIndex());
    break;
  case 'get': {
    const e = loadIndex().byId.get(rest[0]);
    if (!e) fail(`没有这条：${rest[0]}`, false);
    printJson(publicEntry(e, { full: true }), null, 1);
    break;
  }
  case 'open':
    openWindow();
    break;
  case 'demo': {
    const { startDemo, stopDemo } = await import('../src/demo.mjs');
    if (rest[0] === 'stop') {
      await stopDemo();
      console.log('示例关掉了');
      break;
    }
    if (rest[0]) fail('用法：jot demo（打开示例）或 jot demo stop（关掉）', false);
    console.log('正在生成示例……');
    const r = await startDemo({ mainPort: PORT });
    const url = `http://localhost:${r.port}`;
    launchBrowser(url);
    console.log(`示例开好了：${url}\n里面的站、任务、记录都是编的，随便点；不用了在页面左上点“关掉示例”，或者 jot demo stop`);
    break;
  }
  case 'start':
    await import('../src/server.mjs');
    break;
  case 'autostart': {
    const sub = rest[0] || 'status';
    if (!['on', 'off', 'status'].includes(sub)) fail('用法：jot autostart on|off|status', false);
    const st = sub === 'on' ? await autostartOn() : sub === 'off' ? await autostartOff() : autostartStatus();
    console.log(st.on ? `开机自动开服务：开着（${st.file}）` : '开机自动开服务：关着');
    break;
  }
  case 'status': {
    const n = loadIndex().all().length;
    printJson({ data: DATA, entries: n, window: `http://localhost:${PORT}` });
    break;
  }
  default:
    console.log(HELP);
    process.exit(1);
}

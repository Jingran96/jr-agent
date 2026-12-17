# 全矩阵 Plausible 埋点规范（含多端统一封装）

面向所有在运营的 AI 工具站（`shipany-two` / `mksaas` / 定制站），用 Plausible（`https://plausible.io`，或者你自建的那台）建立**全站统一、零额外成本、可横向对比**的转化埋点。

---

## 1. 三层数据分工（不要让工具互相替代）

| 层级 | 工具 | 覆盖范围 | 负责回答的问题 |
|---|---|---|---|
| **全站转化与渠道质量** | **Plausible**（plausible.io 或自建） | **全部在运营站（标配）** | 哪个来源 / SEO 落地页 / 国家带来的访客真正点了生成、撞了付费墙、点了结账？各站横向转化效率如何？ |
| **营收与业务真相** | **业务库**（Supabase `stats_*`） | 有数据库的站 | 真实注册数、生成成功/失败率、实际成交金额与 30 天归因（不受广告拦截影响） |
| **单用户深度分析** | **PostHog**（+ Clarity） | 仅主力营收站 | 单用户完整轨迹、跨天留存、弹窗/改版实验、前端报错定位 |

> **Plausible 的边界**：无 Cookie、按天轮换访客哈希，无法追踪“第 1 天注册第 4 天付费”或单个用户时间线，不要把 `user_id`、`email`、`prompt` 原文或 `task_id` 放进 Plausible 属性。

---

## 2. 统一脚本标签

全站把 Plausible 脚本统一升级为扩展版，并提前挂载 `window.plausible` 队列桩（防止脚本未加载完时丢事件）：

```html
<script id="plausible-init">
  window.plausible = window.plausible || function() { (window.plausible.q = window.plausible.q || []).push(arguments); };
</script>
<script
  id="plausible-loader"
  defer
  async
  data-domain="<域名>"
  src="https://plausible.io/js/script.outbound-links.file-downloads.tagged-events.js"
></script>
```

相比默认 `script.js`，多出来的零代码能力：
- `outbound-links`：自动追踪外链点击（Goal 名：`Outbound Link: Click`）
- `file-downloads`：自动追踪文件下载（Goal 名：`File Download`）
- `tagged-events`：普通按钮/链接可直接通过 CSS 类名埋点，无需写 JS：
  ```html
  <a class="plausible-event-name=checkout_start plausible-event-plan=pro">Upgrade</a>
  ```

---

## 3. 全站统一核心事件清单（8 个标准自定义事件 + 2 个页面/自动目标）

命名一律用 `snake_case`（兼容 Plausible、GA4、PostHog 三端）。`props` 仅传低基数枚举值（字符串/数字/布尔，值不超过 100 字符，严禁 PII、prompt、task_id、user_id）。

| # | 事件名（Goal 名） | 触发时机 | 推荐 `props` | 是否用 `beacon` |
|---|---|---|---|---|
| 1 | `generate_click` | 用户点击“生成/运行”按钮（有效提交意图） | `model`, `mode`, `logged_in` | 否 |
| 2 | `generate_blocked` | 点击生成后被前置拦截（未登录/积分不足/限流） | `reason` (`auth`\|`credits`\|`limit`\|`validation`), `model` | 否 |
| 3 | `signin_open` | 登录弹窗打开或进入登录引导 | `trigger` (`header`\|`generate`\|`paywall`\|`page`) | 否 |
| 4 | `signin_click` | 用户点击具体登录方式（Google / Email） | `method` (`google`\|`email`), `mode` (`signin`\|`signup`) | **是**（OAuth 会跳页） |
| 5 | `paywall_show` | 付费弹窗 / 积分不足升级卡曝光 | `trigger` (`credits_empty`\|`model_gate`\|`dwell`\|`upsell`) | 否 |
| 6 | `checkout_start` | 点击“购买/订阅”发起结账（跳转 Stripe / Creem） | `plan`, `billing` (`monthly`\|`yearly`\|`pack`), `price`, `source` | **是**（结账会跳页） |
| 7 | `output_action` | 对生成结果执行二次动作 | `action` (`download`\|`share`\|`retry`\|`upscale`), `model` | 否 |
| 8 | `sample_interact` | 首页/落地页示例试玩、模板复用、示例播放 | `action` (`play`\|`try`\|`copy`), `placement` | 否 |

另外在 Plausible 后台统一配 1 个零代码页面目标 + 10 个常用自定义属性：
- **Pageview Goal**：`Visit /**pricing*`（实测一个通配符同时覆盖 `/pricing` 和 `/zh/pricing`、`/fr/pricing` 等所有多语言定价页；注意 `/**/pricing*` 会漏掉根目录 `/pricing`）
- **Custom Properties**（在站点设置 → Custom Properties 登记后才会在 Plausible 面板显示）：`model`、`mode`、`reason`、`plan`、`billing`、`source`、`trigger`、`method`、`action`、`locale`
- **自动事件 Goal**（按需）：`Outbound Link: Click` / `File Download`

---

## 4. 在 Plausible 后台注册 Goals（必须做，否则后台 Goal Conversions 为空）

Plausible 收到自定义事件后会自动落库（通过 Stats API 的 `event:name` 可立即查到），但**只有在站点设置 → Goals 里登记过**，才会在 Plausible 网页端底部的 **Goal Conversions** 表格和 `event:goal` 转化率接口里显示。

每个站建议统一添加以上 8 个 Custom Event Goals（`generate_click`、`generate_blocked`、`signin_open`、`signin_click`、`paywall_show`、`checkout_start`、`output_action`、`sample_interact`）+ 1 个 Pageview Goal（`/**pricing*`）。

> jr-agent 的站点流量页同时提供「转化目标（`event:goal`）」和「全部事件（`event:name`）」两个标签：即便某个站还没在 Plausible 后台登记 Goal，jr-agent 也能立刻看到所有自定义事件的触发人数和次数。

---

## 5. 标准封装模块（可直接复制到任意 Next.js 站）

原则：**业务代码只调一次 `trackEvent()`**，内部统一转发给 Plausible +（若已加载）GA4 + Clarity + PostHog；自带 `localhost`/爬虫过滤、高基数字段剔除、`navigator.sendBeacon` 防跳页丢数。

```ts
'use client';

export type TrackPropValue = string | number | boolean;
export type TrackProps = Record<string, TrackPropValue | null | undefined>;

export interface TrackOptions {
  /** 触发整页跳转（OAuth 登录、跳 Stripe/Creem 结账）时传 true，改走 sendBeacon 防丢数 */
  beacon?: boolean;
  /** 可选：显式指定域名，默认从 <script data-domain> 自动读取 */
  domain?: string;
}

type PlausibleFn = ((
  eventName: string,
  options?: { props?: Record<string, TrackPropValue>; callback?: () => void }
) => void) & { q?: unknown[][] };

declare global {
  interface Window {
    plausible?: PlausibleFn;
    __plausible?: boolean;
    _phantom?: unknown;
    __nightmare?: unknown;
    Cypress?: unknown;
    gtag?: (...args: unknown[]) => void;
    clarity?: (...args: unknown[]) => void;
  }
}

const BLOCKED_PROP_KEYS = new Set([
  'email',
  'user_id',
  'userId',
  'prompt',
  'task_id',
  'taskId',
  '$insert_id',
]);

function sanitizePlausibleProps(
  props?: TrackProps
): Record<string, TrackPropValue> | undefined {
  if (!props) return undefined;
  const out: Record<string, TrackPropValue> = {};
  let count = 0;
  for (const [key, raw] of Object.entries(props)) {
    if (count >= 30 || raw === undefined || raw === null) continue;
    if (BLOCKED_PROP_KEYS.has(key) || key.startsWith('$')) continue;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      out[key] = trimmed.slice(0, 100);
    } else if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) continue;
      out[key] = raw;
    } else if (typeof raw === 'boolean') {
      out[key] = raw;
    } else {
      continue;
    }
    count += 1;
  }
  return count > 0 ? out : undefined;
}

function shouldIgnorePlausible(): boolean {
  if (typeof window === 'undefined') return true;
  const { hostname, protocol } = window.location;
  if (
    /^localhost$|^127(\.[0-9]+){0,2}\.[0-9]+$|^\[::1?\]$/.test(hostname) ||
    protocol === 'file:'
  ) {
    return true;
  }
  if (
    (window._phantom ||
      window.__nightmare ||
      window.navigator.webdriver ||
      window.Cypress) &&
    !window.__plausible
  ) {
    return true;
  }
  try {
    if (window.localStorage.plausible_ignore === 'true') return true;
  } catch {
    // ignore
  }
  return false;
}

function sendPlausibleBeacon(
  name: string,
  props?: Record<string, TrackPropValue>,
  fallbackDomain?: string
): boolean {
  if (shouldIgnorePlausible()) return true;
  if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') {
    return false;
  }
  const script = document.querySelector<HTMLScriptElement>('script[data-domain]');
  const domain = script?.getAttribute('data-domain') || fallbackDomain;
  if (!domain) return false;
  const api =
    script?.getAttribute('data-api') ||
    (script?.src
      ? `${new URL(script.src).origin}/api/event`
      : 'https://plausible.io/api/event');

  const payload: Record<string, unknown> = {
    n: name,
    u: window.location.href,
    d: domain,
    r: document.referrer || null,
  };
  if (props) payload.p = props;

  return navigator.sendBeacon(
    api,
    new Blob([JSON.stringify(payload)], { type: 'text/plain' })
  );
}

export function trackPlausible(
  name: string,
  props?: TrackProps,
  opts?: TrackOptions
): void {
  if (typeof window === 'undefined' || !name) return;
  try {
    const cleaned = sanitizePlausibleProps(props);
    if (opts?.beacon && sendPlausibleBeacon(name, cleaned, opts.domain)) return;

    const existing = window.plausible;
    if (typeof existing === 'function') {
      existing(name, cleaned ? { props: cleaned } : undefined);
      return;
    }
    const stub: PlausibleFn = function (...args: unknown[]) {
      (stub.q = stub.q || []).push(args);
    };
    window.plausible = stub;
    stub(name, cleaned ? { props: cleaned } : undefined);
  } catch {
    // Analytics must never break the page.
  }
}
```

---

## 6. 全矩阵推广检查单

1. **先补齐未接 Plausible 的 6 个在线站**：`fluxdemo3video.app`、`imgacme-2.com`、`demohorse-ai.ai`、`demogemini.io`、`spark-demo.ai`、`sparkdemoai.com`（建站 + 加入 `~/.config/plausible/config.json` 与 `~/.config/jingran/sites.json`，见经验 L-0107）。
2. **模板默认升级**：`shipany-two` 的 `layout.tsx` / `extensions/analytics/plausible.tsx` 默认加载 `script.outbound-links.file-downloads.tagged-events.js` 并带 `window.plausible` 队列桩。
3. **打样站（已接入代码）**：
   - `demo3d.ai`（[track-event.ts](file:///Users/you/aicoding/demo3d/src/lib/track-event.ts)）
   - `smp-2.si`（[plausible-track.ts](file:///Users/you/aicoding/smp-2.si/src/shared/lib/plausible-track.ts)）
4. **验证标准**：
   - 浏览器 Network 面板看到 `POST https://plausible.io/api/event`（自建的换成你的地址） 返回 `202`，载荷含 `n` 和 `p`；
   - 1 分钟内通过 `~/.config/plausible/plausible-stats.mjs --site <域名> --metric breakdown --property event --from <今天> --to <今天>` 或 jr-agent 站点流量页「转化目标 / 全部事件」查到该事件。

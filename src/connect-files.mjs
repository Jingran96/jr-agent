// 接数据用到的几个位置：站点档案、密钥、归档、取数脚本，各从哪里读。
//
// 找的顺序都一样：
// 1. 环境变量明确指定的（JOT_SITES、JOT_GSC_DB、JOT_BING_DB、JOT_TRAFFIC_STATS、JOT_SITE_STATS、JOT_GA4_STATS、JOT_MAIL_DB），示例和测试靠这个换成假的
// 2. 本机原来就有的（~/.config 下自己维护的档案、归档、脚本），有就接着用，jr-agent 只读不改
// 3. jr-agent 自己的：“接数据”页填的密钥在 data/connect/，站点档案 data/sites.json，归档 data/archive/
//
// 测试和示例（JOT_DATA 或 JOT_AICODING 指到临时目录）不看第 2 步，第 3 步的文件不存在时当没有。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA, ROOT } from './config.mjs';

const home = os.homedir();

/** 测试、示例：不碰本机原来的档案和归档 */
export const testMode = () => Boolean(process.env.JOT_DATA || process.env.JOT_AICODING);

export const LEGACY = {
  sites: path.join(home, '.config', 'jingran', 'sites.json'),
  gsc: path.join(home, '.config', 'jingran', 'archive', 'gsc.sqlite'),
  bing: path.join(home, '.config', 'jingran', 'archive', 'bing.sqlite'),
  plausible: path.join(home, '.config', 'plausible', 'plausible-stats.mjs'),
  siteStats: path.join(home, '.config', 'supabase', 'site-stats.mjs'),
  ga4: path.join(home, '.config', 'ga4', 'ga4-stats.mjs'),
  mail: path.join(home, '.config', 'jingran', 'archive', 'mail.sqlite'), // 客服邮件归档（飞书、Zoho 的归档脚本写的）
};

export const OWN = {
  sites: path.join(DATA, 'sites.json'),
  gsc: path.join(DATA, 'archive', 'gsc.sqlite'),
  bing: path.join(DATA, 'archive', 'bing.sqlite'),
  mail: path.join(DATA, 'archive', 'mail.sqlite'),
};

/** “接数据”页存的密钥，一个来源一个文件，只有自己能读（0600） */
export const CONNECT_DIR = path.join(DATA, 'connect');
export const KEYS = {
  plausible: path.join(CONNECT_DIR, 'plausible.json'),
  gsc: path.join(CONNECT_DIR, 'gsc-service-account.json'),
  bing: path.join(CONNECT_DIR, 'bing-api-key'),
  db: path.join(CONNECT_DIR, 'db.json'), // 业务库：一个站一个只读账号的连接
  dbCa: path.join(CONNECT_DIR, 'db-ca.pem'), // 业务库多信任的一张根证书（Supabase 的），没有就只认系统的
  mail: path.join(CONNECT_DIR, 'mail.json'), // 客服邮箱：IMAP 收信、SMTP 发信的服务器和应用专用密码
};

/** 仓库里自带的取数脚本 */
export const CONNECTORS = {
  plausible: path.join(ROOT, 'connectors', 'plausible-stats.mjs'),
  gsc: path.join(ROOT, 'connectors', 'gsc-archive.mjs'),
  bing: path.join(ROOT, 'connectors', 'bing-archive.mjs'),
  siteStats: path.join(ROOT, 'connectors', 'site-stats.mjs'),
  ga4: path.join(ROOT, 'connectors', 'ga4-stats.mjs'),
  mail: path.join(ROOT, 'connectors', 'mail-archive.mjs'),
};

export const exists = (p) => {
  try {
    return Boolean(p) && fs.existsSync(p);
  } catch {
    return false;
  }
};

/**
 * 用哪个文件、从哪来：from 是 env（环境变量指定）、legacy（本机原来的）、own（jr-agent 自己的）。
 * file 是 null 表示测试里还没有
 */
function pick(envName, legacy, own) {
  if (process.env[envName]) return { file: process.env[envName], from: 'env' };
  if (!testMode() && exists(legacy)) return { file: legacy, from: 'legacy' };
  return { file: testMode() && !exists(own) ? null : own, from: 'own' };
}

export const sitesSource = () => pick('JOT_SITES', LEGACY.sites, OWN.sites);
export const gscSource = () => pick('JOT_GSC_DB', LEGACY.gsc, OWN.gsc);
export const bingSource = () => pick('JOT_BING_DB', LEGACY.bing, OWN.bing);
export const mailSource = () => pick('JOT_MAIL_DB', LEGACY.mail, OWN.mail);

/** 访客统计的取数脚本：自带的那个要先在“接数据”页填了 Plausible 的密钥才算有 */
export function plausibleSource() {
  if (process.env.JOT_TRAFFIC_STATS) return { file: process.env.JOT_TRAFFIC_STATS, from: 'env' };
  if (!testMode() && exists(LEGACY.plausible)) return { file: LEGACY.plausible, from: 'legacy' };
  return { file: exists(KEYS.plausible) ? CONNECTORS.plausible : null, from: 'own' };
}

/** 业务库的连接（data/connect/db.json）里存了几个站：{ 站名: { domain, host, … } }，读不了就是空的 */
export function dbSites(file = process.env.JOT_DB_CONFIG || KEYS.db) {
  try {
    const all = JSON.parse(fs.readFileSync(file, 'utf8'));
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

/** 业务库的取数脚本：自带的那个要先在“接数据”页接上至少一个站才算有 */
export function siteStatsSource() {
  if (process.env.JOT_SITE_STATS) return { file: process.env.JOT_SITE_STATS, from: 'env' };
  if (!testMode() && exists(LEGACY.siteStats)) return { file: LEGACY.siteStats, from: 'legacy' };
  return { file: Object.keys(dbSites()).length ? CONNECTORS.siteStats : null, from: 'own' };
}

/** GA4 的取数脚本：自带的那个和 Google 搜索共用服务账号的 JSON，传了那个才算有 */
export function ga4Source() {
  if (process.env.JOT_GA4_STATS) return { file: process.env.JOT_GA4_STATS, from: 'env' };
  if (!testMode() && exists(LEGACY.ga4)) return { file: LEGACY.ga4, from: 'legacy' };
  return { file: exists(process.env.JOT_GSC_KEY || KEYS.gsc) ? CONNECTORS.ga4 : null, from: 'own' };
}

/** 写成 ~/… 给人看 */
export const tilde = (p) => (p ? String(p).replace(home, '~') : p);

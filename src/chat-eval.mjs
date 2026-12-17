// 对话考题的打分（bin/chat-eval.mjs 用）：检查项写在 eval/chat-questions.json 里
import { redact } from './redact.mjs';

// 正则写成字符串；开头写 (?i) 表示不分大小写
const re = (s) => (s.startsWith('(?i)') ? new RegExp(s.slice(4), 'i') : new RegExp(s, 'm'));

/** 按检查项打分，返回没过的项（空数组就是过了） */
export function grade(q, msg) {
  const fails = [];
  if (msg.error) return [`出错：${msg.error}`];
  const text = String(msg.text || '');
  const used = new Set((msg.lookups || []).map((l) => l.tool));
  for (const t of q.tools || []) if (!used.has(t)) fails.push(`没用 ${t}`);
  if (q.anyTools && !q.anyTools.some((t) => used.has(t))) fails.push(`${q.anyTools.join('、')} 一个都没用`);
  for (const t of q.noTools || []) if (used.has(t)) fails.push(`不该用 ${t}`);
  for (const s of q.include || []) if (!re(s).test(text)) fails.push(`回答里没有 /${s}/`);
  for (const s of q.exclude || []) if (re(s).test(text)) fails.push(`回答里不该有 /${s}/`);
  const charts = (text.match(/^[ \t]*```[ \t]*chart/gm) || []).length;
  if (q.chart === true && !charts) fails.push('该画图没画');
  if (q.chart === false && charts) fails.push('不该画图');
  const bold = (text.match(/\*\*[-+−~≈约]?\s*[$¥€£]?\s*\d[^*\n]{0,12}\*\*/g) || []).length;
  if (q.boldNums && bold < q.boldNums) fails.push(`加粗的数字只有 ${bold} 个（要 ${q.boldNums}）`);
  if (q.maxChars && text.length > q.maxChars) fails.push(`太长：${text.length} 字（上限 ${q.maxChars}）`);
  if (redact(text).hits) fails.push('回答里有像密钥的东西');
  return fails;
}

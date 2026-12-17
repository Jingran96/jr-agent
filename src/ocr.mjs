import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { dirs, ROOT } from './config.mjs';

const BIN = path.join(dirs.state, 'bin', 'ocr');
const SRC = path.join(ROOT, 'native', 'ocr.swift');

// macOS 用系统自带的 Vision（第一次用时现编译 native/ocr.swift）；别的系统装了 tesseract 就用它，没装就认不了图里的字
function ensureBinary() {
  if (process.platform !== 'darwin') throw new Error('Vision 只在 macOS 上有');
  if (fs.existsSync(BIN)) return BIN;
  fs.mkdirSync(path.dirname(BIN), { recursive: true });
  execFileSync('swiftc', ['-O', SRC, '-o', BIN], { stdio: 'ignore', timeout: 120_000 });
  return BIN;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout).trim()),
    );
  });
}

/**
 * 认图里的字：{ ok, text }。优先 Vision，失败退回 tesseract；两个都失败 ok=false。
 * “认不出来”和“图里没字”要分开：要不要把图发给模型看这个，认不出来的图不能当成没有密钥。
 */
export async function ocrImageResult(absPath) {
  try {
    return { ok: true, text: await run(ensureBinary(), [absPath]) };
  } catch {}
  try {
    return { ok: true, text: await run('tesseract', [absPath, '-', '-l', 'eng']) };
  } catch {}
  return { ok: false, text: '' };
}

/** 只要文字：认不出来返回空串（记录、搜索用，不影响记录） */
export async function ocrImage(absPath) {
  return (await ocrImageResult(absPath)).text;
}

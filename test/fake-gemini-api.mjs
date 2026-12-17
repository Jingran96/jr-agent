// 测试用：假的 Gemini API（generativelanguage 的 streamGenerateContent），让真的 gemini 命令行连过来。
// 按用户问题里的暗号决定怎么答：USE_LESSONS 先调 jot 的 lessons、USE_SHELL 想执行命令、USE_LEAK 搜索里带密钥；
// 系统提示要 JSON 时回一个包在代码块里的 JSON。每个请求记在 seen 里，测试看它声明了哪些工具、系统提示是什么。
import http from 'node:http';

export function startFakeGeminiApi() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let b = {};
      try {
        b = JSON.parse(body || '{}');
      } catch {}
      const tools = (b.tools || []).flatMap((t) => (t.functionDeclarations || []).map((f) => f.name));
      const system = (b.systemInstruction?.parts || []).map((p) => p.text || '').join('');
      const contents = b.contents || [];
      const userText = contents.filter((c) => c.role === 'user').flatMap((c) => c.parts || []).map((p) => p.text || '').join('\n');
      const lastIsTool = (contents.at(-1)?.parts || []).some((p) => p.functionResponse);
      seen.push({ url: req.url, tools, system, userText, lastIsTool, toolResult: lastIsTool ? contents.at(-1).parts.find((p) => p.functionResponse).functionResponse : null });
      let parts = [{ text: '好' }];
      if (/JSON Schema/.test(system)) parts = [{ text: '```json\n{"ok":true,"n":3}\n```' }];
      else if (!lastIsTool && /USE_LESSONS/.test(userText)) parts = [{ functionCall: { name: 'mcp_jot_lessons', args: { q: 'GEO' } } }];
      else if (!lastIsTool && /USE_SHELL/.test(userText)) parts = [{ functionCall: { name: 'run_shell_command', args: { command: 'echo hi' } } }];
      else if (!lastIsTool && /USE_LEAK/.test(userText)) parts = [{ functionCall: { name: 'google_web_search', args: { query: 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789' } } }];
      else if (lastIsTool) parts = [{ text: '查到了' }];
      const payload = { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 7, totalTokenCount: 127 }, modelVersion: 'fake' };
      if (/countTokens/.test(req.url)) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"totalTokens":10}');
      }
      if (/alt=sse/.test(req.url)) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        return res.end(`data: ${JSON.stringify(payload)}\r\n\r\n`);
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}` })));
}

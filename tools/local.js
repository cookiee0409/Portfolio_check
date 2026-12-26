/* 내 PC에서 시험용으로 실행: node tools/local.js → http://localhost:3000
 * 같은 폴더의 .env 파일에 ZERION_KEY=... 를 적어 두면 함께 읽는다. 배포에는 필요 없다.
 */
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
try { for (const l of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m) process.env[m[1]] ||= m[2]; } } catch {}
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const port = process.env.PORT || 3000;
http.createServer(async (req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/api/evm' || p === '/api/relay') {
    let s = '';
    for await (const c of req) { s += c; if (s.length > 2e4) return req.destroy(); }
    try { req.body = s ? JSON.parse(s) : {}; } catch { req.body = {}; }
    return require(path.join(ROOT, p + '.js'))(req, res);
  }
  const f = p === '/' ? 'index.html' : p.slice(1);
  if (!/^(index\.html|js\/[\w-]+\.js)$/.test(f) || !fs.existsSync(path.join(ROOT, f))) { res.statusCode = 404; return res.end('없는 페이지입니다'); }
  res.setHeader('content-type', TYPES[path.extname(f)] + '; charset=utf-8');
  res.end(fs.readFileSync(path.join(ROOT, f)));
}).listen(port, '127.0.0.1', () => console.log('http://localhost:' + port + ' 에서 열어 보세요'));

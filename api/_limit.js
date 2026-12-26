/* 같은 접속자의 1분당 호출 수 제한 (서버 인스턴스별로 세는 간단한 방식) */
const hits = new Map();
exports.limited = (req, name, max) => {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  const key = name + ip, now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < 60000);
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) hits.clear();
  return list.length > max;
};

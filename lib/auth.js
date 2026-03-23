const crypto = require('crypto');

const sessions = new Map();

function hashPwd(pwd) {
  return crypto.createHash('sha256').update(String(pwd || '')).digest('hex');
}

function getAuthUser(req) {
  const auth = req.headers.authorization || '';
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  return sessions.get(m[1].trim()) || null;
}

function requireAuth(req) {
  const username = getAuthUser(req);
  if (!username) throw Object.assign(new Error('未登录'), { statusCode: 401 });
  return username;
}

function createSession(username) {
  const token = crypto.randomUUID();
  sessions.set(token, username);
  return token;
}

function deleteSession(req) {
  const auth = req.headers.authorization || '';
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (m) sessions.delete(m[1].trim());
}

module.exports = { hashPwd, getAuthUser, requireAuth, createSession, deleteSession };

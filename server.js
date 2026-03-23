const http = require('http');
const fs = require('fs');
const path = require('path');

const { sendJson, parseBody } = require('./lib/http-utils');
const { hashPwd, requireAuth, createSession, deleteSession } = require('./lib/auth');
const { readDb, writeDb, findUser, requireUser } = require('./lib/db');
const { detectModels, runChat, runImage } = require('./lib/proxy');

const HOST = '0.0.0.0';
const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const MAX_PRESETS = 50;

function serveIndex(res) {
  const html = fs.readFileSync(path.join(ROOT, 'youtube_music_ai_planner.html'), 'utf8');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

// --- Route handlers ---

async function handleRegister(req, res) {
  const body = await parseBody(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!username || !password) return sendJson(res, 400, { error: 'username/password 不能为空' });
  const db = readDb();
  let user = db.users.find((u) => u.username === username);
  if (!user) {
    user = { username, passwordHash: hashPwd(password), presets: [], draft: null };
    db.users.push(user);
  } else {
    user.passwordHash = hashPwd(password);
  }
  writeDb(db);
  const token = createSession(username);
  return sendJson(res, 200, { token, username });
}

async function handleLogin(req, res) {
  const body = await parseBody(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const { user } = findUser(username);
  if (!user || user.passwordHash !== hashPwd(password)) {
    return sendJson(res, 401, { error: '账号或密码错误' });
  }
  const token = createSession(username);
  return sendJson(res, 200, { token, username });
}

function handleLogout(req, res) {
  deleteSession(req);
  return sendJson(res, 200, { ok: true });
}

function handleMe(req, res) {
  const username = requireAuth(req);
  return sendJson(res, 200, { username });
}

function handleConfigsList(req, res) {
  const username = requireAuth(req);
  const { user } = findUser(username);
  return sendJson(res, 200, { presets: user?.presets || [] });
}

async function handleConfigsSave(req, res) {
  const username = requireAuth(req);
  const body = await parseBody(req);
  const preset = body.preset;
  if (!preset?.name) return sendJson(res, 400, { error: 'preset.name 不能为空' });
  const { db, user } = requireUser(username);
  user.presets = (user.presets || []).filter((x) => x.name !== preset.name);
  user.presets.unshift({ ...preset, updatedAt: Date.now() });
  user.presets = user.presets.slice(0, MAX_PRESETS);
  writeDb(db);
  return sendJson(res, 200, { ok: true });
}

async function handleConfigsRename(req, res) {
  const username = requireAuth(req);
  const body = await parseBody(req);
  const oldName = String(body.oldName || '').trim();
  const newName = String(body.newName || '').trim();
  if (!oldName || !newName) return sendJson(res, 400, { error: 'oldName/newName 不能为空' });
  const { db, user } = requireUser(username);
  const target = (user.presets || []).find((x) => x.name === oldName);
  if (!target) return sendJson(res, 404, { error: '原配置不存在' });
  if ((user.presets || []).some((x) => x.name === newName && x !== target)) {
    return sendJson(res, 409, { error: '新配置名称已存在' });
  }
  target.name = newName;
  target.updatedAt = Date.now();
  writeDb(db);
  return sendJson(res, 200, { ok: true });
}

async function handleConfigsDelete(req, res) {
  const username = requireAuth(req);
  const body = await parseBody(req);
  const name = String(body.name || '').trim();
  if (!name) return sendJson(res, 400, { error: 'name 不能为空' });
  const { db, user } = requireUser(username);
  user.presets = (user.presets || []).filter((x) => x.name !== name);
  writeDb(db);
  return sendJson(res, 200, { ok: true });
}

function handleDraftGet(req, res) {
  const username = requireAuth(req);
  const { user } = findUser(username);
  return sendJson(res, 200, { draft: user?.draft || null });
}

async function handleDraftSave(req, res) {
  const username = requireAuth(req);
  const body = await parseBody(req);
  const { db, user } = requireUser(username);
  user.draft = { ...(body.draft || {}), updatedAt: Date.now() };
  writeDb(db);
  return sendJson(res, 200, { ok: true });
}

async function handleProxyModels(req, res) {
  const body = await parseBody(req);
  const models = await detectModels(body);
  return sendJson(res, 200, { models });
}

async function handleProxyChat(req, res) {
  const body = await parseBody(req);
  console.log(`[proxy/chat] provider=${body.provider || '-'} model=${body.model || '-'} baseUrl=${String(body.baseUrl || '').slice(0, 120)}`);
  const text = await runChat(body);
  return sendJson(res, 200, { text });
}

async function handleProxyImage(req, res) {
  const body = await parseBody(req);
  console.log(`[proxy/image] model=${body.model || '-'} baseUrl=${String(body.baseUrl || '').slice(0, 120)} promptChars=${String(body.prompt || '').length}`);
  const result = await runImage(body);
  return sendJson(res, 200, result);
}

// --- Router ---

const routes = {
  'GET /': serveIndex,
  'GET /healthz': (_, res) => sendJson(res, 200, { ok: true }),
  'POST /auth/register': handleRegister,
  'POST /auth/login': handleLogin,
  'POST /auth/logout': handleLogout,
  'GET /auth/me': handleMe,
  'GET /configs/list': handleConfigsList,
  'POST /configs/save': handleConfigsSave,
  'POST /configs/rename': handleConfigsRename,
  'POST /configs/delete': handleConfigsDelete,
  'GET /draft/get': handleDraftGet,
  'POST /draft/save': handleDraftSave,
  'POST /proxy/models': handleProxyModels,
  'POST /proxy/chat': handleProxyChat,
  'POST /proxy/image': handleProxyImage,
};

const server = http.createServer(async (req, res) => {
  const startedAt = Date.now();
  res.on('finish', () => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.url} -> ${res.statusCode} (${Date.now() - startedAt}ms)`);
  });

  try {
    const urlPath = req.url.split('?')[0];
    const routeKey = `${req.method} ${urlPath}`;
    const handler = routes[routeKey];
    if (handler) return await handler(req, res);
    sendJson(res, 404, { error: 'Not found' });
  } catch (e) {
    const statusCode = e.statusCode || 500;
    if (statusCode === 500) console.error('[server-error]', e.stack || e);
    sendJson(res, statusCode, { error: e.message || String(e) });
  }
});

process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err?.stack || err);
});

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err?.stack || err);
});

server.listen(PORT, HOST, () => {
  console.log(`youtube-ai server running on ${HOST}:${PORT}`);
});

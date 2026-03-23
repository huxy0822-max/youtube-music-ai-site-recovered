const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, '..', 'yt_users_db.json');

function readDb() {
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf8');
    const db = JSON.parse(raw);
    return { users: Array.isArray(db.users) ? db.users : [] };
  } catch {
    return { users: [] };
  }
}

function writeDb(db) {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), 'utf8');
}

function findUser(username) {
  const db = readDb();
  const user = db.users.find((u) => u.username === username);
  return { db, user };
}

function requireUser(username) {
  const { db, user } = findUser(username);
  if (!user) throw Object.assign(new Error('用户不存在'), { statusCode: 404 });
  return { db, user };
}

module.exports = { readDb, writeDb, findUser, requireUser };

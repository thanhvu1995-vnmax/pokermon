/**
 * db.js - SQLite Persistence Layer for POkermon (using Node.js built-in node:sqlite)
 * Stores user accounts, hashed passwords, sessions, player statistics, and Tournament history.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import { createMysqlAdapter } from './db-mysql.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Tự động nạp file .env cục bộ (nếu có) mà không ghi đè biến môi trường hệ thống
const ENV_PATH = path.join(__dirname, '.env');
if (fs.existsSync(ENV_PATH)) {
  for (const rawLine of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq > 0) {
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      if (process.env[k] === undefined) process.env[k] = v;
    }
  }
}

// Tự động dùng MySQL khi cấu hình DB_DRIVER=mysql hoặc MYSQL_HOST (Docker Compose / AWS RDS)
const USE_MYSQL = process.env.DB_DRIVER === 'mysql' || !!process.env.MYSQL_HOST;
let mysqlAdapter = null;

if (USE_MYSQL) {
  try {
    mysqlAdapter = await createMysqlAdapter();
    console.log(`🗄️  Database connected: MySQL (${process.env.MYSQL_HOST || '127.0.0.1'}:${process.env.MYSQL_PORT || 3306}/${process.env.MYSQL_DATABASE || 'pokermon'})`);
  } catch (err) {
    console.error('❌ Không thể kết nối MySQL, kiểm tra lại biến môi trường MYSQL_*:', err.message);
    if (process.env.DB_DRIVER === 'mysql') throw err;
  }
}

export const DB_ACTIVE_DRIVER = mysqlAdapter ? 'mysql' : 'sqlite';

const DATA_DIR = path.join(__dirname, 'data');
if (!mysqlAdapter && !fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = process.env.POKERMON_DB_PATH || path.join(DATA_DIR, 'pokermon.db');
const db = mysqlAdapter ? null : new DatabaseSync(DB_PATH);

if (db) db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    avatar TEXT NOT NULL DEFAULT '🤠',
    role TEXT NOT NULL DEFAULT 'player',
    email TEXT,
    full_name TEXT,
    date_of_birth TEXT,
    chips INTEGER NOT NULL DEFAULT 10000,
    is_guest INTEGER NOT NULL DEFAULT 0,
    hands_played INTEGER NOT NULL DEFAULT 0,
    hands_won INTEGER NOT NULL DEFAULT 0,
    total_earnings INTEGER NOT NULL DEFAULT 0,
    biggest_pot_won INTEGER NOT NULL DEFAULT 0,
    best_hand TEXT NOT NULL DEFAULT 'Chưa có',
    tournaments_played INTEGER NOT NULL DEFAULT 0,
    tournaments_won INTEGER NOT NULL DEFAULT 0,
    last_daily_bonus TEXT,
    created_at TEXT NOT NULL,
    last_login_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tournaments (
    id TEXT PRIMARY KEY,
    room_id TEXT,
    name TEXT NOT NULL,
    game_mode TEXT NOT NULL,
    initial_small_blind INTEGER NOT NULL,
    initial_big_blind INTEGER NOT NULL,
    starting_chips INTEGER NOT NULL,
    player_count INTEGER NOT NULL,
    total_hands INTEGER NOT NULL,
    final_blind_level INTEGER NOT NULL,
    final_small_blind INTEGER NOT NULL,
    final_big_blind INTEGER NOT NULL,
    winner_id TEXT,
    winner_name TEXT,
    winner_avatar TEXT,
    winner_chips INTEGER NOT NULL DEFAULT 0,
    started_at TEXT,
    ended_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tournament_participants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    avatar TEXT NOT NULL DEFAULT '🤠',
    final_rank INTEGER NOT NULL,
    eliminated_at_hand INTEGER NOT NULL DEFAULT 0,
    final_chips INTEGER NOT NULL DEFAULT 0,
    is_winner INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS invite_codes (
    code TEXT PRIMARY KEY,
    created_by TEXT NOT NULL,
    note TEXT,
    used_by TEXT,
    used_by_name TEXT,
    created_at TEXT NOT NULL,
    used_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_tp_tournament ON tournament_participants(tournament_id);
  CREATE INDEX IF NOT EXISTS idx_tp_user ON tournament_participants(user_id);
`);

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}

function formatUserRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    avatar: row.avatar,
    role: row.role || 'player',
    email: row.email || '',
    fullName: row.full_name || '',
    dateOfBirth: row.date_of_birth || '',
    chips: row.chips,
    isGuest: !!row.is_guest,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
    lastDailyBonus: row.last_daily_bonus,
    stats: {
      handsPlayed: row.hands_played || 0,
      handsWon: row.hands_won || 0,
      totalEarnings: row.total_earnings || 0,
      biggestPotWon: row.biggest_pot_won || 0,
      bestHand: row.best_hand || 'Chưa có',
      tournamentsPlayed: row.tournaments_played || 0,
      tournamentsWon: row.tournaments_won || 0
    }
  };
}

function createSession(userId) {
  const token = crypto.randomBytes(24).toString('hex');
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_MS);
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(hashToken(token), userId, now.toISOString(), expires.toISOString());
  return token;
}

export async function registerUser({ username, password, avatar = '🤠', inviteCode = '' }) {
  if (mysqlAdapter) return mysqlAdapter.registerUser({ username, password, avatar, inviteCode });
  const cleanName = String(username || '').trim();
  const cleanCode = String(inviteCode || '').trim().toUpperCase();
  if (cleanName.length < 2 || cleanName.length > 18) {
    return { success: false, reason: 'Tên tài khoản phải từ 2 đến 18 ký tự.' };
  }
  if (!password || String(password).length < 4) {
    return { success: false, reason: 'Mật khẩu phải có ít nhất 4 ký tự.' };
  }
  if (!cleanCode) {
    return { success: false, reason: 'Vui lòng nhập mã mời do Admin cấp để đăng ký tài khoản.' };
  }

  const inv = db.prepare('SELECT code, used_by FROM invite_codes WHERE code = ?').get(cleanCode);
  if (!inv || inv.used_by) {
    return { success: false, reason: 'Mã mời không hợp lệ hoặc đã được sử dụng. Vui lòng liên hệ Admin!' };
  }

  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(cleanName);
  if (existing) {
    return { success: false, reason: 'Tên tài khoản này đã tồn tại. Vui lòng chọn tên khác hoặc đăng nhập.' };
  }

  const id = `user_${crypto.randomBytes(8).toString('hex')}`;
  const salt = crypto.randomBytes(16).toString('hex');
  const pwHash = hashPassword(password, salt);
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO users (id, username, password_hash, password_salt, avatar, role, chips, is_guest, created_at, last_login_at)
    VALUES (?, ?, ?, ?, ?, 'player', 10000, 0, ?, ?)
  `).run(id, cleanName, pwHash, salt, avatar || '🤠', now, now);

  db.prepare('UPDATE invite_codes SET used_by = ?, used_by_name = ?, used_at = ? WHERE code = ?')
    .run(id, cleanName, now, cleanCode);

  const token = createSession(id);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  return { success: true, user: formatUserRow(row), token };
}

export async function createInviteCode(adminUserId, note = '') {
  if (mysqlAdapter) return mysqlAdapter.createInviteCode(adminUserId, note);
  const part1 = crypto.randomBytes(2).toString('hex').toUpperCase();
  const part2 = crypto.randomBytes(2).toString('hex').toUpperCase();
  const code = `PKM-${part1}-${part2}`;
  const now = new Date().toISOString();
  const cleanNote = String(note || '').trim().slice(0, 100) || null;
  db.prepare('INSERT INTO invite_codes (code, created_by, note, created_at) VALUES (?, ?, ?, ?)')
    .run(code, adminUserId, cleanNote, now);
  return { code, createdBy: adminUserId, note: cleanNote, usedBy: null, usedByName: null, createdAt: now, usedAt: null };
}

export async function listInviteCodes(limit = 50) {
  if (mysqlAdapter) return mysqlAdapter.listInviteCodes(limit);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  return db.prepare('SELECT * FROM invite_codes ORDER BY created_at DESC LIMIT ?').all(safeLimit).map((r) => ({
    code: r.code,
    createdBy: r.created_by,
    note: r.note,
    usedBy: r.used_by,
    usedByName: r.used_by_name,
    createdAt: r.created_at,
    usedAt: r.used_at
  }));
}

export async function revokeInviteCode(code) {
  if (mysqlAdapter) return mysqlAdapter.revokeInviteCode(code);
  const cleanCode = String(code || '').trim().toUpperCase();
  const res = db.prepare('DELETE FROM invite_codes WHERE code = ? AND used_by IS NULL').run(cleanCode);
  return res.changes > 0;
}

export async function loginUser({ username, password }) {
  if (mysqlAdapter) return mysqlAdapter.loginUser({ username, password });
  const cleanName = String(username || '').trim();
  if (!cleanName || !password) {
    return { success: false, reason: 'Vui lòng nhập đầy đủ tên tài khoản và mật khẩu.' };
  }

  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(cleanName);
  if (!row) {
    return { success: false, reason: 'Tài khoản không tồn tại.' };
  }

  const expected = Buffer.from(row.password_hash, 'hex');
  const actual = Buffer.from(hashPassword(password, row.password_salt), 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return { success: false, reason: 'Mật khẩu không chính xác.' };
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now, row.id);
  const token = createSession(row.id);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(row.id);
  return { success: true, user: formatUserRow(updated), token };
}

export async function createGuestUser({ avatar = '🤠' } = {}) {
  if (mysqlAdapter) return mysqlAdapter.createGuestUser({ avatar });
  const suffix = crypto.randomInt(1000, 9999);
  const username = `Khách_${suffix}_${crypto.randomBytes(2).toString('hex')}`;
  const id = `guest_${crypto.randomBytes(8).toString('hex')}`;
  const salt = crypto.randomBytes(16).toString('hex');
  const pwHash = hashPassword(crypto.randomBytes(16).toString('hex'), salt);
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO users (id, username, password_hash, password_salt, avatar, chips, is_guest, created_at, last_login_at)
    VALUES (?, ?, ?, ?, ?, 10000, 1, ?, ?)
  `).run(id, username, pwHash, salt, avatar || '🤠', now, now);

  const token = createSession(id);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  return { success: true, user: formatUserRow(row), token };
}

export async function getUserByToken(token) {
  if (mysqlAdapter) return mysqlAdapter.getUserByToken(token);
  if (!token || typeof token !== 'string') return null;
  const row = db.prepare(`
    SELECT u.*, s.expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(hashToken(token));

  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
    return null;
  }
  return formatUserRow(row);
}

export async function verifySession(userId, token) {
  if (mysqlAdapter) return mysqlAdapter.verifySession(userId, token);
  const user = await getUserByToken(token);
  if (!user || user.id !== userId) return null;
  return user;
}

export async function updateUserAvatar(userId, avatar) {
  if (mysqlAdapter) return null;
  if (!userId || !avatar) return null;
  db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(avatar, userId);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  return formatUserRow(row);
}

export async function updateUserProfileInfo(userId, { fullName, email, dateOfBirth, avatar }) {
  if (mysqlAdapter) return mysqlAdapter.updateUserProfileInfo(userId, { fullName, email, dateOfBirth, avatar });
  const cleanFullName = String(fullName || '').trim().slice(0, 80) || null;
  const cleanEmail = String(email || '').trim().slice(0, 120) || null;
  const cleanDob = String(dateOfBirth || '').trim() || null;
  const cleanAvatar = String(avatar || '').trim().slice(0, 12) || null;

  if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { success: false, reason: 'Địa chỉ email không hợp lệ.' };
  }
  if (cleanDob && !/^\d{4}-\d{2}-\d{2}$/.test(cleanDob)) {
    return { success: false, reason: 'Ngày sinh không đúng định dạng (YYYY-MM-DD).' };
  }

  if (cleanAvatar) {
    db.prepare('UPDATE users SET full_name = ?, email = ?, date_of_birth = ?, avatar = ? WHERE id = ?')
      .run(cleanFullName, cleanEmail, cleanDob, cleanAvatar, userId);
  } else {
    db.prepare('UPDATE users SET full_name = ?, email = ?, date_of_birth = ? WHERE id = ?')
      .run(cleanFullName, cleanEmail, cleanDob, userId);
  }
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  return { success: true, user: formatUserRow(row) };
}

export async function changeUserPassword(userId, { currentPassword, newPassword }) {
  if (mysqlAdapter) return mysqlAdapter.changeUserPassword(userId, { currentPassword, newPassword });
  if (!currentPassword || !newPassword) {
    return { success: false, reason: 'Vui lòng nhập đầy đủ mật khẩu hiện tại và mật khẩu mới.' };
  }
  if (String(newPassword).length < 4) {
    return { success: false, reason: 'Mật khẩu mới phải có ít nhất 4 ký tự.' };
  }
  const row = db.prepare('SELECT password_hash, password_salt FROM users WHERE id = ?').get(userId);
  if (!row) return { success: false, reason: 'Không tìm thấy tài khoản.' };

  const expected = Buffer.from(row.password_hash, 'hex');
  const actual = Buffer.from(hashPassword(currentPassword, row.password_salt), 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return { success: false, reason: 'Mật khẩu hiện tại không chính xác.' };
  }

  const newSalt = crypto.randomBytes(16).toString('hex');
  const newHash = hashPassword(newPassword, newSalt);
  db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(newHash, newSalt, userId);
  return { success: true };
}

export async function updateUserChips(userId, chips) {
  if (mysqlAdapter) return mysqlAdapter.updateUserChips(userId, chips);
  const val = Math.max(0, Math.floor(Number(chips) || 0));
  db.prepare('UPDATE users SET chips = ? WHERE id = ?').run(val, userId);
}

export async function addUserChips(userId, delta) {
  if (mysqlAdapter) return mysqlAdapter.addUserChips(userId, delta);
  const d = Math.floor(Number(delta) || 0);
  db.prepare('UPDATE users SET chips = MAX(0, chips + ?) WHERE id = ?').run(d, userId);
  const row = db.prepare('SELECT chips FROM users WHERE id = ?').get(userId);
  return row ? row.chips : 0;
}

export async function claimDailyBonus(userId) {
  if (mysqlAdapter) return mysqlAdapter.claimDailyBonus(userId);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!row) return { success: false, message: 'Không tìm thấy tài khoản.' };

  const now = Date.now();
  const oneDay = 24 * 60 * 60 * 1000;
  const last = row.last_daily_bonus ? new Date(row.last_daily_bonus).getTime() : 0;

  if (now - last < oneDay && row.chips > 500) {
    const waitHours = Math.ceil((oneDay - (now - last)) / (60 * 60 * 1000));
    return { success: false, message: `Bạn đã nhận thưởng hôm nay! Quay lại sau ${waitHours} giờ.` };
  }

  const bonusAmount = 5000;
  db.prepare('UPDATE users SET chips = chips + ?, last_daily_bonus = ? WHERE id = ?')
    .run(bonusAmount, new Date(now).toISOString(), userId);

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  return {
    success: true,
    amount: bonusAmount,
    user: formatUserRow(updated),
    message: `Chúc mừng! Bạn đã nhận $${bonusAmount.toLocaleString()} chips thưởng hàng ngày!`
  };
}

export async function recordHandOutcome({ userId, won, winAmount = 0, handName = '' }) {
  if (mysqlAdapter) return mysqlAdapter.recordHandOutcome({ userId, won, winAmount, handName });
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!row) return;

  const handsPlayed = (row.hands_played || 0) + 1;
  const handsWon = (row.hands_won || 0) + (won ? 1 : 0);
  const totalEarnings = (row.total_earnings || 0) + (won ? winAmount : 0);
  const biggestPotWon = won && winAmount > (row.biggest_pot_won || 0) ? winAmount : (row.biggest_pot_won || 0);
  const bestHand = won && handName ? handName : row.best_hand;

  db.prepare(`
    UPDATE users
    SET hands_played = ?, hands_won = ?, total_earnings = ?, biggest_pot_won = ?, best_hand = ?
    WHERE id = ?
  `).run(handsPlayed, handsWon, totalEarnings, biggestPotWon, bestHand, userId);
}

/**
 * Lưu kết quả một giải đấu Tournament đã hoàn thành vào SQLite
 */
export async function saveTournamentResult(summary) {
  if (mysqlAdapter) return mysqlAdapter.saveTournamentResult(summary);
  const id = `tour_${crypto.randomBytes(6).toString('hex')}`;
  const winner = summary.winner || null;
  const eliminations = summary.eliminations || [];

  // Tổng hợp tất cả người chơi tham gia giải (vô địch hạng #1 + những người bị loại)
  const participants = [];
  if (winner) {
    participants.push({
      userId: winner.id,
      username: winner.name,
      avatar: winner.avatar || '🏆',
      finalRank: 1,
      eliminatedAtHand: 0,
      finalChips: winner.chips || 0,
      isWinner: 1
    });
  }
  for (const el of eliminations) {
    if (winner && el.id === winner.id) continue;
    participants.push({
      userId: el.id,
      username: el.name,
      avatar: el.avatar || '🤠',
      finalRank: el.rank || (participants.length + 1),
      eliminatedAtHand: el.eliminatedAtHand || 0,
      finalChips: 0,
      isWinner: 0
    });
  }

  db.prepare(`
    INSERT INTO tournaments (
      id, room_id, name, game_mode, initial_small_blind, initial_big_blind,
      starting_chips, player_count, total_hands, final_blind_level,
      final_small_blind, final_big_blind, winner_id, winner_name,
      winner_avatar, winner_chips, started_at, ended_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    summary.roomId || null,
    summary.name || 'Giải Đấu POkermon',
    summary.gameMode || 'tournament',
    summary.initialSmallBlind || 50,
    summary.initialBigBlind || 100,
    summary.startingChips || ((summary.initialBigBlind || 100) * 100),
    participants.length,
    summary.totalHands || 0,
    summary.finalBlindLevel || 1,
    summary.finalSmallBlind || 50,
    summary.finalBigBlind || 100,
    winner ? winner.id : null,
    winner ? winner.name : null,
    winner ? (winner.avatar || '🏆') : null,
    winner ? (winner.chips || 0) : 0,
    summary.startedAt || new Date().toISOString(),
    summary.endedAt || new Date().toISOString()
  );

  const insertPart = db.prepare(`
    INSERT INTO tournament_participants (
      tournament_id, user_id, username, avatar, final_rank, eliminated_at_hand, final_chips, is_winner
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const incPlayed = db.prepare('UPDATE users SET tournaments_played = tournaments_played + 1 WHERE id = ?');
  const incWon = db.prepare('UPDATE users SET tournaments_won = tournaments_won + 1 WHERE id = ?');

  for (const p of participants) {
    insertPart.run(id, p.userId, p.username, p.avatar, p.finalRank, p.eliminatedAtHand, p.finalChips, p.isWinner);
    incPlayed.run(p.userId);
    if (p.isWinner) incWon.run(p.userId);
  }

  return id;
}

export async function listTournaments({ userId = null, limit = 25 } = {}) {
  if (mysqlAdapter) return mysqlAdapter.listTournaments({ userId, limit });
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 25));
  let rows;
  if (userId) {
    rows = db.prepare(`
      SELECT DISTINCT t.*
      FROM tournaments t
      JOIN tournament_participants tp ON tp.tournament_id = t.id
      WHERE tp.user_id = ?
      ORDER BY t.ended_at DESC
      LIMIT ?
    `).all(userId, safeLimit);
  } else {
    rows = db.prepare(`
      SELECT * FROM tournaments
      ORDER BY ended_at DESC
      LIMIT ?
    `).all(safeLimit);
  }

  const getParts = db.prepare(`
    SELECT user_id, username, avatar, final_rank, eliminated_at_hand, final_chips, is_winner
    FROM tournament_participants
    WHERE tournament_id = ?
    ORDER BY final_rank ASC
  `);

  return rows.map((t) => ({
    id: t.id,
    roomId: t.room_id,
    name: t.name,
    gameMode: t.game_mode,
    initialSmallBlind: t.initial_small_blind,
    initialBigBlind: t.initial_big_blind,
    startingChips: t.starting_chips,
    playerCount: t.player_count,
    totalHands: t.total_hands,
    finalBlindLevel: t.final_blind_level,
    finalSmallBlind: t.final_small_blind,
    finalBigBlind: t.final_big_blind,
    winner: t.winner_id ? {
      id: t.winner_id,
      name: t.winner_name,
      avatar: t.winner_avatar,
      chips: t.winner_chips
    } : null,
    startedAt: t.started_at,
    endedAt: t.ended_at,
    participants: getParts.all(t.id).map((p) => ({
      userId: p.user_id,
      username: p.username,
      avatar: p.avatar,
      finalRank: p.final_rank,
      eliminatedAtHand: p.eliminated_at_hand,
      finalChips: p.final_chips,
      isWinner: !!p.is_winner
    }))
  }));
}

export async function getUserProfile(userId) {
  if (mysqlAdapter) return mysqlAdapter.getUserProfile(userId);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!row) return null;
  const user = formatUserRow(row);
  const recentTournaments = await listTournaments({ userId, limit: 10 });
  return {
    ...user,
    recentTournaments
  };
}

export async function getLeaderboard(limit = 10) {
  if (mysqlAdapter) return mysqlAdapter.getLeaderboard(limit);
  const safeLimit = Math.min(30, Math.max(1, Number(limit) || 10));
  const rows = db.prepare(`
    SELECT id, username, avatar, chips, hands_played, hands_won, tournaments_played, tournaments_won
    FROM users
    ORDER BY chips DESC, tournaments_won DESC
    LIMIT ?
  `).all(safeLimit);

  return rows.map((r, idx) => ({
    rank: idx + 1,
    id: r.id,
    name: r.username,
    avatar: r.avatar,
    chips: r.chips,
    winRate: r.hands_played ? `${Math.round((r.hands_won / r.hands_played) * 100)}%` : '0%',
    tournamentsPlayed: r.tournaments_played || 0,
    tournamentsWon: r.tournaments_won || 0
  }));
}

export async function listAllUsers(limit = 100) {
  if (mysqlAdapter) return mysqlAdapter.listAllUsers(limit);
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
  const rows = db.prepare(`
    SELECT id, username, avatar, role, email, full_name, date_of_birth, chips, created_at
    FROM users
    ORDER BY (role = 'admin') DESC, created_at DESC
    LIMIT ?
  `).all(safeLimit);
  return rows.map((r) => ({
    id: r.id,
    username: r.username,
    avatar: r.avatar || '🤠',
    role: r.role || 'player',
    email: r.email || '',
    fullName: r.full_name || '',
    dateOfBirth: r.date_of_birth ? String(r.date_of_birth).slice(0, 10) : '',
    chips: r.chips || 0,
    createdAt: r.created_at || null
  }));
}

export async function adminResetUserPassword(targetUserId, newPassword) {
  if (mysqlAdapter) return mysqlAdapter.adminResetUserPassword(targetUserId, newPassword);
  const pw = String(newPassword || '');
  if (pw.length < 4 || pw.length > 64) {
    return { success: false, reason: 'Mật khẩu mới phải từ 4 đến 64 ký tự.' };
  }
  const row = db.prepare('SELECT id, username FROM users WHERE id = ?').get(targetUserId);
  if (!row) return { success: false, reason: 'Không tìm thấy tài khoản người dùng.' };
  const newSalt = crypto.randomBytes(16).toString('hex');
  const newHash = hashPassword(pw, newSalt);
  db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(newHash, newSalt, targetUserId);
  return { success: true, username: row.username };
}

export async function closeDb() {
  if (mysqlAdapter) await mysqlAdapter.close();
}

export { DB_PATH };

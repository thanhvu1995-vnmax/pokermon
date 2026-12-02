/**
 * scripts/migrate-sqlite-to-mysql.js
 * Migration utility: Copies all data (Users, Sessions, Tournaments, Invite Codes)
 * from SQLite (node:sqlite) to MySQL 8.0 (mysql2).
 *
 * Usage:
 *   node scripts/migrate-sqlite-to-mysql.js
 * or inside Docker:
 *   docker exec -it pokermon-app node scripts/migrate-sqlite-to-mysql.js
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import mysql from 'mysql2/promise';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

// Load .env if present
const envPath = path.join(rootDir, '.env');
if (fs.existsSync(envPath)) {
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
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

const sqlitePath = process.env.POKERMON_DB_PATH || path.join(rootDir, 'data', 'pokermon.db');

if (!fs.existsSync(sqlitePath)) {
  console.error(`❌ Không tìm thấy file SQLite tại: ${sqlitePath}`);
  console.error(`Gợi ý: Nếu đang chạy bằng Docker, copy file SQLite từ container ra host:`);
  console.error(`   docker cp pokermon-app:/app/data/pokermon.db ~/pokermon/data/pokermon.db`);
  process.exit(1);
}

function toMysqlDatetime(val) {
  if (!val) return null;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function toMysqlDate(val) {
  if (!val) return null;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

async function runMigration() {
  console.log(`=======================================================`);
  console.log(`🚀 BẮT ĐẦU MIGRATE DỮ LIỆU: SQLite ➔ MySQL`);
  console.log(`📁 Nguồn SQLite: ${sqlitePath}`);
  console.log(`🗄️ Đích MySQL:   ${process.env.MYSQL_HOST || '127.0.0.1'}:${process.env.MYSQL_PORT || 3306}/${process.env.MYSQL_DATABASE || 'pokermon'}`);
  console.log(`=======================================================`);

  const sqlite = new DatabaseSync(sqlitePath);

  const pool = mysql.createPool({
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT) || 3306,
    user: process.env.MYSQL_USER || 'pokermon',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'pokermon',
    charset: 'utf8mb4',
    waitForConnections: true,
    connectionLimit: 5
  });

  // Test connection
  try {
    await pool.query('SELECT 1');
    console.log(`✅ Kết nối MySQL thành công!`);
  } catch (err) {
    console.error(`❌ Kết nối MySQL thất bại: ${err.message}`);
    process.exit(1);
  }

  // 1. Migrate USERS
  console.log(`\n⏳ Đang migrate bảng users...`);
  const users = sqlite.prepare('SELECT * FROM users').all();
  let userCount = 0;
  for (const u of users) {
    await pool.execute(`
      INSERT INTO users (
        id, username, password_hash, password_salt, avatar, role,
        email, full_name, date_of_birth, chips, is_guest,
        hands_played, hands_won, total_earnings, biggest_pot_won, best_hand,
        tournaments_played, tournaments_won, last_daily_bonus, created_at, last_login_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        chips = VALUES(chips),
        hands_played = VALUES(hands_played),
        hands_won = VALUES(hands_won),
        total_earnings = VALUES(total_earnings),
        biggest_pot_won = VALUES(biggest_pot_won),
        best_hand = VALUES(best_hand),
        tournaments_played = VALUES(tournaments_played),
        tournaments_won = VALUES(tournaments_won),
        last_login_at = VALUES(last_login_at)
    `, [
      u.id, u.username, u.password_hash, u.password_salt, u.avatar || '🤠', u.role || 'player',
      u.email || null, u.full_name || null, toMysqlDate(u.date_of_birth),
      Number(u.chips || 0), u.is_guest ? 1 : 0,
      Number(u.hands_played || 0), Number(u.hands_won || 0),
      Number(u.total_earnings || 0), Number(u.biggest_pot_won || 0),
      u.best_hand || 'Chưa có',
      Number(u.tournaments_played || 0), Number(u.tournaments_won || 0),
      toMysqlDatetime(u.last_daily_bonus),
      toMysqlDatetime(u.created_at) || toMysqlDatetime(new Date()),
      toMysqlDatetime(u.last_login_at) || toMysqlDatetime(new Date())
    ]);
    userCount++;
  }
  console.log(`✅ Đã migrate ${userCount} users thành công.`);

  // 2. Migrate SESSIONS
  console.log(`\n⏳ Đang migrate bảng sessions...`);
  const sessions = sqlite.prepare('SELECT * FROM sessions').all();
  let sessionCount = 0;
  for (const s of sessions) {
    try {
      await pool.execute(`
        INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
        VALUES (?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE expires_at = VALUES(expires_at)
      `, [
        s.token_hash, s.user_id,
        toMysqlDatetime(s.created_at),
        toMysqlDatetime(s.expires_at)
      ]);
      sessionCount++;
    } catch (e) {
      // Ignore orphan sessions if user doesn't exist
    }
  }
  console.log(`✅ Đã migrate ${sessionCount} sessions thành công.`);

  // 3. Migrate TOURNAMENTS
  console.log(`\n⏳ Đang migrate bảng tournaments...`);
  const tournaments = sqlite.prepare('SELECT * FROM tournaments').all();
  let tourCount = 0;
  for (const t of tournaments) {
    await pool.execute(`
      INSERT INTO tournaments (
        id, room_id, name, game_mode, initial_small_blind, initial_big_blind,
        starting_chips, player_count, total_hands, final_blind_level,
        final_small_blind, final_big_blind, winner_id, winner_name,
        winner_avatar, winner_chips, started_at, ended_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE ended_at = VALUES(ended_at)
    `, [
      t.id, t.room_id || null, t.name, t.game_mode || 'tournament',
      Number(t.initial_small_blind || 25), Number(t.initial_big_blind || 50),
      Number(t.starting_chips || 5000), Number(t.player_count || 0),
      Number(t.total_hands || 0), Number(t.final_blind_level || 1),
      Number(t.final_small_blind || 25), Number(t.final_big_blind || 50),
      t.winner_id || null, t.winner_name || null, t.winner_avatar || null,
      Number(t.winner_chips || 0),
      toMysqlDatetime(t.started_at),
      toMysqlDatetime(t.ended_at) || toMysqlDatetime(new Date())
    ]);
    tourCount++;
  }
  console.log(`✅ Đã migrate ${tourCount} tournaments thành công.`);

  // 4. Migrate TOURNAMENT PARTICIPANTS
  console.log(`\n⏳ Đang migrate bảng tournament_participants...`);
  const participants = sqlite.prepare('SELECT * FROM tournament_participants').all();
  let partCount = 0;
  for (const p of participants) {
    try {
      await pool.execute(`
        INSERT INTO tournament_participants (
          id, tournament_id, user_id, username, avatar, final_rank,
          eliminated_at_hand, final_chips, is_winner
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE final_rank = VALUES(final_rank)
      `, [
        p.id, p.tournament_id, p.user_id, p.username, p.avatar || '🤠',
        Number(p.final_rank || 1), Number(p.eliminated_at_hand || 0),
        Number(p.final_chips || 0), p.is_winner ? 1 : 0
      ]);
      partCount++;
    } catch (e) {
      // Ignore if tournament was deleted
    }
  }
  console.log(`✅ Đã migrate ${partCount} participants thành công.`);

  // 5. Migrate INVITE CODES
  console.log(`\n⏳ Đang migrate bảng invite_codes...`);
  const inviteCodes = sqlite.prepare('SELECT * FROM invite_codes').all();
  let inviteCount = 0;
  for (const inv of inviteCodes) {
    await pool.execute(`
      INSERT INTO invite_codes (
        code, created_by, note, used_by, used_by_name, created_at, used_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE used_by = VALUES(used_by), used_at = VALUES(used_at)
    `, [
      inv.code, inv.created_by, inv.note || null,
      inv.used_by || null, inv.used_by_name || null,
      toMysqlDatetime(inv.created_at) || toMysqlDatetime(new Date()),
      toMysqlDatetime(inv.used_at)
    ]);
    inviteCount++;
  }
  console.log(`✅ Đã migrate ${inviteCount} invite codes thành công.`);

  await pool.end();
  console.log(`\n🎉 HOÀN TẤT MIGRATE TOÀN BỘ DỮ LIỆU TỪ SQLITE SANG MYSQL THÀNH CÔNG!`);
}

runMigration().catch((err) => {
  console.error(`❌ Migration gặp lỗi:`, err);
  process.exit(1);
});

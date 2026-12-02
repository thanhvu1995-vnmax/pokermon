/**
 * db-mysql.js - Production MySQL 8.0 Adapter for POkermon (Amazon RDS / Self-hosted MySQL)
 * Uses mysql2/promise connection pool with utf8mb4 and optional TLS/SSL for AWS RDS.
 */

import crypto from 'crypto';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}

function toMysqlDatetime(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function formatDateOnly(val) {
  if (!val) return '';
  if (typeof val === 'string') return val.slice(0, 10);
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return '';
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
    dateOfBirth: formatDateOnly(row.date_of_birth),
    chips: Number(row.chips || 0),
    isGuest: !!row.is_guest,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    lastLoginAt: row.last_login_at ? new Date(row.last_login_at).toISOString() : null,
    lastDailyBonus: row.last_daily_bonus ? new Date(row.last_daily_bonus).toISOString() : null,
    stats: {
      handsPlayed: Number(row.hands_played || 0),
      handsWon: Number(row.hands_won || 0),
      totalEarnings: Number(row.total_earnings || 0),
      biggestPotWon: Number(row.biggest_pot_won || 0),
      bestHand: row.best_hand || 'Chưa có',
      tournamentsPlayed: Number(row.tournaments_played || 0),
      tournamentsWon: Number(row.tournaments_won || 0)
    }
  };
}

export async function createMysqlAdapter() {
  const mysql = await import('mysql2/promise');

  const poolConfig = {
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT) || 3306,
    user: process.env.MYSQL_USER || 'pokermon',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'pokermon',
    charset: 'utf8mb4',
    dateStrings: ['DATE'],
    waitForConnections: true,
    connectionLimit: Number(process.env.MYSQL_POOL_SIZE) || 10,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000
  };

  if (process.env.MYSQL_SSL === 'true') {
    poolConfig.ssl = { rejectUnauthorized: process.env.MYSQL_SSL_REJECT_UNAUTHORIZED !== 'false' };
  }

  const pool = mysql.createPool(poolConfig);

  // Auto-ensure schema tables exist on startup
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(64) PRIMARY KEY,
      username VARCHAR(32) NOT NULL UNIQUE,
      password_hash VARCHAR(128) NOT NULL,
      password_salt VARCHAR(64) NOT NULL,
      avatar VARCHAR(16) NOT NULL DEFAULT '🤠',
      role VARCHAR(16) NOT NULL DEFAULT 'player',
      email VARCHAR(120) NULL,
      full_name VARCHAR(80) NULL,
      date_of_birth DATE NULL,
      chips BIGINT NOT NULL DEFAULT 10000,
      is_guest TINYINT(1) NOT NULL DEFAULT 0,
      hands_played INT NOT NULL DEFAULT 0,
      hands_won INT NOT NULL DEFAULT 0,
      total_earnings BIGINT NOT NULL DEFAULT 0,
      biggest_pot_won BIGINT NOT NULL DEFAULT 0,
      best_hand VARCHAR(128) NOT NULL DEFAULT 'Chưa có',
      tournaments_played INT NOT NULL DEFAULT 0,
      tournaments_won INT NOT NULL DEFAULT 0,
      last_daily_bonus DATETIME NULL,
      created_at DATETIME NOT NULL,
      last_login_at DATETIME NOT NULL,
      INDEX idx_users_chips (chips DESC, tournaments_won DESC)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash CHAR(64) PRIMARY KEY,
      user_id VARCHAR(64) NOT NULL,
      created_at DATETIME NOT NULL,
      expires_at DATETIME NOT NULL,
      INDEX idx_sessions_user (user_id),
      CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS tournaments (
      id VARCHAR(64) PRIMARY KEY,
      room_id VARCHAR(64) NULL,
      name VARCHAR(100) NOT NULL,
      game_mode VARCHAR(24) NOT NULL DEFAULT 'tournament',
      initial_small_blind INT NOT NULL,
      initial_big_blind INT NOT NULL,
      starting_chips BIGINT NOT NULL,
      player_count INT NOT NULL,
      total_hands INT NOT NULL,
      final_blind_level INT NOT NULL,
      final_small_blind INT NOT NULL,
      final_big_blind INT NOT NULL,
      winner_id VARCHAR(64) NULL,
      winner_name VARCHAR(64) NULL,
      winner_avatar VARCHAR(16) NULL,
      winner_chips BIGINT NOT NULL DEFAULT 0,
      started_at DATETIME NULL,
      ended_at DATETIME NOT NULL,
      INDEX idx_tournaments_ended (ended_at DESC)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS tournament_participants (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      tournament_id VARCHAR(64) NOT NULL,
      user_id VARCHAR(64) NOT NULL,
      username VARCHAR(64) NOT NULL,
      avatar VARCHAR(16) NOT NULL DEFAULT '🤠',
      final_rank INT NOT NULL,
      eliminated_at_hand INT NOT NULL DEFAULT 0,
      final_chips BIGINT NOT NULL DEFAULT 0,
      is_winner TINYINT(1) NOT NULL DEFAULT 0,
      INDEX idx_tp_tournament (tournament_id),
      INDEX idx_tp_user (user_id),
      CONSTRAINT fk_tp_tournament FOREIGN KEY (tournament_id) REFERENCES tournaments(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Migration an toàn cho DB đã tạo trước đó: thêm cột role, email, full_name, date_of_birth nếu chưa có
  const migrations = [
    ['role', `ALTER TABLE users ADD COLUMN role VARCHAR(16) NOT NULL DEFAULT 'player' AFTER avatar`],
    ['email', `ALTER TABLE users ADD COLUMN email VARCHAR(120) NULL AFTER role`],
    ['full_name', `ALTER TABLE users ADD COLUMN full_name VARCHAR(80) NULL AFTER email`],
    ['date_of_birth', `ALTER TABLE users ADD COLUMN date_of_birth DATE NULL AFTER full_name`]
  ];
  for (const [col, ddl] of migrations) {
    const [cols] = await pool.query(`SHOW COLUMNS FROM users LIKE '${col}'`);
    if (cols.length === 0) await pool.query(ddl);
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS invite_codes (
      code VARCHAR(32) PRIMARY KEY,
      created_by VARCHAR(64) NOT NULL,
      note VARCHAR(100) NULL,
      used_by VARCHAR(64) NULL,
      used_by_name VARCHAR(32) NULL,
      created_at DATETIME NOT NULL,
      used_at DATETIME NULL,
      INDEX idx_invite_created (created_at DESC)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Tự động tạo tài khoản Admin mặc định nếu chưa tồn tại
  const [admins] = await pool.execute(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`);
  if (admins.length === 0) {
    const adminUser = process.env.ADMIN_USERNAME || 'admin';
    const adminPass = process.env.ADMIN_PASSWORD || 'admin123';
    const [exists] = await pool.execute('SELECT id FROM users WHERE username = ?', [adminUser]);
    if (exists.length > 0) {
      await pool.execute(`UPDATE users SET role = 'admin' WHERE id = ?`, [exists[0].id]);
    } else {
      const id = `admin_${crypto.randomBytes(6).toString('hex')}`;
      const salt = crypto.randomBytes(16).toString('hex');
      const pwHash = hashPassword(adminPass, salt);
      const now = toMysqlDatetime();
      await pool.execute(
        `INSERT INTO users (id, username, password_hash, password_salt, avatar, role, chips, is_guest, created_at, last_login_at)
         VALUES (?, ?, ?, ?, '👑', 'admin', 100000, 0, ?, ?)`,
        [id, adminUser, pwHash, salt, now, now]
      );
      console.log(`👑 Default Admin created in MySQL: username="${adminUser}" / password="${adminPass}"`);
    }
  }

  async function createSession(userId) {
    const token = crypto.randomBytes(24).toString('hex');
    const now = new Date();
    const expires = new Date(now.getTime() + SESSION_TTL_MS);
    await pool.execute(
      'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      [hashToken(token), userId, toMysqlDatetime(now), toMysqlDatetime(expires)]
    );
    return token;
  }

  async function listTournaments({ userId = null, limit = 25 } = {}) {
    const safeLimit = Math.min(50, Math.max(1, Number(limit) || 25));
    let rows;
    if (userId) {
      [rows] = await pool.query(
        `SELECT DISTINCT t.* FROM tournaments t
         JOIN tournament_participants tp ON tp.tournament_id = t.id
         WHERE tp.user_id = ?
         ORDER BY t.ended_at DESC
         LIMIT ${safeLimit}`,
        [userId]
      );
    } else {
      [rows] = await pool.query(`SELECT * FROM tournaments ORDER BY ended_at DESC LIMIT ${safeLimit}`);
    }

    const results = [];
    for (const t of rows) {
      const [parts] = await pool.execute(
        `SELECT user_id, username, avatar, final_rank, eliminated_at_hand, final_chips, is_winner
         FROM tournament_participants WHERE tournament_id = ? ORDER BY final_rank ASC`,
        [t.id]
      );
      results.push({
        id: t.id,
        roomId: t.room_id,
        name: t.name,
        gameMode: t.game_mode,
        initialSmallBlind: t.initial_small_blind,
        initialBigBlind: t.initial_big_blind,
        startingChips: Number(t.starting_chips),
        playerCount: t.player_count,
        totalHands: t.total_hands,
        finalBlindLevel: t.final_blind_level,
        finalSmallBlind: t.final_small_blind,
        finalBigBlind: t.final_big_blind,
        winner: t.winner_id ? {
          id: t.winner_id,
          name: t.winner_name,
          avatar: t.winner_avatar,
          chips: Number(t.winner_chips || 0)
        } : null,
        startedAt: t.started_at ? new Date(t.started_at).toISOString() : null,
        endedAt: t.ended_at ? new Date(t.ended_at).toISOString() : null,
        participants: parts.map((p) => ({
          userId: p.user_id,
          username: p.username,
          avatar: p.avatar,
          finalRank: p.final_rank,
          eliminatedAtHand: p.eliminated_at_hand,
          finalChips: Number(p.final_chips || 0),
          isWinner: !!p.is_winner
        }))
      });
    }
    return results;
  }

  return {
    driver: 'mysql',

    async registerUser({ username, password, avatar = '🤠', inviteCode = '' }) {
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

      const conn = await pool.getConnection();
      let newUserId;
      try {
        await conn.beginTransaction();

        const [invRows] = await conn.execute('SELECT code, used_by FROM invite_codes WHERE code = ? FOR UPDATE', [cleanCode]);
        if (invRows.length === 0 || invRows[0].used_by) {
          await conn.rollback();
          return { success: false, reason: 'Mã mời không hợp lệ hoặc đã được sử dụng. Vui lòng liên hệ Admin!' };
        }

        const [existing] = await conn.execute('SELECT id FROM users WHERE username = ?', [cleanName]);
        if (existing.length > 0) {
          await conn.rollback();
          return { success: false, reason: 'Tên tài khoản này đã tồn tại. Vui lòng chọn tên khác hoặc đăng nhập.' };
        }

        newUserId = `user_${crypto.randomBytes(8).toString('hex')}`;
        const salt = crypto.randomBytes(16).toString('hex');
        const pwHash = hashPassword(password, salt);
        const now = toMysqlDatetime();

        await conn.execute(
          `INSERT INTO users (id, username, password_hash, password_salt, avatar, role, chips, is_guest, created_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, 'player', 10000, 0, ?, ?)`,
          [newUserId, cleanName, pwHash, salt, avatar || '🤠', now, now]
        );

        await conn.execute(
          'UPDATE invite_codes SET used_by = ?, used_by_name = ?, used_at = ? WHERE code = ?',
          [newUserId, cleanName, now, cleanCode]
        );

        await conn.commit();
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally {
        conn.release();
      }

      const token = await createSession(newUserId);
      const [rows] = await pool.execute('SELECT * FROM users WHERE id = ?', [newUserId]);
      return { success: true, user: formatUserRow(rows[0]), token };
    },

    async createInviteCode(adminUserId, note = '') {
      const part1 = crypto.randomBytes(2).toString('hex').toUpperCase();
      const part2 = crypto.randomBytes(2).toString('hex').toUpperCase();
      const code = `PKM-${part1}-${part2}`;
      const now = toMysqlDatetime();
      const cleanNote = String(note || '').trim().slice(0, 100) || null;
      await pool.execute(
        'INSERT INTO invite_codes (code, created_by, note, created_at) VALUES (?, ?, ?, ?)',
        [code, adminUserId, cleanNote, now]
      );
      return {
        code,
        createdBy: adminUserId,
        note: cleanNote,
        usedBy: null,
        usedByName: null,
        createdAt: new Date().toISOString(),
        usedAt: null
      };
    },

    async listInviteCodes(limit = 50) {
      const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
      const [rows] = await pool.query(`SELECT * FROM invite_codes ORDER BY created_at DESC LIMIT ${safeLimit}`);
      return rows.map((r) => ({
        code: r.code,
        createdBy: r.created_by,
        note: r.note,
        usedBy: r.used_by,
        usedByName: r.used_by_name,
        createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
        usedAt: r.used_at ? new Date(r.used_at).toISOString() : null
      }));
    },

    async revokeInviteCode(code) {
      const cleanCode = String(code || '').trim().toUpperCase();
      const [res] = await pool.execute('DELETE FROM invite_codes WHERE code = ? AND used_by IS NULL', [cleanCode]);
      return res.affectedRows > 0;
    },

    async loginUser({ username, password }) {
      const cleanName = String(username || '').trim();
      if (!cleanName || !password) {
        return { success: false, reason: 'Vui lòng nhập đầy đủ tên tài khoản và mật khẩu.' };
      }
      const [rows] = await pool.execute('SELECT * FROM users WHERE username = ?', [cleanName]);
      if (rows.length === 0) return { success: false, reason: 'Tài khoản không tồn tại.' };

      const row = rows[0];
      const expected = Buffer.from(row.password_hash, 'hex');
      const actual = Buffer.from(hashPassword(password, row.password_salt), 'hex');
      if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
        return { success: false, reason: 'Mật khẩu không chính xác.' };
      }

      await pool.execute('UPDATE users SET last_login_at = ? WHERE id = ?', [toMysqlDatetime(), row.id]);
      const token = await createSession(row.id);
      const [updated] = await pool.execute('SELECT * FROM users WHERE id = ?', [row.id]);
      return { success: true, user: formatUserRow(updated[0]), token };
    },

    async createGuestUser({ avatar = '🤠' } = {}) {
      const suffix = crypto.randomInt(1000, 9999);
      const username = `Khách_${suffix}_${crypto.randomBytes(2).toString('hex')}`;
      const id = `guest_${crypto.randomBytes(8).toString('hex')}`;
      const salt = crypto.randomBytes(16).toString('hex');
      const pwHash = hashPassword(crypto.randomBytes(16).toString('hex'), salt);
      const now = toMysqlDatetime();

      await pool.execute(
        `INSERT INTO users (id, username, password_hash, password_salt, avatar, chips, is_guest, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, 10000, 1, ?, ?)`,
        [id, username, pwHash, salt, avatar || '🤠', now, now]
      );
      const token = await createSession(id);
      const [rows] = await pool.execute('SELECT * FROM users WHERE id = ?', [id]);
      return { success: true, user: formatUserRow(rows[0]), token };
    },

    async getUserByToken(token) {
      if (!token || typeof token !== 'string') return null;
      const [rows] = await pool.execute(
        `SELECT u.*, s.expires_at FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
        [hashToken(token)]
      );
      if (rows.length === 0) return null;
      if (new Date(rows[0].expires_at).getTime() < Date.now()) {
        await pool.execute('DELETE FROM sessions WHERE token_hash = ?', [hashToken(token)]);
        return null;
      }
      return formatUserRow(rows[0]);
    },

    async verifySession(userId, token) {
      const user = await this.getUserByToken(token);
      if (!user || user.id !== userId) return null;
      return user;
    },

    async updateUserProfileInfo(userId, { fullName, email, dateOfBirth, avatar }) {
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
        await pool.execute(
          'UPDATE users SET full_name = ?, email = ?, date_of_birth = ?, avatar = ? WHERE id = ?',
          [cleanFullName, cleanEmail, cleanDob, cleanAvatar, userId]
        );
      } else {
        await pool.execute(
          'UPDATE users SET full_name = ?, email = ?, date_of_birth = ? WHERE id = ?',
          [cleanFullName, cleanEmail, cleanDob, userId]
        );
      }
      const [rows] = await pool.execute('SELECT * FROM users WHERE id = ?', [userId]);
      return { success: true, user: formatUserRow(rows[0]) };
    },

    async changeUserPassword(userId, { currentPassword, newPassword }) {
      if (!currentPassword || !newPassword) {
        return { success: false, reason: 'Vui lòng nhập đầy đủ mật khẩu hiện tại và mật khẩu mới.' };
      }
      if (String(newPassword).length < 4) {
        return { success: false, reason: 'Mật khẩu mới phải có ít nhất 4 ký tự.' };
      }
      const [rows] = await pool.execute('SELECT password_hash, password_salt FROM users WHERE id = ?', [userId]);
      if (rows.length === 0) return { success: false, reason: 'Không tìm thấy tài khoản.' };

      const expected = Buffer.from(rows[0].password_hash, 'hex');
      const actual = Buffer.from(hashPassword(currentPassword, rows[0].password_salt), 'hex');
      if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
        return { success: false, reason: 'Mật khẩu hiện tại không chính xác.' };
      }

      const newSalt = crypto.randomBytes(16).toString('hex');
      const newHash = hashPassword(newPassword, newSalt);
      await pool.execute('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?', [newHash, newSalt, userId]);
      return { success: true };
    },

    async updateUserChips(userId, chips) {
      const val = Math.max(0, Math.floor(Number(chips) || 0));
      await pool.execute('UPDATE users SET chips = ? WHERE id = ?', [val, userId]);
    },

    async addUserChips(userId, delta) {
      const d = Math.floor(Number(delta) || 0);
      await pool.execute('UPDATE users SET chips = GREATEST(0, chips + ?) WHERE id = ?', [d, userId]);
      const [rows] = await pool.execute('SELECT chips FROM users WHERE id = ?', [userId]);
      return rows[0] ? Number(rows[0].chips) : 0;
    },

    async claimDailyBonus(userId) {
      const [rows] = await pool.execute('SELECT * FROM users WHERE id = ?', [userId]);
      if (rows.length === 0) return { success: false, message: 'Không tìm thấy tài khoản.' };
      const row = rows[0];
      const now = Date.now();
      const oneDay = 24 * 60 * 60 * 1000;
      const last = row.last_daily_bonus ? new Date(row.last_daily_bonus).getTime() : 0;

      if (now - last < oneDay && Number(row.chips) > 500) {
        const waitHours = Math.ceil((oneDay - (now - last)) / (60 * 60 * 1000));
        return { success: false, message: `Bạn đã nhận thưởng hôm nay! Quay lại sau ${waitHours} giờ.` };
      }

      const bonusAmount = 5000;
      await pool.execute('UPDATE users SET chips = chips + ?, last_daily_bonus = ? WHERE id = ?', [
        bonusAmount, toMysqlDatetime(now), userId
      ]);
      const [updated] = await pool.execute('SELECT * FROM users WHERE id = ?', [userId]);
      return {
        success: true,
        amount: bonusAmount,
        user: formatUserRow(updated[0]),
        message: `Chúc mừng! Bạn đã nhận $${bonusAmount.toLocaleString()} chips thưởng hàng ngày!`
      };
    },

    async recordHandOutcome({ userId, won, winAmount = 0, handName = '' }) {
      const [rows] = await pool.execute('SELECT * FROM users WHERE id = ?', [userId]);
      if (rows.length === 0) return;
      const row = rows[0];
      const handsPlayed = Number(row.hands_played || 0) + 1;
      const handsWon = Number(row.hands_won || 0) + (won ? 1 : 0);
      const totalEarnings = Number(row.total_earnings || 0) + (won ? winAmount : 0);
      const biggestPotWon = won && winAmount > Number(row.biggest_pot_won || 0) ? winAmount : Number(row.biggest_pot_won || 0);
      const bestHand = won && handName ? handName : row.best_hand;

      await pool.execute(
        `UPDATE users SET hands_played = ?, hands_won = ?, total_earnings = ?, biggest_pot_won = ?, best_hand = ? WHERE id = ?`,
        [handsPlayed, handsWon, totalEarnings, biggestPotWon, bestHand, userId]
      );
    },

    async saveTournamentResult(summary) {
      const id = `tour_${crypto.randomBytes(6).toString('hex')}`;
      const winner = summary.winner || null;
      const eliminations = summary.eliminations || [];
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

      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        await conn.execute(
          `INSERT INTO tournaments (
            id, room_id, name, game_mode, initial_small_blind, initial_big_blind,
            starting_chips, player_count, total_hands, final_blind_level,
            final_small_blind, final_big_blind, winner_id, winner_name,
            winner_avatar, winner_chips, started_at, ended_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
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
            toMysqlDatetime(summary.startedAt || new Date()),
            toMysqlDatetime(summary.endedAt || new Date())
          ]
        );

        for (const p of participants) {
          await conn.execute(
            `INSERT INTO tournament_participants (
              tournament_id, user_id, username, avatar, final_rank, eliminated_at_hand, final_chips, is_winner
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, p.userId, p.username, p.avatar, p.finalRank, p.eliminatedAtHand, p.finalChips, p.isWinner]
          );
          await conn.execute('UPDATE users SET tournaments_played = tournaments_played + 1 WHERE id = ?', [p.userId]);
          if (p.isWinner) {
            await conn.execute('UPDATE users SET tournaments_won = tournaments_won + 1 WHERE id = ?', [p.userId]);
          }
        }
        await conn.commit();
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally {
        conn.release();
      }
      return id;
    },

    listTournaments,

    async getUserProfile(userId) {
      const [rows] = await pool.execute('SELECT * FROM users WHERE id = ?', [userId]);
      if (rows.length === 0) return null;
      const user = formatUserRow(rows[0]);
      const recentTournaments = await listTournaments({ userId, limit: 10 });
      return { ...user, recentTournaments };
    },

    async getLeaderboard(limit = 10) {
      const safeLimit = Math.min(30, Math.max(1, Number(limit) || 10));
      const [rows] = await pool.query(
        `SELECT id, username, avatar, chips, hands_played, hands_won, tournaments_played, tournaments_won
         FROM users ORDER BY chips DESC, tournaments_won DESC LIMIT ${safeLimit}`
      );
      return rows.map((r, idx) => ({
        rank: idx + 1,
        id: r.id,
        name: r.username,
        avatar: r.avatar,
        chips: Number(r.chips || 0),
        winRate: r.hands_played ? `${Math.round((r.hands_won / r.hands_played) * 100)}%` : '0%',
        tournamentsPlayed: Number(r.tournaments_played || 0),
        tournamentsWon: Number(r.tournaments_won || 0)
      }));
    },

    async listAllUsers(limit = 100) {
      const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
      const [rows] = await pool.query(
        `SELECT id, username, avatar, role, email, full_name, date_of_birth, chips, created_at, last_login_at
         FROM users ORDER BY role = 'admin' DESC, created_at DESC LIMIT ${safeLimit}`
      );
      return rows.map((r) => ({
        id: r.id,
        username: r.username,
        avatar: r.avatar || '🤠',
        role: r.role || 'player',
        email: r.email || '',
        fullName: r.full_name || '',
        dateOfBirth: formatDateOnly(r.date_of_birth),
        chips: Number(r.chips || 0),
        createdAt: r.created_at ? new Date(r.created_at).toISOString() : null
      }));
    },

    async adminResetUserPassword(targetUserId, newPassword) {
      const pw = String(newPassword || '');
      if (pw.length < 4 || pw.length > 64) {
        return { success: false, reason: 'Mật khẩu mới phải từ 4 đến 64 ký tự.' };
      }
      const [rows] = await pool.execute('SELECT id, username FROM users WHERE id = ?', [targetUserId]);
      if (rows.length === 0) {
        return { success: false, reason: 'Không tìm thấy tài khoản người dùng.' };
      }
      const newSalt = crypto.randomBytes(16).toString('hex');
      const newHash = hashPassword(pw, newSalt);
      await pool.execute(
        'UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?',
        [newHash, newSalt, targetUserId]
      );
      return { success: true, username: rows[0].username };
    },

    async close() {
      await pool.end();
    }
  };
}

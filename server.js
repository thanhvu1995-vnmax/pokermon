/**
 * server.js - Real-Time Texas Hold'em Game Server with Persistent Multiplayer Rooms
 * Zero external npm dependencies (native Node.js HTTP + Server-Sent Events SSE)
 *
 * Bảo mật / ổn định (sau code review):
 *  - Xác thực người chơi bằng token bí mật (userId đơn thuần là public, không đủ để định danh)
 *  - Chỉ phục vụ file tĩnh nằm trong whitelist (index.html, /css, /js) + CSP + security headers
 *  - Che bài đối thủ đúng luật (chỉ lộ bài khi thực sự so bài), kể cả payload HAND_END
 *  - Giới hạn kích thước body, số phòng, tần suất chat; dọn phòng tuỳ chọn khi bỏ trống
 *  - Xử lý ngắt kết nối đúng (grace period) thay vì để "người chơi ma" ngồi mãi trên bàn
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

import { TexasHoldemGame, STAGES } from './js/poker-engine/game.js';
import { BOT_PERSONALITIES } from './js/poker-engine/bot.js';
import * as db from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = process.env.PORT || 3000;

// ---------- Cấu hình ----------
const MAX_BODY_BYTES = 16 * 1024;
const BODY_READ_TIMEOUT_MS = 10 * 1000;        // tránh kết nối POST treo đọc body vô hạn
const MAX_SSE_BUFFER_BYTES = 64 * 1024;        // ngắt client SSE bị nghẽn/half-open tránh tràn RAM
const MAX_ROOMS = 60;
const MAX_TRACKED_USERS = 50000;
const RECONNECT_GRACE_MS = 20 * 1000;          // chờ F5 / mất mạng ngắn trước khi coi là rời bàn
const CUSTOM_ROOM_IDLE_MS = 10 * 60 * 1000;    // bàn tuỳ chọn bỏ trống quá lâu sẽ bị xoá
const KICK_BAN_MS = 10 * 60 * 1000;            // người bị kick không vào lại ngay được
const CHAT_MIN_INTERVAL_MS = 800;
const REBUY_AMOUNT = 10000;
const LOGIN_LOCKOUT_MS = 5000;                 // Chặn 5 giây khi nhập sai mật khẩu
const CAPTCHA_TTL_MS = 5 * 60 * 1000;          // Mã CAPTCHA hết hạn sau 5 phút
const ACTIVE_STAGES = new Set([STAGES.DEALING, STAGES.PREFLOP, STAGES.FLOP, STAGES.TURN, STAGES.RIVER]);

// ---------- CAPTCHA & Login Brute-Force Protection ----------
const captchaStore = new Map(); // captchaId -> { answer, expiresAt }
const loginLockouts = new Map(); // key (ip|username) -> lockedUntil timestamp

function generateCaptcha() {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let answer = '';
  for (let i = 0; i < 5; i++) {
    answer += chars[crypto.randomInt(0, chars.length)];
  }
  const captchaId = crypto.randomBytes(12).toString('hex');
  const now = Date.now();
  if (captchaStore.size > 5000) {
    for (const [k, v] of captchaStore.entries()) {
      if (v.expiresAt < now) captchaStore.delete(k);
    }
  }
  captchaStore.set(captchaId, { answer, expiresAt: now + CAPTCHA_TTL_MS });

  // Tạo ảnh SVG CAPTCHA có nhiễu & góc xoay ngẫu nhiên
  const colors = ['#fbbf24', '#38bdf8', '#34d399', '#f472b6', '#f8fafc'];
  let lines = '';
  for (let i = 0; i < 5; i++) {
    const x1 = crypto.randomInt(0, 160), y1 = crypto.randomInt(0, 48);
    const x2 = crypto.randomInt(0, 160), y2 = crypto.randomInt(0, 48);
    const col = colors[crypto.randomInt(0, colors.length)];
    lines += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-opacity="0.35" stroke-width="1.5"/>`;
  }
  let letters = '';
  for (let i = 0; i < answer.length; i++) {
    const x = 18 + i * 28 + crypto.randomInt(-3, 4);
    const y = 32 + crypto.randomInt(-4, 5);
    const rot = crypto.randomInt(-18, 19);
    const col = colors[crypto.randomInt(0, colors.length)];
    letters += `<text x="${x}" y="${y}" fill="${col}" font-family="monospace, sans-serif" font-size="24" font-weight="900" transform="rotate(${rot} ${x} ${y})">${answer[i]}</text>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="48" viewBox="0 0 160 48"><rect width="160" height="48" rx="8" fill="#0f172a"/>${lines}${letters}</svg>`;
  const imageDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  return { captchaId, imageDataUrl };
}

function verifyCaptcha(captchaId, code) {
  if (!captchaId || !code) return false;
  const entry = captchaStore.get(String(captchaId));
  captchaStore.delete(String(captchaId)); // Single-use
  if (!entry || entry.expiresAt < Date.now()) return false;
  return entry.answer === String(code).trim().toUpperCase();
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function checkLoginLockout(ip, username) {
  const now = Date.now();
  const keys = [`ip:${ip}`, username ? `u:${username.toLowerCase()}` : null].filter(Boolean);
  let maxWait = 0;
  for (const k of keys) {
    const until = loginLockouts.get(k);
    if (until && until > now) {
      maxWait = Math.max(maxWait, until - now);
    } else if (until) {
      loginLockouts.delete(k);
    }
  }
  return maxWait > 0 ? Math.ceil(maxWait / 1000) : 0;
}

function triggerLoginLockout(ip, username) {
  const until = Date.now() + LOGIN_LOCKOUT_MS;
  loginLockouts.set(`ip:${ip}`, until);
  if (username) loginLockouts.set(`u:${username.toLowerCase()}`, until);
  return Math.ceil(LOGIN_LOCKOUT_MS / 1000);
}

// ---------- Static files (whitelist) ----------
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};
const STATIC_DIRS = ['css', 'js'];

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
};

// ---------- Helpers ----------
function getLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return 'localhost';
}
const LAN_IP = getLanIp();

/** Làm sạch chuỗi do người dùng nhập (client vẫn escape thêm khi render) */
function cleanText(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sha(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** Đọc JSON body có giới hạn kích thước & timeout. Trả về null nếu quá lớn hoặc lỗi/timeout. */
function parseJsonBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    let settled = false;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      resolve(value);
    };

    const timeoutId = setTimeout(() => {
      finish(null);
      req.destroy();
    }, BODY_READ_TIMEOUT_MS);

    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        finish(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      try {
        finish(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (e) {
        finish({});
      }
    });
    req.on('error', () => finish(null));
    req.on('aborted', () => finish(null));
  });
}

/** Chỉ giữ lại thông tin công khai của người thắng (không bao giờ gửi bài của người bỏ bài) */
function serializeHandEnd(result) {
  return {
    ...result,
    winners: (result.winners || []).map((w) => ({
      amount: w.amount,
      uncontested: !!w.uncontested,
      potIndex: w.potIndex,
      handResult: w.handResult
        ? { description: w.handResult.description, type: w.handResult.type, score: w.handResult.score }
        : null,
      winningCards: w.winningCards || [],
      player: {
        id: w.player.id,
        name: w.player.name,
        avatar: w.player.avatar,
        seatIndex: w.player.seatIndex,
        // Thắng do mọi người bỏ bài => không lộ bài
        holeCards: w.uncontested ? [] : (w.player.holeCards || [])
      }
    }))
  };
}

/**
 * Server-Side Room Representation
 */
class PokerRoom {
  constructor(config) {
    this.id = config.id;
    this.name = config.name;
    this.smallBlind = config.smallBlind || 50;
    this.bigBlind = config.bigBlind || 100;
    this.minBuyIn = config.minBuyIn || 2000;
    this.maxSeats = config.maxSeats || 11;
    this.icon = config.icon || '🎰';
    this.badge = config.badge || 'Bàn Tiêu Chuẩn';
    this.accentColor = config.accentColor || '#3b82f6';
    this.createdAt = new Date();
    this.lastActivity = Date.now();
    this.isCustomRoom = !!config.isCustomRoom;  // Bàn tuỳ chọn: ghế trống hoàn toàn, không bot
    this.ownerId = config.ownerId || null;       // Chủ phòng
    this.gameMode = config.gameMode || 'cash';   // 'cash' | 'tournament' | 'short_deck'
    this.isTournament = this.gameMode === 'tournament' || this.gameMode === 'short_deck';
    this.isLocked = false;                       // Khóa phòng khi giải đấu đang diễn ra
    this.scheduledStartAt = config.scheduledStartAt || null; // ISO string thời gian bắt đầu giải đấu (làm tròn 15 phút)
    this.scheduleTimer = null;

    // userId -> { res, seatIndex, timer, lastChat }
    this.clients = new Map();
    // userId -> timestamp hết hạn cấm (bị kick)
    this.banned = new Map();
    // Danh sách người chơi đăng ký trước cho bàn Tournament (userId -> { id, username, avatar, registeredAt })
    this.registeredPlayers = new Map();

    this.game = new TexasHoldemGame({
      name: this.name,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      minBuyIn: this.minBuyIn,
      maxSeats: this.maxSeats,
      gameMode: this.gameMode,
      speedMultiplier: 1.0
    });
    // Phòng chưa có ai: không chạy ván bot-vs-bot vô ích
    this.game.paused = true;

    if (!this.isCustomRoom) this.initDefaultBots();
    this.bindGameEvents();
    this.initScheduleTimer();
  }

  /** Bộ đếm tự động khởi chạy giải đấu khi đến giờ đã hẹn */
  initScheduleTimer() {
    if (!this.isTournament || !this.scheduledStartAt) return;
    const targetMs = new Date(this.scheduledStartAt).getTime();
    if (!Number.isFinite(targetMs)) {
      this.scheduledStartAt = null;
      return;
    }
    this.scheduleTimer = setInterval(() => {
      if (this.game.destroyed || this.game.tournamentStatus !== 'WAITING_START') {
        clearInterval(this.scheduleTimer);
        this.scheduleTimer = null;
        return;
      }
      if (Date.now() >= targetMs) {
        const totalReady = new Set([
          ...this.registeredPlayers.keys(),
          ...this.game.seats.filter(Boolean).map((p) => p.id)
        ]).size;
        if (totalReady >= 2) {
          clearInterval(this.scheduleTimer);
          this.scheduleTimer = null;
          this.game.log('⏰ Đã đến giờ thi đấu! Giải đấu tự động bắt đầu!', 'win');
          this.startTournament(this.ownerId);
        }
      }
    }, 5000);
    this.scheduleTimer.unref();
  }

  touch() {
    this.lastActivity = Date.now();
  }

  initDefaultBots() {
    const botKeys = Object.keys(BOT_PERSONALITIES);
    // Bàn nhỏ: bot ở ghế 1..n-1. Bàn lớn: 5 bot rải đều quanh bàn (ghế 0 dành cho người đầu tiên)
    const botSeats = this.maxSeats <= 6
      ? Array.from({ length: this.maxSeats - 1 }, (_, i) => i + 1)
      : [2, 4, 6, 8, 10].filter((s) => s < this.maxSeats);

    botSeats.forEach((seat, n) => {
      const key = botKeys[n % botKeys.length];
      const bot = BOT_PERSONALITIES[key];
      this.game.sitPlayer(seat, {
        id: `bot_${seat}`,
        name: bot.name,
        avatar: bot.avatar,
        chips: this.minBuyIn + Math.floor(Math.random() * this.minBuyIn),
        isBot: true,
        personalityKey: key
      });
    });
  }

  bindGameEvents() {
    this.game.on('onStateChange', () => this.broadcastState());
    this.game.on('onDealCard', (data) => this.broadcast('DEAL_CARD', { seatIndex: data.seatIndex }));
    this.game.on('onAction', (data) => {
      this.broadcast('ACTION', {
        seatIndex: data.seatIndex,
        actionType: data.actionType,
        playerName: data.player.name,
        pot: data.pot
      });
    });
    this.game.on('onTimerTick', (tick) => this.broadcast('TIMER_TICK', tick));
    this.game.on('onHandEnd', async (result) => {
      // Lưu thống kê ván đấu & số chip cash game vào Database (MySQL / SQLite)
      try {
        const winnersById = new Map();
        for (const w of (result.winners || [])) {
          if (w.player && w.player.id) {
            winnersById.set(w.player.id, w);
          }
        }
        for (const seat of this.game.seats) {
          if (!seat || seat.isBot) continue;
          const win = winnersById.get(seat.id);
          await db.recordHandOutcome({
            userId: seat.id,
            won: !!win,
            winAmount: win ? win.amount : 0,
            handName: win && win.handResult && win.handResult.type ? win.handResult.type.nameVi : ''
          });
          if (!this.isTournament) {
            await db.updateUserChips(seat.id, seat.chips);
          }
        }
      } catch (e) {
        console.error('DB hand persist error:', e);
      }
      this.broadcast('HAND_END', serializeHandEnd(result));
    });
    this.game.on('onLog', (log) => this.broadcast('LOG', log));
    this.game.on('onBlindLevelUp', (data) => this.broadcast('BLIND_LEVEL_UP', data));
    this.game.on('onTournamentEnd', async (data) => {
      try {
        const tournamentId = await db.saveTournamentResult({ ...data, roomId: this.id });
        this.broadcast('TOURNAMENT_END', { ...data, tournamentId });
      } catch (e) {
        console.error('DB tournament persist error:', e);
        this.broadcast('TOURNAMENT_END', data);
      }
    });
  }

  writeTo(userId, client, type, payload) {
    const res = client.res;
    if (res.writableEnded || res.destroyed) return;
    // Kiểm tra backpressure: nếu buffer ghi của socket phình quá giới hạn (client mất mạng/half-open) -> ngắt ngay tránh tràn RAM
    if (res.writableLength > MAX_SSE_BUFFER_BYTES) {
      try { res.destroy(); } catch (e) { /* ignore */ }
      return;
    }
    try {
      res.write(`data: ${JSON.stringify({ type, payload })}\n\n`);
    } catch (e) {
      try { res.destroy(); } catch (_) { /* ignore */ }
      this.clients.delete(userId);
    }
  }

  broadcast(type, payload = {}) {
    for (const [userId, client] of this.clients.entries()) {
      this.writeTo(userId, client, type, payload);
    }
  }

  /**
   * Gửi state kèm che bài (anti-cheat):
   *  - Luôn thấy bài của chính mình
   *  - Bài người khác chỉ lộ khi ván kết thúc bằng so bài và họ chưa bỏ bài
   *  - Người đã bỏ bài: không ai thấy bài của họ
   */
  broadcastState() {
    if (this.clients.size === 0) return;
    const rawState = this.game.getState();
    const reveal = rawState.showdownReached === true;

    for (const [userId, client] of this.clients.entries()) {
      const mine = client.seatIndex;
      const seats = rawState.seats.map((seat, idx) => {
        if (!seat) return null;
        if (idx === mine) return seat;
        if (reveal && !seat.isFolded) return seat;
        return {
          ...seat,
          holeCards: seat.isFolded ? [] : seat.holeCards.map(() => ({ facedown: true })),
          handResult: null
        };
      });

      this.writeTo(userId, client, 'STATE_CHANGE', {
        ...rawState,
        seats,
        userSeatIndex: mine,
        isOwner: this.ownerId === userId,
        isCustomRoom: this.isCustomRoom,
        isLocked: this.isLocked,
        scheduledStartAt: this.scheduledStartAt,
        registeredPlayers: [...this.registeredPlayers.values()].map((rp) => ({
          ...rp,
          online: this.clients.has(rp.id)
        }))
      });
    }
  }

  isBanned(userId) {
    const until = this.banned.get(userId);
    if (!until) return false;
    if (until < Date.now()) {
      this.banned.delete(userId);
      return false;
    }
    return true;
  }

  /** Đăng ký trước để tham gia bàn giải đấu Tournament */
  registerPlayer(user) {
    if (!this.isTournament) {
      return { success: false, reason: 'Bàn này không phải bàn giải đấu.' };
    }
    if (this.isLocked || this.game.tournamentStatus !== 'WAITING_START') {
      return { success: false, reason: 'Giải đấu đã bắt đầu hoặc đã kết thúc, không thể đăng ký thêm.' };
    }
    if (this.isBanned(user.id)) {
      return { success: false, reason: 'Bạn đang bị tạm chặn tham gia bàn này.' };
    }
    if (this.registeredPlayers.has(user.id)) {
      return { success: true, alreadyRegistered: true, registeredCount: this.registeredPlayers.size };
    }
    if (this.registeredPlayers.size >= this.maxSeats) {
      return { success: false, reason: `Giải đấu đã đủ ${this.maxSeats}/${this.maxSeats} người đăng ký!` };
    }
    this.touch();
    this.registeredPlayers.set(user.id, {
      id: user.id,
      username: user.username,
      avatar: user.avatar || '🤠',
      registeredAt: new Date().toISOString()
    });
    this.game.log(`📝 ${user.username} đã đăng ký tham gia giải đấu (${this.registeredPlayers.size}/${this.maxSeats}).`, 'join');
    this.broadcastState();
    return { success: true, registeredCount: this.registeredPlayers.size };
  }

  /** Hủy đăng ký giải đấu trước khi bắt đầu */
  unregisterPlayer(userId) {
    if (!this.isTournament || this.isLocked || this.game.tournamentStatus !== 'WAITING_START') {
      return { success: false, reason: 'Không thể hủy đăng ký sau khi giải đấu đã bắt đầu.' };
    }
    const existing = this.registeredPlayers.get(userId);
    if (!existing) return { success: true };
    this.registeredPlayers.delete(userId);
    this.game.log(`❌ ${existing.username} đã hủy đăng ký giải đấu.`, 'leave');
    this.broadcastState();
    return { success: true, registeredCount: this.registeredPlayers.size };
  }

  /**
   * Cho người chơi ngồi vào bàn. Trả về seatIndex, -1 nếu bàn đầy, -2 nếu phòng đã khóa (tour đang chạy).
   */
  joinPlayer(user) {
    this.touch();
    if (this.isCustomRoom && !this.ownerId) this.ownerId = user.id;

    // Nếu là bàn giải đấu chưa khóa, tự động đưa vào danh sách đăng ký
    if (this.isTournament && !this.isLocked && !this.registeredPlayers.has(user.id) && this.registeredPlayers.size < this.maxSeats) {
      this.registeredPlayers.set(user.id, {
        id: user.id,
        username: user.username,
        avatar: user.avatar || '🤠',
        registeredAt: new Date().toISOString()
      });
    }

    let seatIndex = this.game.seats.findIndex((p) => p && p.id === user.id);

    if (seatIndex !== -1) {
      const p = this.game.seats[seatIndex];
      p.name = user.username;
      p.avatar = user.avatar;
    } else {
      // Phòng đã khóa trong thời gian diễn ra tour -> từ chối người mới
      if (this.isLocked) return -2;

      // Ưu tiên ghế trống, nếu không còn thì thay thế bot
      seatIndex = this.game.seats.findIndex((p) => !p);
      if (seatIndex === -1) seatIndex = this.game.seats.findIndex((p) => p && p.isBot);
      if (seatIndex === -1) return -1;

      const buyIn = this.isTournament
        ? this.game.initialBigBlind * 100
        : Math.max(this.minBuyIn, Math.min(user.chips || this.minBuyIn, this.minBuyIn * 3));
      if (this.game.seats[seatIndex]) this.game.removePlayer(seatIndex); // bot
      this.game.sitPlayer(seatIndex, {
        id: user.id,
        name: user.username,
        avatar: user.avatar,
        chips: buyIn,
        isBot: false
      });
    }

    this.game.paused = false;
    // Bàn thường tự động chia khi đủ >= 2 người; bàn Tournament chờ Chủ phòng ấn Bắt đầu
    if (!this.isTournament && this.game.stage === STAGES.WAITING && this.game.getActivePlayers().length >= 2) {
      setTimeout(() => {
        if (this.game.stage === STAGES.WAITING && !this.game.paused) this.game.startNewHand();
      }, 1000);
    }
    return seatIndex;
  }

  /**
   * Chủ phòng ấn bắt đầu giải đấu:
   * - Tự động xếp ghế cho tất cả người chơi đã đăng ký trước (kể cả chưa vào bàn / chưa online)
   * - Cấp 100 BB cho mỗi người, khóa phòng và chia ván 1
   */
  startTournament(requestingUserId) {
    if (!this.isTournament) {
      return { success: false, reason: 'Bàn này không phải chế độ giải đấu.' };
    }
    if (this.ownerId !== requestingUserId) {
      return { success: false, reason: 'Chỉ chủ phòng mới có quyền bắt đầu giải đấu.' };
    }
    this.touch();

    // Xếp slot ghế trên bàn cho tất cả player đã đăng ký nhưng chưa vào bàn
    const startStack = this.game.initialBigBlind * 100;
    for (const rp of this.registeredPlayers.values()) {
      const alreadySeated = this.game.seats.some((p) => p && p.id === rp.id);
      if (!alreadySeated) {
        const emptySeat = this.game.seats.findIndex((p) => !p);
        if (emptySeat !== -1) {
          this.game.sitPlayer(emptySeat, {
            id: rp.id,
            name: rp.username,
            avatar: rp.avatar || '🤠',
            chips: startStack,
            isBot: false
          });
        }
      }
    }

    const res = this.game.startTournament();
    if (res.success) {
      this.isLocked = true;
      if (this.scheduleTimer) {
        clearInterval(this.scheduleTimer);
        this.scheduleTimer = null;
      }
      this.broadcastState();
    }
    return res;
  }

  /** Điền bot vào ghế vừa trống (chỉ bàn mặc định) */
  refillBot(seatIndex) {
    if (this.isCustomRoom || this.game.seats[seatIndex]) return;
    const botKeys = Object.keys(BOT_PERSONALITIES);
    const key = botKeys[seatIndex % botKeys.length];
    const bot = BOT_PERSONALITIES[key];
    this.game.sitPlayer(seatIndex, {
      id: `bot_${seatIndex}_${Date.now()}`,
      name: bot.name,
      avatar: bot.avatar,
      chips: this.minBuyIn * 2,
      isBot: true,
      personalityKey: key
    });
  }

  /** Chuyển quyền chủ phòng cho người thật còn lại (nếu chủ cũ đã rời đi) */
  transferOwnership(leftUserId) {
    if (!this.isCustomRoom || this.ownerId !== leftUserId) return;
    const next = [...this.clients.keys()].find((id) => id !== leftUserId);
    if (next) {
      this.ownerId = next;
      const p = this.game.seats.find((s) => s && s.id === next);
      this.game.log(`👑 ${p ? p.name : 'Người chơi'} trở thành chủ phòng mới.`, 'join');
    }
  }

  leavePlayer(userId) {
    const client = this.clients.get(userId);
    if (!client) return;
    clearTimeout(client.timer);
    this.clients.delete(userId);
    this.touch();

    // Trong giải đấu đang chạy: GIỮ NGUYÊN ghế & chip của người chơi để khi đăng nhập lại sẽ vào đúng slot thi đấu
    if (this.isTournament && this.game.tournamentStatus === 'RUNNING') {
      this.broadcastState();
      return;
    }

    const seatIndex = client.seatIndex;
    if (seatIndex !== -1 && this.game.seats[seatIndex] && this.game.seats[seatIndex].id === userId) {
      this.game.removePlayer(seatIndex); // tự động fold nếu đang trong ván
      this.refillBot(seatIndex);
    }

    this.transferOwnership(userId);
    if (this.clients.size === 0) this.game.paused = true;
    this.broadcastState();
  }

  /** Chủ phòng đuổi người chơi (bao gồm cả người đã đăng ký trước khi giải đấu bắt đầu) */
  kickPlayer(requestingUserId, targetUserId) {
    if (!this.isCustomRoom || this.ownerId !== requestingUserId) {
      return { success: false, reason: 'Chỉ chủ phòng mới có quyền đuổi người chơi.' };
    }
    if (targetUserId === requestingUserId) {
      return { success: false, reason: 'Bạn không thể đuổi chính mình.' };
    }
    if (this.isTournament && this.game.tournamentStatus === 'RUNNING') {
      return { success: false, reason: 'Không thể đuổi người chơi khi giải đấu đã bắt đầu.' };
    }

    // Người thật đang kết nối hoặc đang ngồi hoặc đã đăng ký trước trong giải đấu
    const targetClient = this.clients.get(targetUserId);
    const seatIndex = targetClient
      ? targetClient.seatIndex
      : this.game.seats.findIndex((p) => p && p.id === targetUserId);
    const targetPlayer = seatIndex >= 0 ? this.game.seats[seatIndex] : null;
    const regEntry = this.registeredPlayers.get(targetUserId);

    if (!targetPlayer && !regEntry) {
      return { success: false, reason: 'Người chơi này không ở trong phòng hoặc chưa đăng ký.' };
    }

    const targetName = targetPlayer ? targetPlayer.name : regEntry.username;
    this.banned.set(targetUserId, Date.now() + KICK_BAN_MS);
    this.registeredPlayers.delete(targetUserId);

    if (targetClient) {
      clearTimeout(targetClient.timer);
      this.clients.delete(targetUserId);
      try {
        targetClient.res.write(`data: ${JSON.stringify({
          type: 'KICKED',
          payload: { reason: 'Bạn đã bị chủ phòng đuổi ra khỏi phòng!' }
        })}\n\n`);
        targetClient.res.end();
      } catch (e) { /* kết nối đã đóng */ }
    }

    if (seatIndex >= 0 && targetPlayer) {
      this.game.removePlayer(seatIndex);
      this.refillBot(seatIndex);
    }
    this.game.log(`⛔ ${targetName} đã bị chủ phòng đá ra khỏi phòng.`, 'leave');
    this.touch();
    this.broadcastState();
    return { success: true, kickedName: targetName };
  }

  /** Thông tin chi tiết một người chơi (chỉ chủ phòng) */
  getPlayerInfo(targetUserId) {
    const p = this.game.seats.find((s) => s && s.id === targetUserId);
    if (!p) return null;
    return {
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      seatIndex: p.seatIndex,
      chips: p.chips,
      isBot: p.isBot,
      isFolded: p.isFolded,
      isAllIn: p.isAllIn,
      isConnected: this.clients.has(targetUserId)
    };
  }

  handleAction(userId, actionType, targetBetAmount) {
    const client = this.clients.get(userId);
    if (!client || client.seatIndex < 0) return false;
    this.touch();
    return this.game.handleAction(client.seatIndex, actionType, targetBetAmount);
  }

  handleChat(userId, text) {
    const client = this.clients.get(userId);
    if (!client) return false;
    const now = Date.now();
    if (client.lastChat && now - client.lastChat < CHAT_MIN_INTERVAL_MS) return false;
    client.lastChat = now;

    const clean = cleanText(text, 80);
    if (!clean) return false;
    const p = this.game.seats[client.seatIndex];
    const name = p ? p.name : 'Khách';
    this.broadcast('CHAT', { userId, name, text: clean, time: new Date() });
    return true;
  }

  /** Nạp thêm chip: số lượng cố định do server quyết định, không nạp giữa ván và không nạp trong giải đấu */
  handleRebuy(userId) {
    if (this.isTournament) return false;
    const client = this.clients.get(userId);
    if (!client) return false;
    const p = this.game.seats[client.seatIndex];
    if (!p) return false;
    if (ACTIVE_STAGES.has(this.game.stage) && !p.isFolded) return false;
    p.chips += REBUY_AMOUNT;
    db.updateUserChips(userId, p.chips).catch(() => {});
    this.game.log(`${p.name} đã nạp thêm $${REBUY_AMOUNT.toLocaleString()} chips!`, 'win');
    this.broadcastState();
    return true;
  }

  closeAllStreams() {
    for (const client of this.clients.values()) {
      clearTimeout(client.timer);
      try { client.res.end(); } catch (e) { /* ignore */ }
    }
    this.clients.clear();
  }

  destroy() {
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
    }
    this.game.destroy();
    this.closeAllStreams();
  }
}

/**
 * Server-Wide Room Manager
 */
class RoomManager {
  constructor() {
    this.rooms = new Map();
    this.userTokens = new Map(); // userId -> sha256(token) (gắn lần đầu tiên, sau đó phải khớp)
    this.initDefaultRooms();
    this.cleanupTimer = setInterval(() => this.cleanupIdleRooms(), 60 * 1000);
    this.cleanupTimer.unref();
  }

  /**
   * Xác thực người chơi: userId chỉ là định danh công khai, token là bí mật phía client.
   * Lần đầu thấy userId nào thì gắn token đó; về sau phải trùng khớp.
   */
  async authenticate(userId, token) {
    if (typeof userId !== 'string' || typeof token !== 'string') return false;
    if (userId.length < 3 || userId.length > 64 || token.length < 16 || token.length > 128) return false;

    // Ưu tiên xác thực session trong Database (MySQL / SQLite)
    if (await db.verifySession(userId, token)) return true;

    const digest = sha(token);
    const bound = this.userTokens.get(userId);
    if (!bound) {
      if (this.userTokens.size >= MAX_TRACKED_USERS) {
        // Xoá bớt token cũ nhất thay vì khoá cứng người chơi mới vĩnh viễn
        const oldestKey = this.userTokens.keys().next().value;
        if (oldestKey !== undefined) this.userTokens.delete(oldestKey);
      }
      this.userTokens.set(userId, digest);
      return true;
    }
    return crypto.timingSafeEqual(bound, digest);
  }

  initDefaultRooms() {
    const defaults = [
      { id: 'room_novice', name: 'Bàn Tân Thủ (Novice)', icon: '🌱', smallBlind: 10, bigBlind: 20, minBuyIn: 500, maxSeats: 11, badge: 'Dành cho người mới', accentColor: '#10b981' },
      { id: 'room_vegas', name: 'Sòng Bạc Las Vegas', icon: '🎰', smallBlind: 50, bigBlind: 100, minBuyIn: 2000, maxSeats: 11, badge: 'Phổ biến nhất 🔥', accentColor: '#3b82f6' },
      { id: 'room_macau', name: 'Đại Lộ Macau High Roller', icon: '💎', smallBlind: 200, bigBlind: 400, minBuyIn: 10000, maxSeats: 11, badge: 'Cao thủ VIP', accentColor: '#8b5cf6' },
      { id: 'room_masters', name: 'Đấu Trường POkermon Masters', icon: '⚡', smallBlind: 500, bigBlind: 1000, minBuyIn: 25000, maxSeats: 11, badge: 'Huyền Thoại 👑', accentColor: '#f59e0b' }
    ];
    for (const conf of defaults) this.rooms.set(conf.id, new PokerRoom(conf));
  }

  createRoom(data, ownerId) {
    if (this.rooms.size >= MAX_ROOMS) return null;

    const validModes = ['cash', 'tournament', 'short_deck'];
    const gameMode = validModes.includes(data.gameMode) ? data.gameMode : 'cash';
    const isTournament = gameMode === 'tournament' || gameMode === 'short_deck';

    const smallBlind = clampInt(data.smallBlind, 1, 5000, 50);
    const bigBlind = clampInt(data.bigBlind, smallBlind, 10000, smallBlind * 2);
    const id = `room_${crypto.randomBytes(5).toString('hex')}`;

    const modeMeta = gameMode === 'short_deck'
      ? { icon: '🔥', badge: 'Short Deck Tour (36 lá)', accentColor: '#ef4444' }
      : gameMode === 'tournament'
        ? { icon: '🏆', badge: 'Giải Đấu (100 BB)', accentColor: '#f59e0b' }
        : { icon: '🎯', badge: 'Bàn Tùy Chọn', accentColor: '#3b82f6' };

    // Xử lý thời gian bắt đầu giải đấu (làm tròn về bội số 15 phút)
    let scheduledStartAt = null;
    if (isTournament && data.scheduledStartAt) {
      const parsed = new Date(data.scheduledStartAt);
      if (!Number.isNaN(parsed.getTime())) {
        const roundedMs = Math.round(parsed.getTime() / (15 * 60 * 1000)) * (15 * 60 * 1000);
        scheduledStartAt = new Date(roundedMs).toISOString();
      }
    }

    const room = new PokerRoom({
      id,
      name: cleanText(data.name, 40) || (isTournament ? 'Giải Đấu POkermon' : 'Bàn Chơi Tùy Chỉnh'),
      smallBlind,
      bigBlind,
      minBuyIn: isTournament ? 0 : bigBlind * 20, // Giải đấu cấp đều 100 BB khi bắt đầu
      maxSeats: clampInt(data.maxSeats, 2, 11, 11),
      icon: modeMeta.icon,
      badge: modeMeta.badge,
      accentColor: modeMeta.accentColor,
      gameMode,
      scheduledStartAt,
      isCustomRoom: true,
      ownerId
    });
    this.rooms.set(id, room);
    return room;
  }

  getRoom(id) {
    return this.rooms.get(id);
  }

  cleanupIdleRooms() {
    const now = Date.now();
    for (const [id, room] of this.rooms.entries()) {
      // Dọn các mục cấm đã hết hạn
      for (const [bannedId, until] of room.banned.entries()) {
        if (until < now) room.banned.delete(bannedId);
      }
      const hasFutureSchedule = room.scheduledStartAt && new Date(room.scheduledStartAt).getTime() > now;
      if (room.isCustomRoom && room.clients.size === 0 && !hasFutureSchedule && now - room.lastActivity > CUSTOM_ROOM_IDLE_MS) {
        room.destroy();
        this.rooms.delete(id);
      }
    }
  }

  getStats() {
    let players = 0;
    for (const r of this.rooms.values()) players += r.clients.size;
    return { rooms: this.rooms.size, players };
  }

  getAllRoomsSummary(forUserId = null) {
    const list = [];
    for (const r of this.rooms.values()) {
      const isRegistered = !!(forUserId && (r.registeredPlayers.has(forUserId) || r.game.seats.some((s) => s && s.id === forUserId)));
      list.push({
        id: r.id,
        name: r.name,
        icon: r.icon,
        smallBlind: r.smallBlind,
        bigBlind: r.bigBlind,
        minBuyIn: r.minBuyIn,
        maxSeats: r.maxSeats,
        humanCount: r.clients.size,
        activePlayers: r.game.getActivePlayers().length,
        badge: r.badge,
        accentColor: r.accentColor,
        lanUrl: `http://${LAN_IP}:${PORT}`,
        isCustomRoom: r.isCustomRoom,
        gameMode: r.gameMode,
        isTournament: r.isTournament,
        isLocked: r.isLocked,
        tournamentStatus: r.game.tournamentStatus,
        blindLevel: r.game.blindLevel,
        scheduledStartAt: r.scheduledStartAt,
        registeredCount: r.registeredPlayers.size,
        isRegistered
      });
    }
    return list;
  }

  /** Tìm bàn giải đấu đang diễn ra mà userId đã đăng ký/đang có slot để tự động chuyển vào khi đăng nhập */
  findActiveTournamentForUser(userId) {
    if (!userId) return null;
    for (const r of this.rooms.values()) {
      if (r.isTournament && r.game.tournamentStatus === 'RUNNING') {
        const hasSlot = r.registeredPlayers.has(userId) || r.game.seats.some((s) => s && s.id === userId);
        if (hasSlot) {
          return {
            id: r.id,
            name: r.name,
            gameMode: r.gameMode,
            smallBlind: r.smallBlind,
            bigBlind: r.bigBlind
          };
        }
      }
    }
    return null;
  }
}

const roomManager = new RoomManager();

/**
 * Phục vụ file tĩnh: chỉ index.html, /css/**, /js/** và không cho thoát khỏi thư mục dự án
 */
function serveStatic(rawUrl, res) {
  let pathname;
  try {
    pathname = decodeURIComponent(rawUrl);
  } catch (e) {
    res.writeHead(400, SECURITY_HEADERS);
    res.end('Bad Request');
    return;
  }

  if (pathname === '/') pathname = '/index.html';
  const rel = pathname.replace(/^\/+/, '');
  const top = rel.split('/')[0];
  const allowed = rel === 'index.html' || STATIC_DIRS.includes(top);
  const filePath = path.resolve(__dirname, rel);

  if (!allowed || !filePath.startsWith(__dirname + path.sep)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end('404 Not Found');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ...SECURITY_HEADERS
    });
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.writableEnded) res.destroy();
    });
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.pipe(res);
  });
}

/**
 * Main HTTP Server
 */
const server = http.createServer(async (req, res) => {
  try {
  const [rawUrl, queryString] = (req.url || '/').split('?');
  const params = new URLSearchParams(queryString || '');

  // Health check cho ALB / ECS / App Runner
  if (req.method === 'GET' && (rawUrl === '/health' || rawUrl === '/api/health')) {
    sendJson(res, 200, { status: 'ok', dbDriver: db.DB_ACTIVE_DRIVER, uptime: process.uptime(), timestamp: Date.now(), ...roomManager.getStats() });
    return;
  }

  // ==========================================
  // AUTH, USER PROFILE, LEADERBOARD & TOURNAMENT HISTORY (MySQL / SQLite)
  // ==========================================

  // GET /api/auth/captcha - Sinh mã CAPTCHA mới cho đăng nhập
  if (req.method === 'GET' && rawUrl === '/api/auth/captcha') {
    return sendJson(res, 200, { success: true, ...generateCaptcha() });
  }

  // POST /api/auth/register (Yêu cầu mã mời do Admin cấp)
  if (req.method === 'POST' && rawUrl === '/api/auth/register') {
    const data = await parseJsonBody(req);
    if (data === null) return sendJson(res, 413, { success: false, reason: 'Dữ liệu quá lớn.' });
    const result = await db.registerUser({
      username: cleanText(data.username, 18),
      password: data.password,
      avatar: cleanText(data.avatar, 12) || '🤠',
      inviteCode: cleanText(data.inviteCode, 32)
    });
    return sendJson(res, result.success ? 200 : 400, result);
  }

  // POST /api/auth/login (Yêu cầu CAPTCHA + chặn 5 giây nếu nhập sai mật khẩu)
  if (req.method === 'POST' && rawUrl === '/api/auth/login') {
    const data = await parseJsonBody(req);
    if (data === null) return sendJson(res, 413, { success: false, reason: 'Dữ liệu quá lớn.' });
    const ip = getClientIp(req);
    const uname = cleanText(data.username, 18);

    // 1. Kiểm tra khóa 5 giây do vừa nhập sai mật khẩu
    const waitSec = checkLoginLockout(ip, uname);
    if (waitSec > 0) {
      return sendJson(res, 429, {
        success: false,
        retryAfterSec: waitSec,
        reason: `Bạn vừa nhập sai mật khẩu. Vui lòng thử lại sau ${waitSec} giây.`
      });
    }

    // 2. Kiểm tra mã CAPTCHA tự sinh
    if (!verifyCaptcha(data.captchaId, data.captchaCode)) {
      return sendJson(res, 400, {
        success: false,
        captchaInvalid: true,
        reason: 'Mã CAPTCHA không chính xác hoặc đã hết hạn. Vui lòng nhập mã mới!'
      });
    }

    // 3. Kiểm tra tài khoản & mật khẩu
    const result = await db.loginUser({
      username: uname,
      password: data.password
    });
    if (!result.success) {
      const retryAfterSec = triggerLoginLockout(ip, uname);
      return sendJson(res, 401, {
        ...result,
        retryAfterSec,
        reason: `${result.reason} Hệ thống tạm khóa đăng nhập ${retryAfterSec} giây.`
      });
    }
    const activeTournament = roomManager.findActiveTournamentForUser(result.user.id);
    return sendJson(res, 200, { ...result, activeTournament });
  }

  // POST /api/auth/guest - Đã vô hiệu hóa chế độ chơi nhanh dạng khách
  if (req.method === 'POST' && rawUrl === '/api/auth/guest') {
    return sendJson(res, 403, {
      success: false,
      reason: 'Chức năng chơi nhanh dưới dạng khách đã bị tắt. Vui lòng đăng nhập hoặc đăng ký tài khoản bằng mã mời!'
    });
  }

  // GET /api/auth/me?token=...
  if (req.method === 'GET' && rawUrl === '/api/auth/me') {
    const token = params.get('token');
    const user = await db.getUserByToken(token);
    if (!user) return sendJson(res, 401, { success: false, reason: 'Phiên đăng nhập đã hết hạn.' });
    const activeTournament = roomManager.findActiveTournamentForUser(user.id);
    return sendJson(res, 200, { success: true, user, activeTournament });
  }

  // POST /api/auth/update-profile - Cập nhật Họ tên, Email, Ngày sinh, Avatar
  if (req.method === 'POST' && rawUrl === '/api/auth/update-profile') {
    const data = await parseJsonBody(req);
    if (data === null) return sendJson(res, 413, { success: false, reason: 'Dữ liệu quá lớn.' });
    const sessionUser = await db.verifySession(data.userId, data.token);
    if (!sessionUser) return sendJson(res, 401, { success: false, reason: 'Phiên đăng nhập không hợp lệ.' });
    const result = await db.updateUserProfileInfo(sessionUser.id, {
      fullName: cleanText(data.fullName, 80),
      email: cleanText(data.email, 120),
      dateOfBirth: cleanText(data.dateOfBirth, 16),
      avatar: cleanText(data.avatar, 12)
    });
    return sendJson(res, result.success ? 200 : 400, result);
  }

  // POST /api/auth/change-password - Đổi mật khẩu
  if (req.method === 'POST' && rawUrl === '/api/auth/change-password') {
    const data = await parseJsonBody(req);
    if (data === null) return sendJson(res, 413, { success: false, reason: 'Dữ liệu quá lớn.' });
    const sessionUser = await db.verifySession(data.userId, data.token);
    if (!sessionUser) return sendJson(res, 401, { success: false, reason: 'Phiên đăng nhập không hợp lệ.' });
    const result = await db.changeUserPassword(sessionUser.id, {
      currentPassword: data.currentPassword,
      newPassword: data.newPassword
    });
    return sendJson(res, result.success ? 200 : 400, result);
  }

  // ==========================================
  // ADMIN INVITE CODE MANAGEMENT
  // ==========================================
  if (req.method === 'GET' && rawUrl === '/api/admin/invite-codes') {
    const adminUser = await db.verifySession(params.get('userId'), params.get('token'));
    if (!adminUser || adminUser.role !== 'admin') {
      return sendJson(res, 403, { success: false, reason: 'Chỉ tài khoản Admin mới có quyền quản lý mã mời.' });
    }
    const codes = await db.listInviteCodes(50);
    return sendJson(res, 200, { success: true, codes });
  }

  if (req.method === 'POST' && rawUrl === '/api/admin/invite-codes') {
    const data = await parseJsonBody(req);
    if (data === null) return sendJson(res, 413, { success: false, reason: 'Dữ liệu quá lớn.' });
    const adminUser = await db.verifySession(data.userId, data.token);
    if (!adminUser || adminUser.role !== 'admin') {
      return sendJson(res, 403, { success: false, reason: 'Chỉ tài khoản Admin mới có quyền tạo mã mời.' });
    }
    const invite = await db.createInviteCode(adminUser.id, cleanText(data.note, 80));
    return sendJson(res, 200, { success: true, invite });
  }

  if (req.method === 'POST' && rawUrl === '/api/admin/invite-codes/revoke') {
    const data = await parseJsonBody(req);
    if (data === null) return sendJson(res, 413, { success: false, reason: 'Dữ liệu quá lớn.' });
    const adminUser = await db.verifySession(data.userId, data.token);
    if (!adminUser || adminUser.role !== 'admin') {
      return sendJson(res, 403, { success: false, reason: 'Chỉ tài khoản Admin mới có quyền thu hồi mã mời.' });
    }
    const revoked = await db.revokeInviteCode(data.code);
    return sendJson(res, 200, { success: revoked });
  }

  // GET /api/admin/users - Danh sách người chơi (chỉ Admin)
  if (req.method === 'GET' && rawUrl === '/api/admin/users') {
    const adminUser = await db.verifySession(params.get('userId'), params.get('token'));
    if (!adminUser || adminUser.role !== 'admin') {
      return sendJson(res, 403, { success: false, reason: 'Chỉ tài khoản Admin mới có quyền xem danh sách người dùng.' });
    }
    const users = await db.listAllUsers(150);
    return sendJson(res, 200, { success: true, users });
  }

  // POST /api/admin/reset-password - Admin đổi mật khẩu cho tài khoản khác
  if (req.method === 'POST' && rawUrl === '/api/admin/reset-password') {
    const data = await parseJsonBody(req);
    if (data === null) return sendJson(res, 413, { success: false, reason: 'Dữ liệu quá lớn.' });
    const adminUser = await db.verifySession(data.userId, data.token);
    if (!adminUser || adminUser.role !== 'admin') {
      return sendJson(res, 403, { success: false, reason: 'Chỉ tài khoản Admin mới có quyền đổi mật khẩu người dùng khác.' });
    }
    const result = await db.adminResetUserPassword(data.targetUserId, data.newPassword);
    return sendJson(res, result.success ? 200 : 400, result);
  }

  // POST /api/auth/daily-bonus
  if (req.method === 'POST' && rawUrl === '/api/auth/daily-bonus') {
    const data = await parseJsonBody(req);
    if (!data || !(await db.verifySession(data.userId, data.token))) {
      return sendJson(res, 401, { success: false, message: 'Phiên đăng nhập không hợp lệ.' });
    }
    const result = await db.claimDailyBonus(data.userId);
    return sendJson(res, 200, result);
  }

  // POST /api/auth/emergency-chips
  if (req.method === 'POST' && rawUrl === '/api/auth/emergency-chips') {
    const data = await parseJsonBody(req);
    if (!data || !(await db.verifySession(data.userId, data.token))) {
      return sendJson(res, 401, { success: false });
    }
    const chips = await db.addUserChips(data.userId, 5000);
    return sendJson(res, 200, { success: true, chips });
  }

  // GET /api/users/:id/profile - Xem thông tin hồ sơ người chơi
  const profileMatch = rawUrl.match(/^\/api\/users\/([\w-]+)\/profile$/);
  if (req.method === 'GET' && profileMatch) {
    const profile = await db.getUserProfile(profileMatch[1]);
    if (!profile) return sendJson(res, 404, { success: false, reason: 'Không tìm thấy thông tin người chơi.' });
    return sendJson(res, 200, { success: true, profile });
  }

  // GET /api/leaderboard
  if (req.method === 'GET' && rawUrl === '/api/leaderboard') {
    return sendJson(res, 200, { leaderboard: await db.getLeaderboard(10) });
  }

  // GET /api/tournaments - Danh sách giải đấu đã lưu
  if (req.method === 'GET' && rawUrl === '/api/tournaments') {
    const userId = params.get('userId') || null;
    const limit = clampInt(params.get('limit'), 1, 50, 25);
    return sendJson(res, 200, { tournaments: await db.listTournaments({ userId, limit }) });
  }

  // GET /api/rooms
  if (req.method === 'GET' && rawUrl === '/api/rooms') {
    const forUserId = params.get('userId') || null;
    sendJson(res, 200, { rooms: roomManager.getAllRoomsSummary(forUserId), lanIp: LAN_IP, port: PORT });
    return;
  }

  // POST /api/rooms - tạo bàn tuỳ chọn (cần xác thực, người tạo là chủ phòng)
  if (req.method === 'POST' && rawUrl === '/api/rooms') {
    const data = await parseJsonBody(req);
    if (data === null) return sendJson(res, 413, { success: false, reason: 'Dữ liệu quá lớn.' });
    if (!(await roomManager.authenticate(data.userId, data.token))) {
      return sendJson(res, 401, { success: false, reason: 'Phiên đăng nhập không hợp lệ.' });
    }
    const room = roomManager.createRoom(data, data.userId);
    if (!room) return sendJson(res, 429, { success: false, reason: 'Máy chủ đã đạt giới hạn số bàn chơi.' });
    return sendJson(res, 200, { success: true, room: { id: room.id, name: room.name, maxSeats: room.maxSeats } });
  }

  // /api/rooms/:id/:action
  const match = rawUrl.match(/^\/api\/rooms\/([\w-]+)\/([\w-]+)$/);
  if (match) {
    const room = roomManager.getRoom(match[1]);
    const action = match[2];
    if (!room) return sendJson(res, 404, { success: false, reason: 'Không tìm thấy bàn chơi.' });

    // ---- GET stream (Server-Sent Events) ----
    if (req.method === 'GET' && action === 'stream') {
      const userId = params.get('userId');
      const token = params.get('token');
      if (!(await roomManager.authenticate(userId, token))) {
        return sendJson(res, 401, { success: false, reason: 'Phiên đăng nhập không hợp lệ.' });
      }
      if (room.isBanned(userId)) {
        return sendJson(res, 403, { success: false, reason: 'Bạn đã bị chủ phòng đuổi, vui lòng thử lại sau ít phút.' });
      }
      const alreadySeated = room.game.seats.some((p) => p && p.id === userId) || room.registeredPlayers.has(userId);
      if (room.isLocked && !alreadySeated) {
        return sendJson(res, 403, { success: false, reason: 'Phòng đang bị khóa vì giải đấu đang diễn ra!' });
      }

      const username = cleanText(params.get('username'), 18) || 'Khách';
      const avatar = cleanText(params.get('avatar'), 12) || '🤠';
      const chips = clampInt(params.get('chips'), 0, 100000000, 10000);

      // Tắt idle timeout riêng cho kết nối SSE dài hạn
      req.setTimeout(0);
      res.setTimeout(0);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no', // tắt buffer của Nginx cho SSE
        ...SECURITY_HEADERS
      });
      res.on('error', () => {});
      res.write('retry: 2000\n\n');

      const seatIndex = room.joinPlayer({ id: userId, username, avatar, chips });
      if (seatIndex === -2) {
        res.write(`data: ${JSON.stringify({ type: 'ROOM_LOCKED', payload: { reason: 'Phòng đang bị khóa vì giải đấu đang diễn ra!' } })}\n\n`);
        res.end();
        return;
      }
      if (seatIndex === -1) {
        res.write(`data: ${JSON.stringify({ type: 'ROOM_FULL', payload: { reason: 'Bàn chơi đã đầy.' } })}\n\n`);
        res.end();
        return;
      }

      // Cùng tài khoản mở ở nơi khác: ngắt kết nối cũ (client cũ sẽ không tự kết nối lại)
      const previous = room.clients.get(userId);
      if (previous && previous.res !== res) {
        clearTimeout(previous.timer);
        try {
          previous.res.write(`data: ${JSON.stringify({ type: 'REPLACED', payload: { reason: 'Tài khoản này vừa được mở ở một nơi khác.' } })}\n\n`);
          previous.res.end();
        } catch (e) { /* ignore */ }
      }

      const client = { res, seatIndex, timer: null, lastChat: 0 };
      room.clients.set(userId, client);

      res.write(`data: ${JSON.stringify({
        type: 'INIT_CONNECTED',
        payload: { roomId: room.id, seatIndex, userId, lanUrl: `http://${LAN_IP}:${PORT}`, isOwner: room.ownerId === userId, maxSeats: room.maxSeats }
      })}\n\n`);
      room.broadcastState();

      const heartbeat = setInterval(() => {
        if (res.writableEnded || res.destroyed) return clearInterval(heartbeat);
        if (res.writableLength > MAX_SSE_BUFFER_BYTES) {
          clearInterval(heartbeat);
          try { res.destroy(); } catch (e) { /* ignore */ }
          return;
        }
        try { res.write(':ping\n\n'); } catch (e) {
          clearInterval(heartbeat);
          try { res.destroy(); } catch (_) { /* ignore */ }
        }
      }, 15000);

      // Dùng res.on('close') (chuẩn Node.js 18+/22 cho SSE) để bắt đúng thời điểm đóng kết nối
      let closed = false;
      res.on('close', () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        const current = room.clients.get(userId);
        // Chỉ xử lý nếu đây vẫn là kết nối hiện hành của người chơi
        if (current && current.res === res) {
          current.timer = setTimeout(() => {
            const again = room.clients.get(userId);
            if (again && again.res === res) room.leavePlayer(userId);
          }, RECONNECT_GRACE_MS);
        }
      });
      return;
    }

    // ---- Các API POST/GET còn lại đều cần xác thực ----
    if (req.method === 'POST') {
      const data = await parseJsonBody(req);
      if (data === null) return sendJson(res, 413, { success: false, reason: 'Dữ liệu quá lớn.' });
      if (!(await roomManager.authenticate(data.userId, data.token))) {
        return sendJson(res, 401, { success: false, reason: 'Phiên đăng nhập không hợp lệ.' });
      }

      switch (action) {
        case 'action':
          return sendJson(res, 200, { success: room.handleAction(data.userId, data.action, data.amount) });
        case 'leave':
          room.leavePlayer(data.userId);
          return sendJson(res, 200, { success: true });
        case 'rebuy':
          return sendJson(res, 200, { success: room.handleRebuy(data.userId), amount: REBUY_AMOUNT });
        case 'chat':
          return sendJson(res, 200, { success: room.handleChat(data.userId, data.text) });
        case 'kick':
          return sendJson(res, 200, room.kickPlayer(data.userId, data.targetUserId));
        case 'start-tournament':
          return sendJson(res, 200, room.startTournament(data.userId));
        case 'register-tournament': {
          const regUser = await db.verifySession(data.userId, data.token);
          if (!regUser) return sendJson(res, 401, { success: false, reason: 'Phiên đăng nhập không hợp lệ.' });
          return sendJson(res, 200, room.registerPlayer({ id: regUser.id, username: regUser.username, avatar: regUser.avatar }));
        }
        case 'unregister-tournament':
          return sendJson(res, 200, room.unregisterPlayer(data.userId));
        default:
          return sendJson(res, 404, { success: false });
      }
    }

    if (req.method === 'GET' && action === 'player-info') {
      const requester = params.get('requestingUserId');
      if (!(await roomManager.authenticate(requester, params.get('token'))) || room.ownerId !== requester) {
        return sendJson(res, 403, { error: 'Chỉ chủ phòng mới xem được thông tin.' });
      }
      return sendJson(res, 200, { playerInfo: room.getPlayerInfo(params.get('targetUserId')) });
    }

    if (req.method === 'GET' && action === 'hand-history') {
      const limit = clampInt(params.get('limit'), 1, 50, 10);
      return sendJson(res, 200, { history: room.game.handHistory.slice(-limit), total: room.game.handHistory.length });
    }
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    return serveStatic(rawUrl, res);
  }

  res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Method Not Allowed');
  } catch (err) {
    console.error('[HTTP Error]', req.method, req.url, err);
    if (!res.headersSent) {
      sendJson(res, 500, { success: false, reason: 'Lỗi hệ thống máy chủ.' });
    } else if (!res.writableEnded) {
      try { res.end(); } catch (e) { /* ignore */ }
    }
  }
});

// Đồng bộ timeout với Nginx (tránh race condition đóng keep-alive socket gây 502/504)
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 0; // SSE là kết nối dài hạn; body POST đã có BODY_READ_TIMEOUT_MS riêng

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n================================================================`);
  console.log(`♠️  POkermon 2D Texas Hold'em Persistent Multiplayer Server`);
  console.log(`👉 Chơi trên máy này:   http://localhost:${PORT}`);
  console.log(`👉 Chia sẻ bạn bè (LAN): http://${LAN_IP}:${PORT}`);
  console.log(`👉 Health Check:        http://localhost:${PORT}/health`);
  console.log(`🗄️  Database Driver:     ${db.DB_ACTIVE_DRIVER.toUpperCase()}`);
  console.log(`================================================================\n`);
});

// Graceful shutdown cho ECS / App Runner / Docker: đóng các luồng SSE để server.close() hoàn tất
function gracefulShutdown(signal) {
  console.log(`\nReceived ${signal}. Starting graceful shutdown...`);
  for (const room of roomManager.rooms.values()) room.destroy();
  db.closeDb().catch(() => {});
  server.close(() => {
    console.log('HTTP server closed. Exiting process.');
    process.exit(0);
  });
  if (typeof server.closeAllConnections === 'function') {
    server.closeAllConnections();
  }
  setTimeout(() => {
    console.error('Forcefully exiting after timeout.');
    process.exit(1);
  }, 10000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  console.error('[UnhandledRejection]', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[UncaughtException]', err);
});

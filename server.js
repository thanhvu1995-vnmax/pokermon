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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = process.env.PORT || 3000;

// ---------- Cấu hình ----------
const MAX_BODY_BYTES = 16 * 1024;
const MAX_ROOMS = 60;
const MAX_TRACKED_USERS = 50000;
const RECONNECT_GRACE_MS = 20 * 1000;          // chờ F5 / mất mạng ngắn trước khi coi là rời bàn
const CUSTOM_ROOM_IDLE_MS = 10 * 60 * 1000;    // bàn tuỳ chọn bỏ trống quá lâu sẽ bị xoá
const KICK_BAN_MS = 10 * 60 * 1000;            // người bị kick không vào lại ngay được
const CHAT_MIN_INTERVAL_MS = 800;
const REBUY_AMOUNT = 10000;
const ACTIVE_STAGES = new Set([STAGES.DEALING, STAGES.PREFLOP, STAGES.FLOP, STAGES.TURN, STAGES.RIVER]);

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

/** Đọc JSON body có giới hạn kích thước. Trả về null nếu quá lớn. */
function parseJsonBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    let aborted = false;
    req.on('data', (chunk) => {
      if (aborted) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        aborted = true;
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (e) {
        resolve({});
      }
    });
    req.on('error', () => resolve(null));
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

    // userId -> { res, seatIndex, timer, lastChat }
    this.clients = new Map();
    // userId -> timestamp hết hạn cấm (bị kick)
    this.banned = new Map();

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
    this.game.on('onHandEnd', (result) => this.broadcast('HAND_END', serializeHandEnd(result)));
    this.game.on('onLog', (log) => this.broadcast('LOG', log));
    this.game.on('onBlindLevelUp', (data) => this.broadcast('BLIND_LEVEL_UP', data));
    this.game.on('onTournamentEnd', (data) => this.broadcast('TOURNAMENT_END', data));
  }

  writeTo(userId, client, type, payload) {
    const res = client.res;
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(`data: ${JSON.stringify({ type, payload })}\n\n`);
    } catch (e) {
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
        isLocked: this.isLocked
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

  /**
   * Cho người chơi ngồi vào bàn. Trả về seatIndex, -1 nếu bàn đầy, -2 nếu phòng đã khóa (tour đang chạy).
   */
  joinPlayer(user) {
    this.touch();
    if (this.isCustomRoom && !this.ownerId) this.ownerId = user.id;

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

  /** Chủ phòng ấn bắt đầu giải đấu: cấp 100 BB cho mỗi người, khóa phòng và chia ván 1 */
  startTournament(requestingUserId) {
    if (!this.isTournament) {
      return { success: false, reason: 'Bàn này không phải chế độ giải đấu.' };
    }
    if (this.ownerId !== requestingUserId) {
      return { success: false, reason: 'Chỉ chủ phòng mới có quyền bắt đầu giải đấu.' };
    }
    this.touch();
    const res = this.game.startTournament();
    if (res.success) {
      this.isLocked = true;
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

    const seatIndex = client.seatIndex;
    if (seatIndex !== -1 && this.game.seats[seatIndex] && this.game.seats[seatIndex].id === userId) {
      this.game.removePlayer(seatIndex); // tự động fold nếu đang trong ván
      this.refillBot(seatIndex);
    }

    this.transferOwnership(userId);
    if (this.clients.size === 0) this.game.paused = true;
    this.broadcastState();
  }

  /** Chủ phòng đuổi người chơi */
  kickPlayer(requestingUserId, targetUserId) {
    if (!this.isCustomRoom || this.ownerId !== requestingUserId) {
      return { success: false, reason: 'Chỉ chủ phòng mới có quyền đuổi người chơi.' };
    }
    if (targetUserId === requestingUserId) {
      return { success: false, reason: 'Bạn không thể đuổi chính mình.' };
    }

    // Người thật đang kết nối
    const targetClient = this.clients.get(targetUserId);
    const seatIndex = targetClient
      ? targetClient.seatIndex
      : this.game.seats.findIndex((p) => p && p.id === targetUserId);
    const targetPlayer = seatIndex >= 0 ? this.game.seats[seatIndex] : null;

    if (!targetPlayer) {
      return { success: false, reason: 'Người chơi này không ở trong bàn.' };
    }

    const targetName = targetPlayer.name;
    this.banned.set(targetUserId, Date.now() + KICK_BAN_MS);

    if (targetClient) {
      clearTimeout(targetClient.timer);
      this.clients.delete(targetUserId);
      try {
        targetClient.res.write(`data: ${JSON.stringify({
          type: 'KICKED',
          payload: { reason: 'Bạn đã bị chủ phòng đuổi ra khỏi bàn!' }
        })}\n\n`);
        targetClient.res.end();
      } catch (e) { /* kết nối đã đóng */ }
    }

    this.game.removePlayer(seatIndex);
    this.refillBot(seatIndex);
    this.game.log(`⛔ ${targetName} đã bị chủ phòng đuổi ra khỏi bàn.`, 'leave');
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
  authenticate(userId, token) {
    if (typeof userId !== 'string' || typeof token !== 'string') return false;
    if (userId.length < 3 || userId.length > 64 || token.length < 16 || token.length > 128) return false;

    const digest = sha(token);
    const bound = this.userTokens.get(userId);
    if (!bound) {
      if (this.userTokens.size >= MAX_TRACKED_USERS) return false;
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
      if (room.isCustomRoom && room.clients.size === 0 && now - room.lastActivity > CUSTOM_ROOM_IDLE_MS) {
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

  getAllRoomsSummary() {
    const list = [];
    for (const r of this.rooms.values()) {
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
        blindLevel: r.game.blindLevel
      });
    }
    return list;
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
    fs.createReadStream(filePath).pipe(res);
  });
}

/**
 * Main HTTP Server
 */
const server = http.createServer(async (req, res) => {
  const [rawUrl, queryString] = req.url.split('?');
  const params = new URLSearchParams(queryString || '');

  // Health check cho ALB / ECS / App Runner
  if (req.method === 'GET' && (rawUrl === '/health' || rawUrl === '/api/health')) {
    sendJson(res, 200, { status: 'ok', uptime: process.uptime(), timestamp: Date.now(), ...roomManager.getStats() });
    return;
  }

  // GET /api/rooms
  if (req.method === 'GET' && rawUrl === '/api/rooms') {
    sendJson(res, 200, { rooms: roomManager.getAllRoomsSummary(), lanIp: LAN_IP, port: PORT });
    return;
  }

  // POST /api/rooms - tạo bàn tuỳ chọn (cần xác thực, người tạo là chủ phòng)
  if (req.method === 'POST' && rawUrl === '/api/rooms') {
    const data = await parseJsonBody(req);
    if (data === null) return sendJson(res, 413, { success: false, reason: 'Dữ liệu quá lớn.' });
    if (!roomManager.authenticate(data.userId, data.token)) {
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
      if (!roomManager.authenticate(userId, token)) {
        return sendJson(res, 401, { success: false, reason: 'Phiên đăng nhập không hợp lệ.' });
      }
      if (room.isBanned(userId)) {
        return sendJson(res, 403, { success: false, reason: 'Bạn đã bị chủ phòng đuổi, vui lòng thử lại sau ít phút.' });
      }
      const alreadySeated = room.game.seats.some((p) => p && p.id === userId);
      if (room.isLocked && !alreadySeated) {
        return sendJson(res, 403, { success: false, reason: 'Phòng đang bị khóa vì giải đấu đang diễn ra!' });
      }

      const username = cleanText(params.get('username'), 18) || 'Khách';
      const avatar = cleanText(params.get('avatar'), 12) || '🤠';
      const chips = clampInt(params.get('chips'), 0, 100000000, 10000);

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
        try { res.write(':ping\n\n'); } catch (e) { clearInterval(heartbeat); }
      }, 15000);

      req.on('close', () => {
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
      if (!roomManager.authenticate(data.userId, data.token)) {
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
        default:
          return sendJson(res, 404, { success: false });
      }
    }

    if (req.method === 'GET' && action === 'player-info') {
      const requester = params.get('requestingUserId');
      if (!roomManager.authenticate(requester, params.get('token')) || room.ownerId !== requester) {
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
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n================================================================`);
  console.log(`♠️  POkermon 2D Texas Hold'em Persistent Multiplayer Server`);
  console.log(`👉 Chơi trên máy này:   http://localhost:${PORT}`);
  console.log(`👉 Chia sẻ bạn bè (LAN): http://${LAN_IP}:${PORT}`);
  console.log(`👉 Health Check:        http://localhost:${PORT}/health`);
  console.log(`================================================================\n`);
});

// Graceful shutdown cho ECS / App Runner / Docker: đóng các luồng SSE để server.close() hoàn tất
function gracefulShutdown(signal) {
  console.log(`\nReceived ${signal}. Starting graceful shutdown...`);
  for (const room of roomManager.rooms.values()) room.destroy();
  server.close(() => {
    console.log('HTTP server closed. Exiting process.');
    process.exit(0);
  });
  setTimeout(() => {
    console.error('Forcefully exiting after timeout.');
    process.exit(1);
  }, 10000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

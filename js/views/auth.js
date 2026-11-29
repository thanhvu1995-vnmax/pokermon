/**
 * auth.js - User Authentication & Session Management backed by SQLite API
 */

export const AVATARS = [
  { id: 'cowboy', emoji: '🤠', name: 'Cao Bồi Viễn Tây' },
  { id: 'king', emoji: '👑', name: 'Đế Vương Casino' },
  { id: 'ninja', emoji: '🥷', name: 'Ninja Ẩn Thân' },
  { id: 'wizard', emoji: '🧙‍♂️', name: 'Pháp Sư Tố Bài' },
  { id: 'fox', emoji: '🦊', name: 'Hồ Ly Lém Lỉnh' },
  { id: 'robot', emoji: '🤖', name: 'Cyborg Tính Toán' },
  { id: 'lion', emoji: '🦁', name: 'Chúa Sơn Lâm' },
  { id: 'cat', emoji: '🐱', name: 'Mèo Thần Tài' }
];

const STORAGE_KEY = 'pokermon_session_v2';

export class AuthManager {
  constructor() {
    this.currentUser = this.loadLocalSession();
  }

  loadLocalSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.id && parsed.token) return parsed;
      }
    } catch (e) {
      console.warn('Cannot load session', e);
    }
    return null;
  }

  saveUser(user) {
    this.currentUser = user;
    try {
      if (user) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch (e) {
      console.warn('Cannot save session', e);
    }
  }

  /** Làm mới thông tin người chơi từ SQLite bằng token đã lưu */
  async restoreSession() {
    if (!this.currentUser || !this.currentUser.token) return null;
    try {
      const res = await fetch(`/api/auth/me?token=${encodeURIComponent(this.currentUser.token)}`);
      if (res.ok) {
        const data = await res.json();
        if (data.success && data.user) {
          const merged = { ...data.user, token: this.currentUser.token };
          this.saveUser(merged);
          return merged;
        }
      }
    } catch (e) {
      console.warn('Could not refresh session from server', e);
      return this.currentUser;
    }
    this.saveUser(null);
    return null;
  }

  async fetchCaptcha() {
    const res = await fetch('/api/auth/captcha');
    const data = await res.json().catch(() => ({ success: false }));
    return data;
  }

  async register(username, password, avatarEmoji = '🤠', inviteCode = '') {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, avatar: avatarEmoji, inviteCode })
    });
    const data = await res.json().catch(() => ({ success: false, reason: 'Lỗi kết nối máy chủ.' }));
    if (res.ok && data.success) {
      const sessionUser = { ...data.user, token: data.token };
      this.saveUser(sessionUser);
      return { success: true, user: sessionUser };
    }
    return { success: false, reason: data.reason || 'Đăng ký thất bại.' };
  }

  async login(username, password, captchaId = '', captchaCode = '') {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, captchaId, captchaCode })
    });
    const data = await res.json().catch(() => ({ success: false, reason: 'Lỗi kết nối máy chủ.' }));
    if (res.ok && data.success) {
      const sessionUser = { ...data.user, token: data.token };
      this.saveUser(sessionUser);
      return { success: true, user: sessionUser };
    }
    return {
      success: false,
      reason: data.reason || 'Đăng nhập thất bại.',
      retryAfterSec: data.retryAfterSec || 0,
      captchaInvalid: !!data.captchaInvalid
    };
  }

  async quickGuestLogin() {
    const randomAvatar = AVATARS[Math.floor(Math.random() * AVATARS.length)].emoji;
    const res = await fetch('/api/auth/guest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ avatar: randomAvatar })
    });
    const data = await res.json().catch(() => ({ success: false, reason: 'Lỗi kết nối máy chủ.' }));
    if (res.ok && data.success) {
      const sessionUser = { ...data.user, token: data.token };
      this.saveUser(sessionUser);
      return { success: true, user: sessionUser };
    }
    return { success: false, reason: data.reason || 'Không thể tạo tài khoản khách.' };
  }

  logout() {
    this.saveUser(null);
  }

  updateChips(delta) {
    if (!this.currentUser) return;
    this.currentUser.chips = Math.max(0, (this.currentUser.chips || 0) + delta);
    this.saveUser(this.currentUser);
    return this.currentUser.chips;
  }

  recordHandResult({ won, winAmount = 0, handName = '' }) {
    if (!this.currentUser) return;
    const s = this.currentUser.stats || (this.currentUser.stats = {});
    s.handsPlayed = (s.handsPlayed || 0) + 1;
    if (won) {
      s.handsWon = (s.handsWon || 0) + 1;
      s.totalEarnings = (s.totalEarnings || 0) + winAmount;
      if (winAmount > (s.biggestPotWon || 0)) s.biggestPotWon = winAmount;
      if (handName) s.bestHand = handName;
    }
    this.saveUser(this.currentUser);
  }

  async claimDailyBonus() {
    if (!this.currentUser) return { success: false, message: 'Chưa đăng nhập' };
    try {
      const res = await fetch('/api/auth/daily-bonus', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: this.currentUser.id, token: this.currentUser.token })
      });
      const data = await res.json();
      if (data.success && data.user) {
        this.saveUser({ ...data.user, token: this.currentUser.token });
      }
      return data;
    } catch (e) {
      return { success: false, message: 'Không thể kết nối máy chủ.' };
    }
  }

  async addEmergencyChips() {
    if (!this.currentUser) return;
    try {
      const res = await fetch('/api/auth/emergency-chips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: this.currentUser.id, token: this.currentUser.token })
      });
      const data = await res.json();
      if (data.success) {
        this.currentUser.chips = data.chips;
        this.saveUser(this.currentUser);
      }
    } catch (e) {
      this.currentUser.chips += 5000;
      this.saveUser(this.currentUser);
    }
    return this.currentUser.chips;
  }
}

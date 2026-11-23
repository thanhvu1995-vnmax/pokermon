/**
 * auth.js - User Authentication, Profile and Local Storage Management
 */

import { randomHex } from '../utils.js';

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

const STORAGE_KEY = 'pokermon_user_profile';

export class AuthManager {
  constructor() {
    this.currentUser = this.loadUser();
  }

  loadUser() {
    try {
      const data = localStorage.getItem(STORAGE_KEY);
      if (data) {
        const user = JSON.parse(data);
        // Hồ sơ cũ chưa có token bí mật -> cấp mới để xác thực với server
        if (user && !user.token) {
          user.token = randomHex(24);
          localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
        }
        return user;
      }
    } catch (e) {
      console.warn('Cannot load user profile', e);
    }
    return null;
  }

  saveUser(user) {
    this.currentUser = user;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
    } catch (e) {
      console.warn('Cannot save user profile', e);
    }
  }

  login(username, avatarEmoji = '🤠', password = '') {
    const trimmed = (username || '').trim() || 'Người chơi VIP';
    let user = this.loadUser();

    if (!user || user.username !== trimmed) {
      user = {
        id: `user_${randomHex(8)}`,
        token: randomHex(24), // bí mật phía client, server dùng để xác thực mọi thao tác
        username: trimmed,
        avatar: avatarEmoji,
        chips: 10000,
        createdAt: new Date().toISOString(),
        lastDailyBonus: null,
        stats: {
          handsPlayed: 0,
          handsWon: 0,
          totalEarnings: 0,
          biggestPotWon: 0,
          bestHand: 'Chưa có'
        }
      };
    } else {
      user.avatar = avatarEmoji;
    }

    this.saveUser(user);
    return user;
  }

  quickGuestLogin() {
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const randomAvatar = AVATARS[Math.floor(Math.random() * AVATARS.length)].emoji;
    return this.login(`Khách_${randomSuffix}`, randomAvatar);
  }

  logout() {
    // We can keep data or clear session
    this.currentUser = null;
  }

  updateChips(delta) {
    if (!this.currentUser) return;
    this.currentUser.chips = Math.max(0, this.currentUser.chips + delta);
    this.saveUser(this.currentUser);
    return this.currentUser.chips;
  }

  recordHandResult({ won, winAmount = 0, handName = '' }) {
    if (!this.currentUser) return;
    const s = this.currentUser.stats;
    s.handsPlayed = (s.handsPlayed || 0) + 1;
    if (won) {
      s.handsWon = (s.handsWon || 0) + 1;
      s.totalEarnings = (s.totalEarnings || 0) + winAmount;
      if (winAmount > (s.biggestPotWon || 0)) {
        s.biggestPotWon = winAmount;
      }
      if (handName) {
        s.bestHand = handName;
      }
    }
    this.saveUser(this.currentUser);
  }

  claimDailyBonus() {
    if (!this.currentUser) return { success: false, message: 'Chưa đăng nhập' };
    const now = Date.now();
    const oneDay = 24 * 60 * 60 * 1000;
    const last = this.currentUser.lastDailyBonus ? new Date(this.currentUser.lastDailyBonus).getTime() : 0;

    if (now - last < oneDay && this.currentUser.chips > 500) {
      const waitHours = Math.ceil((oneDay - (now - last)) / (60 * 60 * 1000));
      return {
        success: false,
        message: `Bạn đã nhận thưởng hôm nay! Quay lại sau ${waitHours} giờ.`
      };
    }

    const bonusAmount = 5000;
    this.currentUser.chips += bonusAmount;
    this.currentUser.lastDailyBonus = new Date().toISOString();
    this.saveUser(this.currentUser);

    return {
      success: true,
      amount: bonusAmount,
      message: `Chúc mừng! Bạn đã nhận $${bonusAmount.toLocaleString()} chips thưởng hàng ngày!`
    };
  }

  addEmergencyChips() {
    if (!this.currentUser) return;
    this.currentUser.chips += 5000;
    this.saveUser(this.currentUser);
    return this.currentUser.chips;
  }
}

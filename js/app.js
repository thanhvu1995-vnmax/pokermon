/**
 * app.js - Main Application Orchestrator & View Switcher
 * Connects to persistent multiplayer server sessions via SSE & REST
 */

import { AuthManager, AVATARS } from './views/auth.js';
import { DEFAULT_ROOMS, LEADERBOARD_DATA } from './views/lobby.js';
import { TableUI } from './views/table-ui.js';
import { sound } from './audio.js';
import { escapeHtml, showToast } from './utils.js';

class App {
  constructor() {
    this.auth = new AuthManager();
    this.currentView = 'LOGIN'; // 'LOGIN' | 'LOBBY' | 'TABLE'
    this.tableUI = null;
    this.eventSource = null;
    this.currentRoomId = null;
    this.lanUrl = window.location.origin;
    this.selectedAvatar = '🤠';
    // Link mời dạng /?room=<id>: tự vào bàn sau khi đăng nhập
    this.pendingRoomId = new URLSearchParams(window.location.search).get('room');

    this.initDOM();
    this.bindGlobalEvents();
    this.fetchServerInfo();
    this.checkInitialSession();
  }

  initDOM() {
    this.appRoot = document.getElementById('app-root');
  }

  bindGlobalEvents() {
    // Enable audio on first user gesture anywhere
    window.addEventListener('click', () => sound.init(), { once: true });
    window.addEventListener('touchstart', () => sound.init(), { once: true });
  }

  /**
   * Link chia sẻ: khi chạy trên localhost thì dùng IP LAN để bạn bè cùng Wi-Fi truy cập được,
   * còn khi đã triển khai (domain / AWS) thì phải dùng đúng địa chỉ đang truy cập.
   */
  resolveShareBase(serverLanUrl) {
    const host = window.location.hostname;
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    return isLocal && serverLanUrl ? serverLanUrl : window.location.origin;
  }

  async fetchServerInfo() {
    try {
      const res = await fetch('/api/rooms');
      if (res.ok) {
        const data = await res.json();
        if (data.lanIp) {
          this.lanUrl = this.resolveShareBase(`http://${data.lanIp}:${data.port || 3000}`);
        }
      }
    } catch (e) {
      console.warn('Could not fetch server LAN IP', e);
    }
  }

  async checkInitialSession() {
    const user = await this.auth.restoreSession();
    if (user) {
      if (this.auth.activeTournament) {
        const t = this.auth.activeTournament;
        showToast(`🏆 Giải đấu "${t.name}" đang diễn ra! Tự động đưa bạn vào bàn thi đấu...`, 'ok', 4200);
        this.joinPersistentTable(t.id, t);
      } else {
        this.showLobbyView();
      }
    } else {
      this.showLoginView();
    }
  }

  // ==========================================
  // VIEW 1: TRANG ĐĂNG NHẬP & ĐĂNG KÝ (SQLite)
  // ==========================================
  showLoginView(initialTab = 'login') {
    this.currentView = 'LOGIN';
    this.closeCurrentRoom();
    this.authTab = initialTab;

    this.appRoot.innerHTML = `
      <div class="screen-wrapper login-screen">
        <div class="login-bg-overlay"></div>
        <div class="login-card glass-panel">
          <div class="brand-header">
            <div class="brand-badge">POKER MULTIPLAYER 2D</div>
            <h1 class="brand-title">POkermon Hold'em</h1>
            <p class="brand-subtitle">Đăng nhập để lưu hồ sơ, thành tích & lịch sử giải đấu</p>
          </div>

          <div class="auth-tabs" role="tablist">
            <button type="button" class="auth-tab-btn ${this.authTab === 'login' ? 'active' : ''}" data-tab="login">🔑 Đăng Nhập</button>
            <button type="button" class="auth-tab-btn ${this.authTab === 'register' ? 'active' : ''}" data-tab="register">✨ Đăng Ký Mới</button>
          </div>

          <form id="login-form" class="login-form">
            <div class="form-group">
              <label for="input-username">Tên tài khoản:</label>
              <div class="input-wrapper">
                <span class="input-icon">👤</span>
                <input type="text" id="input-username" placeholder="Nhập tên tài khoản (2-18 ký tự)..." maxlength="18" required autocomplete="username">
              </div>
            </div>

            <div class="form-group">
              <label for="input-password">Mật khẩu:</label>
              <div class="input-wrapper">
                <span class="input-icon">🔒</span>
                <input type="password" id="input-password" placeholder="Nhập mật khẩu (tối thiểu 4 ký tự)..." minlength="4" maxlength="64" required autocomplete="${this.authTab === 'login' ? 'current-password' : 'new-password'}">
              </div>
            </div>

            <div class="form-group" id="register-confirm-password-group" style="display: ${this.authTab === 'register' ? 'block' : 'none'};">
              <label for="input-confirm-password">Nhập lại mật khẩu:</label>
              <div class="input-wrapper">
                <span class="input-icon">🔐</span>
                <input type="password" id="input-confirm-password" placeholder="Nhập lại mật khẩu để xác nhận..." minlength="4" maxlength="64" ${this.authTab === 'register' ? 'required' : ''} autocomplete="new-password">
              </div>
            </div>

            <div class="form-group" id="login-captcha-group" style="display: ${this.authTab === 'login' ? 'block' : 'none'};">
              <label for="input-captcha">Mã xác thực (CAPTCHA):</label>
              <div class="captcha-row">
                <div class="captcha-img-box">
                  <img id="captcha-img" alt="Mã CAPTCHA" src="" />
                </div>
                <button type="button" id="btn-refresh-captcha" class="btn-refresh-captcha" title="Tạo mã CAPTCHA mới">🔄 Đổi mã</button>
              </div>
              <div class="input-wrapper" style="margin-top: 8px;">
                <span class="input-icon">🛡️</span>
                <input type="text" id="input-captcha" placeholder="Nhập 5 ký tự trong ảnh..." maxlength="8" autocomplete="off" ${this.authTab === 'login' ? 'required' : ''} style="text-transform: uppercase; letter-spacing: 2px;">
              </div>
            </div>

            <div class="form-group" id="register-invite-group" style="display: ${this.authTab === 'register' ? 'block' : 'none'};">
              <label for="input-invite-code">Mã mời từ Admin (Bắt buộc):</label>
              <div class="input-wrapper">
                <span class="input-icon">🎫</span>
                <input type="text" id="input-invite-code" placeholder="Nhập mã mời (VD: PKM-A1B2-C3D4)..." maxlength="32" autocomplete="off" ${this.authTab === 'register' ? 'required' : ''} style="text-transform: uppercase; letter-spacing: 1px;">
              </div>
            </div>

            <div class="form-group" id="register-avatar-group" style="display: ${this.authTab === 'register' ? 'block' : 'none'};">
              <label>Chọn hình đại diện (Avatar):</label>
              <div class="avatar-selector-grid" id="avatar-grid">
                ${AVATARS.map((av) => `
                  <button type="button" class="avatar-opt-btn ${av.emoji === this.selectedAvatar ? 'selected' : ''}" data-emoji="${av.emoji}" title="${av.name}">
                    <span class="opt-emoji">${av.emoji}</span>
                    <span class="opt-name">${av.name}</span>
                  </button>
                `).join('')}
              </div>
            </div>

            <div class="starting-chips-badge" id="register-bonus-badge" style="display: ${this.authTab === 'register' ? 'flex' : 'none'};">
              <span class="icon">🎁</span>
              <span>Tặng ngay <strong>$10,000 chips</strong> khi đăng ký tài khoản mới!</span>
            </div>

            <div class="login-actions">
              <button type="submit" class="btn-primary btn-login-submit" id="btn-auth-submit">
                <span id="auth-submit-label">${this.authTab === 'login' ? 'ĐĂNG NHẬP' : 'TẠO TÀI KHOẢN & VÀO SẢNH'}</span>
                <span class="arrow">➜</span>
              </button>
            </div>
          </form>

          <footer class="login-footer">
            <span>Lưu trữ dữ liệu người chơi & lịch sử giải đấu trên MySQL Database</span>
          </footer>
        </div>
      </div>
    `;

    // CAPTCHA loader & refresh
    this.currentCaptchaId = '';
    const captchaImg = this.appRoot.querySelector('#captcha-img');
    const captchaInput = this.appRoot.querySelector('#input-captcha');
    const inviteInput = this.appRoot.querySelector('#input-invite-code');
    const loadCaptcha = async () => {
      const cap = await this.auth.fetchCaptcha();
      if (cap && cap.success) {
        this.currentCaptchaId = cap.captchaId;
        if (captchaImg) captchaImg.src = cap.imageDataUrl;
        if (captchaInput) captchaInput.value = '';
      }
    };
    loadCaptcha();
    this.appRoot.querySelector('#btn-refresh-captcha').addEventListener('click', () => {
      sound.playChipClick();
      loadCaptcha();
    });

    // Lockout countdown helper (5s khi nhập sai mật khẩu)
    let lockTimer = null;
    const startLockoutCountdown = (seconds) => {
      const submitBtn = this.appRoot.querySelector('#btn-auth-submit');
      const labelEl = this.appRoot.querySelector('#auth-submit-label');
      if (!submitBtn || !labelEl) return;
      if (lockTimer) clearInterval(lockTimer);
      let left = seconds;
      submitBtn.disabled = true;
      labelEl.textContent = `⏳ THỬ LẠI SAU ${left}s...`;
      lockTimer = setInterval(() => {
        left--;
        if (left <= 0) {
          clearInterval(lockTimer);
          lockTimer = null;
          submitBtn.disabled = false;
          labelEl.textContent = this.authTab === 'register' ? 'TẠO TÀI KHOẢN & VÀO SẢNH' : 'ĐĂNG NHẬP';
          loadCaptcha();
        } else {
          labelEl.textContent = `⏳ THỬ LẠI SAU ${left}s...`;
        }
      }, 1000);
    };

    // Tab switching
    const tabBtns = this.appRoot.querySelectorAll('.auth-tab-btn');
    const captchaGroup = this.appRoot.querySelector('#login-captcha-group');
    const confirmPwGroup = this.appRoot.querySelector('#register-confirm-password-group');
    const confirmPwInput = this.appRoot.querySelector('#input-confirm-password');
    const inviteGroup = this.appRoot.querySelector('#register-invite-group');
    const avatarGroup = this.appRoot.querySelector('#register-avatar-group');
    const bonusBadge = this.appRoot.querySelector('#register-bonus-badge');
    const submitLabel = this.appRoot.querySelector('#auth-submit-label');
    tabBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.authTab = btn.dataset.tab;
        tabBtns.forEach((b) => b.classList.toggle('active', b === btn));
        const isReg = this.authTab === 'register';
        captchaGroup.style.display = isReg ? 'none' : 'block';
        if (confirmPwGroup) confirmPwGroup.style.display = isReg ? 'block' : 'none';
        inviteGroup.style.display = isReg ? 'block' : 'none';
        avatarGroup.style.display = isReg ? 'block' : 'none';
        bonusBadge.style.display = isReg ? 'flex' : 'none';
        if (captchaInput) captchaInput.required = !isReg;
        if (confirmPwInput) {
          confirmPwInput.required = isReg;
          if (!isReg) confirmPwInput.value = '';
        }
        if (inviteInput) inviteInput.required = isReg;
        if (!lockTimer) {
          submitLabel.textContent = isReg ? 'TẠO TÀI KHOẢN & VÀO SẢNH' : 'ĐĂNG NHẬP';
        }
        if (!isReg) loadCaptcha();
      });
    });

    // Avatar selector clicks
    const avatarButtons = this.appRoot.querySelectorAll('.avatar-opt-btn');
    avatarButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        avatarButtons.forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        this.selectedAvatar = btn.dataset.emoji;
        sound.playChipClick();
      });
    });

    // Login / Register submit
    this.appRoot.querySelector('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (lockTimer) return;
      const username = this.appRoot.querySelector('#input-username').value;
      const password = this.appRoot.querySelector('#input-password').value;
      if (this.authTab === 'register') {
        const confirmPw = confirmPwInput ? confirmPwInput.value : '';
        if (password !== confirmPw) {
          showToast('Mật khẩu nhập lại không khớp! Vui lòng kiểm tra lại.', 'warn', 3800);
          if (confirmPwInput) confirmPwInput.focus();
          return;
        }
      }
      const submitBtn = this.appRoot.querySelector('#btn-auth-submit');
      submitBtn.disabled = true;

      const res = this.authTab === 'register'
        ? await this.auth.register(username, password, this.selectedAvatar, inviteInput ? inviteInput.value : '')
        : await this.auth.login(username, password, this.currentCaptchaId, captchaInput ? captchaInput.value : '');

      if (res.success) {
        sound.playWinFanfare();
        if (res.activeTournament) {
          showToast(`🏆 Giải đấu "${res.activeTournament.name}" đã bắt đầu! Chuyển thẳng vào bàn thi đấu...`, 'ok', 4500);
          this.joinPersistentTable(res.activeTournament.id, res.activeTournament);
        } else {
          showToast(this.authTab === 'register' ? `🎉 Chào mừng ${res.user.username}!` : `👋 Chào mừng trở lại, ${res.user.username}!`, 'ok');
          this.showLobbyView();
        }
      } else {
        showToast(res.reason || 'Đăng nhập thất bại.', 'warn', 4200);
        if (res.retryAfterSec && res.retryAfterSec > 0) {
          startLockoutCountdown(res.retryAfterSec);
        } else {
          submitBtn.disabled = false;
          if (this.authTab === 'login') {
            loadCaptcha();
            if (captchaInput) captchaInput.focus();
          }
        }
      }
    });
  }

  // ==========================================
  // VIEW 2: SẢNH CHỜ (LOBBY VIEW)
  // ==========================================
  async showLobbyView() {
    this.currentView = 'LOBBY';
    this.closeCurrentRoom();
    // Refresh user stats & chips from SQLite
    await this.auth.restoreSession();
    const user = this.auth.currentUser;
    if (!user) return this.showLoginView();

    let rooms = DEFAULT_ROOMS;
    let leaderboard = LEADERBOARD_DATA;
    try {
      const [roomsRes, lbRes] = await Promise.all([
        fetch(`/api/rooms?userId=${encodeURIComponent(user.id)}`),
        fetch('/api/leaderboard')
      ]);
      if (roomsRes.ok) {
        const data = await roomsRes.json();
        if (data.rooms && data.rooms.length > 0) rooms = data.rooms;
      }
      if (lbRes.ok) {
        const lbData = await lbRes.json();
        if (lbData.leaderboard && lbData.leaderboard.length > 0) leaderboard = lbData.leaderboard;
      }
    } catch (e) {
      console.warn('Using default rooms/leaderboard list', e);
    }

    this.appRoot.innerHTML = `
      <div class="screen-wrapper lobby-screen">
        <!-- Top Navigation Bar -->
        <header class="lobby-header">
          <div class="brand-zone">
            <span class="brand-icon">♠️</span>
            <div>
              <h2 class="brand-title">POkermon Sảnh Chờ</h2>
              <span class="brand-tagline">Texas Hold'em 2D Persistent Arena</span>
            </div>
          </div>

          <div class="user-profile-bar glass-panel">
            <div class="user-avatar-badge">${user.avatar}</div>
            <div class="user-meta">
              <span class="user-name">${escapeHtml(user.username)}</span>
              <div class="user-chips-row">
                <span class="chip-coin">💰</span>
                <span class="user-chips" id="lobby-user-chips">$${user.chips.toLocaleString()}</span>
              </div>
            </div>
            ${user.role === 'admin' ? `
              <button id="btn-admin-invites" class="btn-admin-invites" title="Quản trị Admin: Cấp mã mời & đổi mật khẩu user">
                <span>🛡️</span> Quản Trị
              </button>
            ` : ''}
            <button id="btn-my-profile" class="btn-logout" title="Xem hồ sơ người chơi">
              <span>👤 Hồ Sơ</span>
            </button>
            <button id="btn-account-settings" class="btn-logout" title="Thay đổi thông tin & mật khẩu">
              <span>⚙️ Tài Khoản</span>
            </button>
            <button id="btn-daily-bonus" class="btn-bonus" title="Nhận thưởng hàng ngày">
              <span>🎁</span> Nhận Thưởng
            </button>
            <button id="btn-logout" class="btn-logout" title="Đăng xuất">
              <span>Đăng Xuất</span>
            </button>
          </div>
        </header>

        <!-- Share Invite Banner for Friends -->
        <div class="lobby-invite-banner glass-panel">
          <div class="banner-left">
            <span class="banner-icon">🌐</span>
            <div class="banner-desc">
              <strong>Mời bạn bè cùng tham gia:</strong>
              <span>Bạn bè có thể kết nối từ máy khác hoặc mở thêm tab trình duyệt tại địa chỉ:</span>
            </div>
          </div>
          <div class="banner-right">
            <code class="invite-url-code" id="lan-url-display">${this.lanUrl}</code>
            <button id="btn-copy-invite" class="btn-primary btn-copy-small">Sao Chép Link</button>
          </div>
        </div>

        <!-- Main Lobby Content -->
        <main class="lobby-main-content">
          <!-- Left Column: Tables & Quick Play -->
          <section class="lobby-left-col">
            <div class="rooms-header-row">
              <div class="section-title-wrap">
                <h3 class="section-title">Danh Sách Bàn Chơi Trực Tuyến</h3>
                <p class="section-subtitle">Phiên bàn chơi được lưu giữ trên máy chủ để bạn bè cùng tham gia</p>
              </div>
              <div class="rooms-actions">
                <button id="btn-quick-play" class="btn-action-primary">
                  <span>⚡ CHƠI NGAY</span>
                </button>
                <button id="btn-create-table" class="btn-action-secondary">
                  <span>+ Tạo Bàn Riêng</span>
                </button>
                <button id="btn-tour-history" class="btn-action-secondary">
                  <span>🏆 Lịch Sử Giải Đấu</span>
                </button>
              </div>
            </div>

            <!-- Rooms Grid -->
            <div class="rooms-grid">
              ${rooms.map(room => {
                const locked = !!room.isLocked;
                const isTour = !!room.isTournament;
                const isReg = !!room.isRegistered;
                const regCount = room.registeredCount ?? 0;
                const cantAfford = !isTour && user.chips < room.minBuyIn;

                let actionsHtml = '';
                if (isTour && !locked) {
                  actionsHtml = `
                    <div class="tour-card-actions">
                      ${isReg
                        ? `<button class="btn-unregister-tour" data-room-id="${room.id}">✅ Đã Đăng Ký (Hủy)</button>`
                        : `<button class="btn-register-tour" data-room-id="${room.id}">📝 Đăng Ký Giải Đấu</button>`
                      }
                      <button class="btn-join-room btn-join-room-secondary" data-room-id="${room.id}">🚪 Vào Phòng Chờ</button>
                    </div>`;
                } else if (isTour && locked && isReg) {
                  actionsHtml = `
                    <button class="btn-join-room" data-room-id="${room.id}">
                      🏆 Vào Bàn Thi Đấu Ngay ➜
                    </button>`;
                } else {
                  const btnDisabled = locked || cantAfford;
                  const btnLabel = locked
                    ? '🔒 Đang Thi Đấu (Đã Khóa)'
                    : (cantAfford ? 'Không đủ chip' : 'Tham Gia Bàn ➜');
                  actionsHtml = `
                    <button class="btn-join-room ${btnDisabled ? 'disabled' : ''}" data-room-id="${room.id}" ${locked ? 'disabled' : ''}>
                      ${btnLabel}
                    </button>`;
                }

                return `
                <div class="room-card glass-panel" data-room-id="${room.id}" style="--accent: ${room.accentColor || '#3b82f6'}">
                  <div class="room-badge">${locked ? (isReg ? '🏆 Đang Đấu (Có Bạn)' : '🔒 Đang Thi Đấu') : (isTour ? (isReg ? '✅ Đã Đăng Ký' : '📝 Mở Đăng Ký') : (room.badge || 'Bàn Đang Hoạt Động'))}</div>
                  <div class="room-top">
                    <span class="room-icon">${room.icon || '🎰'}</span>
                    <div class="room-info">
                      <h4 class="room-name">${escapeHtml(room.name)}</h4>
                      <span class="room-blinds">Blinds: <strong>$${room.smallBlind} / $${room.bigBlind}</strong>${isTour && room.blindLevel > 1 ? ` (LV.${room.blindLevel})` : ''}</span>
                    </div>
                  </div>

                  <div class="room-stats">
                    <div class="stat-item">
                      <span class="stat-label">${isTour ? 'Chip khởi đầu:' : 'Min Buy-in:'}</span>
                      <span class="stat-val">${isTour ? `100 BB ($${(room.bigBlind * 100).toLocaleString()})` : `$${room.minBuyIn.toLocaleString()}`}</span>
                    </div>
                    <div class="stat-item">
                      <span class="stat-label">${isTour ? 'Đăng ký / Trong bàn:' : 'Người chơi:'}</span>
                      <span class="stat-val">${isTour
                        ? `<strong>${regCount}/${room.maxSeats || 11}</strong> đăng ký (${room.activePlayers ?? 0} đang ngồi)`
                        : `${room.humanCount !== undefined ? `${room.humanCount} người thật` : 'Online'} (${room.activePlayers ?? 0}/${room.maxSeats || 11} ghế)`}</span>
                    </div>
                    ${isTour && room.scheduledStartAt ? `
                    <div class="stat-item" style="grid-column: 1 / -1;">
                      <span class="stat-label">⏰ Giờ bắt đầu:</span>
                      <span class="stat-val" style="color:#fde68a;">${new Date(room.scheduledStartAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' })}</span>
                    </div>` : ''}
                  </div>

                  ${actionsHtml}
                </div>`;
              }).join('')}
            </div>
          </section>

          <!-- Right Column: User Stats & Leaderboard -->
          <aside class="lobby-right-col">
            <!-- User Statistics Card -->
            <div class="stats-card glass-panel">
              <h4 class="card-title">📊 Thành Tích Của Bạn</h4>
              <div class="stats-grid">
                <div class="stat-box">
                  <span class="stat-number">${user.stats.handsPlayed || 0}</span>
                  <span class="stat-text">Ván đã chơi</span>
                </div>
                <div class="stat-box">
                  <span class="stat-number">${user.stats.handsWon || 0}</span>
                  <span class="stat-text">Ván thắng</span>
                </div>
                <div class="stat-box">
                  <span class="stat-number">${user.stats.handsPlayed ? Math.round((user.stats.handsWon / user.stats.handsPlayed) * 100) : 0}%</span>
                  <span class="stat-text">Tỉ lệ thắng</span>
                </div>
                <div class="stat-box">
                  <span class="stat-number">$${(user.stats.biggestPotWon || 0).toLocaleString()}</span>
                  <span class="stat-text">Pot lớn nhất</span>
                </div>
              </div>
              <div class="best-hand-badge">
                <span>Bộ bài tốt nhất: <strong>${user.stats.bestHand || 'Chưa ghi nhận'}</strong></span>
              </div>
            </div>

            <!-- Leaderboard Card -->
            <div class="leaderboard-card glass-panel">
              <h4 class="card-title">🏆 Bảng Xếp Hạng Cao Thủ</h4>
              <div class="leaderboard-list">
                ${leaderboard.map(item => `
                  <div class="leader-row ${item.id ? 'leader-clickable' : ''}" ${item.id ? `data-user-id="${escapeHtml(item.id)}" title="Nhấp để xem hồ sơ"` : ''}>
                    <span class="leader-rank rank-${item.rank}">#${item.rank}</span>
                    <span class="leader-avatar">${escapeHtml(item.avatar)}</span>
                    <span class="leader-name">${escapeHtml(item.name)}${item.tournamentsWon ? ` 🏆×${item.tournamentsWon}` : ''}</span>
                    <span class="leader-chips">$${(item.chips || 0).toLocaleString()}</span>
                  </div>
                `).join('')}
              </div>
            </div>
          </aside>
        </main>

        <!-- Create Custom Table Modal -->
        <div class="modal-overlay" id="create-table-modal" style="display: none;">
          <div class="modal-card glass-panel">
            <div class="modal-header">
              <h3>Tạo Bàn Chơi Tùy Chỉnh (Shared Room)</h3>
              <button class="btn-close-modal" id="btn-close-create-modal">✕</button>
            </div>
            <form id="create-table-form" class="modal-body">
              <div class="form-group">
                <label>Tên bàn:</label>
                <input type="text" id="custom-table-name" value="${escapeHtml('Bàn VIP của ' + user.username)}" maxlength="40" required>
              </div>
              <div class="form-group">
                <label>Thể thức bàn chơi:</label>
                <select id="custom-table-mode">
                  <option value="cash">🎯 Bàn Thường (Cash Game - 52 lá)</option>
                  <option value="tournament" selected>🏆 Giải Đấu (Tournament - 100 BB, tăng mù mỗi 4 vị trí Dealer)</option>
                  <option value="short_deck">🔥 Giải Đấu Short Deck (6+ Hold'em 36 lá - 100 BB)</option>
                </select>
                <div id="custom-mode-hint" style="margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: rgba(245,158,11,0.12); border: 1px solid rgba(245,158,11,0.35); color: #fde68a; font-size: 0.78rem; line-height: 1.4;">
                  🏆 <strong>Luật Giải Đấu:</strong> Cấp <strong>100 BB</strong> • Dealer di chuyển <strong>4 vị trí</strong> tăng Small Blind (Lv2 +100%, Lv3 +70%, Lv4 +50%, Lv5+ +33%, làm tròn hàng trăm) • Đấu đến người cuối cùng!
                </div>
              </div>
              <div class="form-group" id="custom-tour-schedule-group">
                <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                  <input type="checkbox" id="custom-enable-schedule" style="width:auto;">
                  <span>⏰ Hẹn thời gian bắt đầu giải đấu (làm tròn 15 phút)</span>
                </label>
                <div id="custom-schedule-fields" style="display:none; grid-template-columns: 1.4fr 0.8fr 0.8fr; gap:8px; margin-top:8px;">
                  <div>
                    <small style="color:var(--text-dim); display:block; margin-bottom:3px;">Ngày bắt đầu</small>
                    <input type="date" id="custom-start-date">
                  </div>
                  <div>
                    <small style="color:var(--text-dim); display:block; margin-bottom:3px;">Giờ</small>
                    <select id="custom-start-hour">
                      ${Array.from({ length: 24 }, (_, h) => `<option value="${String(h).padStart(2, '0')}">${String(h).padStart(2, '0')}h</option>`).join('')}
                    </select>
                  </div>
                  <div>
                    <small style="color:var(--text-dim); display:block; margin-bottom:3px;">Phút</small>
                    <select id="custom-start-minute">
                      <option value="00">00</option>
                      <option value="15">15</option>
                      <option value="30">30</option>
                      <option value="45">45</option>
                    </select>
                  </div>
                </div>
              </div>
              <div class="form-group">
                <label>Mức Blind khởi điểm (Small / Big):</label>
                <select id="custom-table-blinds">
                  <option value="10-20">Tập sự: $10 / $20 (100 BB = $2,000)</option>
                  <option value="50-100" selected>Tiêu chuẩn: $50 / $100 (100 BB = $10,000)</option>
                  <option value="100-200">Cao cấp: $100 / $200 (100 BB = $20,000)</option>
                  <option value="500-1000">Đại gia: $500 / $1,000 (100 BB = $100,000)</option>
                </select>
              </div>
              <div class="form-group">
                <label>Số lượng ghế trong bàn:</label>
                <select id="custom-table-seats">
                  <option value="11" selected>11 Ghế (Bàn Full 11 người chơi - Tối đa)</option>
                  <option value="9">9 Ghế (Bàn Tiêu Chuẩn 9-max)</option>
                  <option value="6">6 Ghế (Bàn 6-max)</option>
                </select>
                <small style="color: var(--text-dim); display: block; margin-top: 4px;">* Ghế sẽ để trống hoàn toàn để bạn bè cùng tham gia.</small>
              </div>
              <div class="modal-footer">
                <button type="submit" class="btn-primary">Tạo Bàn & Mời Bạn Bè ➜</button>
              </div>
            </form>
          </div>
        </div>
      </div>
    `;

    this.bindLobbyEvents(rooms);

    // Xử lý link mời trực tiếp vào bàn
    if (this.pendingRoomId) {
      const targetId = this.pendingRoomId;
      this.pendingRoomId = null;
      window.history.replaceState(null, '', window.location.pathname);
      const target = rooms.find((r) => r.id === targetId);
      if (!target) {
        showToast('Bàn được mời không còn tồn tại.', 'warn');
      } else if (user.chips < target.minBuyIn) {
        showToast(`Bạn cần tối thiểu $${target.minBuyIn.toLocaleString()} chips để vào bàn này.`, 'warn');
      } else {
        this.joinPersistentTable(target.id, target);
      }
    }
  }

  bindLobbyEvents(rooms) {
    // Logout
    this.appRoot.querySelector('#btn-logout').addEventListener('click', () => {
      this.auth.logout();
      this.showLoginView();
    });

    // Copy Invite link
    const btnCopy = this.appRoot.querySelector('#btn-copy-invite');
    if (btnCopy) {
      btnCopy.addEventListener('click', () => {
        navigator.clipboard.writeText(this.lanUrl).then(() => {
          showToast('🔗 Đã sao chép link mời! Gửi cho bạn bè cùng mạng Wi-Fi để chơi chung.', 'ok');
        }).catch(() => {
          prompt('Sao chép link mời:', this.lanUrl);
        });
      });
    }

    // Admin Invite Code Management Modal
    const btnAdminInvites = this.appRoot.querySelector('#btn-admin-invites');
    if (btnAdminInvites) {
      btnAdminInvites.addEventListener('click', () => this.openAdminInvitesModal());
    }

    // View My Profile & Leaderboard Click-to-Profile
    const btnMyProfile = this.appRoot.querySelector('#btn-my-profile');
    if (btnMyProfile) {
      btnMyProfile.addEventListener('click', () => this.openPlayerProfileModal(this.auth.currentUser.id));
    }
    const btnAccountSettings = this.appRoot.querySelector('#btn-account-settings');
    if (btnAccountSettings) {
      btnAccountSettings.addEventListener('click', () => this.openAccountSettingsModal());
    }
    this.appRoot.querySelectorAll('.leader-clickable').forEach((row) => {
      row.addEventListener('click', () => this.openPlayerProfileModal(row.dataset.userId));
    });

    // Tournament History Modal
    const btnTourHist = this.appRoot.querySelector('#btn-tour-history');
    if (btnTourHist) {
      btnTourHist.addEventListener('click', () => this.openTournamentHistoryModal());
    }

    // Daily bonus
    this.appRoot.querySelector('#btn-daily-bonus').addEventListener('click', async () => {
      const res = await this.auth.claimDailyBonus();
      showToast(res.message, res.success ? 'ok' : 'warn');
      if (res.success) {
        sound.playWinFanfare();
        const chipsEl = this.appRoot.querySelector('#lobby-user-chips');
        if (chipsEl) chipsEl.textContent = `$${this.auth.currentUser.chips.toLocaleString()}`;
      }
    });

    // Tournament pre-registration buttons
    this.appRoot.querySelectorAll('.btn-register-tour').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        const roomId = btn.dataset.roomId;
        const res = await this.api(`${roomId}/register-tournament`);
        if (res.success) {
          sound.playWinFanfare();
          showToast('📝 Đã đăng ký giải đấu! Khi chủ phòng bắt đầu, bạn sẽ tự động được xếp chỗ & chuyển vào bàn khi đăng nhập.', 'ok', 4500);
          this.showLobbyView();
        } else {
          showToast(res.reason || 'Không thể đăng ký giải đấu.', 'warn');
          btn.disabled = false;
        }
      });
    });

    this.appRoot.querySelectorAll('.btn-unregister-tour').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        const roomId = btn.dataset.roomId;
        const res = await this.api(`${roomId}/unregister-tournament`);
        if (res.success) {
          sound.playChipClick();
          showToast('Đã hủy đăng ký giải đấu.', 'info');
          this.showLobbyView();
        } else {
          showToast(res.reason || 'Không thể hủy đăng ký.', 'warn');
          btn.disabled = false;
        }
      });
    });

    // Join room buttons
    const joinButtons = this.appRoot.querySelectorAll('.btn-join-room');
    joinButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const roomId = btn.dataset.roomId;
        const room = rooms.find(r => r.id === roomId) || DEFAULT_ROOMS.find(r => r.id === roomId);
        if (!room) return;
        if (room.isLocked && !room.isRegistered) {
          showToast('🔒 Phòng đang bị khóa vì giải đấu đang diễn ra!', 'warn');
          return;
        }
        if (!room.isTournament && this.auth.currentUser.chips < room.minBuyIn) {
          showToast(`Bạn cần tối thiểu $${room.minBuyIn.toLocaleString()} chips để vào bàn này!`, 'warn');
          return;
        }
        this.joinPersistentTable(room.id, room);
      });
    });

    // Quick Play (chỉ chọn trong các bàn mặc định, không chui vào bàn riêng của người khác)
    this.appRoot.querySelector('#btn-quick-play').addEventListener('click', () => {
      const userChips = this.auth.currentUser.chips;
      const pool = rooms.filter((r) => !r.isCustomRoom);
      const candidates = pool.length ? pool : rooms;
      const affordable = [...candidates].reverse().find(r => userChips >= r.minBuyIn) || candidates[0];
      if (userChips < affordable.minBuyIn) {
        this.auth.addEmergencyChips();
        showToast('Hệ thống đã tặng bạn thêm $5,000 chips cứu trợ!', 'ok');
      }
      this.joinPersistentTable(affordable.id, affordable);
    });

    // Create table modal
    const modal = this.appRoot.querySelector('#create-table-modal');
    this.appRoot.querySelector('#btn-create-table').addEventListener('click', () => {
      modal.style.display = 'flex';
    });
    this.appRoot.querySelector('#btn-close-create-modal').addEventListener('click', () => {
      modal.style.display = 'none';
    });

    // Mode selector hint & schedule group update
    const modeSelect = this.appRoot.querySelector('#custom-table-mode');
    const modeHint = this.appRoot.querySelector('#custom-mode-hint');
    const scheduleGroup = this.appRoot.querySelector('#custom-tour-schedule-group');
    const enableScheduleChk = this.appRoot.querySelector('#custom-enable-schedule');
    const scheduleFields = this.appRoot.querySelector('#custom-schedule-fields');
    const startDateInput = this.appRoot.querySelector('#custom-start-date');
    const startHourSelect = this.appRoot.querySelector('#custom-start-hour');
    const startMinSelect = this.appRoot.querySelector('#custom-start-minute');

    // Khởi tạo giá trị mặc định cho giờ hẹn = mốc 15 phút kế tiếp
    if (startDateInput && startHourSelect && startMinSelect) {
      const nextSlot = new Date(Math.ceil((Date.now() + 5 * 60 * 1000) / (15 * 60 * 1000)) * (15 * 60 * 1000));
      const yyyy = nextSlot.getFullYear();
      const mm = String(nextSlot.getMonth() + 1).padStart(2, '0');
      const dd = String(nextSlot.getDate()).padStart(2, '0');
      startDateInput.value = `${yyyy}-${mm}-${dd}`;
      startHourSelect.value = String(nextSlot.getHours()).padStart(2, '0');
      startMinSelect.value = String(nextSlot.getMinutes()).padStart(2, '0');
    }
    if (enableScheduleChk && scheduleFields) {
      enableScheduleChk.addEventListener('change', () => {
        scheduleFields.style.display = enableScheduleChk.checked ? 'grid' : 'none';
      });
    }
    if (modeSelect && modeHint) {
      modeSelect.addEventListener('change', () => {
        const m = modeSelect.value;
        const isTourMode = m === 'tournament' || m === 'short_deck';
        if (scheduleGroup) scheduleGroup.style.display = isTourMode ? 'block' : 'none';
        if (m === 'tournament') {
          modeHint.style.display = 'block';
          modeHint.innerHTML = '🏆 <strong>Luật Giải Đấu:</strong> Cấp <strong>100 BB</strong> • Dealer di chuyển <strong>4 vị trí</strong> tăng Small Blind (Lv2 +100%, Lv3 +70%, Lv4 +50%, Lv5+ +33%, làm tròn hàng trăm) • Đấu đến người cuối cùng!';
        } else if (m === 'short_deck') {
          modeHint.style.display = 'block';
          modeHint.innerHTML = '🔥 <strong>Short Deck (6+ Hold\'em) Giải Đấu:</strong> Bộ bài 36 lá (6–A), Thùng thắng Cù Lũ, sảnh thấp A-6-7-8-9. Cấp <strong>100 BB</strong> • Dealer di chuyển <strong>4 vị trí</strong> tăng mù theo cấp bậc!';
        } else {
          modeHint.style.display = 'none';
        }
      });
    }

    this.appRoot.querySelector('#create-table-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = this.appRoot.querySelector('#custom-table-name').value;
      const gameMode = this.appRoot.querySelector('#custom-table-mode')?.value || 'cash';
      const isTour = gameMode === 'tournament' || gameMode === 'short_deck';
      const blindsVal = this.appRoot.querySelector('#custom-table-blinds').value;
      const [sb, bb] = blindsVal.split('-').map(Number);
      const minBuyIn = isTour ? 0 : bb * 20;

      const seatsVal = Number(this.appRoot.querySelector('#custom-table-seats')?.value) || 11;

      let scheduledStartAt = null;
      if (isTour && enableScheduleChk && enableScheduleChk.checked && startDateInput?.value) {
        const dt = new Date(`${startDateInput.value}T${startHourSelect.value}:${startMinSelect.value}:00`);
        if (!Number.isNaN(dt.getTime())) {
          scheduledStartAt = dt.toISOString();
        }
      }

      if (!isTour && this.auth.currentUser.chips < minBuyIn) {
        showToast(`Bạn cần tối thiểu $${minBuyIn.toLocaleString()} chips cho mức cược này!`, 'warn');
        return;
      }

      modal.style.display = 'none';

      try {
        const res = await fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name,
            gameMode,
            smallBlind: sb,
            bigBlind: bb,
            maxSeats: seatsVal,
            scheduledStartAt,
            userId: this.auth.currentUser.id,
            token: this.auth.currentUser.token
          })
        });

        const result = await res.json().catch(() => ({}));
        if (res.ok && result.success) {
          this.joinPersistentTable(result.room.id, { name, smallBlind: sb, bigBlind: bb, minBuyIn, maxSeats: result.room.maxSeats });
        } else {
          showToast(result.reason || 'Không thể tạo bàn chơi lúc này.', 'warn');
        }
      } catch (err) {
        console.error('Error creating room on server', err);
        showToast('Không thể kết nối máy chủ để tạo bàn.', 'warn');
      }
    });
  }

  // ==========================================
  // VIEW 3: BÀN CHƠI POKER PERSISTENT MULTIPLAYER
  // ==========================================

  /** Gọi API POST có xác thực (userId + token bí mật của người chơi) */
  async api(path, payload = {}) {
    const user = this.auth.currentUser;
    const res = await fetch(`/api/rooms/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, userId: user.id, token: user.token })
    });
    try {
      return await res.json();
    } catch (e) {
      return { success: false, reason: 'Lỗi kết nối máy chủ.' };
    }
  }

  /** Rời khỏi bàn vì lý do từ phía server (bị kick, bàn đầy, mở ở nơi khác...) */
  leaveTableWithMessage(message) {
    this.closeCurrentRoom();
    this.showLobbyView();
    if (message) showToast(message, 'warn');
  }

  joinPersistentTable(roomId, config = {}) {
    this.currentView = 'TABLE';
    this.currentRoomId = roomId;
    const user = this.auth.currentUser;

    // Clear root and mount table UI
    this.appRoot.innerHTML = `<div id="table-mount-point" class="table-mount-point"></div>`;
    const mountEl = this.appRoot.querySelector('#table-mount-point');

    this.tableUI = new TableUI(mountEl, {
      userId: user.id,

      onLeave: async () => {
        try { await this.api(`${roomId}/leave`); } catch (e) { /* ignore */ }
        this.closeCurrentRoom();
        this.showLobbyView();
      },

      onUserAction: (actionType, targetBetAmount) => {
        this.api(`${roomId}/action`, { action: actionType, amount: targetBetAmount })
          .catch((err) => console.error('Error sending action', err));
      },

      onUserRebuy: async () => {
        const result = await this.api(`${roomId}/rebuy`).catch(() => ({ success: false }));
        if (result.success) {
          showToast(`💰 Đã nạp thêm $${(result.amount || 0).toLocaleString()} chips`, 'ok');
        } else {
          showToast('Chỉ nạp thêm chip được khi bạn đã bỏ bài hoặc giữa các ván.', 'warn');
        }
      },

      onChat: (message) => {
        this.api(`${roomId}/chat`, { text: message }).catch((err) => console.error('Error sending chat', err));
      },

      onKickPlayer: async (targetUserId) => {
        const result = await this.api(`${roomId}/kick`, { targetUserId }).catch(() => ({ success: false }));
        showToast(result.success ? `⛔ Đã đuổi ${result.kickedName} khỏi bàn` : (result.reason || 'Không thể đuổi người chơi.'),
          result.success ? 'ok' : 'warn');
      },

      onStartTournament: async () => {
        const result = await this.api(`${roomId}/start-tournament`).catch(() => ({ success: false }));
        if (result.success) {
          sound.playWinFanfare();
          showToast(`🏆 Giải đấu bắt đầu! Mỗi người được cấp $${(result.startingChips || 0).toLocaleString()} chips (100 BB).`, 'ok', 4200);
        } else {
          showToast(result.reason || 'Không thể bắt đầu giải đấu.', 'warn');
        }
      },

      onViewHandHistory: async () => {
        try {
          const res = await fetch(`/api/rooms/${roomId}/hand-history?limit=20`);
          if (res.ok) {
            const data = await res.json();
            return data.history || [];
          }
        } catch (e) {
          console.error('Error fetching hand history', e);
        }
        return [];
      },

      onViewPlayerProfile: (targetUserId) => {
        this.openPlayerProfileModal(targetUserId);
      }
    });

    this.tableUI.lanUrl = this.lanUrl;
    this.tableUI.roomId = roomId;

    // Connect to Server-Sent Events stream for real-time room synchronization
    const query = new URLSearchParams({
      userId: user.id,
      token: user.token,
      username: user.username,
      avatar: user.avatar,
      chips: String(user.chips)
    });
    const es = new EventSource(`/api/rooms/${roomId}/stream?${query.toString()}`);
    this.eventSource = es;

    es.onmessage = (event) => {
      try {
        const { type, payload } = JSON.parse(event.data);

        switch (type) {
          case 'INIT_CONNECTED':
            this.tableUI.userSeatIndex = payload.seatIndex;
            if (payload.lanUrl) {
              this.lanUrl = this.resolveShareBase(payload.lanUrl);
              this.tableUI.lanUrl = this.lanUrl;
    this.tableUI.roomId = roomId;
            }
            break;

          case 'KICKED':
          case 'ROOM_FULL':
          case 'ROOM_LOCKED':
          case 'REPLACED':
            this.leaveTableWithMessage(payload.reason);
            break;

          case 'BLIND_LEVEL_UP':
            sound.playWinFanfare();
            showToast(
              `🔥 TĂNG MÙ LEVEL #${payload.blindLevel}! Blinds mới: $${payload.smallBlind.toLocaleString()} / $${payload.bigBlind.toLocaleString()}`,
              'warn',
              5000
            );
            break;

          case 'TOURNAMENT_END':
            sound.playWinFanfare();
            this.tableUI.showTournamentEndOverlay(payload);
            break;

          case 'STATE_CHANGE':
            this.tableUI.renderGameState(payload);
            // Đồng bộ số chip hiển thị ở sảnh với số chip tại bàn (chỉ cho Cash Game, không ghi đè chip ảo của Giải Đấu)
            if (!payload.isTournament && payload.userSeatIndex >= 0 && payload.seats[payload.userSeatIndex]) {
              user.chips = payload.seats[payload.userSeatIndex].chips;
              this.auth.saveUser(user);
            }
            break;

          case 'TIMER_TICK':
            this.tableUI.onTimerTick(payload);
            break;

          case 'HAND_END': {
            this.tableUI.onHandEndCelebration(payload);
            const userWinner = payload.winners && payload.winners.find((w) => w.player && w.player.id === user.id);
            if (userWinner) {
              this.auth.recordHandResult({
                won: true,
                winAmount: userWinner.amount,
                handName: userWinner.handResult ? userWinner.handResult.type.nameVi : 'Bài thắng'
              });
            } else {
              this.auth.recordHandResult({ won: false });
            }
            break;
          }

          case 'ACTION':
            this.tableUI.onPlayerActionFired(payload);
            break;

          case 'CHAT':
            this.tableUI.appendLog({
              message: `💬 <strong>${escapeHtml(payload.name)}</strong>: ${escapeHtml(payload.text)}`,
              html: true,
              type: 'chat',
              time: payload.time
            });
            this.tableUI.showChatBubble(payload.userId, payload.text);
            sound.playChipClick();
            break;

          case 'LOG':
            this.tableUI.appendLog(payload);
            break;
        }
      } catch (err) {
        console.error('Error parsing SSE message', err);
      }
    };

    es.onerror = () => {
      // CLOSED = server từ chối (bị cấm / phiên không hợp lệ), không tự kết nối lại
      if (es.readyState === EventSource.CLOSED && this.eventSource === es) {
        this.leaveTableWithMessage('Không thể vào bàn này (bạn có thể vừa bị chủ phòng đuổi, hoặc mất kết nối).');
      } else {
        this.tableUI && this.tableUI.setConnectionState(false);
      }
    };

    es.onopen = () => {
      this.tableUI && this.tableUI.setConnectionState(true);
    };
  }

  closeCurrentRoom() {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    if (this.tableUI) {
      this.tableUI.destroy();
      this.tableUI = null;
    }
    this.currentRoomId = null;
  }

  // ==========================================
  // MODAL: XEM THÔNG TIN HỒ SƠ NGƯỜI CHƠI (SQLite)
  // ==========================================
  async openPlayerProfileModal(userId) {
    if (!userId) return;
    let overlay = document.getElementById('global-profile-modal');
    if (overlay) overlay.remove();

    overlay = document.createElement('div');
    overlay.id = 'global-profile-modal';
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal-card glass-panel profile-modal-card">
        <div class="modal-header">
          <h3>👤 Hồ Sơ Người Chơi</h3>
          <button class="btn-close-modal" id="btn-close-profile-modal">✕</button>
        </div>
        <div id="profile-modal-body" class="modal-body">
          <div style="text-align:center; padding: 24px; color: var(--text-muted);">Đang tải thông tin từ cơ sở dữ liệu...</div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector('#btn-close-profile-modal').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    try {
      const res = await fetch(`/api/users/${encodeURIComponent(userId)}/profile`);
      const data = await res.json();
      const body = overlay.querySelector('#profile-modal-body');
      if (!res.ok || !data.success || !data.profile) {
        body.innerHTML = `<div style="text-align:center; padding: 20px; color: #fca5a5;">${escapeHtml(data.reason || 'Không tìm thấy hồ sơ người chơi này.')}</div>`;
        return;
      }

      const p = data.profile;
      const s = p.stats || {};
      const winRate = s.handsPlayed ? Math.round((s.handsWon / s.handsPlayed) * 100) : 0;
      const joinedStr = p.createdAt ? new Date(p.createdAt).toLocaleDateString('vi-VN') : '—';
      const toursHtml = (p.recentTournaments && p.recentTournaments.length > 0)
        ? p.recentTournaments.map((t) => {
            const me = (t.participants || []).find((pt) => pt.userId === p.id);
            const rankBadge = me && me.isWinner ? '🥇 Vô Địch' : (me ? `Hạng #${me.finalRank}` : '');
            const endedStr = t.endedAt ? new Date(t.endedAt).toLocaleString('vi-VN') : '';
            return `
              <div class="profile-tour-row">
                <div>
                  <strong>${escapeHtml(t.name)}</strong>
                  <div style="font-size:0.72rem; color:var(--text-dim);">${t.gameMode === 'short_deck' ? 'Short Deck 36 lá' : 'Tournament 52 lá'} • ${t.playerCount} người • ${endedStr}</div>
                </div>
                <span class="profile-tour-rank ${me && me.isWinner ? 'is-champ' : ''}">${rankBadge}</span>
              </div>
            `;
          }).join('')
        : '<div style="font-size:0.8rem; color:var(--text-dim); text-align:center; padding: 10px;">Chưa tham gia giải đấu nào.</div>';

      const isMe = this.auth.currentUser && this.auth.currentUser.id === p.id;
      const personalRows = [
        p.fullName ? `<div><strong>Họ tên:</strong> ${escapeHtml(p.fullName)}</div>` : '',
        p.email ? `<div><strong>Email:</strong> ${escapeHtml(p.email)}</div>` : '',
        p.dateOfBirth ? `<div><strong>Ngày sinh:</strong> ${escapeHtml(p.dateOfBirth)}</div>` : ''
      ].filter(Boolean).join('');

      body.innerHTML = `
        <div class="profile-header-box">
          <div class="user-avatar-badge" style="width:56px; height:56px; font-size:2rem;">${escapeHtml(p.avatar)}</div>
          <div style="flex:1; min-width:0;">
            <div style="font-size:1.15rem; font-weight:800;">${escapeHtml(p.username)}</div>
            <div style="font-size:0.78rem; color:var(--text-muted);">${p.role === 'admin' ? '🛡️ Quản trị viên (Admin)' : 'Thành viên chính thức'} • Tham gia: ${joinedStr}</div>
            <div style="font-size:0.95rem; font-weight:800; color:var(--gold-primary); margin-top:2px;">💰 $${(p.chips || 0).toLocaleString()} chips</div>
          </div>
          ${isMe ? `<button type="button" id="btn-profile-edit" class="btn-secondary" style="padding:7px 12px; font-size:0.78rem; white-space:nowrap;">⚙️ Sửa</button>` : ''}
        </div>

        ${personalRows ? `<div class="profile-personal-box">${personalRows}</div>` : ''}

        <div class="stats-grid" style="margin-top:14px;">
          <div class="stat-box"><span class="stat-number">${s.handsPlayed || 0}</span><span class="stat-text">Ván đã chơi</span></div>
          <div class="stat-box"><span class="stat-number">${winRate}%</span><span class="stat-text">Tỉ lệ thắng (${s.handsWon || 0})</span></div>
          <div class="stat-box"><span class="stat-number">🏆 ${s.tournamentsWon || 0}/${s.tournamentsPlayed || 0}</span><span class="stat-text">Vô địch / Giải đấu</span></div>
          <div class="stat-box"><span class="stat-number">$${(s.biggestPotWon || 0).toLocaleString()}</span><span class="stat-text">Pot lớn nhất</span></div>
        </div>

        <div class="best-hand-badge" style="margin-bottom:12px;">
          Bộ bài tốt nhất: <strong>${escapeHtml(s.bestHand || 'Chưa có')}</strong>
        </div>

        <div style="font-size:0.82rem; font-weight:700; color:var(--gold-primary); margin-bottom:6px;">🏆 Giải Đấu Đã Tham Gia Gần Đây:</div>
        <div class="profile-tour-list">${toursHtml}</div>
      `;

      const editBtn = body.querySelector('#btn-profile-edit');
      if (editBtn) {
        editBtn.addEventListener('click', () => {
          close();
          this.openAccountSettingsModal();
        });
      }
    } catch (e) {
      overlay.querySelector('#profile-modal-body').innerHTML = '<div style="text-align:center; padding:20px; color:#fca5a5;">Lỗi kết nối máy chủ.</div>';
    }
  }

  // ==========================================
  // MODAL: LỊCH SỬ CÁC GIẢI ĐẤU TOURNAMENT (SQLite)
  // ==========================================
  async openTournamentHistoryModal() {
    let overlay = document.getElementById('global-tour-history-modal');
    if (overlay) overlay.remove();

    overlay = document.createElement('div');
    overlay.id = 'global-tour-history-modal';
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal-card glass-panel" style="max-width: 680px; max-height: 86dvh; display:flex; flex-direction:column;">
        <div class="modal-header">
          <h3>🏆 Lịch Sử Các Giải Đấu Tournament</h3>
          <button class="btn-close-modal" id="btn-close-tour-hist">✕</button>
        </div>
        <div id="tour-hist-body" class="modal-body" style="overflow-y:auto; display:flex; flex-direction:column; gap:12px;">
          <div style="text-align:center; padding: 24px; color: var(--text-muted);">Đang tải lịch sử giải đấu...</div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector('#btn-close-tour-hist').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    try {
      const res = await fetch('/api/tournaments?limit=25');
      const data = await res.json();
      const body = overlay.querySelector('#tour-hist-body');
      const list = data.tournaments || [];

      if (list.length === 0) {
        body.innerHTML = '<div style="text-align:center; padding: 30px; color: var(--text-dim);">Chưa có giải đấu Tournament nào kết thúc.<br>Hãy tạo một bàn <strong>Giải Đấu (Tournament)</strong> và thi đấu cùng bạn bè!</div>';
        return;
      }

      body.innerHTML = list.map((t) => {
        const endStr = t.endedAt ? new Date(t.endedAt).toLocaleString('vi-VN') : '';
        const modeLabel = t.gameMode === 'short_deck' ? '🔥 Short Deck 36 lá' : '🏆 Tournament 52 lá';
        const partsHtml = (t.participants || []).map((pt) => `
          <div class="tour-standing-row ${pt.isWinner ? 'is-champ' : ''}">
            <span>${pt.isWinner ? '🥇 #1' : `#${pt.finalRank}`}</span>
            <strong>${escapeHtml(pt.avatar)} ${escapeHtml(pt.username)}</strong>
            <span>${pt.isWinner ? `Vô địch ($${(pt.finalChips || 0).toLocaleString()})` : `Bị loại ván #${pt.eliminatedAtHand}`}</span>
          </div>
        `).join('');

        return `
          <div class="tour-history-item">
            <div class="tour-history-top">
              <div>
                <div style="font-weight:800; color:#fff; font-size:0.95rem;">${escapeHtml(t.name)}</div>
                <div style="font-size:0.74rem; color:var(--text-muted);">${modeLabel} • ${t.playerCount} người chơi • ${t.totalHands} ván • Level cuối #${t.finalBlindLevel} ($${t.finalSmallBlind}/$${t.finalBigBlind})</div>
              </div>
              <div style="font-size:0.72rem; color:var(--text-dim); text-align:right;">⏱️ ${endStr}</div>
            </div>
            <div class="tour-standings-mini">${partsHtml}</div>
          </div>
        `;
      }).join('');
    } catch (e) {
      overlay.querySelector('#tour-hist-body').innerHTML = '<div style="text-align:center; padding:20px; color:#fca5a5;">Lỗi tải lịch sử giải đấu.</div>';
    }
  }

  // ==========================================
  // MODAL: QUẢN LÝ & CẤP MÃ MỜI (CHỈ ADMIN)
  // ==========================================
  async openAdminInvitesModal() {
    const user = this.auth.currentUser;
    if (!user || user.role !== 'admin') return;

    let overlay = document.getElementById('global-admin-invites-modal');
    if (overlay) overlay.remove();

    overlay = document.createElement('div');
    overlay.id = 'global-admin-invites-modal';
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal-card glass-panel" style="max-width: 640px; max-height: 88dvh; display:flex; flex-direction:column;">
        <div class="modal-header">
          <h3>🛡️ Bảng Quản Trị Admin</h3>
          <button class="btn-close-modal" id="btn-close-admin-invites">✕</button>
        </div>
        <div class="modal-body" style="display:flex; flex-direction:column; gap:12px; overflow:hidden;">
          <div class="auth-tabs" style="margin-bottom:2px;">
            <button type="button" class="auth-tab-btn active" data-admtab="invites">🎫 Mã Mời Đăng Ký</button>
            <button type="button" class="auth-tab-btn" data-admtab="users">🔑 Đổi Mật Khẩu User</button>
          </div>

          <div id="admin-tab-invites" style="display:flex; flex-direction:column; gap:10px; overflow:hidden;">
            <form id="create-invite-form" style="display:flex; gap:8px;">
              <input type="text" id="invite-note-input" placeholder="Ghi chú người nhận (vd: Bạn Nam)..." maxlength="80" style="flex:1;">
              <button type="submit" class="btn-primary" style="white-space:nowrap; padding: 10px 16px;">✨ Cấp Mã Mới</button>
            </form>
            <div id="admin-invites-list" style="overflow-y:auto; display:flex; flex-direction:column; gap:8px; max-height: 52dvh;">
              <div style="text-align:center; padding: 20px; color: var(--text-muted);">Đang tải danh sách mã mời...</div>
            </div>
          </div>

          <div id="admin-tab-users" style="display:none; flex-direction:column; gap:10px; overflow:hidden;">
            <input type="text" id="admin-user-search" placeholder="🔍 Tìm tên tài khoản hoặc họ tên..." maxlength="40">
            <div id="admin-users-list" style="overflow-y:auto; display:flex; flex-direction:column; gap:8px; max-height: 52dvh;">
              <div style="text-align:center; padding: 20px; color: var(--text-muted);">Đang tải danh sách tài khoản...</div>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector('#btn-close-admin-invites').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    const listEl = overlay.querySelector('#admin-invites-list');
    const usersListEl = overlay.querySelector('#admin-users-list');
    const userSearchInput = overlay.querySelector('#admin-user-search');
    let allUsersCache = [];

    const renderUsersList = (filterText = '') => {
      const q = filterText.trim().toLowerCase();
      const filtered = q
        ? allUsersCache.filter((u) =>
            (u.username || '').toLowerCase().includes(q) ||
            (u.fullName || '').toLowerCase().includes(q) ||
            (u.email || '').toLowerCase().includes(q)
          )
        : allUsersCache;
      if (filtered.length === 0) {
        usersListEl.innerHTML = '<div style="text-align:center; padding:20px; color:var(--text-dim);">Không tìm thấy tài khoản nào.</div>';
        return;
      }
      usersListEl.innerHTML = filtered.map((u) => `
        <div class="invite-code-row" style="flex-wrap:wrap; gap:8px;">
          <div style="display:flex; flex-direction:column; gap:2px; min-width:150px; flex:1;">
            <div style="display:flex; align-items:center; gap:6px; font-weight:700;">
              <span>${escapeHtml(u.avatar)}</span>
              <span>${escapeHtml(u.username)}</span>
              ${u.role === 'admin' ? '<span style="font-size:0.68rem; padding:2px 6px; border-radius:6px; background:rgba(245,158,11,0.2); color:#fde68a;">ADMIN</span>' : ''}
            </div>
            <span style="font-size:0.72rem; color:var(--text-muted);">${escapeHtml([u.fullName, u.email].filter(Boolean).join(' • ') || 'Chưa cập nhật hồ sơ')}</span>
          </div>
          <form class="admin-reset-pw-form" data-uid="${escapeHtml(u.id)}" data-uname="${escapeHtml(u.username)}" style="display:flex; gap:6px; align-items:center;">
            <input type="password" class="admin-new-pw-input" placeholder="Mật khẩu mới..." minlength="4" maxlength="64" required style="width:140px; padding:6px 8px; font-size:0.78rem;">
            <button type="submit" class="btn-primary" style="padding:6px 10px; font-size:0.76rem; white-space:nowrap;">🔑 Đổi MK</button>
          </form>
        </div>
      `).join('');

      usersListEl.querySelectorAll('.admin-reset-pw-form').forEach((form) => {
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const targetUserId = form.dataset.uid;
          const targetName = form.dataset.uname;
          const pwInput = form.querySelector('.admin-new-pw-input');
          const newPassword = pwInput.value;
          const btn = form.querySelector('button[type="submit"]');
          btn.disabled = true;
          try {
            const res = await fetch('/api/admin/reset-password', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ userId: user.id, token: user.token, targetUserId, newPassword })
            });
            const data = await res.json();
            if (res.ok && data.success) {
              pwInput.value = '';
              sound.playWinFanfare();
              showToast(`🔑 Đã đổi mật khẩu cho tài khoản "${targetName}" thành công!`, 'ok', 4200);
            } else {
              showToast(data.reason || 'Không thể đổi mật khẩu.', 'warn');
            }
          } catch (err) {
            showToast('Lỗi kết nối máy chủ.', 'warn');
          } finally {
            btn.disabled = false;
          }
        });
      });
    };

    const loadUsers = async () => {
      try {
        const res = await fetch(`/api/admin/users?userId=${encodeURIComponent(user.id)}&token=${encodeURIComponent(user.token)}`);
        const data = await res.json();
        if (!res.ok || !data.success) {
          usersListEl.innerHTML = `<div style="text-align:center; padding:16px; color:#fca5a5;">${escapeHtml(data.reason || 'Không thể tải danh sách user.')}</div>`;
          return;
        }
        allUsersCache = data.users || [];
        renderUsersList(userSearchInput ? userSearchInput.value : '');
      } catch (e) {
        usersListEl.innerHTML = '<div style="text-align:center; padding:16px; color:#fca5a5;">Lỗi kết nối máy chủ.</div>';
      }
    };

    if (userSearchInput) {
      userSearchInput.addEventListener('input', () => renderUsersList(userSearchInput.value));
    }

    // Tab switching
    const admTabBtns = overlay.querySelectorAll('[data-admtab]');
    const tabInvites = overlay.querySelector('#admin-tab-invites');
    const tabUsers = overlay.querySelector('#admin-tab-users');
    admTabBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.admtab;
        admTabBtns.forEach((b) => b.classList.toggle('active', b === btn));
        tabInvites.style.display = t === 'invites' ? 'flex' : 'none';
        tabUsers.style.display = t === 'users' ? 'flex' : 'none';
        if (t === 'users') loadUsers();
      });
    });

    const loadInvites = async () => {
      try {
        const res = await fetch(`/api/admin/invite-codes?userId=${encodeURIComponent(user.id)}&token=${encodeURIComponent(user.token)}`);
        const data = await res.json();
        if (!res.ok || !data.success) {
          listEl.innerHTML = `<div style="text-align:center; padding:16px; color:#fca5a5;">${escapeHtml(data.reason || 'Không thể tải danh sách mã mời.')}</div>`;
          return;
        }
        const codes = data.codes || [];
        if (codes.length === 0) {
          listEl.innerHTML = '<div style="text-align:center; padding:24px; color:var(--text-dim);">Chưa có mã mời nào. Hãy nhấn <strong>✨ Cấp Mã Mới</strong> để tạo mã gửi cho người chơi!</div>';
          return;
        }
        listEl.innerHTML = codes.map((c) => {
          const isUsed = !!c.usedBy;
          return `
            <div class="invite-code-row ${isUsed ? 'is-used' : ''}">
              <div style="display:flex; flex-direction:column; gap:2px; min-width:0;">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                  <code class="invite-code-pill">${escapeHtml(c.code)}</code>
                  <span style="font-size:0.74rem; font-weight:700; color:${isUsed ? '#94a3b8' : '#34d399'};">
                    ${isUsed ? `🔒 Đã dùng bởi ${escapeHtml(c.usedByName || 'user')}` : '✅ Chưa sử dụng'}
                  </span>
                </div>
                ${c.note ? `<span style="font-size:0.74rem; color:var(--text-muted);">Ghi chú: ${escapeHtml(c.note)}</span>` : ''}
              </div>
              <div style="display:flex; gap:6px; flex-shrink:0;">
                ${!isUsed ? `<button type="button" class="btn-secondary btn-copy-code" data-code="${escapeHtml(c.code)}" style="padding:6px 10px; font-size:0.76rem;">📋 Sao chép</button>` : ''}
                ${!isUsed ? `<button type="button" class="btn-logout btn-revoke-code" data-code="${escapeHtml(c.code)}" style="padding:6px 10px; font-size:0.76rem; color:#fca5a5;">🗑️</button>` : ''}
              </div>
            </div>
          `;
        }).join('');

        listEl.querySelectorAll('.btn-copy-code').forEach((btn) => {
          btn.addEventListener('click', () => {
            navigator.clipboard.writeText(btn.dataset.code)
              .then(() => showToast(`📋 Đã sao chép mã mời: ${btn.dataset.code}`, 'ok'))
              .catch(() => prompt('Sao chép mã mời:', btn.dataset.code));
          });
        });

        listEl.querySelectorAll('.btn-revoke-code').forEach((btn) => {
          btn.addEventListener('click', async () => {
            if (!confirm(`Thu hồi mã mời ${btn.dataset.code}?`)) return;
            await fetch('/api/admin/invite-codes/revoke', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ userId: user.id, token: user.token, code: btn.dataset.code })
            });
            showToast(`Đã thu hồi mã ${btn.dataset.code}`, 'info');
            loadInvites();
          });
        });
      } catch (e) {
        listEl.innerHTML = '<div style="text-align:center; padding:16px; color:#fca5a5;">Lỗi kết nối máy chủ.</div>';
      }
    };

    overlay.querySelector('#create-invite-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const noteInput = overlay.querySelector('#invite-note-input');
      const res = await fetch('/api/admin/invite-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.id, token: user.token, note: noteInput.value })
      });
      const data = await res.json();
      if (data.success && data.invite) {
        noteInput.value = '';
        sound.playWinFanfare();
        showToast(`🎫 Đã cấp mã mời: ${data.invite.code}`, 'ok', 4200);
        loadInvites();
      } else {
        showToast(data.reason || 'Không thể tạo mã mời.', 'warn');
      }
    });

    loadInvites();
  }

  // ==========================================
  // MODAL: THAY ĐỔI THÔNG TIN CÁ NHÂN & ĐỔI MẬT KHẨU
  // ==========================================
  openAccountSettingsModal(initialTab = 'profile') {
    const user = this.auth.currentUser;
    if (!user) return;

    let overlay = document.getElementById('global-account-settings-modal');
    if (overlay) overlay.remove();

    let chosenAvatar = user.avatar || '🤠';
    const dobValue = user.dateOfBirth ? String(user.dateOfBirth).slice(0, 10) : '';

    overlay = document.createElement('div');
    overlay.id = 'global-account-settings-modal';
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal-card glass-panel" style="max-width: 520px; max-height: 90dvh; display:flex; flex-direction:column;">
        <div class="modal-header">
          <h3>⚙️ Cài Đặt Tài Khoản (${escapeHtml(user.username)})</h3>
          <button class="btn-close-modal" id="btn-close-account-settings">✕</button>
        </div>
        <div class="modal-body" style="overflow-y:auto;">
          <div class="auth-tabs" style="margin-bottom: 14px;">
            <button type="button" class="auth-tab-btn ${initialTab === 'profile' ? 'active' : ''}" data-stab="profile">👤 Thông Tin Cá Nhân</button>
            <button type="button" class="auth-tab-btn ${initialTab === 'password' ? 'active' : ''}" data-stab="password">🔒 Đổi Mật Khẩu</button>
          </div>

          <form id="account-profile-form" style="display:${initialTab === 'profile' ? 'flex' : 'none'}; flex-direction:column; gap:12px;">
            <div class="form-group">
              <label for="acc-full-name">Họ và tên:</label>
              <input type="text" id="acc-full-name" placeholder="Nhập họ và tên của bạn..." maxlength="80" value="${escapeHtml(user.fullName || '')}">
            </div>
            <div class="form-group">
              <label for="acc-email">Email:</label>
              <input type="email" id="acc-email" placeholder="vd: player@example.com" maxlength="120" value="${escapeHtml(user.email || '')}">
            </div>
            <div class="form-group">
              <label for="acc-dob">Ngày sinh:</label>
              <input type="date" id="acc-dob" value="${escapeHtml(dobValue)}">
            </div>
            <div class="form-group">
              <label>Hình đại diện (Avatar):</label>
              <div class="avatar-selector-grid" id="acc-avatar-grid">
                ${AVATARS.map((av) => `
                  <button type="button" class="avatar-opt-btn ${av.emoji === chosenAvatar ? 'selected' : ''}" data-emoji="${av.emoji}" title="${av.name}">
                    <span class="opt-emoji">${av.emoji}</span>
                    <span class="opt-name">${av.name}</span>
                  </button>
                `).join('')}
              </div>
            </div>
            <div class="modal-footer" style="margin-top:6px;">
              <button type="submit" class="btn-primary" id="btn-save-profile">💾 Lưu Thông Tin</button>
            </div>
          </form>

          <form id="account-password-form" style="display:${initialTab === 'password' ? 'flex' : 'none'}; flex-direction:column; gap:12px;">
            <div class="form-group">
              <label for="acc-cur-pw">Mật khẩu hiện tại:</label>
              <input type="password" id="acc-cur-pw" placeholder="Nhập mật khẩu hiện tại..." required autocomplete="current-password">
            </div>
            <div class="form-group">
              <label for="acc-new-pw">Mật khẩu mới (tối thiểu 4 ký tự):</label>
              <input type="password" id="acc-new-pw" placeholder="Nhập mật khẩu mới..." minlength="4" maxlength="64" required autocomplete="new-password">
            </div>
            <div class="form-group">
              <label for="acc-confirm-pw">Xác nhận mật khẩu mới:</label>
              <input type="password" id="acc-confirm-pw" placeholder="Nhập lại mật khẩu mới..." minlength="4" maxlength="64" required autocomplete="new-password">
            </div>
            <div class="modal-footer" style="margin-top:6px;">
              <button type="submit" class="btn-primary" id="btn-save-password">🔑 Cập Nhật Mật Khẩu</button>
            </div>
          </form>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector('#btn-close-account-settings').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    // Tab switching
    const stabBtns = overlay.querySelectorAll('[data-stab]');
    const profileForm = overlay.querySelector('#account-profile-form');
    const pwForm = overlay.querySelector('#account-password-form');
    stabBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.stab;
        stabBtns.forEach((b) => b.classList.toggle('active', b === btn));
        profileForm.style.display = t === 'profile' ? 'flex' : 'none';
        pwForm.style.display = t === 'password' ? 'flex' : 'none';
      });
    });

    // Avatar selector
    const avBtns = overlay.querySelectorAll('#acc-avatar-grid .avatar-opt-btn');
    avBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        avBtns.forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
        chosenAvatar = btn.dataset.emoji;
        sound.playChipClick();
      });
    });

    // Save profile info
    profileForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const saveBtn = overlay.querySelector('#btn-save-profile');
      saveBtn.disabled = true;
      const res = await this.auth.updateProfile({
        fullName: overlay.querySelector('#acc-full-name').value.trim(),
        email: overlay.querySelector('#acc-email').value.trim(),
        dateOfBirth: overlay.querySelector('#acc-dob').value.trim(),
        avatar: chosenAvatar
      });
      saveBtn.disabled = false;
      if (res.success) {
        sound.playWinFanfare();
        showToast('✅ Đã cập nhật thông tin tài khoản thành công!', 'ok');
        close();
        if (this.currentView === 'LOBBY') this.showLobbyView();
      } else {
        showToast(res.reason || 'Không thể lưu thông tin.', 'warn');
      }
    });

    // Change password
    pwForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const currentPassword = overlay.querySelector('#acc-cur-pw').value;
      const newPassword = overlay.querySelector('#acc-new-pw').value;
      const confirmPassword = overlay.querySelector('#acc-confirm-pw').value;
      if (newPassword !== confirmPassword) {
        showToast('Mật khẩu xác nhận không khớp!', 'warn');
        return;
      }
      const saveBtn = overlay.querySelector('#btn-save-password');
      saveBtn.disabled = true;
      const res = await this.auth.changePassword({ currentPassword, newPassword });
      saveBtn.disabled = false;
      if (res.success) {
        sound.playWinFanfare();
        showToast('🔒 Đã đổi mật khẩu thành công!', 'ok');
        pwForm.reset();
        close();
      } else {
        showToast(res.reason || 'Không thể đổi mật khẩu.', 'warn');
      }
    });
  }
}

// Instantiate and start app on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  window.pokermonApp = new App();
});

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

  checkInitialSession() {
    if (this.auth.currentUser) {
      this.showLobbyView();
    } else {
      this.showLoginView();
    }
  }

  // ==========================================
  // VIEW 1: TRANG ĐĂNG NHẬP (LOGIN SCREEN)
  // ==========================================
  showLoginView() {
    this.currentView = 'LOGIN';
    this.closeCurrentRoom();

    this.appRoot.innerHTML = `
      <div class="screen-wrapper login-screen">
        <div class="login-bg-overlay"></div>
        <div class="login-card glass-panel">
          <div class="brand-header">
            <div class="brand-badge">POKER MULTIPLAYER 2D</div>
            <h1 class="brand-title">POkermon Hold'em</h1>
            <p class="brand-subtitle">Trải nghiệm Texas Hold'em phong cách 2D cùng bạn bè</p>
          </div>

          <form id="login-form" class="login-form">
            <div class="form-group">
              <label for="input-username">Tên người chơi / Biệt danh:</label>
              <div class="input-wrapper">
                <span class="input-icon">👤</span>
                <input type="text" id="input-username" placeholder="Nhập tên của bạn..." maxlength="18" required autocomplete="off" value="Thần Bài Sài Gòn">
              </div>
            </div>

            <div class="form-group">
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

            <div class="starting-chips-badge">
              <span class="icon">🎁</span>
              <span>Tặng ngay <strong>$10,000 chips</strong> khi tham gia!</span>
            </div>

            <div class="login-actions">
              <button type="submit" class="btn-primary btn-login-submit">
                <span>VÀO SẢNH CHỜ</span>
                <span class="arrow">➜</span>
              </button>
              <button type="button" id="btn-quick-guest" class="btn-secondary">
                ⚡ Chơi Nhanh Dưới Dạng Khách
              </button>
            </div>
          </form>

          <footer class="login-footer">
            <span>Mô phỏng 2D Texas Hold'em • Chơi online cùng bạn bè • Không rủi ro tài chính</span>
          </footer>
        </div>
      </div>
    `;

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

    // Login submit
    this.appRoot.querySelector('#login-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const username = this.appRoot.querySelector('#input-username').value;
      this.auth.login(username, this.selectedAvatar);
      sound.playWinFanfare();
      this.showLobbyView();
    });

    // Quick guest
    this.appRoot.querySelector('#btn-quick-guest').addEventListener('click', () => {
      this.auth.quickGuestLogin();
      sound.playChipClick();
      this.showLobbyView();
    });
  }

  // ==========================================
  // VIEW 2: SẢNH CHỜ (LOBBY VIEW)
  // ==========================================
  async showLobbyView() {
    this.currentView = 'LOBBY';
    this.closeCurrentRoom();
    const user = this.auth.currentUser;
    if (!user) return this.showLoginView();

    let rooms = DEFAULT_ROOMS;
    try {
      const res = await fetch('/api/rooms');
      if (res.ok) {
        const data = await res.json();
        if (data.rooms && data.rooms.length > 0) {
          rooms = data.rooms;
        }
      }
    } catch (e) {
      console.warn('Using default rooms list', e);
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
            <button id="btn-daily-bonus" class="btn-bonus" title="Nhận thưởng hàng ngày">
              <span>🎁</span> Nhận Thưởng
            </button>
            <button id="btn-logout" class="btn-logout" title="Đăng xuất">
              <span>Đổi Tài Khoản</span>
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
              </div>
            </div>

            <!-- Rooms Grid -->
            <div class="rooms-grid">
              ${rooms.map(room => {
                const locked = !!room.isLocked;
                const isTour = !!room.isTournament;
                const cantAfford = !isTour && user.chips < room.minBuyIn;
                const btnDisabled = locked || cantAfford;
                const btnLabel = locked
                  ? '🔒 Đang Thi Đấu (Đã Khóa)'
                  : (cantAfford ? 'Không đủ chip' : (isTour ? 'Vào Chờ Giải Đấu ➜' : 'Tham Gia Bàn ➜'));
                return `
                <div class="room-card glass-panel" data-room-id="${room.id}" style="--accent: ${room.accentColor || '#3b82f6'}">
                  <div class="room-badge">${locked ? '🔒 Đang Thi Đấu' : (room.badge || 'Bàn Đang Hoạt Động')}</div>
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
                      <span class="stat-label">Người chơi:</span>
                      <span class="stat-val">${room.humanCount !== undefined ? `${room.humanCount} người thật` : 'Online'} (${room.activePlayers ?? 0}/${room.maxSeats || 11} ghế)</span>
                    </div>
                  </div>

                  <button class="btn-join-room ${btnDisabled ? 'disabled' : ''}" data-room-id="${room.id}" ${locked ? 'disabled' : ''}>
                    ${btnLabel}
                  </button>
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
                ${LEADERBOARD_DATA.map(item => `
                  <div class="leader-row">
                    <span class="leader-rank rank-${item.rank}">#${item.rank}</span>
                    <span class="leader-avatar">${item.avatar}</span>
                    <span class="leader-name">${item.name}</span>
                    <span class="leader-chips">$${item.chips.toLocaleString()}</span>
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
                  <option value="tournament" selected>🏆 Giải Đấu (Tournament - 100 BB, x2 Mù mỗi vòng Dealer)</option>
                  <option value="short_deck">🔥 Giải Đấu Short Deck (6+ Hold'em 36 lá - 100 BB, x2 Mù)</option>
                </select>
                <div id="custom-mode-hint" style="margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: rgba(245,158,11,0.12); border: 1px solid rgba(245,158,11,0.35); color: #fde68a; font-size: 0.78rem; line-height: 1.4;">
                  🏆 <strong>Luật Giải Đấu:</strong> Chủ phòng ấn Bắt đầu → Cấp đều <strong>100 BB</strong> cho mỗi người → Khóa phòng → Tăng gấp đôi SB/BB sau mỗi vòng Dealer → Đấu đến người cuối cùng!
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

    // Daily bonus
    this.appRoot.querySelector('#btn-daily-bonus').addEventListener('click', () => {
      const res = this.auth.claimDailyBonus();
      showToast(res.message, res.success ? 'ok' : 'warn');
      if (res.success) {
        sound.playWinFanfare();
        const chipsEl = this.appRoot.querySelector('#lobby-user-chips');
        if (chipsEl) chipsEl.textContent = `$${this.auth.currentUser.chips.toLocaleString()}`;
      }
    });

    // Join room buttons
    const joinButtons = this.appRoot.querySelectorAll('.btn-join-room');
    joinButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const roomId = btn.dataset.roomId;
        const room = rooms.find(r => r.id === roomId) || DEFAULT_ROOMS.find(r => r.id === roomId);
        if (!room) return;
        if (room.isLocked) {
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

    // Mode selector hint update
    const modeSelect = this.appRoot.querySelector('#custom-table-mode');
    const modeHint = this.appRoot.querySelector('#custom-mode-hint');
    if (modeSelect && modeHint) {
      modeSelect.addEventListener('change', () => {
        const m = modeSelect.value;
        if (m === 'tournament') {
          modeHint.style.display = 'block';
          modeHint.innerHTML = '🏆 <strong>Luật Giải Đấu:</strong> Chủ phòng ấn Bắt đầu → Cấp đều <strong>100 BB</strong> cho mỗi người → Khóa phòng → Tăng gấp đôi SB/BB sau mỗi vòng Dealer → Đấu đến người cuối cùng!';
        } else if (m === 'short_deck') {
          modeHint.style.display = 'block';
          modeHint.innerHTML = '🔥 <strong>Short Deck (6+ Hold\'em) Giải Đấu:</strong> Dùng bộ bài 36 lá (6–A), Thùng thắng Cù Lũ, sảnh thấp A-6-7-8-9. Cấp <strong>100 BB</strong> khi bắt đầu, khóa phòng & x2 mù mỗi vòng Dealer!';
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
}

// Instantiate and start app on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  window.pokermonApp = new App();
});

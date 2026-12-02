/**
 * table-ui.js - 2D Texas Hold'em Table Renderer & Interactive Controller
 * Supports real-time persistent multiplayer via server callbacks
 */

import { sound } from '../audio.js';
import { evaluateHand } from '../poker-engine/evaluator.js';
import { escapeHtml, showToast } from '../utils.js';

/**
 * Không gian thiết kế (px) cho từng kiểu màn hình. Cả bàn được scale đồng đều để vừa khung nhìn,
 * nên mọi toạ độ ghế luôn đúng dù là desktop, điện thoại dọc hay điện thoại ngang.
 *  - desktop  : toạ độ ghế viết tay trong CSS (khớp ảnh tham chiếu GGPoker)
 *  - landscape: điện thoại xoay ngang (chiều cao thấp)
 *  - portrait : điện thoại cầm dọc
 * Với landscape/portrait, ghế được xếp theo elip (cx, cy, rx, ry) ngay trong JS.
 */
const LAYOUTS = {
  desktop: { w: 960, h: 500 },
  landscape: { w: 800, h: 390, cx: 400, cy: 195, rx: 335, ry: 135 },
  portrait: { w: 400, h: 600, cx: 200, cy: 300, rx: 158, ry: 254 }
};

export class TableUI {
  constructor(containerEl, { onLeave, onUserAction, onUserRebuy, onChat, onKickPlayer, onViewHandHistory, onStartTournament, onViewPlayerProfile, userId }) {
    this.container = containerEl;
    this.onLeave = onLeave;
    this.onUserAction = onUserAction;
    this.onUserRebuy = onUserRebuy;
    this.onChat = onChat;
    this.onKickPlayer = onKickPlayer;
    this.onViewHandHistory = onViewHandHistory;
    this.onStartTournament = onStartTournament;
    this.onViewPlayerProfile = onViewPlayerProfile;
    this.userId = userId || null;

    this.userSeatIndex = 0;
    this.lastState = null;
    this.lastAnimatedHandCount = 0;
    this.justDealtHand = false;
    this.autoCheckFold = false;
    this.autoCallAny = false;
    this.lanUrl = window.location.origin;
    this.roomId = null;
    this.layoutName = null;
    this.raiseOpen = false;
    this.chatBubbles = new Map(); // userId -> { text, until }
    this._timeouts = new Set();
    this._intervals = new Set();

    this.renderBaseLayout();
    this.bindDOMReferences();
    this.bindEvents();
    this.initLayout();
  }

  /** setTimeout/setInterval có theo dõi để huỷ sạch khi rời bàn (tránh rò rỉ & chạy nền) */
  _later(fn, ms) {
    const id = setTimeout(() => { this._timeouts.delete(id); fn(); }, ms);
    this._timeouts.add(id);
    return id;
  }

  _every(fn, ms) {
    const id = setInterval(fn, ms);
    this._intervals.add(id);
    return id;
  }

  _clearEvery(id) {
    clearInterval(id);
    this._intervals.delete(id);
  }

  /** Dọn dẹp listener và timer khi rời bàn */
  destroy() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('orientationchange', this._onResize);
    if (this._ro) this._ro.disconnect();
    this._timeouts.forEach(clearTimeout);
    this._intervals.forEach(clearInterval);
    this._timeouts.clear();
    this._intervals.clear();
    this.container.innerHTML = '';
  }

  // ==========================================
  // RESPONSIVE LAYOUT (desktop / điện thoại dọc / điện thoại ngang)
  // ==========================================
  initLayout() {
    this.screenEl = this.container.querySelector('.table-screen');
    this.fitEl = this.container.querySelector('#table-fit');
    this.wrapperEl = this.container.querySelector('#poker-table-wrapper');
    this.topbarEl = this.container.querySelector('.table-topbar');

    this._onResize = () => this.fitTable();
    window.addEventListener('resize', this._onResize);
    window.addEventListener('orientationchange', this._onResize);
    if (window.ResizeObserver) {
      this._ro = new ResizeObserver(() => this.fitTable());
      this._ro.observe(this.tableControlsEl);
      this._ro.observe(this.topbarEl);
    }
    this.fitTable();
  }

  detectLayout() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vh > vw && vw < 820) return 'portrait';
    if (vh < 560) return 'landscape';
    return 'desktop';
  }

  fitTable() {
    if (!this.fitEl || !this.screenEl) return;
    const name = this.detectLayout();
    const spec = LAYOUTS[name];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const compact = name !== 'desktop';

    this.screenEl.dataset.layout = name;
    const controlsH = this.tableControlsEl.offsetHeight || 0;
    const topH = this.topbarEl.offsetHeight || 0;
    this.screenEl.style.setProperty('--controls-h', `${controlsH}px`);

    const availW = vw - (compact ? 8 : 40);
    const availH = vh - topH - controlsH - (compact ? 10 : 28);
    let scale = Math.min(availW / spec.w, availH / spec.h);
    scale = Math.max(0.3, Math.min(scale, compact ? 1.25 : 1.3));

    this.wrapperEl.style.width = `${spec.w}px`;
    this.wrapperEl.style.height = `${spec.h}px`;
    this.wrapperEl.style.transform = `scale(${scale})`;
    this.fitEl.style.width = `${Math.round(spec.w * scale)}px`;
    this.fitEl.style.height = `${Math.round(spec.h * scale)}px`;

    if (name !== this.layoutName) {
      this.layoutName = name;
      if (!compact) this.setRaiseOpen(false);
      if (this.lastState) this.renderSeats(this.lastState);
    }
  }

  isCompact() {
    return this.layoutName !== null && this.layoutName !== 'desktop';
  }

  setRaiseOpen(open) {
    this.raiseOpen = !!open;
    if (this.tableControlsEl) this.tableControlsEl.classList.toggle('raise-open', this.raiseOpen);
    if (!this.raiseOpen && this.raiseTitle && this.raiseTitle.textContent === 'XÁC NHẬN') {
      this.raiseTitle.textContent = 'TỐ CƯỢC';
    }
  }

  setConnectionState(connected) {
    const badge = this.container.querySelector('#conn-badge');
    if (badge) badge.style.display = connected ? 'none' : 'inline-flex';
  }

  /** Bong bóng chat/biểu cảm hiện ngay trên ghế người gửi (rất cần trên mobile vì không có khung log) */
  showChatBubble(userId, text) {
    this.chatBubbles.set(userId, { text, until: Date.now() + 3500 });
    if (!this.lastState) return;
    const idx = this.lastState.seats.findIndex((s) => s && s.id === userId);
    if (idx < 0) return;
    const seatEl = this.container.querySelector(`.player-seat[data-seat="${idx}"]`);
    if (seatEl) this.attachChatBubble(seatEl, userId);
  }

  attachChatBubble(seatEl, userId) {
    const info = this.chatBubbles.get(userId);
    if (!info || info.until <= Date.now()) {
      this.chatBubbles.delete(userId);
      return;
    }
    const old = seatEl.querySelector('.chat-bubble');
    if (old) old.remove();
    const bubble = document.createElement('div');
    bubble.className = 'chat-bubble';
    bubble.textContent = info.text;
    seatEl.appendChild(bubble);
    this._later(() => bubble.remove(), info.until - Date.now());
  }

  renderBaseLayout() {
    this.container.innerHTML = `
      <div class="table-screen">
        <!-- Top Navigation Bar -->
        <header class="table-topbar">
          <div class="topbar-left">
            <button id="btn-leave-table" class="btn-topbar" title="Quay lại sảnh chờ">
              <span class="icon">🚪</span> <span class="label">Rời Bàn</span>
            </button>
            <div class="table-info-badge">
              <span id="table-name-display" class="table-name">Texas Hold'em</span>
              <span id="table-blinds-display" class="table-blinds">Blinds: $50 / $100</span>
            </div>
            <span id="table-host-badge" class="host-badge" style="display: none;">👑 Chủ Phòng</span>
            <span id="tour-hud-badge" class="tour-hud-badge" style="display: none;">🏆 LV.1</span>
            <span id="conn-badge" class="conn-badge" style="display: none;">⚠ Mất kết nối…</span>
          </div>

          <div class="topbar-right">
            <button id="btn-share-room" class="btn-topbar btn-share" title="Sao chép link mời bạn cùng chơi">
              <span>🔗</span> <span class="label">Mời Bạn</span>
            </button>
            <button id="btn-hand-history" class="btn-topbar btn-history" title="Xem lịch sử các ván bài">
              <span>📜</span> <span class="label">Lịch Sử Ván</span>
            </button>
            <button id="btn-quick-chat-toggle" class="btn-topbar" title="Gửi biểu cảm / Chat">
              <span>💬</span> <span class="label">Chat</span>
            </button>
            <button id="btn-rebuy-chips" class="btn-topbar btn-rebuy" title="Nạp thêm chip">
              <span>💰</span> <span class="label">Nạp Chip</span>
            </button>
            <button id="btn-toggle-sound" class="btn-topbar" title="Bật/Tắt âm thanh">
              <span id="sound-icon">🔊</span>
            </button>
            <button id="btn-toggle-log" class="btn-topbar" title="Nhật ký ván bài">
              <span>📝</span>
            </button>
          </div>
        </header>

        <!-- Quick Chat / Reaction Popup -->
        <div class="quick-chat-popover" id="quick-chat-popover" style="display: none;">
          <div class="chat-pop-header">
            <span>💬 Biểu Cảm Nhanh</span>
            <button id="btn-close-chat-pop" class="btn-icon">✕</button>
          </div>
          <div class="quick-emojis-row">
            <button class="btn-emoji-quick" data-text="👑">👑</button>
            <button class="btn-emoji-quick" data-text="🔥">🔥</button>
            <button class="btn-emoji-quick" data-text="😂">😂</button>
            <button class="btn-emoji-quick" data-text="👏">👏</button>
            <button class="btn-emoji-quick" data-text="😎">😎</button>
            <button class="btn-emoji-quick" data-text="🚀">🚀</button>
          </div>
          <div class="quick-texts-list">
            <button class="btn-text-quick" data-text="Tố căng thế! 🔥">Tố căng thế! 🔥</button>
            <button class="btn-text-quick" data-text="Đẹp bài rồi, tất tay! 🚀">Đẹp bài rồi, tất tay! 🚀</button>
            <button class="btn-text-quick" data-text="Chơi hay đấy bạn ơi! 👏">Chơi hay đấy bạn ơi! 👏</button>
            <button class="btn-text-quick" data-text="May mắn thôi nhé! 😂">May mắn thôi nhé! 😂</button>
            <button class="btn-text-quick" data-text="Đừng để tôi bắt bài! 👑">Đừng để tôi bắt bài! 👑</button>
          </div>
        </div>

        <!-- Main 2D Poker Canvas / Table Viewport -->
        <main class="table-viewport">
          <div class="table-fit" id="table-fit">
          <div class="poker-table-wrapper" id="poker-table-wrapper">
            <!-- 2D Oval Felt Table with Wooden Rail -->
            <div class="poker-table" id="poker-table-element">
              <div class="table-rail"></div>
              <div class="table-felt">
                <div class="felt-inner-ring"></div>
                <div class="felt-watermark">
                  <span class="logo-title">TEXAS HOLD'EM</span>
                  <span class="logo-sub">POkermon 2D Arena</span>
                </div>

                <!-- Central Community Cards & Pot Area -->
                <div class="community-board" id="community-board">
                  <!-- 5 Community Cards (Flop, Turn, River) -->
                  <div class="board-slots" id="board-card-slots">
                    <div class="card-slot slot-0" data-slot="0"><span class="slot-placeholder">Flop 1</span></div>
                    <div class="card-slot slot-1" data-slot="1"><span class="slot-placeholder">Flop 2</span></div>
                    <div class="card-slot slot-2" data-slot="2"><span class="slot-placeholder">Flop 3</span></div>
                    <div class="card-slot slot-3" data-slot="3"><span class="slot-placeholder">Turn</span></div>
                    <div class="card-slot slot-4" data-slot="4"><span class="slot-placeholder">River</span></div>
                  </div>

                  <!-- Center Pot Display directly under community cards (Matching Reference Image) -->
                  <div class="center-pot-container">
                    <div class="center-pot-pill">
                      <div class="pot-chips-trio">
                        <span class="mini-chip mc-gold"></span>
                        <span class="mini-chip mc-green"></span>
                        <span class="mini-chip mc-red"></span>
                      </div>
                      <span class="center-pot-label">POT:</span>
                      <span id="center-pot-amount" class="center-pot-amount">$0</span>
                    </div>
                    <div id="center-side-pot-info" class="center-side-pot-info"></div>
                  </div>

                  <!-- Stage Tag Indicator -->
                  <div id="board-stage-tag" class="board-stage-tag">VÒNG PRE-FLOP</div>
                </div>

                <!-- Flying Chips Animation Layer -->
                <div class="chips-anim-layer" id="chips-anim-layer"></div>
              </div>
            </div>

            <!-- 6-11 Player Seats Placed Orbitally around the table (Direct child of wrapper!) -->
            <div class="seats-layer" id="seats-container"></div>
            <!-- Pre-hand Dealing Card Flying Animation Layer -->
            <div class="deal-anim-layer" id="deal-anim-layer"></div>
          </div>
          </div>

          <!-- Action Log Drawer Overlay -->
          <aside class="action-log-drawer" id="action-log-drawer">
            <div class="log-header">
              <h3>📜 Diễn Biến Ván Bài</h3>
              <button id="btn-close-log" class="btn-icon">✕</button>
            </div>
            <div class="log-body" id="action-log-list"></div>
          </aside>
        </main>

        <!-- Player Best Hand Helper Overlay -->
        <div class="user-hand-helper" id="user-hand-helper" style="display: none;">
          <span class="helper-icon">💡</span>
          <span class="helper-text" id="user-hand-helper-text">Bài của bạn: Đôi</span>
        </div>

        <!-- Bottom Action Control Panel -->
        <footer class="table-controls" id="table-controls">
          <!-- Active Player Turn Countdown Banner -->
          <div class="player-turn-banner" id="player-turn-banner" style="display: none;">
            <div class="turn-banner-left">
              <span class="turn-pulse-dot"></span>
              <span class="turn-banner-title">ĐẾN LƯỢT BẠN HÀNH ĐỘNG</span>
            </div>
            <div class="turn-timer-clock-wrap">
              <span class="timer-clock-icon">⏱️</span>
              <span class="timer-countdown-text" id="player-timer-digits">15s</span>
              <div class="timer-bar-track">
                <div class="timer-bar-progress" id="player-timer-bar-progress" style="width: 100%;"></div>
              </div>
            </div>
          </div>

          <div class="controls-container">
            <!-- Auto Actions Checkboxes -->
            <div class="auto-actions">
              <label class="auto-label">
                <input type="checkbox" id="chk-auto-check-fold">
                <span>Check / Fold</span>
              </label>
              <label class="auto-label">
                <input type="checkbox" id="chk-auto-call-any">
                <span>Call Any</span>
              </label>
            </div>

            <!-- Raise Slider & Presets -->
            <div class="raise-controls" id="raise-controls-box">
              <div class="raise-slider-row">
                <span class="raise-label">Tố cược:</span>
                <span class="raise-val-badge" id="raise-amount-val">$0</span>
                <input type="range" id="raise-slider" class="raise-slider" min="0" max="1000" step="10">
              </div>
              <div class="raise-presets">
                <button class="btn-preset" data-preset="min">Min</button>
                <button class="btn-preset" data-preset="half-pot">1/2 Pot</button>
                <button class="btn-preset" data-preset="pot">Pot</button>
                <button class="btn-preset" data-preset="all-in">All-in</button>
              </div>
            </div>

            <!-- Main Primary Action Buttons -->
            <div class="action-buttons-group">
              <button id="btn-action-fold" class="btn-action btn-fold">
                <span class="action-hotkey">[F]</span>
                <span class="action-title">BỎ BÀI</span>
                <span class="action-sub">Fold</span>
              </button>
              
              <button id="btn-action-check-call" class="btn-action btn-call">
                <span class="action-hotkey">[C]</span>
                <span class="action-title" id="check-call-title">XEM BÀI</span>
                <span class="action-sub" id="check-call-sub">Check</span>
              </button>
              
              <button id="btn-action-raise" class="btn-action btn-raise">
                <span class="action-hotkey">[R]</span>
                <span class="action-title" id="raise-title">TỐ CƯỢC</span>
                <span class="action-sub" id="raise-sub">Raise</span>
              </button>
            </div>
          </div>
        </footer>

        <!-- Big Winner Announcement Overlay with Time & Winning Cards -->
        <div class="winner-banner" id="winner-banner" style="display: none;">
          <div class="banner-content" style="position: relative;">
            <button id="btn-close-winner-banner" class="btn-icon" style="position: absolute; top: 12px; right: 16px; font-size: 1.2rem; cursor: pointer;">✕</button>
            <div class="banner-crown">🏆</div>
            <div class="showdown-time-badge" id="winner-banner-time">⏱️ Đang cập nhật...</div>
            <h2 id="winner-banner-name">Người chơi thắng!</h2>
            <div class="banner-hand" id="winner-banner-hand">Cù Lũ Át & K</div>
            <div class="banner-amount" id="winner-banner-amount">+$12,500</div>

            <!-- Player cards calculated into result -->
            <div class="winning-cards-section" id="winner-banner-cards-section" style="display: none;">
              <span class="winning-cards-title">🎴 BÀI ĐƯỢC TÍNH VÀO KẾT QUẢ:</span>
              <div class="winning-cards-row" id="winner-banner-cards-row"></div>
            </div>
          </div>
        </div>

        <!-- Room Owner Player Info & Kick Popover -->
        <div class="player-info-popover" id="player-info-popover" style="display: none;">
          <div class="popover-header">
            <h4>👤 Thông Tin Người Chơi</h4>
            <button id="btn-close-player-popover" class="btn-icon">✕</button>
          </div>
          <div class="popover-user-row">
            <div class="popover-avatar" id="popover-avatar">🤠</div>
            <div class="popover-user-meta">
              <span class="popover-name" id="popover-name">Tên người chơi</span>
              <span class="popover-chips" id="popover-chips">$10,000</span>
            </div>
          </div>
          <div class="popover-stats-grid">
            <div class="popover-stat-item">
              <span class="popover-stat-label">Vị trí:</span>
              <span class="popover-stat-val" id="popover-seat">Ghế #1</span>
            </div>
            <div class="popover-stat-item">
              <span class="popover-stat-label">Trạng thái:</span>
              <span class="popover-stat-val" id="popover-status">Đang chơi</span>
            </div>
            <div class="popover-stat-item">
              <span class="popover-stat-label">Loại người chơi:</span>
              <span class="popover-stat-val" id="popover-type">Người thật</span>
            </div>
            <div class="popover-stat-item">
              <span class="popover-stat-label">Cược vòng này:</span>
              <span class="popover-stat-val" id="popover-bet">$0</span>
            </div>
          </div>
          <div class="popover-actions">
            <button class="btn-kick-player" id="btn-kick-player-action">
              ⛔ Kích / Đuổi Khỏi Phòng
            </button>
          </div>
        </div>

        <!-- Tournament Pre-Start Waiting Panel (Host clicks Start) -->
        <div class="tour-waiting-panel" id="tour-waiting-panel" style="display: none;">
          <div class="tour-waiting-title" id="tour-waiting-title">🏆 GIẢI ĐẤU TOURNAMENT</div>
          <div class="tour-waiting-meta" id="tour-waiting-meta">Chip khởi đầu: 100 BB • Tăng x2 mù mỗi vòng Dealer • Phòng sẽ khóa khi bắt đầu</div>
          <div class="tour-waiting-count" id="tour-waiting-count">Đã vào bàn: 1 / 11 người chơi</div>
          <button id="btn-start-tournament" class="btn-start-tournament" style="display: none;">
            🚀 BẮT ĐẦU GIẢI ĐẤU
          </button>
          <div class="tour-waiting-guest-msg" id="tour-waiting-guest-msg" style="display: none;">
            ⏳ Đang chờ Chủ phòng ấn Bắt đầu giải đấu...
          </div>
        </div>

        <!-- Tournament Champion End Overlay -->
        <div class="tournament-end-overlay" id="tournament-end-overlay" style="display: none;">
          <div class="tournament-end-card">
            <div class="banner-crown">👑</div>
            <div class="tour-end-kicker">GIẢI ĐẤU ĐÃ KẾT THÚC</div>
            <h2 id="tour-champion-name">Nhà Vô Địch</h2>
            <div class="tour-champion-chips" id="tour-champion-chips">$20,000 chips</div>
            <div class="tour-end-summary" id="tour-end-summary">Tổng số ván: 0 • Level cuối: #1</div>
            <div class="tour-standings-list" id="tour-standings-list"></div>
            <button id="btn-tour-back-lobby" class="btn-primary" style="margin-top: 12px; width: 100%;">
              🚪 Quay Lại Sảnh Chờ
            </button>
          </div>
        </div>

        <!-- Hand History Modal -->
        <div class="hand-history-modal" id="hand-history-modal" style="display: none;">
          <div class="hand-history-card">
            <div class="hand-history-header">
              <h3>📜 Lịch Sử Chi Tiết Từng Ván Đấu</h3>
              <button id="btn-close-history-modal" class="btn-icon" style="font-size: 1.2rem; cursor: pointer;">✕</button>
            </div>
            <div class="hand-history-body" id="hand-history-list">
              <div class="history-empty-state">Đang tải lịch sử các ván đấu...</div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  bindDOMReferences() {
    this.tableNameEl = this.container.querySelector('#table-name-display');
    this.tableBlindsEl = this.container.querySelector('#table-blinds-display');

    // Central Pot Elements
    this.centerPotAmountEl = this.container.querySelector('#center-pot-amount');
    this.centerSidePotInfoEl = this.container.querySelector('#center-side-pot-info');

    // Community Board Elements
    this.boardSlotsEl = this.container.querySelector('#board-card-slots');
    this.boardStageTagEl = this.container.querySelector('#board-stage-tag');
    this.seatsContainerEl = this.container.querySelector('#seats-container');
    this.dealAnimLayerEl = this.container.querySelector('#deal-anim-layer');
    this.chipsAnimLayerEl = this.container.querySelector('#chips-anim-layer');
    this.logDrawerEl = this.container.querySelector('#action-log-drawer');
    this.logListEl = this.container.querySelector('#action-log-list');

    this.userHandHelperEl = this.container.querySelector('#user-hand-helper');
    this.userHandHelperTextEl = this.container.querySelector('#user-hand-helper-text');

    // Player Turn Countdown Banner
    this.playerTurnBannerEl = this.container.querySelector('#player-turn-banner');
    this.playerTimerDigitsEl = this.container.querySelector('#player-timer-digits');
    this.playerTimerBarProgressEl = this.container.querySelector('#player-timer-bar-progress');

    // Action Controls
    this.tableControlsEl = this.container.querySelector('#table-controls');
    this.btnFold = this.container.querySelector('#btn-action-fold');
    this.btnCheckCall = this.container.querySelector('#btn-action-check-call');
    this.checkCallTitle = this.container.querySelector('#check-call-title');
    this.checkCallSub = this.container.querySelector('#check-call-sub');
    this.btnRaise = this.container.querySelector('#btn-action-raise');
    this.raiseTitle = this.container.querySelector('#raise-title');
    this.raiseSub = this.container.querySelector('#raise-sub');

    this.raiseControlsBox = this.container.querySelector('#raise-controls-box');
    this.raiseSlider = this.container.querySelector('#raise-slider');
    this.raiseAmountVal = this.container.querySelector('#raise-amount-val');

    this.chkAutoCheckFold = this.container.querySelector('#chk-auto-check-fold');
    this.chkAutoCallAny = this.container.querySelector('#chk-auto-call-any');

    this.hostBadgeEl = this.container.querySelector('#table-host-badge');
    this.tourHudBadgeEl = this.container.querySelector('#tour-hud-badge');
    this.btnRebuyChips = this.container.querySelector('#btn-rebuy-chips');
    this.tourWaitingPanel = this.container.querySelector('#tour-waiting-panel');
    this.tourWaitingTitle = this.container.querySelector('#tour-waiting-title');
    this.tourWaitingMeta = this.container.querySelector('#tour-waiting-meta');
    this.tourWaitingCount = this.container.querySelector('#tour-waiting-count');
    this.btnStartTournament = this.container.querySelector('#btn-start-tournament');
    this.tourWaitingGuestMsg = this.container.querySelector('#tour-waiting-guest-msg');
    this.tourEndOverlay = this.container.querySelector('#tournament-end-overlay');
    this.winnerBannerEl = this.container.querySelector('#winner-banner');
    this.winnerBannerName = this.container.querySelector('#winner-banner-name');
    this.winnerBannerHand = this.container.querySelector('#winner-banner-hand');
    this.winnerBannerAmount = this.container.querySelector('#winner-banner-amount');
    this.winnerBannerTime = this.container.querySelector('#winner-banner-time');
    this.winnerBannerCardsSection = this.container.querySelector('#winner-banner-cards-section');
    this.winnerBannerCardsRow = this.container.querySelector('#winner-banner-cards-row');

    // Room Owner Popover & Hand History Modal
    this.playerInfoPopover = this.container.querySelector('#player-info-popover');
    this.handHistoryModal = this.container.querySelector('#hand-history-modal');
    this.handHistoryList = this.container.querySelector('#hand-history-list');
    this.selectedPlayerForKick = null;

    // Quick Chat popover
    this.chatPopover = this.container.querySelector('#quick-chat-popover');
  }

  bindEvents() {
    // Leave table
    this.container.querySelector('#btn-leave-table').addEventListener('click', () => {
      if (confirm('Bạn có chắc chắn muốn rời bàn chơi và quay lại sảnh chờ?')) {
        if (this.onLeave) this.onLeave();
      }
    });

    // Share link: dùng Web Share API trên điện thoại, còn lại thì sao chép vào clipboard
    this.container.querySelector('#btn-share-room').addEventListener('click', async () => {
      const shareUrl = this.roomId ? `${this.lanUrl}/?room=${encodeURIComponent(this.roomId)}` : this.lanUrl;
      if (navigator.share) {
        try {
          await navigator.share({ title: 'POkermon Hold\'em', text: 'Vào bàn poker cùng mình nhé!', url: shareUrl });
          return;
        } catch (e) {
          if (e && e.name === 'AbortError') return; // người dùng huỷ
        }
      }
      try {
        await navigator.clipboard.writeText(shareUrl);
        showToast('🔗 Đã sao chép link bàn chơi — gửi cho bạn bè để cùng vào bàn!', 'ok');
      } catch (e) {
        prompt('Sao chép link bàn chơi để gửi cho bạn bè:', shareUrl);
      }
    });

    // Quick chat toggle
    const btnQuickChat = this.container.querySelector('#btn-quick-chat-toggle');
    const btnCloseChat = this.container.querySelector('#btn-close-chat-pop');
    btnQuickChat.addEventListener('click', () => {
      this.chatPopover.style.display = this.chatPopover.style.display === 'none' ? 'block' : 'none';
    });
    btnCloseChat.addEventListener('click', () => {
      this.chatPopover.style.display = 'none';
    });

    // Quick chat click actions
    this.container.querySelectorAll('.btn-emoji-quick, .btn-text-quick').forEach(btn => {
      btn.addEventListener('click', () => {
        const text = btn.dataset.text;
        if (this.onChat) this.onChat(text);
        this.chatPopover.style.display = 'none';
      });
    });

    // Rebuy chips
    this.container.querySelector('#btn-rebuy-chips').addEventListener('click', () => {
      if (this.onUserRebuy) this.onUserRebuy();
    });

    // Start Tournament (Host only)
    if (this.btnStartTournament) {
      this.btnStartTournament.addEventListener('click', () => {
        if (this.onStartTournament) this.onStartTournament();
      });
    }

    // Back to Lobby from Tournament Champion overlay
    const btnTourBack = this.container.querySelector('#btn-tour-back-lobby');
    if (btnTourBack) {
      btnTourBack.addEventListener('click', () => {
        if (this.onLeave) this.onLeave();
      });
    }

    // Sound toggle
    const btnSound = this.container.querySelector('#btn-toggle-sound');
    const soundIcon = this.container.querySelector('#sound-icon');
    btnSound.addEventListener('click', () => {
      const isMuted = sound.toggleMute();
      soundIcon.textContent = isMuted ? '🔇' : '🔊';
    });

    // Toggle log drawer
    const btnLog = this.container.querySelector('#btn-toggle-log');
    const btnCloseLog = this.container.querySelector('#btn-close-log');
    btnLog.addEventListener('click', () => {
      this.logDrawerEl.classList.toggle('open');
    });
    btnCloseLog.addEventListener('click', () => {
      this.logDrawerEl.classList.remove('open');
    });

    // Close winner celebration banner
    const btnCloseBanner = this.container.querySelector('#btn-close-winner-banner');
    if (btnCloseBanner) {
      btnCloseBanner.addEventListener('click', () => {
        this.winnerBannerEl.style.display = 'none';
        this.winnerBannerEl.classList.remove('animate-banner');
      });
    }

    // Hand history modal toggle
    const btnHistory = this.container.querySelector('#btn-hand-history');
    const btnCloseHistory = this.container.querySelector('#btn-close-history-modal');
    if (btnHistory) {
      btnHistory.addEventListener('click', () => this.openHandHistoryModal());
    }
    if (btnCloseHistory) {
      btnCloseHistory.addEventListener('click', () => {
        this.handHistoryModal.style.display = 'none';
      });
    }

    // Close player info popover
    const btnClosePopover = this.container.querySelector('#btn-close-player-popover');
    if (btnClosePopover) {
      btnClosePopover.addEventListener('click', () => {
        this.playerInfoPopover.style.display = 'none';
      });
    }

    // Confirm kick action (room owner only)
    const btnKickAction = this.container.querySelector('#btn-kick-player-action');
    if (btnKickAction) {
      btnKickAction.addEventListener('click', () => {
        if (!this.selectedPlayerForKick) return;
        const p = this.selectedPlayerForKick;
        if (confirm(`Bạn có chắc chắn muốn kích/đuổi ${p.name} ra khỏi bàn chơi không?`)) {
          if (this.onKickPlayer) {
            this.onKickPlayer(p.id);
          }
          this.playerInfoPopover.style.display = 'none';
        }
      });
    }

    // Action button clicks
    this.btnFold.addEventListener('click', () => this.handleUserActionClick('fold'));
    this.btnCheckCall.addEventListener('click', () => this.handleUserActionClick('call-or-check'));
    this.btnRaise.addEventListener('click', () => this.handleUserActionClick('raise'));

    // Raise slider input
    this.raiseSlider.addEventListener('input', (e) => {
      const val = Number(e.target.value);
      this.raiseAmountVal.textContent = `$${val.toLocaleString()}`;
      this.raiseSub.textContent = `$${val.toLocaleString()}`;
    });

    // Raise preset buttons
    const presetButtons = this.container.querySelectorAll('.btn-preset');
    presetButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        if (!this.lastState) return;
        const preset = btn.dataset.preset;
        const user = this.lastState.seats[this.userSeatIndex];
        if (!user) return;

        const pot = this.lastState.pot || 0;
        const currentBet = this.lastState.currentBet || 0;
        const userBet = user.currentBet || 0;
        const minRaise = this.lastState.minRaise || this.lastState.bigBlind || 100;
        const minTotal = currentBet + minRaise;
        const maxTotal = userBet + user.chips;

        let target = minTotal;
        if (preset === 'min') {
          target = minTotal;
        } else if (preset === 'half-pot') {
          target = Math.max(minTotal, currentBet + Math.floor(pot * 0.5));
        } else if (preset === 'pot') {
          target = Math.max(minTotal, currentBet + pot);
        } else if (preset === 'all-in') {
          target = maxTotal;
        }

        target = Math.min(maxTotal, Math.max(minTotal, target));
        this.raiseSlider.value = target;
        this.raiseAmountVal.textContent = `$${target.toLocaleString()}`;
        this.raiseSub.textContent = `$${target.toLocaleString()}`;
      });
    });

    // Hotkey support (F for Fold, C for Check/Call, R for Raise) - gỡ listener khi rời bàn (destroy)
    this._onKeyDown = (e) => {
      if (e.target.tagName === 'INPUT') return;
      if (this.lastState && this.lastState.currentTurnSeat === this.userSeatIndex) {
        if (e.key === 'f' || e.key === 'F') {
          this.handleUserActionClick('fold');
        } else if (e.key === 'c' || e.key === 'C') {
          this.handleUserActionClick('call-or-check');
        } else if (e.key === 'r' || e.key === 'R') {
          this.handleUserActionClick('raise');
        }
      }
    };
    window.addEventListener('keydown', this._onKeyDown);

    // Auto actions change
    this.chkAutoCheckFold.addEventListener('change', (e) => {
      this.autoCheckFold = e.target.checked;
      if (this.autoCheckFold) this.chkAutoCallAny.checked = false;
    });

    this.chkAutoCallAny.addEventListener('change', (e) => {
      this.autoCallAny = e.target.checked;
      if (this.autoCallAny) this.chkAutoCheckFold.checked = false;
    });
  }

  handleUserActionClick(type) {
    if (!this.lastState || this.lastState.currentTurnSeat !== this.userSeatIndex) return;
    const user = this.lastState.seats[this.userSeatIndex];
    if (!user || user.isFolded || user.isAllIn) return;

    const userCurrentBet = user.currentBet || 0;
    const callAmount = (this.lastState.currentBet || 0) - userCurrentBet;

    let action = '';
    let amount = 0;

    if (type === 'fold') {
      this.setRaiseOpen(false);
      sound.playFold();
      action = 'fold';
    } else if (type === 'call-or-check') {
      this.setRaiseOpen(false);
      if (callAmount <= 0) {
        sound.playCheckKnock();
        action = 'check';
      } else {
        sound.playChipClick();
        action = 'call';
        amount = this.lastState.currentBet;
      }
    } else if (type === 'raise') {
      // Trên điện thoại: chạm "Tố" lần 1 để mở thanh chọn mức tố, chạm lần 2 để xác nhận
      if (this.isCompact() && !this.raiseOpen) {
        this.setRaiseOpen(true);
        this.raiseTitle.textContent = 'XÁC NHẬN';
        return;
      }
      this.setRaiseOpen(false);
      sound.playChipClick();
      action = 'raise';
      amount = Number(this.raiseSlider.value);
    }

    if (this.onUserAction) {
      this.onUserAction(action, amount);
    }
  }

  onPlayerActionFired({ seatIndex, actionType }) {
    if (actionType === 'fold') {
      sound.playFold();
    } else if (actionType === 'check') {
      sound.playCheckKnock();
    } else if (actionType === 'call' || actionType === 'raise') {
      sound.playChipClick();
    }
  }

  onTimerTick({ seatIndex, remaining, limit, isBot, isCleared }) {
    if (isCleared || seatIndex < 0) {
      if (this.playerTurnBannerEl) this.playerTurnBannerEl.style.display = 'none';
      const allBadges = this.container.querySelectorAll('.seat-countdown-badge');
      allBadges.forEach(b => {
        b.style.display = 'none';
        b.classList.remove('urgent');
      });
      return;
    }

    // 1. Update countdown badge on active seat
    const seatEl = this.container.querySelector(`.player-seat[data-seat="${seatIndex}"]`);
    if (seatEl) {
      const badge = seatEl.querySelector('.seat-countdown-badge');
      if (badge) {
        badge.style.display = 'flex';
        const secText = badge.querySelector('.timer-badge-sec');
        if (secText) {
          secText.textContent = `${remaining}s`;
        }
        if (remaining <= 5 && !isBot) {
          badge.classList.add('urgent');
        } else {
          badge.classList.remove('urgent');
        }
      }

      // Update SVG circular ring
      const timerRing = seatEl.querySelector('.turn-timer-ring-circle');
      if (timerRing && limit > 0) {
        const radius = 38;
        const circumference = 2 * Math.PI * radius;
        const progress = Math.max(0, Math.min(1, remaining / limit));
        const strokeDashoffset = circumference * (1 - progress);
        timerRing.style.strokeDashoffset = strokeDashoffset;
        if (remaining <= 5 && !isBot) {
          timerRing.classList.add('urgent');
        } else {
          timerRing.classList.remove('urgent');
        }
      }
    }

    // 2. If it is human player's turn, update player turn banner
    if (seatIndex === this.userSeatIndex) {
      if (this.playerTurnBannerEl) {
        this.playerTurnBannerEl.style.display = 'flex';
        if (this.playerTimerDigitsEl) {
          this.playerTimerDigitsEl.textContent = `${remaining}s`;
        }
        if (this.playerTimerBarProgressEl && limit > 0) {
          const pct = Math.max(0, Math.min(100, (remaining / limit) * 100));
          this.playerTimerBarProgressEl.style.width = `${pct}%`;
        }
        if (remaining <= 5) {
          this.playerTurnBannerEl.classList.add('urgent');
          sound.playTimerTick();
        } else {
          this.playerTurnBannerEl.classList.remove('urgent');
        }
      }
    } else {
      if (this.playerTurnBannerEl) {
        this.playerTurnBannerEl.style.display = 'none';
      }
    }
  }

  /**
   * Kiểm tra bài trên tay có thuộc diện phát sáng vàng không:
   * - Đôi mạnh Pre-flop / suốt ván: AA, KK, QQ (rank >= 12)
   * - Đã chia đến lá River (5 lá chung) và hit bài quái vật: Tứ quý (id=8), Thùng phá sảnh (id=9), Sảnh chúa (id=10)
   */
  getGoldenCardClass(holeCards, communityCards = [], shortDeck = false, handResult = null) {
    if (!Array.isArray(holeCards) || holeCards.length < 2) return '';
    if (holeCards.some((c) => !c || c.facedown || !c.rank)) return '';

    // 1. Đã chia đủ 5 lá (đến River) & hit Tứ quý / Thùng phá sảnh / Sảnh chúa
    if (Array.isArray(communityCards) && communityCards.length >= 5) {
      let evalRes = handResult;
      if (!evalRes || !evalRes.type) {
        try {
          evalRes = evaluateHand([...holeCards, ...communityCards], !!shortDeck);
        } catch (e) {
          evalRes = null;
        }
      }
      if (evalRes && evalRes.type && evalRes.type.id >= 8) {
        return 'card-golden-aura card-monster-gold';
      }
    }

    // 2. Bài tẩy mạnh AA, KK, QQ
    if (holeCards[0].rank === holeCards[1].rank && holeCards[0].rank >= 12) {
      return 'card-golden-aura card-pocket-gold';
    }

    return '';
  }

  _showWinnerBanner(result, timeStr) {
    if (!result || !result.winners || result.winners.length === 0) return;
    sound.playWinFanfare();

    const topWinner = result.winners[0];
    const userWon = result.winners.some(w => w.player && w.player.seatIndex === this.userSeatIndex);

    this.winnerBannerName.textContent = userWon ? '🎉 BẠN ĐÃ THẮNG!' : `🏆 ${topWinner.player.name} Thắng!`;
    this.winnerBannerHand.textContent = topWinner.handResult ? topWinner.handResult.description : 'Mọi người đã bỏ bài!';
    this.winnerBannerAmount.textContent = `+$${topWinner.amount.toLocaleString()} chips`;
    if (this.winnerBannerTime) {
      this.winnerBannerTime.textContent = `⏱️ ${timeStr} • Ván #${result.handNumber || ''}`;
    }

    if (this.winnerBannerCardsSection && this.winnerBannerCardsRow) {
      const cardsToDisplay = (topWinner.winningCards && topWinner.winningCards.length > 0)
        ? topWinner.winningCards
        : (topWinner.handResult && topWinner.handResult.best5Cards ? topWinner.handResult.best5Cards : (topWinner.player && topWinner.player.holeCards ? topWinner.player.holeCards : []));

      if (cardsToDisplay.length > 0) {
        this.winnerBannerCardsSection.style.display = 'flex';
        this.winnerBannerCardsRow.innerHTML = cardsToDisplay.map((c, idx) => this.createCardHTML(c, true, idx)).join('');
      } else {
        this.winnerBannerCardsSection.style.display = 'none';
      }
    }

    this.winnerBannerEl.style.display = 'flex';
    this.winnerBannerEl.classList.add('animate-banner');

    this._later(() => {
      this.winnerBannerEl.classList.remove('animate-banner');
      this.winnerBannerEl.style.display = 'none';
    }, 4200);
  }

  onHandEndCelebration(result) {
    if (!result || !result.winners || result.winners.length === 0) return;

    // Format timestamp
    const d = result.endTime ? new Date(result.endTime) : new Date();
    const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')} - ${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()}`;

    const showdownPlayers = result.showdownPlayers || [];
    if (showdownPlayers.length > 0) {
      // Vòng Showdown: Lật slow-motion bài của tất cả người chơi TRƯỚC, sau đó mới tính & hiển thị kết quả thắng!
      this._revealShowdownCards(
        showdownPlayers,
        result.winners || [],
        timeStr,
        result.handNumber,
        result.revealDurationMs,
        result.communityCards || (this.lastState ? this.lastState.communityCards : []),
        () => this._showWinnerBanner(result, timeStr)
      );
    } else {
      // Thắng không cần so bài (mọi người bỏ bài) -> hiện kết quả ngay
      this._showWinnerBanner(result, timeStr);
    }
  }

  /**
   * Showdown Slow-Motion:
   * 1. Lật chậm từng lá bài của từng người chơi tham gia showdown (0.95s / lá).
   * 2. Sau khi tất cả đã lật bài xong mới hiện danh hiệu Thắng & bật bảng kết quả ván đấu.
   */
  _revealShowdownCards(showdownPlayers, winners, timeStr, handNumber, revealDurationMs, communityCards, onAllRevealed) {
    const existingOverlay = this.container.querySelector('#showdown-reveal-overlay');
    if (existingOverlay) existingOverlay.remove();

    const winnerIds = new Set((winners || []).map(w => w.player && w.player.id).filter(Boolean));
    const perPlayerMs = 1750;
    const startDelayMs = 450;
    const totalMs = Math.max(revealDurationMs || 9500, startDelayMs + showdownPlayers.length * perPlayerMs + 4200);
    const shortDeck = !!(this.lastState && this.lastState.shortDeck);

    const overlay = document.createElement('div');
    overlay.id = 'showdown-reveal-overlay';
    overlay.className = 'showdown-reveal-overlay';
    overlay.innerHTML = `
      <div class="showdown-reveal-panel">
        <div class="showdown-reveal-title">
          <span id="showdown-title-text">🎬 Đang Lật Bài Showdown (Slow-Motion)...</span>
          <span style="font-size: 0.75rem; color: #94a3b8; font-weight: normal; margin-left: 10px;">⏱️ ${timeStr || ''} • Ván #${handNumber || ''}</span>
        </div>
        <div class="showdown-cards-row" id="showdown-cards-row"></div>
        <div class="showdown-countdown-bar">
          <div class="showdown-countdown-fill" id="showdown-countdown-fill"></div>
        </div>
        <div class="showdown-countdown-text" id="showdown-countdown-text">Ván mới bắt đầu sau <span id="showdown-secs">${Math.ceil(totalMs / 1000)}</span>s</div>
      </div>
    `;

    this.container.querySelector('.table-screen').appendChild(overlay);

    const titleTextEl = overlay.querySelector('#showdown-title-text');
    const cardsRow = overlay.querySelector('#showdown-cards-row');
    const countdownFill = overlay.querySelector('#showdown-countdown-fill');
    const secsEl = overlay.querySelector('#showdown-secs');

    // Render mỗi người chơi (ban đầu úp bài, ẩn danh hiệu Thắng và tên bộ bài)
    showdownPlayers.forEach((sp) => {
      const slotEl = document.createElement('div');
      slotEl.className = 'showdown-player-slot';
      slotEl.dataset.playerId = sp.id;

      const best5Html = (sp.handResult && sp.handResult.best5Cards && sp.handResult.best5Cards.length > 0)
        ? `<div class="showdown-best5-tag showdown-hidden-info">Bài tính vào kết quả: ${sp.handResult.best5Cards.map(c => `<span style="color:${c.suit==='h'||c.suit==='d'?'#ef4444':'#f8fafc'}; font-weight:bold;">${this.formatCardRank(c)}${c.suitInfo?c.suitInfo.symbol:(c.suit==='s'?'♠':c.suit==='h'?'♥':c.suit==='d'?'♦':'♣')}</span>`).join(' ')}</div>`
        : '';

      slotEl.innerHTML = `
        <div class="showdown-player-name">
          <span>${escapeHtml(sp.avatar || '')} ${escapeHtml(sp.name)}</span>
          <span class="showdown-win-badge" style="display:none;"> 🏆 (THẮNG)</span>
        </div>
        <div class="showdown-hole-cards" id="showdown-cards-${sp.id}">
          ${(sp.holeCards || []).map((_, ci) => `
            <div class="poker-card card-back showdown-card-slot" data-card-idx="${ci}">
              <div class="card-back-pattern"></div>
            </div>
          `).join('')}
        </div>
        ${sp.handResult ? `<div class="showdown-hand-label showdown-hidden-info">${sp.handResult.description}</div>` : ''}
        ${best5Html}
      `;
      cardsRow.appendChild(slotEl);
    });

    // Lật chậm từng người chơi -> từng lá bài (slow-motion)
    showdownPlayers.forEach((sp, idx) => {
      const playerStart = startDelayMs + idx * perPlayerMs;
      const goldenCls = this.getGoldenCardClass(sp.holeCards, communityCards, shortDeck, sp.handResult);

      this._later(() => {
        if (!sp.holeCards || sp.holeCards.length === 0) return;
        const slotEl = overlay.querySelector(`.showdown-player-slot[data-player-id="${sp.id}"]`);
        const cardSlotsContainer = overlay.querySelector(`#showdown-cards-${sp.id}`);
        if (!cardSlotsContainer) return;

        if (slotEl) slotEl.classList.add('is-revealing');

        sp.holeCards.forEach((card, ci) => {
          this._later(() => {
            const cardSlot = cardSlotsContainer.querySelector(`[data-card-idx="${ci}"]`);
            if (!cardSlot) return;
            const isRed = card.suit === 'h' || card.suit === 'd';
            const suitColor = isRed ? '#dc2626' : '#0f172a';
            const rankLabel = this.formatCardRank(card);
            const suitSym = card.suitInfo ? card.suitInfo.symbol : (card.suit === 's' ? '♠' : card.suit === 'h' ? '♥' : card.suit === 'd' ? '♦' : '♣');
            cardSlot.className = `poker-card card-front card-slowmo-flip ${isRed ? 'suit-red' : 'suit-black'} ${goldenCls}`;
            cardSlot.style.setProperty('--suit-col', suitColor);
            cardSlot.innerHTML = `
              <div class="card-corner top-left"><span class="card-rank">${rankLabel}</span></div>
              <div class="card-center-suit">${suitSym}</div>
              <div class="card-corner bottom-right"><span class="card-rank">${rankLabel}</span></div>
            `;
            sound.playCardDeal();
          }, ci * 650);
        });

        // Sau khi lật xong 2 lá của người này -> hiện tên bộ bài của họ
        this._later(() => {
          if (slotEl) {
            slotEl.classList.remove('is-revealing');
            slotEl.querySelectorAll('.showdown-hidden-info').forEach((el) => el.classList.remove('showdown-hidden-info'));
          }
        }, 1450);
      }, playerStart);
    });

    // Sau khi TẤT CẢ người chơi đã lật xong -> mới tính kết quả, highlight người thắng & hiện Winner Banner!
    const allDoneMs = startDelayMs + showdownPlayers.length * perPlayerMs + 300;
    this._later(() => {
      if (titleTextEl) titleTextEl.textContent = '🏆 Kết Quả Showdown';
      showdownPlayers.forEach((sp) => {
        if (!winnerIds.has(sp.id)) return;
        const slotEl = overlay.querySelector(`.showdown-player-slot[data-player-id="${sp.id}"]`);
        if (slotEl) {
          slotEl.classList.add('is-winner');
          const badge = slotEl.querySelector('.showdown-win-badge');
          if (badge) badge.style.display = 'inline';
        }
      });
      if (typeof onAllRevealed === 'function') onAllRevealed();
    }, allDoneMs);

    // Countdown bar animation matching server delay
    const startTime = Date.now();
    const countdownInterval = this._every(() => {
      const elapsed = Date.now() - startTime;
      const remaining = Math.max(0, totalMs - elapsed);
      const pct = (elapsed / totalMs) * 100;
      countdownFill.style.width = `${Math.min(100, pct)}%`;
      secsEl.textContent = Math.ceil(remaining / 1000);
      if (elapsed >= totalMs) {
        this._clearEvery(countdownInterval);
        overlay.remove();
      }
    }, 200);

    // Safety cleanup
    this._later(() => {
      this._clearEvery(countdownInterval);
      const el = this.container.querySelector('#showdown-reveal-overlay');
      if (el) el.remove();
    }, totalMs + 1000);
  }

  renderGameState(state) {
    this.lastState = state;
    if (state.userSeatIndex !== undefined) {
      this.userSeatIndex = state.userSeatIndex;
    }

    this.tableNameEl.textContent = state.name || 'Texas Hold\'em';
    this.tableBlindsEl.textContent = state.isTournament
      ? `LV.${state.blindLevel || 1} • Blinds: $${state.smallBlind.toLocaleString()} / $${state.bigBlind.toLocaleString()}`
      : `Blinds: $${state.smallBlind} / $${state.bigBlind}`;

    // Tournament HUD, Lock badge & Rebuy visibility
    if (this.btnRebuyChips) {
      this.btnRebuyChips.style.display = state.isTournament ? 'none' : '';
    }
    if (this.tourHudBadgeEl) {
      if (state.isTournament) {
        const lockIcon = state.isLocked ? '🔒 ' : '';
        const modeTag = state.shortDeck ? '6+ ' : '';
        this.tourHudBadgeEl.textContent = `${lockIcon}🏆 ${modeTag}LV.${state.blindLevel || 1}`;
        this.tourHudBadgeEl.title = `Dealer di chuyển: ${state.orbitProgress || 0}/${state.orbitTotal || 4} vị trí (đủ 4 sẽ tăng mù)`;
        this.tourHudBadgeEl.style.display = 'inline-flex';
      } else {
        this.tourHudBadgeEl.style.display = 'none';
      }
    }

    // Tournament Pre-Start Waiting Panel (Hỗ trợ đăng ký trước, hẹn giờ & chủ phòng đá người chơi)
    if (this.tourWaitingPanel) {
      if (state.isTournament && state.tournamentStatus === 'WAITING_START') {
        const seatedCount = (state.seats || []).filter(Boolean).length;
        const regList = Array.isArray(state.registeredPlayers) ? state.registeredPlayers : [];
        const totalReady = Math.max(seatedCount, regList.length);
        const maxSeats = (state.seats || []).length;
        const startStack = (state.initialBigBlind || state.bigBlind) * 100;
        const schedStr = state.scheduledStartAt
          ? ` • ⏰ Bắt đầu: ${new Date(state.scheduledStartAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' })}`
          : '';
        this.tourWaitingTitle.textContent = state.shortDeck
          ? '🔥 SHORT DECK TOURNAMENT (36 LÁ)'
          : '🏆 GIẢI ĐẤU POKER TOURNAMENT';
        this.tourWaitingMeta.textContent =
          `Cấp $${startStack.toLocaleString()} chips (100 BB) • Blinds đầu $${state.smallBlind}/$${state.bigBlind} (Dealer qua 4 vị trí tăng mù: Lv2 +100%, Lv3 +70%, Lv4 +50%, Lv5+ +33%, làm tròn hàng trăm)${schedStr}`;

        const regPills = regList.map((r) => {
          const canKick = state.isOwner && r.id !== this.userId;
          const kickBtn = canKick
            ? `<button type="button" class="btn-kick-reg" data-uid="${escapeHtml(r.id)}" data-uname="${escapeHtml(r.username)}" title="Đá ${escapeHtml(r.username)} khỏi phòng">✕</button>`
            : '';
          return `<span class="tour-reg-pill ${r.online ? 'is-online' : 'is-offline'}">${escapeHtml(r.avatar || '🤠')} ${escapeHtml(r.username)} ${r.online ? '🟢' : '🕒'}${kickBtn}</span>`;
        }).join('');
        this.tourWaitingCount.innerHTML =
          `<div>Đã đăng ký: <strong>${totalReady} / ${maxSeats}</strong> (${seatedCount} đang trong phòng)</div>` +
          (regPills ? `<div class="tour-reg-list">${regPills}</div>` : '');

        if (state.isOwner && this.onKickPlayer) {
          this.tourWaitingCount.querySelectorAll('.btn-kick-reg').forEach((btn) => {
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              const uid = btn.dataset.uid;
              const uname = btn.dataset.uname || 'người chơi này';
              if (confirm(`Đá "${uname}" ra khỏi phòng giải đấu?`)) {
                this.onKickPlayer(uid);
              }
            });
          });
        }

        if (state.isOwner) {
          this.btnStartTournament.style.display = 'inline-flex';
          this.btnStartTournament.disabled = totalReady < 2;
          this.btnStartTournament.textContent = totalReady < 2
            ? '⏳ Chờ ít nhất 2 người đăng ký...'
            : `🚀 BẮT ĐẦU GIẢI ĐẤU (${totalReady} người)`;
          this.tourWaitingGuestMsg.style.display = 'none';
        } else {
          this.btnStartTournament.style.display = 'none';
          this.tourWaitingGuestMsg.style.display = 'block';
        }
        this.tourWaitingPanel.style.display = 'flex';
      } else {
        this.tourWaitingPanel.style.display = 'none';
      }
    }

    // If reconnecting to an already finished tournament
    if (state.isTournament && state.tournamentStatus === 'FINISHED' && this.tourEndOverlay && this.tourEndOverlay.style.display === 'none') {
      this.showTournamentEndOverlay({
        winner: state.tournamentWinner,
        eliminations: [...(state.eliminations || [])].reverse(),
        totalHands: state.handCount || 0,
        finalBlindLevel: state.blindLevel,
        finalSmallBlind: state.smallBlind,
        finalBigBlind: state.bigBlind
      });
    }

    // 1. Update Center Pot & Side Pots
    if (this.centerPotAmountEl) {
      this.centerPotAmountEl.textContent = `$${(state.pot || 0).toLocaleString()}`;
    }

    this.boardStageTagEl.textContent = this.getStageLabel(state.stage);

    // 2. Render Community Cards at Center
    this.renderCommunityCards(state.communityCards || []);

    // 2b. Trigger pre-hand dealing animation when a new hand begins
    const isNewDeal = state.handCount && state.handCount !== this.lastAnimatedHandCount && state.stage === 'PREFLOP';
    this.justDealtHand = !!isNewDeal;

    // 3. Render Player Seats Orbitally
    this.renderSeats(state);

    if (isNewDeal) {
      this.lastAnimatedHandCount = state.handCount;
      this.playDealAnimation(state);
    }

    // 4. Update User Action Bar Controls
    this.updateControls(state);

    // 5. Update Real-time Hand Helper for user
    this.updateUserHandHelper(state);
  }

  getStageLabel(stage) {
    switch (stage) {
      case 'WAITING': return 'Đang đợi ván mới...';
      case 'DEALING': return 'Đang chia bài...';
      case 'PREFLOP': return 'Vòng Pre-Flop';
      case 'FLOP': return 'Vòng Flop (3 lá)';
      case 'TURN': return 'Vòng Turn (4 lá)';
      case 'RIVER': return 'Vòng River (5 lá)';
      case 'SHOWDOWN': return 'Lật Bài (Showdown)';
      case 'HAND_OVER': return 'Kết thúc ván';
      case 'TOURNAMENT_OVER': return '🏆 Giải đấu kết thúc';
      default: return stage || 'Ván mới';
    }
  }

  /** Hiển thị màn hình vinh danh Nhà Vô Địch khi giải đấu kết thúc */
  showTournamentEndOverlay(data) {
    if (!this.tourEndOverlay) return;
    const winner = data && data.winner;
    const nameEl = this.container.querySelector('#tour-champion-name');
    const chipsEl = this.container.querySelector('#tour-champion-chips');
    const summaryEl = this.container.querySelector('#tour-end-summary');
    const listEl = this.container.querySelector('#tour-standings-list');

    if (nameEl) {
      nameEl.textContent = winner ? `${winner.avatar || '🏆'} ${winner.name}` : 'Giải Đấu Kết Thúc';
    }
    if (chipsEl) {
      chipsEl.textContent = winner ? `$${(winner.chips || 0).toLocaleString()} chips` : '';
    }
    if (summaryEl) {
      summaryEl.textContent =
        `Tổng số ván: ${data.totalHands || 0} • Level mù cuối: #${data.finalBlindLevel || 1} ($${(data.finalSmallBlind || 0).toLocaleString()}/$${(data.finalBigBlind || 0).toLocaleString()})`;
    }
    if (listEl) {
      const rows = [];
      if (winner) {
        rows.push(`<div class="tour-standing-row is-champ"><span>🥇 Hạng #1</span><strong>${escapeHtml(winner.avatar || '')} ${escapeHtml(winner.name)}</strong><span>Vô địch</span></div>`);
      }
      for (const el of (data.eliminations || [])) {
        rows.push(`<div class="tour-standing-row"><span>#${el.rank}</span><span>${escapeHtml(el.avatar || '')} ${escapeHtml(el.name)}</span><span>Bị loại ván #${el.eliminatedAtHand}</span></div>`);
      }
      listEl.innerHTML = rows.join('');
    }
    this.tourEndOverlay.style.display = 'flex';
  }

  renderCommunityCards(communityCards) {
    const placeholderLabels = ['Flop 1', 'Flop 2', 'Flop 3', 'Turn', 'River'];
    const slots = this.boardSlotsEl.querySelectorAll('.card-slot');
    const newlyDealt = [];

    for (let i = 0; i < 5; i++) {
      const slot = slots[i];
      const card = communityCards[i];
      if (card) {
        const cardId = card.id || `${card.rank}${card.suit}`;
        if (!slot.hasChildNodes() || slot.dataset.cardId !== cardId) {
          slot.dataset.cardId = cardId;
          slot.innerHTML = this.createCardHTML(card, true);
          slot.classList.remove('card-enter', 'card-flip-open', 'card-river-slow-reveal');
          slot.classList.add('card-pending-deal');
          newlyDealt.push({ slot, index: i });
        }
      } else {
        slot.innerHTML = `<span class="slot-placeholder">${placeholderLabels[i]}</span>`;
        slot.dataset.cardId = '';
        slot.classList.remove('card-enter', 'card-pending-deal', 'card-flip-open', 'card-river-slow-reveal');
      }
    }

    if (newlyDealt.length > 0) {
      this.playCommunityDealAnimation(newlyDealt);
    }
  }

  /**
   * Animation chia bài cho Flop (lần lượt 3 lá), Turn (1 lá) và River (1 lá):
   * Lá bài úp bay từ bộ bài phía trên xuống từng slot rồi lật mở 3D.
   */
  playCommunityDealAnimation(newlyDealt) {
    if (!this.dealAnimLayerEl || !this.wrapperEl) {
      newlyDealt.forEach(({ slot }) => slot.classList.remove('card-pending-deal'));
      return;
    }

    const spec = LAYOUTS[this.layoutName || 'desktop'];
    const wrapRect = this.wrapperEl.getBoundingClientRect();
    const scaleX = wrapRect.width ? spec.w / wrapRect.width : 1;
    const scaleY = wrapRect.height ? spec.h / wrapRect.height : 1;

    // Bộ bài đặt ở vị trí phía trên giữa mặt bàn
    const fromX = spec.w / 2;
    const fromY = Math.max(70, spec.h * 0.24);

    newlyDealt.forEach(({ slot, index }, step) => {
      const delay = step * 160;
      const isRiver = index === 4;
      this._later(() => {
        const slotRect = slot.getBoundingClientRect();
        const toX = (slotRect.left + slotRect.width / 2 - wrapRect.left) * scaleX;
        const toY = (slotRect.top + slotRect.height / 2 - wrapRect.top) * scaleY;

        const flyEl = document.createElement('div');
        flyEl.className = 'flying-deal-card flying-board-card';
        flyEl.style.setProperty('--from-x', `${fromX}px`);
        flyEl.style.setProperty('--from-y', `${fromY}px`);
        flyEl.style.setProperty('--to-x', `${toX}px`);
        flyEl.style.setProperty('--to-y', `${toY}px`);
        flyEl.style.setProperty('--end-rot', '0deg');
        this.dealAnimLayerEl.appendChild(flyEl);
        sound.playCardDeal();

        // Khi lá bài úp bay chạm slot -> xóa lá bay & lật mở lá bài chung
        // Riêng lá River (slot 4): hiệu ứng lật slow-motion kịch tính kéo dài 3 giây
        this._later(() => {
          flyEl.remove();
          slot.classList.remove('card-pending-deal');
          slot.classList.add(isRiver ? 'card-river-slow-reveal' : 'card-flip-open');
        }, 280);
      }, delay);
    });
  }

  renderSeats(state) {
    this.seatsContainerEl.innerHTML = '';

    const isOwner = state.isOwner === true;
    if (this.hostBadgeEl) {
      this.hostBadgeEl.style.display = isOwner ? 'inline-flex' : 'none';
    }

    const tableWrapper = this.container.querySelector('.poker-table-wrapper');
    if (state.seats.length > 6) {
      this.seatsContainerEl.className = 'seats-layer seats-count-11';
      if (tableWrapper) tableWrapper.classList.add('table-11-max');
    } else {
      this.seatsContainerEl.className = 'seats-layer seats-count-6';
      if (tableWrapper) tableWrapper.classList.remove('table-11-max');
    }

    for (let i = 0; i < state.seats.length; i++) {
      const player = state.seats[i];
      const isUser = i === this.userSeatIndex;
      const isTurn = state.currentTurnSeat === i;
      const isDealer = state.dealerSeat === i;
      const isSB = state.smallBlindSeat === i;
      const isBB = state.bigBlindSeat === i;

      const seatEl = document.createElement('div');
      seatEl.className = `player-seat seat-pos-${i} ${isUser ? 'seat-user' : 'seat-bot'} ${isTurn ? 'is-turn' : ''} ${player && player.isFolded ? 'is-folded' : ''} ${player && player.isAllIn ? 'is-allin' : ''}`;
      seatEl.dataset.seat = i;

      // Điện thoại: xếp ghế theo elip ngay trong JS (desktop dùng toạ độ trong CSS)
      const spec = LAYOUTS[this.layoutName || 'desktop'];
      if (spec.cx) {
        const angle = (Math.PI / 180) * (90 + (i * 360) / state.seats.length);
        const x = spec.cx + spec.rx * Math.cos(angle);
        const y = spec.cy + spec.ry * Math.sin(angle);
        seatEl.style.left = `${x.toFixed(1)}px`;
        seatEl.style.top = `${y.toFixed(1)}px`;
        // Hướng về tâm bàn: dùng để đặt chip cược nằm gọn trong khoảng trống trên mặt nỉ
        const dx = spec.cx - x;
        const dy = spec.cy - y;
        const len = Math.hypot(dx, dy) || 1;
        const distX = this.layoutName === 'portrait' ? 42 : 52;
        const distY = this.layoutName === 'portrait' ? 58 : 48;
        seatEl.style.setProperty('--bx', `${((dx / len) * distX).toFixed(1)}px`);
        seatEl.style.setProperty('--by', `${((dy / len) * distY).toFixed(1)}px`);
      }

      if (!player) {
        seatEl.innerHTML = `
          <div class="empty-seat">
            <span class="empty-icon">+</span>
            <span class="empty-label">Ghế #${i + 1}</span>
          </div>
        `;
        this.seatsContainerEl.appendChild(seatEl);
        continue;
      }

      // Role badge (D, SB, BB) strictly matching official Hold'em rules
      let roleBadge = '';
      if (isDealer) roleBadge = '<div class="seat-badge badge-dealer" title="Dealer Button">D</div>';
      else if (isSB) roleBadge = '<div class="seat-badge badge-sb" title="Small Blind">SB</div>';
      else if (isBB) roleBadge = '<div class="seat-badge badge-bb" title="Big Blind">BB</div>';

      // Digital Countdown Badge on Active Seat
      const countdownBadgeHTML = `
        <div class="seat-countdown-badge ${isTurn ? 'is-active' : ''}" style="display: ${isTurn ? 'flex' : 'none'};">
          <span class="timer-badge-icon">⏱️</span>
          <span class="timer-badge-sec">15s</span>
        </div>
      `;

      // Hole Cards HTML (khi vừa chia ván mới sẽ ẩn tạm để từng lá hiện lên theo đúng nhịp bay)
      let cardsHTML = '';
      if (player.holeCards && player.holeCards.length > 0) {
        const goldenCls = !player.isFolded
          ? this.getGoldenCardClass(player.holeCards, state.communityCards || [], !!state.shortDeck, player.handResult)
          : '';
        cardsHTML = `
          <div class="seat-cards-fan ${goldenCls ? 'has-golden-hand' : ''}">
            ${player.holeCards.map((c, idx) => {
              const showFace = isUser || !c.facedown;
              const pendingCls = this.justDealtHand ? 'card-pending-deal' : '';
              const glowCls = showFace ? goldenCls : '';
              return `<div class="hole-card-wrap ${pendingCls} ${glowCls}" data-card-slot="${idx}">${this.createCardHTML(c, showFace, idx)}</div>`;
            }).join('')}
          </div>
        `;
      }

      // Current Bet Chip Stack (positioned facing center pot)
      let betChipHTML = '';
      if (player.currentBet > 0) {
        betChipHTML = `
          <div class="seat-bet-container">
            <span class="chip-stack-icon">🪙</span>
            <span class="seat-bet-amount">$${player.currentBet.toLocaleString()}</span>
          </div>
        `;
      }

      // Action Speech Bubble
      let actionBubbleHTML = '';
      if (player.lastAction) {
        actionBubbleHTML = `<div class="action-bubble animate-pop">${escapeHtml(player.lastAction)}</div>`;
      }

      // Hand name badge at showdown
      let handResultBadge = '';
      if (player.handResult && (state.stage === 'SHOWDOWN' || state.stage === 'HAND_OVER') && !player.isFolded) {
        handResultBadge = `<div class="hand-result-badge">${player.handResult.type.nameVi}</div>`;
      }

      // Manage/Kick button for room owner on other seats
      let manageBtnHTML = '';
      if (isOwner && !isUser) {
        manageBtnHTML = `<button class="seat-manage-btn" title="Xem thông tin / Đuổi người chơi" data-seat="${i}">⚙️</button>`;
      }

      seatEl.innerHTML = `
        ${manageBtnHTML}
        ${actionBubbleHTML}
        ${countdownBadgeHTML}
        ${cardsHTML}
        
        <div class="avatar-wrapper">
          <svg class="turn-timer-ring" viewBox="0 0 84 84">
            <circle class="turn-timer-ring-bg" cx="42" cy="42" r="38"></circle>
            <circle class="turn-timer-ring-circle" cx="42" cy="42" r="38"></circle>
          </svg>
          <div class="player-avatar-circle">
            <span class="avatar-emoji">${escapeHtml(player.avatar)}</span>
          </div>
          ${roleBadge}
        </div>

        <div class="player-details">
          <span class="player-name" title="${escapeHtml(player.name)}">${escapeHtml(isUser ? player.name + ' (Bạn)' : player.name)}</span>
          <div class="player-chips-badge">
            <span class="player-chips">$${(player.chips || 0).toLocaleString()}</span>
          </div>
        </div>

        ${handResultBadge}
        ${betChipHTML}
      `;

      // Attach event listener for manage/kick button & clicking avatar/name to view player profile
      const manageBtn = seatEl.querySelector('.seat-manage-btn');
      if (manageBtn) {
        manageBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.showPlayerInfoPopover(player, seatEl, i);
        });
      }
      if (!player.isBot && this.onViewPlayerProfile) {
        const avatarEl = seatEl.querySelector('.avatar-wrapper');
        if (avatarEl) {
          avatarEl.style.cursor = 'pointer';
          avatarEl.title = 'Xem hồ sơ người chơi';
          avatarEl.addEventListener('click', (e) => {
            e.stopPropagation();
            this.onViewPlayerProfile(player.id);
          });
        }
      }

      this.attachChatBubble(seatEl, player.id);
      this.seatsContainerEl.appendChild(seatEl);
    }
  }

  /**
   * Animation chia từng lá một theo chiều kim đồng hồ cho từng người chơi (2 vòng chia bài).
   * Mỗi lá bay tới ghế nào thì lá tương ứng trên ghế đó mới lật/hiện lên.
   */
  playDealAnimation(state) {
    if (!this.dealAnimLayerEl || !this.wrapperEl) {
      this.seatsContainerEl.querySelectorAll('.card-pending-deal').forEach((el) => el.classList.remove('card-pending-deal'));
      return;
    }
    this.dealAnimLayerEl.innerHTML = '';

    const spec = LAYOUTS[this.layoutName || 'desktop'];
    const fromX = spec.w / 2;
    const fromY = spec.h / 2;

    // Thứ tự chia bài theo chiều kim đồng hồ từ ghế sau Dealer
    const total = state.seats.length;
    const startIdx = ((state.dealerSeat ?? 0) + 1) % total;
    const targetSeats = [];
    for (let step = 0; step < total; step++) {
      const idx = (startIdx + step) % total;
      const p = state.seats[idx];
      if (p && p.holeCards && p.holeCards.length > 0) {
        targetSeats.push(idx);
      }
    }
    if (targetSeats.length === 0) return;

    let delay = 0;
    for (let round = 0; round < 2; round++) {
      for (const seatIdx of targetSeats) {
        const seatEl = this.seatsContainerEl.querySelector(`.player-seat[data-seat="${seatIdx}"]`);
        if (!seatEl) continue;

        const toX = seatEl.offsetLeft;
        const toY = seatEl.offsetTop - 22;
        const endRot = round === 0 ? '-7deg' : '7deg';

        this._later(() => {
          const cardEl = document.createElement('div');
          cardEl.className = 'flying-deal-card';
          cardEl.style.setProperty('--from-x', `${fromX}px`);
          cardEl.style.setProperty('--from-y', `${fromY}px`);
          cardEl.style.setProperty('--to-x', `${toX}px`);
          cardEl.style.setProperty('--to-y', `${toY}px`);
          cardEl.style.setProperty('--end-rot', endRot);
          this.dealAnimLayerEl.appendChild(cardEl);
          sound.playCardDeal();

          // Khi lá bài bay chạm tới ghế -> hiện đúng lá thứ `round` (0 hoặc 1) trên ghế đó
          this._later(() => {
            cardEl.remove();
            const liveSeat = this.seatsContainerEl.querySelector(`.player-seat[data-seat="${seatIdx}"]`);
            const slotWrap = liveSeat && liveSeat.querySelector(`.hole-card-wrap[data-card-slot="${round}"]`);
            if (slotWrap) {
              slotWrap.classList.remove('card-pending-deal');
              slotWrap.classList.add('card-dealt-reveal');
            }
          }, 260);
        }, delay);

        delay += 110;
      }
    }

    // Safety fallback: bảo đảm mọi lá đều hiện sau khi kết thúc chu kỳ chia bài
    this._later(() => {
      this.justDealtHand = false;
      this.seatsContainerEl.querySelectorAll('.card-pending-deal').forEach((el) => el.classList.remove('card-pending-deal'));
    }, delay + 380);
  }

  showPlayerInfoPopover(player, seatEl, seatIndex) {
    this.selectedPlayerForKick = player;
    this.container.querySelector('#popover-avatar').textContent = player.avatar || '👤';
    this.container.querySelector('#popover-name').textContent = player.name;
    this.container.querySelector('#popover-chips').textContent = `$${(player.chips || 0).toLocaleString()} chips`;
    this.container.querySelector('#popover-seat').textContent = `Ghế #${seatIndex + 1}`;
    this.container.querySelector('#popover-status').textContent = player.isFolded ? 'Đã bỏ bài' : (player.isAllIn ? 'Tất tay (All-in)' : 'Đang chơi');
    this.container.querySelector('#popover-type').textContent = player.isBot ? 'Máy (AI Bot)' : 'Người chơi thật';
    this.container.querySelector('#popover-bet').textContent = `$${(player.currentBet || 0).toLocaleString()}`;

    // Position popover near seat
    const rect = seatEl.getBoundingClientRect();
    const containerRect = this.container.getBoundingClientRect();
    let top = rect.top - containerRect.top;
    let left = rect.left - containerRect.left + 50;

    if (left + 260 > containerRect.width) left = containerRect.width - 270;
    if (top + 230 > containerRect.height) top = containerRect.height - 240;
    if (top < 60) top = 65;
    if (left < 10) left = 15;

    this.playerInfoPopover.style.top = `${top}px`;
    this.playerInfoPopover.style.left = `${left}px`;
    this.playerInfoPopover.style.display = 'block';
  }

  async openHandHistoryModal() {
    this.handHistoryModal.style.display = 'flex';
    this.handHistoryList.innerHTML = '<div class="history-empty-state">Đang tải lịch sử các ván đấu...</div>';

    let history = [];
    if (this.onViewHandHistory) {
      history = await this.onViewHandHistory();
    }

    if (!history || history.length === 0) {
      this.handHistoryList.innerHTML = '<div class="history-empty-state">Chưa có ván bài nào hoàn thành trong phòng này.<br>Hãy tham gia chơi để lưu lại lịch sử chi tiết từng ván!</div>';
      return;
    }

    this.handHistoryList.innerHTML = history.slice().reverse().map(hand => {
      const d = hand.endTime ? new Date(hand.endTime) : (hand.startTime ? new Date(hand.startTime) : new Date());
      const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')} - ${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()}`;

      const winnersHtml = (hand.winners || []).map(w => {
        const winningCardsHtml = (w.winningCards && w.winningCards.length > 0)
          ? `<div class="history-winning-cards" title="Bài được tính vào kết quả">${w.winningCards.map(c => this.createCardHTML(c, true)).join('')}</div>`
          : (w.holeCards && w.holeCards.length > 0 ? `<div class="history-winning-cards" title="Bài tẩy">${w.holeCards.map(c => this.createCardHTML(c, true)).join('')}</div>` : '');

        return `
          <div class="history-winner-pill">
            <div class="history-winner-info">
              <span class="winner-avatar" style="font-size: 1.4rem;">${escapeHtml(w.avatar || '🤠')}</span>
              <div>
                <strong>${escapeHtml(w.name)}</strong>
                <span style="color:#34d399; font-weight:800; margin-left: 6px;">+$${(w.amount || 0).toLocaleString()} chips</span>
                <div style="color:#fde68a; font-size: 0.72rem;">${escapeHtml(w.handDescription || 'Thắng pot')}</div>
              </div>
            </div>
            ${winningCardsHtml}
          </div>
        `;
      }).join('');

      const communityCardsHtml = (hand.communityCards && hand.communityCards.length > 0)
        ? hand.communityCards.map(c => this.createCardHTML(c, true)).join('')
        : '<span style="color:var(--text-dim); font-size:0.75rem;">Không mở bài chung (Mọi người đã fold ở Preflop)</span>';

      return `
        <div class="history-hand-item">
          <div class="history-hand-header">
            <span class="history-hand-num">♠️ Ván Bài #${hand.handNumber}</span>
            <span class="history-hand-time">⏱️ ${timeStr}</span>
            <span class="history-hand-pot">Tổng Pot: $${(hand.potTotal || 0).toLocaleString()}</span>
          </div>
          <div style="font-size:0.72rem; color:var(--text-dim); margin-bottom:4px;">Bài chung trên bàn (Community Board):</div>
          <div class="history-board-cards">
            ${communityCardsHtml}
          </div>
          <div class="history-winners-row">
            <div style="font-size:0.72rem; color:#94a3b8; font-weight:700;">Người chiến thắng & bài được tính vào kết quả:</div>
            ${winnersHtml}
          </div>
        </div>
      `;
    }).join('');
  }

  formatCardRank(card) {
    if (!card) return '';
    const r = Number(card.rank);
    if (r === 14) return 'A';
    if (r === 13) return 'K';
    if (r === 12) return 'Q';
    if (r === 11) return 'J';
    if (Number.isFinite(r) && r >= 2 && r <= 10) return String(r);
    return String(card.rankLabel || card.rank || '');
  }

  createCardHTML(card, isFaceUp = true, index = 0) {
    if (!isFaceUp || card.facedown) {
      return `
        <div class="poker-card card-back card-tilt-${index}">
          <div class="card-back-pattern"></div>
        </div>
      `;
    }

    const rankLabel = this.formatCardRank(card);
    const suitSymbol = card.suitInfo ? card.suitInfo.symbol : (card.suit === 's' ? '♠' : card.suit === 'h' ? '♥' : card.suit === 'd' ? '♦' : '♣');
    const isRed = card.suit === 'h' || card.suit === 'd';
    const suitColor = isRed ? '#dc2626' : '#0f172a';

    return `
      <div class="poker-card card-front card-tilt-${index} ${isRed ? 'suit-red' : 'suit-black'}" style="--suit-col: ${suitColor}">
        <div class="card-corner top-left">
          <span class="card-rank">${rankLabel}</span>
        </div>
        <div class="card-center-suit">${suitSymbol}</div>
        <div class="card-corner bottom-right">
          <span class="card-rank">${rankLabel}</span>
        </div>
      </div>
    `;
  }

  updateControls(state) {
    const user = state.seats[this.userSeatIndex];
    const isUserTurn = state.currentTurnSeat === this.userSeatIndex;

    if (!user || user.isFolded || user.isAllIn || state.stage === 'WAITING' || state.stage === 'SHOWDOWN' || state.stage === 'HAND_OVER') {
      this.setRaiseOpen(false);
      this.tableControlsEl.classList.add('controls-disabled');
      this.btnFold.disabled = true;
      this.btnCheckCall.disabled = true;
      this.btnRaise.disabled = true;
      if (this.playerTurnBannerEl) this.playerTurnBannerEl.style.display = 'none';
      return;
    }

    // Auto actions trigger if active
    if (isUserTurn) {
      if (this.autoCheckFold) {
        this.chkAutoCheckFold.checked = false;
        this.autoCheckFold = false;
        const callAmount = (state.currentBet || 0) - (user.currentBet || 0);
        if (callAmount <= 0) {
          this._later(() => this.handleUserActionClick('call-or-check'), 300);
        } else {
          this._later(() => this.handleUserActionClick('fold'), 300);
        }
        return;
      }

      if (this.autoCallAny) {
        this.chkAutoCallAny.checked = false;
        this.autoCallAny = false;
        this._later(() => this.handleUserActionClick('call-or-check'), 300);
        return;
      }
    }

    this.tableControlsEl.classList.remove('controls-disabled');
    this.btnFold.disabled = !isUserTurn;
    this.btnCheckCall.disabled = !isUserTurn;
    this.btnRaise.disabled = !isUserTurn;

    const userCurrentBet = user.currentBet || 0;
    const callAmount = (state.currentBet || 0) - userCurrentBet;

    // Check or Call
    if (callAmount <= 0) {
      this.checkCallTitle.textContent = 'XEM BÀI';
      this.checkCallSub.textContent = 'Check ($0)';
    } else {
      const actualCall = Math.min(user.chips, callAmount);
      this.checkCallTitle.textContent = actualCall >= user.chips ? 'TẤT TAY (ALL-IN)' : 'THEO BÀI';
      this.checkCallSub.textContent = `Call ($${actualCall.toLocaleString()})`;
    }

    // Raise limits
    const minTotalRaise = (state.currentBet || 0) + (state.minRaise || state.bigBlind || 100);
    const maxTotalRaise = userCurrentBet + user.chips;

    if (maxTotalRaise <= minTotalRaise) {
      // Only can all-in
      this.raiseTitle.textContent = 'TẤT TAY';
      this.raiseSub.textContent = `All-in ($${user.chips.toLocaleString()})`;
      this.raiseSlider.min = maxTotalRaise;
      this.raiseSlider.max = maxTotalRaise;
      this.raiseSlider.value = maxTotalRaise;
      this.raiseAmountVal.textContent = `$${maxTotalRaise.toLocaleString()}`;
    } else {
      this.raiseTitle.textContent = 'TỐ CƯỢC';
      this.raiseSlider.min = minTotalRaise;
      this.raiseSlider.max = maxTotalRaise;
      const currentSliderVal = Math.min(maxTotalRaise, Math.max(minTotalRaise, Number(this.raiseSlider.value)));
      this.raiseSlider.value = currentSliderVal;
      this.raiseAmountVal.textContent = `$${currentSliderVal.toLocaleString()}`;
      this.raiseSub.textContent = `$${currentSliderVal.toLocaleString()}`;
    }
  }

  updateUserHandHelper(state) {
    const user = state.seats[this.userSeatIndex];
    if (!user || user.isFolded || !user.holeCards || user.holeCards.length < 2) {
      this.userHandHelperEl.style.display = 'none';
      return;
    }

    // Only compute if we have face-up cards
    if (user.holeCards[0].facedown) {
      this.userHandHelperEl.style.display = 'none';
      return;
    }

    const availableCards = [...user.holeCards, ...(state.communityCards || [])];
    if (availableCards.length >= 5) {
      const evaluated = evaluateHand(availableCards, !!state.shortDeck);
      if (evaluated) {
        this.userHandHelperTextEl.textContent = `Bài hiện có: ${evaluated.type.nameVi} (${evaluated.description})`;
        this.userHandHelperEl.style.display = 'flex';
        return;
      }
    } else if (availableCards.length === 2) {
      const [c1, c2] = user.holeCards;
      const r1 = this.formatCardRank(c1);
      const r2 = this.formatCardRank(c2);
      if (c1.rank === c2.rank) {
        this.userHandHelperTextEl.textContent = `Đôi khởi đầu: Đôi ${r1} (${c1.rank >= 10 ? 'Rất mạnh!' : 'Khá tốt'})`;
      } else if (c1.suit === c2.suit) {
        this.userHandHelperTextEl.textContent = `Cặp đồng chất: ${r1}-${r2}`;
      } else {
        this.userHandHelperTextEl.textContent = `Khởi đầu: ${r1} & ${r2}`;
      }
      this.userHandHelperEl.style.display = 'flex';
      return;
    }

    this.userHandHelperEl.style.display = 'none';
  }

  appendLog({ message, type, time, html = false }) {
    const item = document.createElement('div');
    item.className = `log-item log-${type || 'info'}`;
    const d = time ? new Date(time) : new Date();
    const timeStr = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    // Nội dung từ server/người chơi luôn được escape, chỉ tin tưởng HTML do client tự dựng (html=true)
    item.innerHTML = `<span class="log-time">${timeStr}</span> <span class="log-msg">${html ? message : escapeHtml(message)}</span>`;
    this.logListEl.appendChild(item);
    // Giới hạn số dòng để không phình bộ nhớ khi chơi lâu
    while (this.logListEl.children.length > 200) {
      this.logListEl.removeChild(this.logListEl.firstChild);
    }
    this.logListEl.scrollTop = this.logListEl.scrollHeight;
  }
}

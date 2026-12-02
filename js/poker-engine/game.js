/**
 * game.js - Full Texas Hold'em Game State Machine and Rules Controller
 */

import { createDeck, shuffleDeck } from './cards.js';
import { evaluateHand, compareHands } from './evaluator.js';
import { PotManager } from './pot.js';
import { getBotAction } from './bot.js';

export const STAGES = {
  WAITING: 'WAITING',
  DEALING: 'DEALING',
  PREFLOP: 'PREFLOP',
  FLOP: 'FLOP',
  TURN: 'TURN',
  RIVER: 'RIVER',
  SHOWDOWN: 'SHOWDOWN',
  HAND_OVER: 'HAND_OVER',
  TOURNAMENT_OVER: 'TOURNAMENT_OVER'
};

// Các giai đoạn đang có tiền cược trên bàn (không được xoá/đổi người chơi một cách "im lặng")
const ACTIVE_STAGES = [STAGES.DEALING, STAGES.PREFLOP, STAGES.FLOP, STAGES.TURN, STAGES.RIVER];
const VALID_ACTIONS = ['fold', 'check', 'call', 'raise'];

export class TexasHoldemGame {
  constructor(config = {}) {
    this.name = config.name || 'Bàn Poker Texas Hold\'em';
    this.smallBlind = config.smallBlind || 50;
    this.bigBlind = config.bigBlind || 100;
    this.initialSmallBlind = this.smallBlind;
    this.initialBigBlind = this.bigBlind;
    this.minBuyIn = config.minBuyIn || 2000;
    this.maxSeats = config.maxSeats || 11; // Nâng tổng số ghế lên tối đa 11 ghế
    this.speedMultiplier = config.speedMultiplier || 1.0;

    // Chế độ bàn chơi: 'cash' | 'tournament' | 'short_deck'
    this.gameMode = config.gameMode || 'cash';
    this.isTournament = this.gameMode === 'tournament' || this.gameMode === 'short_deck';
    this.shortDeck = this.gameMode === 'short_deck';

    // Trạng thái giải đấu (Tournament)
    this.tournamentStatus = this.isTournament ? 'WAITING_START' : null; // 'WAITING_START' | 'RUNNING' | 'FINISHED'
    this.blindLevel = 1;
    this.dealerMovesInLevel = 0;   // Số lần Dealer đã di chuyển trong level hiện tại (đủ 4 lần sẽ tăng mù)
    this.hasFirstDealerAssigned = false;
    this.eliminations = [];        // Danh sách người chơi bị loại kèm thứ hạng
    this.tournamentWinner = null;
    this.tournamentStartedAt = null;
    this.tournamentEndedAt = null;

    this.seats = new Array(this.maxSeats).fill(null);
    this.potManager = new PotManager();
    this.deck = [];
    this.communityCards = [];
    this.stage = STAGES.WAITING;

    this.dealerSeat = 0;
    this.smallBlindSeat = -1;
    this.bigBlindSeat = -1;
    this.currentTurnSeat = -1;
    this.currentBet = 0;
    this.minRaise = this.bigBlind;
    this.lastRaiserSeat = -1;

    this.handCount = 0;
    this.turnTimerId = null;
    this.turnTimeLimit = 15; // 15 seconds standard online poker countdown
    this.turnTimeRemaining = 15;
    this.timerIntervalId = null;
    this.nextHandTimerId = null;

    this.paused = false;          // true khi phòng không còn ai kết nối -> không tự chia ván mới
    this.destroyed = false;       // true khi phòng bị dọn dẹp -> mọi timer phải dừng
    this.showdownReached = false; // chỉ true khi ván kết thúc bằng so bài (được phép lộ bài)

    // Hand history storage - each hand recorded independently
    this.handHistory = []; // Array of { handNumber, startTime, endTime, ... }
    this.currentHandRecord = null;

    // Event listeners
    this.listeners = {
      onStateChange: [],
      onAction: [],
      onDealCard: [],
      onHandEnd: [],
      onLog: [],
      onTimerTick: [],
      onBlindLevelUp: [],
      onTournamentEnd: []
    };
  }

  on(event, callback) {
    if (this.listeners[event]) {
      this.listeners[event].push(callback);
    }
  }

  emit(event, data) {
    if (this.listeners[event]) {
      for (const cb of this.listeners[event]) {
        cb(data);
      }
    }
  }

  log(message, type = 'info') {
    this.emit('onLog', { message, type, time: new Date() });
  }

  /**
   * Adds player to a seat
   */
  sitPlayer(seatIndex, player) {
    if (seatIndex < 0 || seatIndex >= this.maxSeats) return false;
    if (this.seats[seatIndex]) return false;

    this.seats[seatIndex] = {
      id: player.id || `p_${Date.now()}_${seatIndex}`,
      name: player.name,
      avatar: player.avatar || '🤠',
      chips: player.chips || this.minBuyIn,
      isBot: !!player.isBot,
      personalityKey: player.personalityKey || 'balanced_smart',
      seatIndex,
      holeCards: [],
      // Người ngồi vào giữa ván phải chờ ván sau (không có bài => không được tính là đang chơi)
      isFolded: ACTIVE_STAGES.includes(this.stage) || this.stage === STAGES.SHOWDOWN,
      isAllIn: false,
      hasActed: false,
      handResult: null,
      lastAction: null
    };

    this.log(`${player.name} đã vào bàn ở vị trí #${seatIndex + 1}.`, 'join');
    this.emit('onStateChange', this.getState());
    return true;
  }

  /**
   * Xoá người chơi khỏi ghế. Nếu đang giữa ván thì tự động bỏ bài trước
   * (tiền đã cược vẫn nằm trong pot, xem handleShowdown) và kết thúc ván nếu chỉ còn 1 người.
   */
  removePlayer(seatIndex) {
    const player = this.seats[seatIndex];
    if (!player) return;

    const handInProgress = ACTIVE_STAGES.includes(this.stage);
    const wasTurn = handInProgress && this.currentTurnSeat === seatIndex && !player.isFolded && !player.isAllIn;

    if (wasTurn) {
      // handleAction tự chuyển lượt / kết thúc vòng cược
      this.handleAction(seatIndex, 'fold');
    }

    this.log(`${player.name} đã rời bàn chơi.`, 'leave');
    this.seats[seatIndex] = null;

    if (handInProgress && !wasTurn && ACTIVE_STAGES.includes(this.stage)) {
      const remaining = this.getPlayersInHand();
      if (remaining.length <= 1) {
        this.resolveUncontestedWinner(remaining[0]);
        return;
      }
    }

    // Trong giải đấu đang chạy: nếu rời bàn khiến chỉ còn 1 người có chip thì kết thúc giải
    if (this.isTournament && this.tournamentStatus === 'RUNNING') {
      const alive = this.getActivePlayers();
      if (alive.length <= 1) {
        this.finishTournament(alive[0] || null);
        return;
      }
    }

    this.emit('onStateChange', this.getState());
  }

  /**
   * Bắt đầu giải đấu (chỉ chủ phòng gọi).
   * Cấp cho mọi người chơi đang ngồi số chip = 100 × Big Blind, khóa phòng và chia ván đầu tiên.
   */
  startTournament() {
    if (!this.isTournament) {
      return { success: false, reason: 'Bàn này không phải bàn giải đấu.' };
    }
    if (this.tournamentStatus !== 'WAITING_START') {
      return { success: false, reason: 'Giải đấu đã bắt đầu hoặc đã kết thúc.' };
    }

    const seatedPlayers = this.seats.filter(Boolean);
    if (seatedPlayers.length < 2) {
      return { success: false, reason: 'Cần ít nhất 2 người chơi trong bàn để bắt đầu giải đấu!' };
    }

    const startingChips = this.initialBigBlind * 100;
    for (const p of seatedPlayers) {
      p.chips = startingChips;
      p.isFolded = false;
      p.isAllIn = false;
      p.hasActed = false;
      p.holeCards = [];
      p.handResult = null;
      p.lastAction = null;
    }

    this.smallBlind = this.initialSmallBlind;
    this.bigBlind = this.initialBigBlind;
    this.minRaise = this.bigBlind;
    this.blindLevel = 1;
    this.dealerMovesInLevel = 0;
    this.hasFirstDealerAssigned = false;
    this.eliminations = [];
    this.tournamentWinner = null;
    this.tournamentStatus = 'RUNNING';
    this.tournamentStartedAt = new Date().toISOString();
    this.tournamentEndedAt = null;
    this.paused = false;

    const modeLabel = this.shortDeck ? 'SHORT DECK TOURNAMENT (36 lá)' : 'TOURNAMENT (52 lá)';
    this.log(`🏆 GIẢI ĐẤU ${modeLabel} CHÍNH THỨC BẮT ĐẦU! Mỗi người được cấp $${startingChips.toLocaleString()} chips (100 BB). Phòng đã bị khóa!`, 'win');
    this.startNewHand();
    return { success: true, startingChips, playerCount: seatedPlayers.length };
  }

  /** Ghi nhận người chơi hết chip bị loại khỏi giải đấu */
  recordEliminations() {
    if (!this.isTournament || this.tournamentStatus !== 'RUNNING') return;
    const aliveCount = this.getActivePlayers().length;
    const alreadyEliminated = new Set(this.eliminations.map(e => e.id));
    const newlyBusted = this.seats.filter(p => p && p.chips <= 0 && !alreadyEliminated.has(p.id));

    for (const p of newlyBusted) {
      const rank = aliveCount + newlyBusted.length;
      this.eliminations.push({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        seatIndex: p.seatIndex,
        rank,
        eliminatedAtHand: this.handCount
      });
      this.log(`❌ ${p.name} đã hết chip và bị loại khỏi giải đấu (Hạng #${rank})!`, 'action-fold');
    }
  }

  /** Kết thúc giải đấu khi chỉ còn lại 1 người chơi cuối cùng */
  finishTournament(winner) {
    if (!this.isTournament || this.tournamentStatus === 'FINISHED') return;
    this.clearTurnTimer();
    this.recordEliminations();

    this.tournamentStatus = 'FINISHED';
    this.stage = STAGES.TOURNAMENT_OVER;
    this.tournamentEndedAt = new Date().toISOString();
    this.currentTurnSeat = -1;

    this.tournamentWinner = winner ? {
      id: winner.id,
      name: winner.name,
      avatar: winner.avatar,
      chips: winner.chips,
      seatIndex: winner.seatIndex
    } : null;

    if (winner) {
      this.log(`👑 GIẢI ĐẤU KẾT THÚC! Chúc mừng nhà vô địch: ${winner.name} với $${winner.chips.toLocaleString()} chips (Level #${this.blindLevel})!`, 'win');
    } else {
      this.log(`🏁 Giải đấu đã kết thúc.`, 'header');
    }

    const summary = {
      name: this.name,
      winner: this.tournamentWinner,
      eliminations: [...this.eliminations].reverse(),
      totalHands: this.handCount,
      initialSmallBlind: this.initialSmallBlind,
      initialBigBlind: this.initialBigBlind,
      startingChips: this.initialBigBlind * 100,
      finalBlindLevel: this.blindLevel,
      finalSmallBlind: this.smallBlind,
      finalBigBlind: this.bigBlind,
      startedAt: this.tournamentStartedAt,
      endedAt: this.tournamentEndedAt,
      gameMode: this.gameMode
    };

    this.emit('onTournamentEnd', summary);
    this.emit('onStateChange', this.getState());
  }

  /** Dọn dẹp toàn bộ timer khi phòng bị xoá */
  destroy() {
    this.destroyed = true;
    this.clearTurnTimer();
    if (this.nextHandTimerId) {
      clearTimeout(this.nextHandTimerId);
      this.nextHandTimerId = null;
    }
  }

  getActivePlayers() {
    return this.seats.filter(p => p !== null && p.chips > 0);
  }

  getPlayersInHand() {
    return this.seats.filter(p => p !== null && !p.isFolded);
  }

  /**
   * Returns next seated player who has chips > 0 (strictly moves clockwise)
   * This is used for Dealer button and Blind positions (never skips players who folded in previous hand)
   */
  getNextOccupiedSeat(fromSeat) {
    let next = (fromSeat + 1) % this.maxSeats;
    for (let i = 0; i < this.maxSeats; i++) {
      const p = this.seats[next];
      if (p && p.chips > 0) {
        return next;
      }
      next = (next + 1) % this.maxSeats;
    }
    return fromSeat;
  }

  /**
   * Starts a new hand
   */
  startNewHand() {
    if (this.destroyed) return false;
    this.clearTurnTimer();

    // Bàn giải đấu chỉ chia bài khi chủ phòng đã ấn bắt đầu
    if (this.isTournament && this.tournamentStatus !== 'RUNNING') {
      if (this.tournamentStatus === 'WAITING_START') this.stage = STAGES.WAITING;
      this.emit('onStateChange', this.getState());
      return false;
    }

    // Phòng không còn ai kết nối: dừng lại để tiết kiệm CPU (ván sẽ tự chạy lại khi có người vào)
    if (this.paused) {
      this.stage = STAGES.WAITING;
      this.emit('onStateChange', this.getState());
      return false;
    }

    if (this.isTournament) {
      this.recordEliminations();
    }

    const activePlayers = this.getActivePlayers();
    if (activePlayers.length < 2) {
      if (this.isTournament && this.tournamentStatus === 'RUNNING') {
        this.finishTournament(activePlayers[0] || null);
        return false;
      }
      this.stage = STAGES.WAITING;
      this.log('Cần ít nhất 2 người chơi để bắt đầu ván bài mới.', 'warning');
      this.emit('onStateChange', this.getState());
      return false;
    }

    this.showdownReached = false;
    this.handCount++;
    this.stage = STAGES.DEALING;
    this.communityCards = [];
    this.potManager.reset();
    this.deck = shuffleDeck(createDeck(this.shortDeck));
    this.currentBet = 0;

    // 1. Reset ALL seated player round states FIRST before moving dealer button
    for (const p of this.seats) {
      if (p) {
        p.holeCards = [];
        p.isFolded = p.chips <= 0;
        p.isAllIn = false;
        p.hasActed = false;
        p.handResult = null;
        p.lastAction = null;
      }
    }

    // 2. Advance Dealer Button strictly 1 position clockwise to next seated player with chips
    this.dealerSeat = this.getNextOccupiedSeat(this.dealerSeat);

    // 2b. Luật Tournament: Dealer di chuyển 4 vị trí sẽ tăng Small Blind lên mỗi level (làm tròn hàng trăm):
    // Lv2: +100%, Lv3: +70%, Lv4: +50%, từ Lv5 trở đi: +33%
    if (this.isTournament) {
      if (!this.hasFirstDealerAssigned) {
        this.hasFirstDealerAssigned = true;
        this.dealerMovesInLevel = 0;
      } else {
        this.dealerMovesInLevel++;
        if (this.dealerMovesInLevel >= 4) {
          this.blindLevel++;
          this.dealerMovesInLevel = 0;
          const pct =
            this.blindLevel === 2 ? 1.0 :
            this.blindLevel === 3 ? 0.7 :
            this.blindLevel === 4 ? 0.5 : 0.33;
          const rawNextSb = this.smallBlind * (1 + pct);
          const nextSb = Math.max(100, Math.round(rawNextSb / 100) * 100);
          this.smallBlind = nextSb;
          this.bigBlind = nextSb * 2;
          const pctLabel = Math.round(pct * 100);
          this.log(
            `🔥 DEALER DI CHUYỂN 4 VỊ TRÍ — TĂNG MÙ LEVEL #${this.blindLevel} (+${pctLabel}%)! Mức cược mù mới: $${this.smallBlind.toLocaleString()} / $${this.bigBlind.toLocaleString()}!`,
            'win'
          );
          this.emit('onBlindLevelUp', {
            blindLevel: this.blindLevel,
            smallBlind: this.smallBlind,
            bigBlind: this.bigBlind,
            handNumber: this.handCount
          });
        }
      }
    }

    this.minRaise = this.bigBlind;

    // 3. Initialize hand history record for this hand
    this.currentHandRecord = {
      handNumber: this.handCount,
      startTime: new Date().toISOString(),
      endTime: null,
      dealerSeat: this.dealerSeat,
      players: this.seats.filter(p => p !== null && p.chips > 0).map(p => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        seatIndex: p.seatIndex,
        startChips: p.chips,
        isBot: p.isBot
      })),
      actions: [],
      communityCards: [],
      winners: [],
      potTotal: 0,
      result: null
    };

    this.log(`=== BẮT ĐẦU VÁN BÀI #${this.handCount} ===`, 'header');

    // Post Blinds
    const seatsWithPlayers = this.seats
      .map((p, idx) => ({ p, idx }))
      .filter(item => item.p && item.p.chips > 0);

    if (seatsWithPlayers.length === 2) {
      // Heads up rule: Dealer posts Small Blind, other posts Big Blind
      this.smallBlindSeat = this.dealerSeat;
      this.bigBlindSeat = this.getNextOccupiedSeat(this.dealerSeat);
    } else {
      this.smallBlindSeat = this.getNextOccupiedSeat(this.dealerSeat);
      this.bigBlindSeat = this.getNextOccupiedSeat(this.smallBlindSeat);
    }

    // Small blind deduction
    this.postBlind(this.smallBlindSeat, this.smallBlind, 'Small Blind (SB)');
    // Big blind deduction
    this.postBlind(this.bigBlindSeat, this.bigBlind, 'Big Blind (BB)');

    this.currentBet = this.bigBlind;
    this.lastRaiserSeat = this.bigBlindSeat;

    // Deal 2 cards to each player in the hand (including players forced ALL-IN by SB/BB whose chips === 0)
    const dealOrderSeats = [];
    for (let step = 1; step <= this.maxSeats; step++) {
      const idx = (this.dealerSeat + step) % this.maxSeats;
      const p = this.seats[idx];
      if (p && !p.isFolded) {
        dealOrderSeats.push(idx);
      }
    }
    for (let round = 0; round < 2; round++) {
      for (const seat of dealOrderSeats) {
        const card = this.deck.pop();
        this.seats[seat].holeCards.push(card);
        this.emit('onDealCard', { card, seatIndex: seat });
      }
    }

    // Preflop first turn is Under The Gun (UTG) - left of Big Blind
    this.stage = STAGES.PREFLOP;
    const utgSeat = this.getNextTurnSeat(this.bigBlindSeat);
    this.currentTurnSeat = utgSeat !== -1 ? utgSeat : this.getNextTurnSeat(this.dealerSeat);

    this.emit('onStateChange', this.getState());

    // Tất cả đã all-in ngay từ blind: không ai có thể hành động -> chia nốt bài chung và so bài
    if (this.currentTurnSeat === -1) {
      this.advanceStreetOrFastForward();
      return true;
    }

    this.startTurnTimer();
    return true;
  }

  postBlind(seatIndex, amount, blindName) {
    const player = this.seats[seatIndex];
    if (!player) return;

    const actualAmount = Math.min(player.chips, amount);
    player.chips -= actualAmount;
    this.potManager.addBet(player.id, actualAmount);

    if (player.chips === 0) {
      player.isAllIn = true;
      player.lastAction = `ALL-IN (${blindName} $${actualAmount.toLocaleString()})`;
    } else {
      player.lastAction = `${blindName} $${actualAmount.toLocaleString()}`;
    }

    this.log(`${player.name} đóng ${player.lastAction}.`, 'blind');
  }

  getNextActiveSeat(fromSeat) {
    let next = (fromSeat + 1) % this.maxSeats;
    for (let i = 0; i < this.maxSeats; i++) {
      const p = this.seats[next];
      if (p && p.chips > 0 && !p.isFolded) {
        return next;
      }
      next = (next + 1) % this.maxSeats;
    }
    return fromSeat;
  }

  getNextTurnSeat(fromSeat) {
    let next = (fromSeat + 1) % this.maxSeats;
    for (let i = 0; i < this.maxSeats; i++) {
      const p = this.seats[next];
      // Must be seated, not folded, not all-in
      if (p && !p.isFolded && !p.isAllIn) {
        return next;
      }
      next = (next + 1) % this.maxSeats;
    }
    return -1; // No more players can make actions
  }

  /**
   * Player or Bot makes an action: 'fold', 'check', 'call', 'raise'
   */
  handleAction(seatIndex, actionType, targetBetAmount = 0) {
    // Kiểm tra hợp lệ TRƯỚC khi đụng tới timer (nếu không, một request sai sẽ làm treo bàn vĩnh viễn)
    if (!VALID_ACTIONS.includes(actionType)) return false;
    if (seatIndex !== this.currentTurnSeat) return false;
    const player = this.seats[seatIndex];
    if (!player || player.isFolded || player.isAllIn) return false;

    if (actionType === 'raise') {
      targetBetAmount = Math.floor(Number(targetBetAmount));
      if (!Number.isFinite(targetBetAmount)) return false;
    }
    if (actionType === 'check' && this.currentBet - this.potManager.getCurrentBet(player.id) > 0) {
      return false;
    }

    this.clearTurnTimer();

    const playerCurrentBet = this.potManager.getCurrentBet(player.id);
    const callAmount = this.currentBet - playerCurrentBet;

    if (actionType === 'fold') {
      player.isFolded = true;
      player.lastAction = 'BỎ BÀI (FOLD)';
      this.log(`${player.name} đã bỏ bài.`, 'action-fold');
    } else if (actionType === 'check') {
      if (callAmount > 0) {
        // Can't check when there's an outstanding bet
        return false;
      }
      player.lastAction = 'XEM BÀI (CHECK)';
      this.log(`${player.name} xem bài.`, 'action-check');
    } else if (actionType === 'call') {
      const toPay = Math.min(player.chips, callAmount);
      player.chips -= toPay;
      this.potManager.addBet(player.id, toPay);

      if (player.chips === 0) {
        player.isAllIn = true;
        player.lastAction = `ALL-IN ($${toPay.toLocaleString()})`;
        this.log(`${player.name} tất tay (All-in) với $${toPay.toLocaleString()}!`, 'action-allin');
      } else {
        player.lastAction = `THEO ($${toPay.toLocaleString()})`;
        this.log(`${player.name} theo cược $${toPay.toLocaleString()}.`, 'action-call');
      }
    } else if (actionType === 'raise') {
      // targetBetAmount is total bet for this street
      let raiseTotal = Math.max(this.currentBet + this.minRaise, targetBetAmount);
      let additional = raiseTotal - playerCurrentBet;

      if (additional >= player.chips) {
        // All-in raise
        additional = player.chips;
        raiseTotal = playerCurrentBet + additional;
        player.isAllIn = true;
        player.lastAction = `ALL-IN ($${additional.toLocaleString()})`;
      } else {
        player.lastAction = `TỐ ($${raiseTotal.toLocaleString()})`;
      }

      player.chips -= additional;
      this.potManager.addBet(player.id, additional);

      const raiseDelta = raiseTotal - this.currentBet;
      if (raiseDelta > this.minRaise) {
        this.minRaise = raiseDelta;
      }
      this.currentBet = raiseTotal;
      this.lastRaiserSeat = seatIndex;

      // Reset hasActed for other active players since bet was raised
      for (const p of this.seats) {
        if (p && p.id !== player.id && !p.isFolded && !p.isAllIn) {
          p.hasActed = false;
        }
      }

      this.log(`${player.name} đã tố lên $${this.currentBet.toLocaleString()}!`, 'action-raise');
    }

    player.hasActed = true;

    // Record action in hand history
    if (this.currentHandRecord) {
      this.currentHandRecord.actions.push({
        stage: this.stage,
        seatIndex,
        playerName: player.name,
        playerId: player.id,
        action: actionType,
        amount: actionType === 'raise' ? targetBetAmount : (actionType === 'call' ? this.currentBet : 0),
        time: new Date().toISOString()
      });
    }

    this.emit('onAction', { seatIndex, actionType, player, pot: this.potManager.getTotalPot() });

    // Check if betting round or hand is complete
    this.checkHandProgress();
    return true;
  }

  /**
   * Checks whether round is finished or only 1 player remains
   */
  checkHandProgress() {
    const activePlayers = this.getPlayersInHand();

    // 1. If only 1 player remains, they win uncontested!
    if (activePlayers.length <= 1) {
      this.resolveUncontestedWinner(activePlayers[0]);
      return;
    }

    // 2. Check if betting round is over
    const playersAbleToAct = activePlayers.filter(p => !p.isAllIn);

    const isRoundComplete = playersAbleToAct.every(p => {
      const pBet = this.potManager.getCurrentBet(p.id);
      return p.hasActed && pBet === this.currentBet;
    });

    // If 0 or 1 player able to act, and all acted or bets matched, fast forward to showdown
    if (playersAbleToAct.length <= 1 && isRoundComplete) {
      this.advanceStreetOrFastForward();
      return;
    }

    if (isRoundComplete) {
      this.advanceToNextStreet();
    } else {
      // Continue to next player
      this.currentTurnSeat = this.getNextTurnSeat(this.currentTurnSeat);
      this.emit('onStateChange', this.getState());
      this.startTurnTimer();
    }
  }

  advanceToNextStreet() {
    this.potManager.collectRoundBets();
    this.currentBet = 0;
    this.minRaise = this.bigBlind;

    for (const p of this.seats) {
      if (p) {
        p.hasActed = false;
        p.lastAction = null;
      }
    }

    if (this.stage === STAGES.PREFLOP) {
      // Deal Flop (3 cards)
      this.stage = STAGES.FLOP;
      this.deck.pop(); // Burn card
      this.communityCards.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
      this.log(`Chia vòng Flop: ${this.communityCards.map(c => c.toString()).join(' ')}`, 'street');
    } else if (this.stage === STAGES.FLOP) {
      // Deal Turn (1 card)
      this.stage = STAGES.TURN;
      this.deck.pop(); // Burn card
      this.communityCards.push(this.deck.pop());
      this.log(`Chia vòng Turn: ${this.communityCards[3].toString()}`, 'street');
    } else if (this.stage === STAGES.TURN) {
      // Deal River (1 card)
      this.stage = STAGES.RIVER;
      this.deck.pop(); // Burn card
      this.communityCards.push(this.deck.pop());
      this.log(`Chia vòng River: ${this.communityCards[4].toString()}`, 'street');
    } else if (this.stage === STAGES.RIVER) {
      // Giữ nhịp ngắn sau hành động cuối vòng River để người chơi kịp nhìn rõ bàn bài trước khi lật Showdown
      this.currentTurnSeat = -1;
      this.emit('onStateChange', this.getState());
      const handId = this.handCount;
      setTimeout(() => {
        if (this.destroyed || this.handCount !== handId || this.stage !== STAGES.RIVER) return;
        this.handleShowdown();
      }, 900 / this.speedMultiplier);
      return;
    }

    // First to act postflop is first active seat after dealer
    this.currentTurnSeat = this.getNextTurnSeat(this.dealerSeat);
    this.emit('onStateChange', this.getState());
    this.startTurnTimer();
  }

  /**
   * Khi người chơi All-in / không còn ai hành động:
   * Chia lần lượt từng vòng còn lại (Flop -> Turn -> River) có độ trễ để client
   * phát đầy đủ animation chia bài — đặc biệt là lá River cuối cùng — trước khi Showdown.
   */
  advanceStreetOrFastForward() {
    this.potManager.collectRoundBets();
    this.currentBet = 0;
    this.currentTurnSeat = -1;
    this.clearTurnTimer();

    const handId = this.handCount;
    const stepDelay = 1100 / this.speedMultiplier;
    const riverShowdownDelay = 3500 / this.speedMultiplier; // 3.5s để phát trọn vẹn animation lật lá River 3 giây

    const dealNextStep = () => {
      if (this.destroyed || this.handCount !== handId) return;
      if (this.stage === STAGES.HAND_OVER || this.stage === STAGES.TOURNAMENT_OVER) return;

      if (this.communityCards.length < 3) {
        this.stage = STAGES.FLOP;
        this.deck.pop(); // Burn card
        this.communityCards.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
        this.log(`Chia vòng Flop: ${this.communityCards.map(c => c.toString()).join(' ')}`, 'street');
        this.emit('onStateChange', this.getState());
        setTimeout(dealNextStep, stepDelay);
      } else if (this.communityCards.length === 3) {
        this.stage = STAGES.TURN;
        this.deck.pop(); // Burn card
        this.communityCards.push(this.deck.pop());
        this.log(`Chia vòng Turn: ${this.communityCards[3].toString()}`, 'street');
        this.emit('onStateChange', this.getState());
        setTimeout(dealNextStep, stepDelay);
      } else if (this.communityCards.length === 4) {
        this.stage = STAGES.RIVER;
        this.deck.pop(); // Burn card
        this.communityCards.push(this.deck.pop());
        this.log(`Chia vòng River: ${this.communityCards[4].toString()}`, 'street');
        this.emit('onStateChange', this.getState());
        // Chờ animation chia & lật lá River hiển thị trọn vẹn rồi mới mở Showdown
        setTimeout(() => {
          if (this.destroyed || this.handCount !== handId) return;
          if (this.stage === STAGES.HAND_OVER || this.stage === STAGES.TOURNAMENT_OVER) return;
          this.handleShowdown();
        }, riverShowdownDelay);
      } else {
        // Đã đủ 5 lá trên bàn -> đợi ngắn rồi Showdown
        this.emit('onStateChange', this.getState());
        setTimeout(() => {
          if (this.destroyed || this.handCount !== handId) return;
          if (this.stage === STAGES.HAND_OVER || this.stage === STAGES.TOURNAMENT_OVER) return;
          this.handleShowdown();
        }, 900 / this.speedMultiplier);
      }
    };

    dealNextStep();
  }

  /**
   * Showdown: evaluate hands and award pots
   */
  handleShowdown() {
    this.stage = STAGES.SHOWDOWN;
    this.clearTurnTimer();

    const contenders = this.getPlayersInHand();
    for (const player of contenders) {
      const full7Cards = [...player.holeCards, ...this.communityCards];
      player.handResult = evaluateHand(full7Cards, this.shortDeck);
    }

    // Tính pot (gồm side pot). Người đã rời bàn / bị kick vẫn để lại tiền cược -> coi như "dead money"
    const seated = this.seats.filter(Boolean);
    const seatedIds = new Set(seated.map(p => p.id));
    const departed = Object.keys(this.potManager.totalContributed)
      .filter(id => !seatedIds.has(id))
      .map(id => ({ id, isFolded: true, isAllIn: false }));
    const calculatedPots = this.potManager.calculatePots([...seated, ...departed]);
    const winnersSummary = [];
    this.showdownReached = true;

    for (let i = 0; i < calculatedPots.length; i++) {
      const pot = calculatedPots[i];
      if (pot.amount <= 0) continue;

      // Find best eligible contenders
      const eligibleContenders = contenders.filter(c => pot.eligiblePlayerIds.includes(c.id));
      if (eligibleContenders.length === 0) continue;

      // Sort by best hand descending
      eligibleContenders.sort((a, b) => compareHands(b.handResult, a.handResult));

      // Find ties for highest score
      const bestScore = eligibleContenders[0].handResult.score;
      const potWinners = eligibleContenders.filter(c => c.handResult.score === bestScore);

      const splitShare = Math.floor(pot.amount / potWinners.length);
      for (const winner of potWinners) {
        winner.chips += splitShare;
        winnersSummary.push({
          player: {
            id: winner.id,
            name: winner.name,
            avatar: winner.avatar,
            seatIndex: winner.seatIndex,
            holeCards: winner.holeCards
          },
          amount: splitShare,
          handResult: winner.handResult,
          winningCards: winner.handResult ? winner.handResult.cards : [],
          potIndex: i
        });
      }
    }

    this.stage = STAGES.HAND_OVER;
    for (const win of winnersSummary) {
      this.log(`🏆 ${win.player.name} thắng $${win.amount.toLocaleString()} với ${win.handResult.description}!`, 'win');
    }

    // Build showdown player data (all cards revealed for history)
    const showdownPlayers = contenders.map(p => ({
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      seatIndex: p.seatIndex,
      holeCards: p.holeCards.map(c => ({ rank: c.rank, suit: c.suit, rankLabel: c.rankLabel || String(c.rank), suitInfo: c.suitInfo })),
      handResult: p.handResult ? {
        description: p.handResult.description,
        type: p.handResult.type,
        score: p.handResult.score,
        best5Cards: p.handResult.cards ? p.handResult.cards.map(c => ({ rank: c.rank, suit: c.suit, rankLabel: c.rankLabel || String(c.rank), suitInfo: c.suitInfo })) : []
      } : null,
      chips: p.chips,
      isFolded: p.isFolded
    }));

    // Finalize hand history record
    const endTime = new Date().toISOString();
    if (this.currentHandRecord) {
      this.currentHandRecord.endTime = endTime;
      this.currentHandRecord.communityCards = this.communityCards.map(c => ({ rank: c.rank, suit: c.suit, rankLabel: c.rankLabel || String(c.rank), suitInfo: c.suitInfo }));
      this.currentHandRecord.winners = winnersSummary.map(w => ({
        name: w.player.name,
        id: w.player.id,
        avatar: w.player.avatar,
        seatIndex: w.player.seatIndex,
        amount: w.amount,
        holeCards: w.player.holeCards.map(c => ({ rank: c.rank, suit: c.suit, rankLabel: c.rankLabel || String(c.rank), suitInfo: c.suitInfo })),
        handDescription: w.handResult ? w.handResult.description : null,
        handType: w.handResult ? w.handResult.type : null,
        winningCards: w.winningCards ? w.winningCards.map(c => ({ rank: c.rank, suit: c.suit, rankLabel: c.rankLabel || String(c.rank), suitInfo: c.suitInfo })) : []
      }));
      this.currentHandRecord.potTotal = calculatedPots.reduce((s, p) => s + p.amount, 0);
      this.currentHandRecord.result = 'showdown';
      this.currentHandRecord.showdownPlayers = showdownPlayers;
      this.handHistory.push(this.currentHandRecord);
      // Keep last 50 hands
      if (this.handHistory.length > 50) this.handHistory.shift();
    }

    // Ghi nhận loại người chơi nếu là giải đấu
    if (this.isTournament) {
      this.recordEliminations();
    }

    // Tính thời gian chờ Showdown slow-motion (lật từng người trước rồi mới hiện kết quả)
    const showdownRevealDelay = Math.min(18000, Math.max(9500, 600 + contenders.length * 1800 + 4800));

    this.emit('onHandEnd', {
      winners: winnersSummary,
      communityCards: this.communityCards,
      pots: calculatedPots,
      handNumber: this.handCount,
      startTime: this.currentHandRecord ? this.currentHandRecord.startTime : null,
      endTime: endTime,
      showdownPlayers: showdownPlayers,
      revealDurationMs: Math.round(showdownRevealDelay / this.speedMultiplier)
    });
    this.emit('onStateChange', this.getState());

    // Nếu là giải đấu và chỉ còn <= 1 người có chip -> kết thúc giải sau khi xem kết quả ván cuối
    if (this.nextHandTimerId) {
      clearTimeout(this.nextHandTimerId);
      this.nextHandTimerId = null;
    }
    if (this.isTournament && this.getActivePlayers().length <= 1) {
      this.nextHandTimerId = setTimeout(() => {
        this.nextHandTimerId = null;
        if (!this.destroyed && this.stage === STAGES.HAND_OVER) {
          this.finishTournament(this.getActivePlayers()[0] || null);
        }
      }, showdownRevealDelay / this.speedMultiplier);
      return;
    }

    // Auto restart next hand after slow-motion showdown reveal + winner banner
    this.nextHandTimerId = setTimeout(() => {
      this.nextHandTimerId = null;
      if (!this.destroyed && this.stage === STAGES.HAND_OVER) {
        this.startNewHand();
      }
    }, showdownRevealDelay / this.speedMultiplier);
  }

  resolveUncontestedWinner(winner) {
    this.stage = STAGES.HAND_OVER;
    this.clearTurnTimer();

    const totalPot = this.potManager.getTotalPot();
    const endTime = new Date().toISOString();

    if (winner) {
      winner.chips += totalPot;
      this.log(`🏆 Mọi người đã bỏ bài. ${winner.name} thắng toàn bộ pot $${totalPot.toLocaleString()}!`, 'win');

      // Record uncontested hand history
      if (this.currentHandRecord) {
        this.currentHandRecord.endTime = endTime;
        this.currentHandRecord.communityCards = this.communityCards.map(c => ({ rank: c.rank, suit: c.suit, rankLabel: c.rankLabel || String(c.rank), suitInfo: c.suitInfo }));
        this.currentHandRecord.winners = [{
          name: winner.name,
          id: winner.id,
          avatar: winner.avatar,
          seatIndex: winner.seatIndex,
          amount: totalPot,
          holeCards: [],  // Not revealed for uncontested
          handDescription: 'Mọi người đã bỏ bài',
          handType: null
        }];
        this.currentHandRecord.potTotal = totalPot;
        this.currentHandRecord.result = 'uncontested';
        this.handHistory.push(this.currentHandRecord);
        if (this.handHistory.length > 50) this.handHistory.shift();
      }

      this.emit('onHandEnd', {
        winners: [{ player: winner, amount: totalPot, uncontested: true }],
        communityCards: this.communityCards,
        handNumber: this.handCount,
        startTime: this.currentHandRecord ? this.currentHandRecord.startTime : null,
        endTime: endTime
      });
    }

    if (this.isTournament) {
      this.recordEliminations();
    }

    this.emit('onStateChange', this.getState());

    if (this.nextHandTimerId) {
      clearTimeout(this.nextHandTimerId);
      this.nextHandTimerId = null;
    }
    if (this.isTournament && this.getActivePlayers().length <= 1) {
      this.nextHandTimerId = setTimeout(() => {
        this.nextHandTimerId = null;
        if (!this.destroyed && this.stage === STAGES.HAND_OVER) {
          this.finishTournament(this.getActivePlayers()[0] || null);
        }
      }, 3000 / this.speedMultiplier);
      return;
    }

    // Shorter delay for uncontested wins (no cards to reveal)
    this.nextHandTimerId = setTimeout(() => {
      this.nextHandTimerId = null;
      if (!this.destroyed && this.stage === STAGES.HAND_OVER) {
        this.startNewHand();
      }
    }, 4000 / this.speedMultiplier);
  }

  /**
   * Turn timer and AI Bot decision trigger
   */
  startTurnTimer() {
    this.clearTurnTimer();
    const current = this.seats[this.currentTurnSeat];
    if (!current) return;

    this.turnTimeRemaining = this.turnTimeLimit;
    this.emit('onTimerTick', {
      seatIndex: this.currentTurnSeat,
      remaining: this.turnTimeRemaining,
      limit: this.turnTimeLimit,
      isBot: current.isBot
    });

    if (current.isBot) {
      // Trigger bot AI
      const botDecision = getBotAction({
        bot: current,
        communityCards: this.communityCards,
        currentBet: this.currentBet,
        playerCurrentBet: this.potManager.getCurrentBet(current.id),
        pot: this.potManager.getTotalPot(),
        minRaise: this.minRaise,
        bigBlind: this.bigBlind
      });

      const adjustedDelay = Math.max(900, (botDecision.delayMs || 1500) / this.speedMultiplier);
      const botSeconds = Math.ceil(adjustedDelay / 1000);
      let botRemaining = botSeconds;

      this.timerIntervalId = setInterval(() => {
        botRemaining--;
        if (botRemaining >= 0) {
          this.emit('onTimerTick', {
            seatIndex: this.currentTurnSeat,
            remaining: botRemaining,
            limit: botSeconds,
            isBot: true
          });
        }
      }, 1000);

      this.turnTimerId = setTimeout(() => {
        this.clearTurnTimer();
        this.handleAction(this.currentTurnSeat, botDecision.action, botDecision.amount);
      }, adjustedDelay);

    } else {
      // Human player: 1s interval countdown from 15s to 0s
      this.timerIntervalId = setInterval(() => {
        this.turnTimeRemaining--;
        this.emit('onTimerTick', {
          seatIndex: this.currentTurnSeat,
          remaining: this.turnTimeRemaining,
          limit: this.turnTimeLimit,
          isBot: false
        });

        if (this.turnTimeRemaining <= 0) {
          this.clearTurnTimer();
          // Timeout auto action: check if free, otherwise fold
          const pBet = this.potManager.getCurrentBet(current.id);
          if (pBet === this.currentBet) {
            this.handleAction(this.currentTurnSeat, 'check');
          } else {
            this.handleAction(this.currentTurnSeat, 'fold');
          }
        }
      }, 1000);
    }
  }

  clearTurnTimer() {
    if (this.turnTimerId) {
      clearTimeout(this.turnTimerId);
      this.turnTimerId = null;
    }
    if (this.timerIntervalId) {
      clearInterval(this.timerIntervalId);
      this.timerIntervalId = null;
    }
    this.emit('onTimerTick', {
      seatIndex: -1,
      remaining: 0,
      limit: 0,
      isCleared: true
    });
  }

  getState() {
    return {
      name: this.name,
      handCount: this.handCount,
      stage: this.stage,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      pot: this.potManager.getTotalPot(),
      currentBet: this.currentBet,
      minRaise: this.minRaise,
      communityCards: this.communityCards,
      dealerSeat: this.dealerSeat,
      smallBlindSeat: this.smallBlindSeat,
      bigBlindSeat: this.bigBlindSeat,
      currentTurnSeat: this.currentTurnSeat,
      showdownReached: this.showdownReached,
      gameMode: this.gameMode,
      isTournament: this.isTournament,
      shortDeck: this.shortDeck,
      tournamentStatus: this.tournamentStatus,
      blindLevel: this.blindLevel,
      initialBigBlind: this.initialBigBlind,
      orbitProgress: this.dealerMovesInLevel,
      orbitTotal: 4,
      eliminations: this.eliminations,
      tournamentWinner: this.tournamentWinner,
      seats: this.seats.map(p => {
        if (!p) return null;
        return {
          id: p.id,
          name: p.name,
          avatar: p.avatar,
          chips: p.chips,
          isBot: p.isBot,
          seatIndex: p.seatIndex,
          holeCards: p.holeCards,
          isFolded: p.isFolded,
          isAllIn: p.isAllIn,
          hasActed: p.hasActed,
          currentBet: this.potManager.getCurrentBet(p.id),
          totalContributed: this.potManager.getTotalContributed(p.id),
          handResult: p.handResult,
          lastAction: p.lastAction
        };
      })
    };
  }
}

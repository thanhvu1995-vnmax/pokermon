/**
 * bot.js - AI Poker Player logic with distinct personalities and heuristic evaluation
 */

import { evaluateHand } from './evaluator.js';

export const BOT_PERSONALITIES = {
  tight_passive: {
    name: 'Anh Ba Sài Gòn',
    avatar: '👨‍💼',
    style: 'Chắc chắn & Điềm tĩnh',
    description: 'Chỉ vào bài đẹp, ít khi mạo hiểm tố lớn.',
    preflopThreshold: 0.65,
    bluffChance: 0.05,
    aggression: 0.25,
    quotes: ['Chơi chắc thắng chắc!', 'Bài này tôi phải suy nghĩ kỹ.', 'Theo vừa phải thôi.']
  },
  loose_aggressive: {
    name: 'Johnny Hổ Báo',
    avatar: '🤠',
    style: 'Hổ báo & Thích Tố',
    description: 'Thích dọa người chơi khác, hay tố và bluff.',
    preflopThreshold: 0.40,
    bluffChance: 0.35,
    aggression: 0.85,
    quotes: ['Tố lên cho nóng bàn!', 'Có gan thì theo!', 'Đừng để Johnny bắt bài nhé!']
  },
  balanced_smart: {
    name: 'Nữ Hoàng Poker',
    avatar: '👩‍🦰',
    style: 'Toán học & Cân bằng',
    description: 'Tính toán xác suất pot odds, biến hóa khôn lường.',
    preflopThreshold: 0.52,
    bluffChance: 0.18,
    aggression: 0.60,
    quotes: ['Xác suất ván này rất khả quan.', 'Theo dõi cược của bạn nãy giờ rồi.', 'Tính toán là chìa khóa.']
  },
  wild_caller: {
    name: 'Gà Mờ May Mắn',
    avatar: '🐔',
    style: 'Vui vẻ & Khó đoán',
    description: 'Thích xem bài đến cùng, hay may mắn bất ngờ.',
    preflopThreshold: 0.30,
    bluffChance: 0.25,
    aggression: 0.45,
    quotes: ['Biết đâu vòng sau ra đúng con mình cần!', 'Cứ theo xem thế nào!', 'Tất tay luôn cho rực rỡ!']
  },
  the_rock: {
    name: 'Cao Thủ Ẩn Danh',
    avatar: '🥷',
    style: 'Thần bí & Kỷ luật',
    description: 'Chỉ ra đòn quyết định khi nắm chắc phần thắng.',
    preflopThreshold: 0.60,
    bluffChance: 0.08,
    aggression: 0.70,
    quotes: ['Sự kiên nhẫn tạo nên chiến thắng.', 'Thời cơ đã đến.', 'Bạn đã rơi vào bẫy.']
  }
};

/**
 * Rates preflop starting hand (Chen Formula / Sklansky-Malmuth simplified)
 * Returns value 0..1
 */
export function evaluatePreflopStrength(holeCards) {
  if (!holeCards || holeCards.length < 2) return 0.5;

  const [c1, c2] = holeCards;
  const high = Math.max(c1.rank, c2.rank);
  const low = Math.min(c1.rank, c2.rank);
  const isPair = high === low;
  const isSuited = c1.suit === c2.suit;
  const gap = high - low;

  let score = 0;

  // Base score from highest card
  if (high === 14) score += 10;
  else if (high === 13) score += 8;
  else if (high === 12) score += 7;
  else if (high === 11) score += 6;
  else score += high / 2;

  // Pair bonus
  if (isPair) {
    score = Math.max(score * 2, 5);
    if (high >= 10) score += 5; // TT+
    if (high === 14) score += 10; // AA
  }

  // Suited bonus
  if (isSuited) score += 2;

  // Connected bonus
  if (!isPair) {
    if (gap === 1) score += 1;
    else if (gap === 2) score -= 1;
    else if (gap === 3) score -= 2;
    else if (gap >= 4) score -= 4;
  }

  // Normalize roughly 0..1
  return Math.min(1, Math.max(0, score / 20));
}

/**
 * Rates postflop hand strength (0..1)
 */
export function evaluatePostflopStrength(holeCards, communityCards) {
  const combined = [...holeCards, ...communityCards];
  const evalResult = evaluateHand(combined);
  if (!evalResult) return 0.3;

  const category = evalResult.type.id; // 1..10
  // 1: High card (0.1..0.3)
  // 2: One pair (0.35..0.55)
  // 3: Two pair (0.6..0.75)
  // 4: Trips (0.75..0.85)
  // 5+: Straight or better (0.85..1.0)
  let strength = 0.2;
  if (category === 1) {
    strength = 0.15 + (evalResult.tieBreakers[0] / 14) * 0.15;
  } else if (category === 2) {
    strength = 0.35 + (evalResult.tieBreakers[0] / 14) * 0.2;
  } else if (category === 3) {
    strength = 0.60 + (evalResult.tieBreakers[0] / 14) * 0.15;
  } else if (category === 4) {
    strength = 0.75 + (evalResult.tieBreakers[0] / 14) * 0.1;
  } else {
    strength = 0.85 + (category - 5) * 0.03;
  }

  return Math.min(1, Math.max(0, strength));
}

/**
 * Main AI decision function
 */
export function getBotAction({
  bot,
  communityCards,
  currentBet,
  playerCurrentBet,
  pot,
  minRaise,
  bigBlind
}) {
  const personality = BOT_PERSONALITIES[bot.personalityKey] || BOT_PERSONALITIES.tight_passive;
  const callAmount = currentBet - playerCurrentBet;
  const chipStack = bot.chips;
  const canCheck = callAmount === 0;

  // Calculate estimated hand strength
  let handStrength;
  if (communityCards.length === 0) {
    handStrength = evaluatePreflopStrength(bot.holeCards);
  } else {
    handStrength = evaluatePostflopStrength(bot.holeCards, communityCards);
  }

  // Random factor for variability / bluff
  const isBluffing = Math.random() < personality.bluffChance;
  const adjustedStrength = isBluffing ? handStrength + 0.35 : handStrength;

  // Pot odds calculation
  const potOdds = callAmount > 0 ? callAmount / (pot + callAmount) : 0;

  // Thinking delay for realism (1.2s to 2.2s)
  const delayMs = Math.floor(1000 + Math.random() * 1200);

  // Quote selector
  const randomQuote = Math.random() < 0.2
    ? personality.quotes[Math.floor(Math.random() * personality.quotes.length)]
    : '';

  // Decision Logic:
  // If no bet to call (can check)
  if (canCheck) {
    // Bet / Raise if hand is strong or aggressive bluff
    if (adjustedStrength > 0.75 || (adjustedStrength > 0.6 && Math.random() < personality.aggression)) {
      const betSize = Math.max(minRaise, Math.min(chipStack, Math.floor(pot * 0.5)));
      if (betSize > 0) {
        return {
          action: 'raise',
          amount: currentBet + betSize,
          delayMs,
          quote: randomQuote
        };
      }
    }
    // Otherwise check for free
    return { action: 'check', amount: 0, delayMs, quote: randomQuote };
  }

  // Facing a bet:
  // If callAmount is greater than bot's entire stack, it's an all-in call
  const effectiveCall = Math.min(callAmount, chipStack);

  // Very weak hand facing significant bet
  if (adjustedStrength < personality.preflopThreshold && callAmount > bigBlind * 2) {
    // Fold
    return { action: 'fold', amount: 0, delayMs, quote: 'Bài xấu quá, bỏ thôi!' };
  }

  // If hand strength easily justifies call odds or pot odds favorable
  if (adjustedStrength >= potOdds * 1.2 || callAmount <= bigBlind) {
    // Consider raising if hand is super strong or aggressive
    if (adjustedStrength > 0.82 && Math.random() < personality.aggression && chipStack > callAmount + minRaise) {
      const raiseSize = Math.min(chipStack, currentBet + Math.max(minRaise, Math.floor(pot * 0.75)));
      return {
        action: 'raise',
        amount: raiseSize,
        delayMs,
        quote: randomQuote || 'Tố thêm!'
      };
    }

    // Otherwise Call
    return {
      action: 'call',
      amount: currentBet,
      delayMs,
      quote: randomQuote
    };
  }

  // Borderline: small chance to call or fold
  if (Math.random() < 0.3 && callAmount < chipStack * 0.25) {
    return { action: 'call', amount: currentBet, delayMs, quote: randomQuote };
  }

  return { action: 'fold', amount: 0, delayMs, quote: randomQuote };
}

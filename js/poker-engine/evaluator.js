/**
 * evaluator.js - 7-card Texas Hold'em hand evaluator with Vietnamese naming
 */

export const HAND_TYPES = {
  HIGH_CARD: { id: 1, nameVi: 'Mậu thầu', nameEn: 'High Card' },
  ONE_PAIR: { id: 2, nameVi: 'Một đôi', nameEn: 'One Pair' },
  TWO_PAIR: { id: 3, nameVi: 'Hai đôi', nameEn: 'Two Pair' },
  THREE_OF_A_KIND: { id: 4, nameVi: 'Sám cô', nameEn: 'Three of a Kind' },
  STRAIGHT: { id: 5, nameVi: 'Sảnh', nameEn: 'Straight' },
  FLUSH: { id: 6, nameVi: 'Thùng', nameEn: 'Flush' },
  FULL_HOUSE: { id: 7, nameVi: 'Cù lũ', nameEn: 'Full House' },
  FOUR_OF_A_KIND: { id: 8, nameVi: 'Tứ quý', nameEn: 'Four of a Kind' },
  STRAIGHT_FLUSH: { id: 9, nameVi: 'Thùng phá sảnh', nameEn: 'Straight Flush' },
  ROYAL_FLUSH: { id: 10, nameVi: 'Thùng phá sảnh Hoàng gia', nameEn: 'Royal Flush' }
};

const RANK_NAMES_VI = {
  2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10',
  11: 'Bồi (J)', 12: 'Đầm (Q)', 13: 'Già (K)', 14: 'Át (A)'
};

const SHORT_NAMES_VI = {
  2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10',
  11: 'J', 12: 'Q', 13: 'K', 14: 'A'
};

/**
 * Evaluates an exact 5-card hand.
 * When shortDeck=true (6+ Hold'em):
 *  - A-6-7-8-9 is a valid straight (high 9)
 *  - Flush beats Full House (Flush category=7, Full House category=6)
 */
export function evaluate5Cards(cards, shortDeck = false) {
  if (!cards || cards.length !== 5) {
    throw new Error('evaluate5Cards requires exactly 5 cards');
  }

  // Sort descending by rank
  const sorted = [...cards].sort((a, b) => b.rank - a.rank);
  const ranks = sorted.map(c => c.rank);
  const suits = sorted.map(c => c.suit);

  const isFlush = suits.every(s => s === suits[0]);

  // Check for Straight
  let isStraight = false;
  let straightHigh = 0;

  // Normal straight: ranks are descending consecutive
  if (
    ranks[0] - ranks[1] === 1 &&
    ranks[1] - ranks[2] === 1 &&
    ranks[2] - ranks[3] === 1 &&
    ranks[3] - ranks[4] === 1
  ) {
    isStraight = true;
    straightHigh = ranks[0];
  } else if (
    !shortDeck &&
    ranks[0] === 14 &&
    ranks[1] === 5 &&
    ranks[2] === 4 &&
    ranks[3] === 3 &&
    ranks[4] === 2
  ) {
    // Standard wheel straight: A-2-3-4-5
    isStraight = true;
    straightHigh = 5;
  } else if (
    shortDeck &&
    ranks[0] === 14 &&
    ranks[1] === 9 &&
    ranks[2] === 8 &&
    ranks[3] === 7 &&
    ranks[4] === 6
  ) {
    // Short Deck low straight: A-6-7-8-9
    isStraight = true;
    straightHigh = 9;
  }

  // Count rank frequencies
  const counts = {};
  for (const r of ranks) {
    counts[r] = (counts[r] || 0) + 1;
  }

  // Group by frequency descending, then by rank descending
  const grouped = Object.entries(counts)
    .map(([rankStr, count]) => ({ rank: Number(rankStr), count }))
    .sort((a, b) => b.count - a.count || b.rank - a.rank);

  // 1. Royal Flush & Straight Flush
  if (isFlush && isStraight) {
    if (straightHigh === 14) {
      return {
        type: HAND_TYPES.ROYAL_FLUSH,
        score: calculateScore(10, [14]),
        tieBreakers: [14],
        cards: sorted,
        description: `Thùng phá sảnh Hoàng gia (${sorted[0].suitInfo.name})`
      };
    }
    return {
      type: HAND_TYPES.STRAIGHT_FLUSH,
      score: calculateScore(9, [straightHigh]),
      tieBreakers: [straightHigh],
      cards: sorted,
      description: `Thùng phá sảnh cao ${SHORT_NAMES_VI[straightHigh]}`
    };
  }

  // 2. Four of a Kind
  if (grouped[0].count === 4) {
    const quadRank = grouped[0].rank;
    const kicker = grouped[1].rank;
    return {
      type: HAND_TYPES.FOUR_OF_A_KIND,
      score: calculateScore(8, [quadRank, kicker]),
      tieBreakers: [quadRank, kicker],
      cards: sorted,
      description: `Tứ quý ${SHORT_NAMES_VI[quadRank]} (kèm ${SHORT_NAMES_VI[kicker]})`
    };
  }

  // 3. Full House (in Short Deck: Flush > Full House, so Full House category=6, Flush category=7)
  if (grouped[0].count === 3 && grouped[1].count === 2) {
    const tripRank = grouped[0].rank;
    const pairRank = grouped[1].rank;
    return {
      type: HAND_TYPES.FULL_HOUSE,
      score: calculateScore(shortDeck ? 6 : 7, [tripRank, pairRank]),
      tieBreakers: [tripRank, pairRank],
      cards: sorted,
      description: `Cù lũ ${SHORT_NAMES_VI[tripRank]} và ${SHORT_NAMES_VI[pairRank]}`
    };
  }

  // 4. Flush
  if (isFlush) {
    return {
      type: HAND_TYPES.FLUSH,
      score: calculateScore(shortDeck ? 7 : 6, ranks),
      tieBreakers: ranks,
      cards: sorted,
      description: `Thùng chất ${sorted[0].suitInfo.name} (cao ${SHORT_NAMES_VI[ranks[0]]})`
    };
  }

  // 5. Straight
  if (isStraight) {
    return {
      type: HAND_TYPES.STRAIGHT,
      score: calculateScore(5, [straightHigh]),
      tieBreakers: [straightHigh],
      cards: sorted,
      description: `Sảnh cao ${SHORT_NAMES_VI[straightHigh]}`
    };
  }

  // 6. Three of a Kind
  if (grouped[0].count === 3) {
    const tripRank = grouped[0].rank;
    const kickers = [grouped[1].rank, grouped[2].rank];
    return {
      type: HAND_TYPES.THREE_OF_A_KIND,
      score: calculateScore(4, [tripRank, ...kickers]),
      tieBreakers: [tripRank, ...kickers],
      cards: sorted,
      description: `Sám cô ${SHORT_NAMES_VI[tripRank]}`
    };
  }

  // 7. Two Pair
  if (grouped[0].count === 2 && grouped[1].count === 2) {
    const highPair = grouped[0].rank;
    const lowPair = grouped[1].rank;
    const kicker = grouped[2].rank;
    return {
      type: HAND_TYPES.TWO_PAIR,
      score: calculateScore(3, [highPair, lowPair, kicker]),
      tieBreakers: [highPair, lowPair, kicker],
      cards: sorted,
      description: `Hai đôi ${SHORT_NAMES_VI[highPair]} & ${SHORT_NAMES_VI[lowPair]}`
    };
  }

  // 8. One Pair
  if (grouped[0].count === 2) {
    const pairRank = grouped[0].rank;
    const kickers = [grouped[1].rank, grouped[2].rank, grouped[3].rank];
    return {
      type: HAND_TYPES.ONE_PAIR,
      score: calculateScore(2, [pairRank, ...kickers]),
      tieBreakers: [pairRank, ...kickers],
      cards: sorted,
      description: `Một đôi ${SHORT_NAMES_VI[pairRank]}`
    };
  }

  // 9. High Card
  return {
    type: HAND_TYPES.HIGH_CARD,
    score: calculateScore(1, ranks),
    tieBreakers: ranks,
    cards: sorted,
    description: `Mậu thầu (cao nhất ${SHORT_NAMES_VI[ranks[0]]})`
  };
}

/**
 * Calculates a comparable numeric score from category and tieBreaker ranks.
 * Category 1..10, followed by up to 5 rank values (2..14).
 * Base 15 radix packing guarantees exact monotonic ordering.
 */
function calculateScore(category, tieBreakers) {
  let score = category;
  for (let i = 0; i < 5; i++) {
    score = score * 15 + (tieBreakers[i] || 0);
  }
  return score;
}

/**
 * Generates all C(n, 5) combinations
 */
function get5CardCombinations(cards) {
  const results = [];
  const n = cards.length;

  function backtrack(start, current) {
    if (current.length === 5) {
      results.push([...current]);
      return;
    }
    for (let i = start; i < n; i++) {
      current.push(cards[i]);
      backtrack(i + 1, current);
      current.pop();
    }
  }

  backtrack(0, []);
  return results;
}

/**
 * Evaluates the best 5-card hand from any array of 5, 6, or 7 cards.
 */
export function evaluateHand(cards, shortDeck = false) {
  if (!cards || cards.length < 5) {
    return null;
  }

  if (cards.length === 5) {
    return evaluate5Cards(cards, shortDeck);
  }

  const combinations = get5CardCombinations(cards);
  let bestHand = null;

  for (const combo of combinations) {
    const hand = evaluate5Cards(combo, shortDeck);
    if (!bestHand || hand.score > bestHand.score) {
      bestHand = hand;
    }
  }

  return bestHand;
}

/**
 * Compares two hands: returns > 0 if A wins, < 0 if B wins, 0 if tie.
 */
export function compareHands(handA, handB) {
  if (!handA && !handB) return 0;
  if (!handA) return -1;
  if (!handB) return 1;
  return handA.score - handB.score;
}

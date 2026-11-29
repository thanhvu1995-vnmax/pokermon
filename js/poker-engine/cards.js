/**
 * cards.js - Standard 52-card deck management for Texas Hold'em
 */

export const SUITS = [
  { id: 's', symbol: '♠', name: 'Bích', color: '#1e293b', altColor: '#0f172a' },
  { id: 'h', symbol: '♥', name: 'Cơ', color: '#ef4444', altColor: '#dc2626' },
  { id: 'd', symbol: '♦', name: 'Rô', color: '#0284c7', altColor: '#2563eb' }, // 4-color mode friendly
  { id: 'c', symbol: '♣', name: 'Chuồn', color: '#16a34a', altColor: '#059669' }
];

export const RANKS = [
  { value: 2, label: '2' },
  { value: 3, label: '3' },
  { value: 4, label: '4' },
  { value: 5, label: '5' },
  { value: 6, label: '6' },
  { value: 7, label: '7' },
  { value: 8, label: '8' },
  { value: 9, label: '9' },
  { value: 10, label: '10' },
  { value: 11, label: 'J' },
  { value: 12, label: 'Q' },
  { value: 13, label: 'K' },
  { value: 14, label: 'A' }
];

export class Card {
  constructor(rank, suit) {
    this.rank = rank; // 2..14
    this.suit = suit; // 's', 'h', 'd', 'c'
    this.id = `${rank}${suit}`;
  }

  get rankLabel() {
    const r = RANKS.find(item => item.value === this.rank);
    return r ? r.label : String(this.rank);
  }

  get suitInfo() {
    return SUITS.find(s => s.id === this.suit) || SUITS[0];
  }

  get suitSymbol() {
    return this.suitInfo.symbol;
  }

  get suitName() {
    return this.suitInfo.name;
  }

  get isRed() {
    return this.suit === 'h' || this.suit === 'd';
  }

  toString() {
    return `${this.rankLabel}${this.suitSymbol}`;
  }

  toJSON() {
    return {
      rank: this.rank,
      suit: this.suit,
      id: this.id,
      rankLabel: this.rankLabel,
      suitInfo: this.suitInfo
    };
  }
}

export function createDeck(shortDeck = false) {
  const deck = [];
  const allowedRanks = shortDeck ? RANKS.filter(r => r.value >= 6) : RANKS;
  for (const suit of SUITS) {
    for (const rank of allowedRanks) {
      deck.push(new Card(rank.value, suit.id));
    }
  }
  return deck;
}

export function shuffleDeck(deck) {
  const shuffled = [...deck];
  // Fisher-Yates algorithm with cryptographically strong or pseudo random
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

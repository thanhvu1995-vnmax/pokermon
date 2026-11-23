/**
 * lobby.js - Sảnh chờ (Lobby View Controller)
 */

export const DEFAULT_ROOMS = [
  {
    id: 'room_novice',
    name: 'Bàn Tân Thủ (Novice)',
    icon: '🌱',
    smallBlind: 10,
    bigBlind: 20,
    minBuyIn: 500,
    maxSeats: 11,
    activePlayers: 4,
    badge: 'Dành cho người mới',
    accentColor: '#10b981'
  },
  {
    id: 'room_vegas',
    name: 'Sòng Bạc Las Vegas',
    icon: '🎰',
    smallBlind: 50,
    bigBlind: 100,
    minBuyIn: 2000,
    maxSeats: 11,
    activePlayers: 5,
    badge: 'Phổ biến nhất 🔥',
    accentColor: '#3b82f6'
  },
  {
    id: 'room_macau',
    name: 'Đại Lộ Macau High Roller',
    icon: '💎',
    smallBlind: 200,
    bigBlind: 400,
    minBuyIn: 10000,
    maxSeats: 11,
    activePlayers: 3,
    badge: 'Cao thủ VIP',
    accentColor: '#8b5cf6'
  },
  {
    id: 'room_masters',
    name: 'Đấu Trường POkermon Masters',
    icon: '⚡',
    smallBlind: 500,
    bigBlind: 1000,
    minBuyIn: 25000,
    maxSeats: 11,
    activePlayers: 5,
    badge: 'Huyền Thoại 👑',
    accentColor: '#f59e0b'
  }
];

export const LEADERBOARD_DATA = [
  { rank: 1, name: 'Hoàng Kim Long', avatar: '👑', chips: 1850000, winRate: '68%' },
  { rank: 2, name: 'Lady Luck Saigon', avatar: '👩‍🦰', chips: 1420000, winRate: '64%' },
  { rank: 3, name: 'Jackpot Johnny', avatar: '🤠', chips: 980000, winRate: '59%' },
  { rank: 4, name: 'Thần Bài Ẩn Danh', avatar: '🥷', chips: 850000, winRate: '57%' },
  { rank: 5, name: 'Cyborg 2026', avatar: '🤖', chips: 720000, winRate: '55%' }
];

/**
 * pot.js - Main pot and side pot calculations for Texas Hold'em
 */

export class PotManager {
  constructor() {
    this.reset();
  }

  reset() {
    this.totalContributed = {}; // { playerId: number } (across entire hand)
    this.currentRoundBets = {}; // { playerId: number } (in current betting round)
    this.mainPot = 0;
  }

  /**
   * Adds bet for a player in current betting round
   */
  addBet(playerId, amount) {
    if (amount <= 0) return;
    this.currentRoundBets[playerId] = (this.currentRoundBets[playerId] || 0) + amount;
    this.totalContributed[playerId] = (this.totalContributed[playerId] || 0) + amount;
  }

  getCurrentBet(playerId) {
    return this.currentRoundBets[playerId] || 0;
  }

  getTotalContributed(playerId) {
    return this.totalContributed[playerId] || 0;
  }

  getTotalPot() {
    let total = 0;
    for (const id in this.totalContributed) {
      total += this.totalContributed[id];
    }
    return total;
  }

  /**
   * Clears round bets when transitioning between preflop -> flop -> turn -> river
   */
  collectRoundBets() {
    this.currentRoundBets = {};
  }

  /**
   * Calculates side pots based on all contributions and eligible players.
   * players: Array of player objects with { id, isFolded, isAllIn, totalContributed }
   */
  calculatePots(players) {
    const activeContributors = [];
    for (const p of players) {
      const contrib = this.totalContributed[p.id] || 0;
      if (contrib > 0) {
        activeContributors.push({
          id: p.id,
          amount: contrib,
          isFolded: !!p.isFolded,
          isAllIn: !!p.isAllIn
        });
      }
    }

    if (activeContributors.length === 0) {
      return [{ amount: 0, eligiblePlayerIds: [] }];
    }

    // Sort contributors ascending by contribution amount
    const uniqueLevels = [...new Set(activeContributors.map(c => c.amount))].sort((a, b) => a - b);
    const pots = [];
    let previousLevel = 0;

    for (const level of uniqueLevels) {
      const tierSize = level - previousLevel;
      if (tierSize <= 0) continue;

      let potAmount = 0;
      const eligible = [];

      for (const contrib of activeContributors) {
        if (contrib.amount >= level) {
          potAmount += tierSize;
        } else if (contrib.amount > previousLevel) {
          potAmount += (contrib.amount - previousLevel);
        }

        if (contrib.amount >= level && !contrib.isFolded) {
          eligible.push(contrib.id);
        }
      }

      if (potAmount > 0) {
        pots.push({
          amount: potAmount,
          eligiblePlayerIds: eligible
        });
      }
      previousLevel = level;
    }

    // Merge adjacent pots if they have the exact same eligible players
    const mergedPots = [];
    for (const p of pots) {
      if (p.eligiblePlayerIds.length === 0) {
        // Folded players contributed to dead money; award to the latest pot
        if (mergedPots.length > 0) {
          mergedPots[mergedPots.length - 1].amount += p.amount;
        } else {
          mergedPots.push(p);
        }
        continue;
      }

      const prev = mergedPots[mergedPots.length - 1];
      if (prev && arraysEqual(prev.eligiblePlayerIds, p.eligiblePlayerIds)) {
        prev.amount += p.amount;
      } else {
        mergedPots.push({ ...p });
      }
    }

    return mergedPots.length > 0 ? mergedPots : [{ amount: this.getTotalPot(), eligiblePlayerIds: players.filter(p => !p.isFolded).map(p => p.id) }];
  }
}

function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  const sA = [...a].sort();
  const sB = [...b].sort();
  return sA.every((val, index) => val === sB[index]);
}

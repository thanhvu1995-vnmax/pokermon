-- ==============================================================================
-- POkermon Texas Hold'em 2D - Production RDS MySQL 8.0 Idempotent Migration
-- Safe to run on BOTH fresh RDS databases AND existing production databases.
-- Preserves all existing users, sessions, tournaments & invite_codes data.
-- ==============================================================================

CREATE DATABASE IF NOT EXISTS pokermon
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE pokermon;

-- 1. Ensure core tables exist
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) PRIMARY KEY,
  username VARCHAR(32) NOT NULL UNIQUE,
  password_hash VARCHAR(128) NOT NULL,
  password_salt VARCHAR(64) NOT NULL,
  avatar VARCHAR(16) NOT NULL DEFAULT '🤠',
  role VARCHAR(16) NOT NULL DEFAULT 'player',
  email VARCHAR(120) NULL,
  full_name VARCHAR(80) NULL,
  date_of_birth DATE NULL,
  chips BIGINT NOT NULL DEFAULT 10000,
  is_guest TINYINT(1) NOT NULL DEFAULT 0,
  hands_played INT NOT NULL DEFAULT 0,
  hands_won INT NOT NULL DEFAULT 0,
  total_earnings BIGINT NOT NULL DEFAULT 0,
  biggest_pot_won BIGINT NOT NULL DEFAULT 0,
  best_hand VARCHAR(128) NOT NULL DEFAULT 'Chưa có',
  tournaments_played INT NOT NULL DEFAULT 0,
  tournaments_won INT NOT NULL DEFAULT 0,
  last_daily_bonus DATETIME NULL,
  created_at DATETIME NOT NULL,
  last_login_at DATETIME NOT NULL,
  INDEX idx_users_chips (chips DESC, tournaments_won DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash CHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  created_at DATETIME NOT NULL,
  expires_at DATETIME NOT NULL,
  INDEX idx_sessions_user (user_id),
  INDEX idx_sessions_expires (expires_at),
  CONSTRAINT fk_sessions_user
    FOREIGN KEY (user_id) REFERENCES users(id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tournaments (
  id VARCHAR(64) PRIMARY KEY,
  room_id VARCHAR(64) NULL,
  name VARCHAR(100) NOT NULL,
  game_mode VARCHAR(24) NOT NULL DEFAULT 'tournament',
  initial_small_blind INT NOT NULL,
  initial_big_blind INT NOT NULL,
  starting_chips BIGINT NOT NULL,
  player_count INT NOT NULL,
  total_hands INT NOT NULL,
  final_blind_level INT NOT NULL,
  final_small_blind INT NOT NULL,
  final_big_blind INT NOT NULL,
  winner_id VARCHAR(64) NULL,
  winner_name VARCHAR(64) NULL,
  winner_avatar VARCHAR(16) NULL,
  winner_chips BIGINT NOT NULL DEFAULT 0,
  started_at DATETIME NULL,
  ended_at DATETIME NOT NULL,
  INDEX idx_tournaments_ended (ended_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tournament_participants (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  tournament_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  username VARCHAR(64) NOT NULL,
  avatar VARCHAR(16) NOT NULL DEFAULT '🤠',
  final_rank INT NOT NULL,
  eliminated_at_hand INT NOT NULL DEFAULT 0,
  final_chips BIGINT NOT NULL DEFAULT 0,
  is_winner TINYINT(1) NOT NULL DEFAULT 0,
  INDEX idx_tp_tournament (tournament_id),
  INDEX idx_tp_user (user_id),
  CONSTRAINT fk_tp_tournament
    FOREIGN KEY (tournament_id) REFERENCES tournaments(id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS invite_codes (
  code VARCHAR(32) PRIMARY KEY,
  created_by VARCHAR(64) NOT NULL,
  note VARCHAR(100) NULL,
  used_by VARCHAR(64) NULL,
  used_by_name VARCHAR(32) NULL,
  created_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  INDEX idx_invite_created (created_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Safely add new columns to existing `users` table if missing (MySQL 8.0 compatible)
DROP PROCEDURE IF EXISTS sp_pokermon_migrate_v130;
DELIMITER $$
CREATE PROCEDURE sp_pokermon_migrate_v130()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'role'
  ) THEN
    ALTER TABLE users ADD COLUMN role VARCHAR(16) NOT NULL DEFAULT 'player' AFTER avatar;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'email'
  ) THEN
    ALTER TABLE users ADD COLUMN email VARCHAR(120) NULL AFTER role;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'full_name'
  ) THEN
    ALTER TABLE users ADD COLUMN full_name VARCHAR(80) NULL AFTER email;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'date_of_birth'
  ) THEN
    ALTER TABLE users ADD COLUMN date_of_birth DATE NULL AFTER full_name;
  END IF;
END$$
DELIMITER ;

CALL sp_pokermon_migrate_v130();
DROP PROCEDURE IF EXISTS sp_pokermon_migrate_v130;

-- 3. Verification query
SHOW TABLES;
DESCRIBE users;

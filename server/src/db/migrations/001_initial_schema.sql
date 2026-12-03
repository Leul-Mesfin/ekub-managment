-- Web-Based Ekub Management System -- Physical schema (Figure 3.5, Table 3.10, Table 3.11)
-- Forward-only migration. All monetary amounts are BIGINT santim (1 ETB = 100 santim).
-- All timestamps are stored in UTC.

-- ---------- Identity & Access ----------
CREATE TABLE users (
  user_id         INT AUTO_INCREMENT PRIMARY KEY,
  username        VARCHAR(80)  NOT NULL UNIQUE,
  email           VARCHAR(120) NOT NULL UNIQUE,
  password_hash   CHAR(60)     NOT NULL,
  role            ENUM('ADMIN','RECORD_OFFICER','AUDITOR','MEMBER') NOT NULL,
  status          ENUM('ACTIVE','LOCKED','SUSPENDED') NOT NULL DEFAULT 'ACTIVE',
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until    DATETIME NULL,
  last_login_at   DATETIME NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE token_denylist (
  jti        CHAR(36) PRIMARY KEY,
  expires_at DATETIME NOT NULL,
  INDEX idx_denylist_exp (expires_at)
) ENGINE=InnoDB;

CREATE TABLE password_resets (
  reset_id   INT AUTO_INCREMENT PRIMARY KEY,
  user_id    INT NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  used_at    DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_reset_user FOREIGN KEY (user_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

-- ---------- Membership & Contracts ----------
CREATE TABLE members (
  member_id              INT AUTO_INCREMENT PRIMARY KEY,
  user_id                INT NULL UNIQUE,
  person_type            ENUM('MEMBER','GUARANTOR') NOT NULL DEFAULT 'MEMBER',
  full_name              VARCHAR(150) NOT NULL,
  national_id            VARCHAR(30)  NOT NULL UNIQUE,
  phone                  VARCHAR(20)  NOT NULL,
  address                TEXT NULL,
  date_of_birth          DATE NOT NULL,
  state                  ENUM('PENDING','ACTIVE','AT_RISK','FLAGGED','BLACKLISTED','AWARDED','EXITED') NOT NULL DEFAULT 'PENDING',
  chapa_account_details  VARCHAR(100) NULL,
  chapa_account_verified TINYINT(1) NOT NULL DEFAULT 0,
  joined_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_members_chapa (chapa_account_details),
  INDEX idx_members_state (state),
  CONSTRAINT fk_members_user FOREIGN KEY (user_id) REFERENCES users(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE contracts (
  contract_id           INT AUTO_INCREMENT PRIMARY KEY,
  member_id             INT NOT NULL,
  template_version      VARCHAR(20) NOT NULL,
  contract_text_hash    CHAR(64) NOT NULL,
  signature_image_ref   VARCHAR(255) NULL,
  ip_address            VARCHAR(45) NULL,
  user_agent            TEXT NULL,
  signed_at             DATETIME NULL,
  status                ENUM('PENDING','SIGNED','VOIDED') NOT NULL DEFAULT 'PENDING',
  guarantor_member_id   INT NULL,
  guarantor_text_hash   CHAR(64) NULL,
  guarantor_sig_ref     VARCHAR(255) NULL,
  guarantor_signed_at   DATETIME NULL,
  guarantor_ip_address  VARCHAR(45) NULL,
  guarantor_user_agent  TEXT NULL,
  joint_liability_active TINYINT(1) NOT NULL DEFAULT 0,
  created_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_contracts_member (member_id, status),
  INDEX idx_contracts_guarantor (guarantor_member_id),
  CONSTRAINT fk_contracts_member FOREIGN KEY (member_id) REFERENCES members(member_id),
  CONSTRAINT fk_contracts_guarantor FOREIGN KEY (guarantor_member_id) REFERENCES members(member_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------- Groups & Rounds ----------
CREATE TABLE equb_groups (
  group_id            INT AUTO_INCREMENT PRIMARY KEY,
  name                VARCHAR(100) NOT NULL,
  cycle_interval      ENUM('WEEKLY','MONTHLY') NOT NULL,
  contribution_amount BIGINT NOT NULL,
  max_members         INT NOT NULL,
  start_date          DATE NOT NULL,
  status              ENUM('OPEN','FROZEN','CLOSED') NOT NULL DEFAULT 'OPEN',
  created_by          INT NULL,
  frozen_at           DATETIME NULL,
  closed_at           DATETIME NULL,
  created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_group_amount CHECK (contribution_amount > 0),
  CONSTRAINT chk_group_max CHECK (max_members >= 2),
  CONSTRAINT fk_groups_creator FOREIGN KEY (created_by) REFERENCES users(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE group_members (
  gm_id     INT AUTO_INCREMENT PRIMARY KEY,
  group_id  INT NOT NULL,
  member_id INT NOT NULL,
  joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  has_won   TINYINT(1) NOT NULL DEFAULT 0,
  status    ENUM('ACTIVE','EXITED') NOT NULL DEFAULT 'ACTIVE',
  exited_at DATETIME NULL,
  UNIQUE KEY uq_group_member (group_id, member_id),
  CONSTRAINT fk_gm_group FOREIGN KEY (group_id) REFERENCES equb_groups(group_id),
  CONSTRAINT fk_gm_member FOREIGN KEY (member_id) REFERENCES members(member_id)
) ENGINE=InnoDB;

CREATE TABLE rounds (
  round_id         INT AUTO_INCREMENT PRIMARY KEY,
  group_id         INT NOT NULL,
  round_number     INT NOT NULL,
  due_date         DATE NOT NULL,
  pool_total       BIGINT NOT NULL DEFAULT 0,
  status           ENUM('SCHEDULED','OPEN','COLLECTING','READY_FOR_DRAW','DRAWN','AWAITING_PAYOUT','PAID_OUT','CLOSED','CONTESTED') NOT NULL DEFAULT 'SCHEDULED',
  winner_member_id INT NULL,
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_round (group_id, round_number),
  INDEX idx_rounds_status (status),
  CONSTRAINT fk_rounds_group FOREIGN KEY (group_id) REFERENCES equb_groups(group_id),
  CONSTRAINT fk_rounds_winner FOREIGN KEY (winner_member_id) REFERENCES members(member_id)
) ENGINE=InnoDB;

-- ---------- Financial Transactions ----------
CREATE TABLE contributions (
  contribution_id    INT AUTO_INCREMENT PRIMARY KEY,
  round_id           INT NOT NULL,
  member_id          INT NOT NULL,
  amount             BIGINT NOT NULL,
  penalty_amount     BIGINT NOT NULL DEFAULT 0,
  payment_method     ENUM('CHAPA','MANUAL') NULL,
  chapa_tx_ref       VARCHAR(100) NULL UNIQUE,
  chapa_checkout_url TEXT NULL,
  status             ENUM('PENDING_PAYMENT','ON_TIME','LATE','OVERDUE','VOIDED','ABANDONED') NOT NULL,
  due_date           DATE NOT NULL,
  paid_at            DATETIME NULL,
  recorded_by        INT NULL,
  voided_at          DATETIME NULL,
  void_reason        TEXT NULL,
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_contrib_round_member (round_id, member_id),
  INDEX idx_contrib_member (member_id),
  INDEX idx_contrib_status (status),
  CONSTRAINT chk_contrib_amount CHECK (amount > 0),
  CONSTRAINT fk_contrib_round FOREIGN KEY (round_id) REFERENCES rounds(round_id),
  CONSTRAINT fk_contrib_member FOREIGN KEY (member_id) REFERENCES members(member_id),
  CONSTRAINT fk_contrib_user FOREIGN KEY (recorded_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE pending_payments (
  pp_id           INT AUTO_INCREMENT PRIMARY KEY,
  contribution_id INT NOT NULL,
  chapa_tx_ref    VARCHAR(100) NOT NULL UNIQUE,
  amount          BIGINT NOT NULL,
  status          ENUM('PENDING','CONFIRMED','ABANDONED') NOT NULL DEFAULT 'PENDING',
  checkout_url    TEXT NULL,
  initiated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at      DATETIME NOT NULL,
  confirmed_at    DATETIME NULL,
  idempotency_key VARCHAR(100) NOT NULL UNIQUE,
  INDEX idx_pp_status (status, expires_at),
  CONSTRAINT fk_pp_contrib FOREIGN KEY (contribution_id) REFERENCES contributions(contribution_id)
) ENGINE=InnoDB;

CREATE TABLE payouts (
  payout_id           INT AUTO_INCREMENT PRIMARY KEY,
  round_id            INT NOT NULL UNIQUE,
  member_id           INT NOT NULL,
  amount              BIGINT NOT NULL,
  status              ENUM('PENDING_APPROVAL','APPROVED','DISBURSED','DISBURSEMENT_FAILED','CANCELLED') NOT NULL DEFAULT 'PENDING_APPROVAL',
  disbursement_method ENUM('CHAPA','CASH') NULL,
  chapa_transfer_ref  VARCHAR(100) NULL UNIQUE,
  idempotency_key     VARCHAR(100) NULL UNIQUE,
  attempts            INT NOT NULL DEFAULT 0,
  approved_by         INT NULL,
  approved_at         DATETIME NULL,
  disbursed_by        INT NULL,
  disbursed_at        DATETIME NULL,
  disbursement_note   TEXT NULL,
  failure_reason      TEXT NULL,
  created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_payout_status (status),
  CONSTRAINT fk_payout_round FOREIGN KEY (round_id) REFERENCES rounds(round_id),
  CONSTRAINT fk_payout_member FOREIGN KEY (member_id) REFERENCES members(member_id),
  CONSTRAINT fk_payout_approver FOREIGN KEY (approved_by) REFERENCES users(user_id),
  CONSTRAINT fk_payout_disburser FOREIGN KEY (disbursed_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE receipts (
  receipt_id             INT AUTO_INCREMENT PRIMARY KEY,
  receipt_number         VARCHAR(30) NOT NULL UNIQUE,
  type                   ENUM('CONTRIBUTION','PAYOUT') NOT NULL,
  contribution_id        INT NULL,
  payout_id              INT NULL,
  amount                 BIGINT NOT NULL,
  penalty_amount         BIGINT NOT NULL DEFAULT 0,
  chapa_ref              VARCHAR(100) NULL,
  issued_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  pdf_path               VARCHAR(255) NULL,
  voided_at              DATETIME NULL,
  void_reason            TEXT NULL,
  replaced_by_receipt_id INT NULL,
  INDEX idx_receipt_chapa (chapa_ref),
  CONSTRAINT fk_receipt_contrib FOREIGN KEY (contribution_id) REFERENCES contributions(contribution_id),
  CONSTRAINT fk_receipt_payout FOREIGN KEY (payout_id) REFERENCES payouts(payout_id),
  CONSTRAINT fk_receipt_replacement FOREIGN KEY (replaced_by_receipt_id) REFERENCES receipts(receipt_id)
) ENGINE=InnoDB;

-- ---------- Lottery ----------
CREATE TABLE lottery_results (
  lottery_id            INT AUTO_INCREMENT PRIMARY KEY,
  round_id              INT NOT NULL UNIQUE,
  winner_member_id      INT NOT NULL,
  seed                  CHAR(64) NOT NULL,
  result_hash           CHAR(64) NOT NULL,
  eligible_members_json JSON NOT NULL,
  drawn_at              DATETIME NOT NULL,
  is_early_winner       TINYINT(1) NOT NULL DEFAULT 0,
  triggered_by          ENUM('SCHEDULER','ADMIN') NOT NULL,
  witness_user_id       INT NULL,
  CONSTRAINT fk_lottery_round FOREIGN KEY (round_id) REFERENCES rounds(round_id),
  CONSTRAINT fk_lottery_winner FOREIGN KEY (winner_member_id) REFERENCES members(member_id),
  CONSTRAINT fk_lottery_witness FOREIGN KEY (witness_user_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

-- ---------- Enforcement ----------
CREATE TABLE blacklist (
  blacklist_id    INT AUTO_INCREMENT PRIMARY KEY,
  member_id       INT NOT NULL,
  reason          ENUM('CONSECUTIVE_OVERDUE','POST_PAYOUT_DEFAULT','MANUAL_ADMIN') NOT NULL,
  listing_comment TEXT NULL,
  listed_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  listed_by       INT NULL,
  cleared_at      DATETIME NULL,
  cleared_by      INT NULL,
  audit_comment   TEXT NULL,
  INDEX idx_blacklist_active (member_id, cleared_at),
  CONSTRAINT fk_bl_member FOREIGN KEY (member_id) REFERENCES members(member_id),
  CONSTRAINT fk_bl_lister FOREIGN KEY (listed_by) REFERENCES users(user_id),
  CONSTRAINT fk_bl_clearer FOREIGN KEY (cleared_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

-- ---------- Audit & Reference ----------
CREATE TABLE audit_log (
  log_id        BIGINT AUTO_INCREMENT PRIMARY KEY,
  actor_user_id INT NULL,
  actor_type    ENUM('USER','SCHEDULER','SYSTEM','CHAPA') NOT NULL DEFAULT 'USER',
  action        VARCHAR(80) NOT NULL,
  target_entity VARCHAR(50) NULL,
  target_id     INT NULL,
  outcome       ENUM('SUCCESS','FAILED','INFO') NOT NULL DEFAULT 'SUCCESS',
  details_json  JSON NULL,
  ip_address    VARCHAR(45) NULL,
  occurred_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_time (occurred_at),
  INDEX idx_audit_actor (actor_user_id),
  INDEX idx_audit_entity (target_entity, target_id),
  INDEX idx_audit_action (action),
  CONSTRAINT fk_audit_user FOREIGN KEY (actor_user_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE chapa_log (
  log_id      BIGINT AUTO_INCREMENT PRIMARY KEY,
  direction   ENUM('OUTBOUND','INBOUND') NOT NULL,
  operation   VARCHAR(50) NOT NULL,
  reference   VARCHAR(100) NULL,
  http_status INT NULL,
  outcome     VARCHAR(30) NOT NULL,
  error_code  VARCHAR(100) NULL,
  amount      BIGINT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_chapa_ref (reference),
  INDEX idx_chapa_time (created_at)
) ENGINE=InnoDB;

CREATE TABLE portal_notifications (
  notification_id INT AUTO_INCREMENT PRIMARY KEY,
  user_id         INT NOT NULL,
  category        VARCHAR(40) NOT NULL,
  title           VARCHAR(150) NOT NULL,
  body            TEXT NOT NULL,
  read_at         DATETIME NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_notif_user (user_id, read_at),
  CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE notifications_outbox (
  outbox_id       INT AUTO_INCREMENT PRIMARY KEY,
  channel         ENUM('SMS','EMAIL') NOT NULL,
  recipient       VARCHAR(120) NOT NULL,
  subject         VARCHAR(150) NULL,
  message         TEXT NOT NULL,
  status          ENUM('PENDING','SENT','FAILED') NOT NULL DEFAULT 'PENDING',
  attempts        INT NOT NULL DEFAULT 0,
  last_error      TEXT NULL,
  next_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at         DATETIME NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_outbox_status (status, next_attempt_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE system_config (
  config_key   VARCHAR(60) PRIMARY KEY,
  config_value VARCHAR(255) NOT NULL,
  description  VARCHAR(255) NULL,
  updated_by   INT NULL,
  updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_config_user FOREIGN KEY (updated_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE scheduler_runs (
  run_id      INT AUTO_INCREMENT PRIMARY KEY,
  job_name    VARCHAR(50) NOT NULL,
  started_at  DATETIME NOT NULL,
  finished_at DATETIME NULL,
  status      ENUM('RUNNING','SUCCESS','FAILED') NOT NULL DEFAULT 'RUNNING',
  summary     TEXT NULL,
  INDEX idx_runs_job (job_name, started_at)
) ENGINE=InnoDB;

INSERT INTO system_config (config_key, config_value, description) VALUES
 ('grace_period_days', '7', 'Late-payment grace period in days after the cycle due date (BR-C-02).'),
 ('penalty_rate_bp', '500', 'Late penalty per cycle in basis points of the contribution amount; 500 = 5% (BR-C-03).'),
 ('early_winner_percent', '30', 'Rounds within this percentage of the cycle produce EARLY WINNERS (BR-G-01).'),
 ('lottery_draw_time', '10:00', 'Daily time (EAT, HH:MM) at which the Scheduler runs due lottery draws.'),
 ('consecutive_overdue_flag', '3', 'Consecutive OVERDUE contributions that flag a member for blacklist review (BR-B-01).'),
 ('pending_payment_ttl_hours', '24', 'Hours after which an uncompleted Chapa checkout is ABANDONED.');

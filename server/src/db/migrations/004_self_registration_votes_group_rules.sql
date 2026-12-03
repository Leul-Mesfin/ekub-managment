-- Change request 2026-12: member self-registration through one-time links, member and ID
-- photos, per-group business rules (penalty, grace, early winner, vote threshold), group
-- votes that award a round to one member, and email reminders.

-- ---------- Per-group business rules (overrides of system_config) ----------
CREATE TABLE group_rules (
  group_id     INT NOT NULL,
  config_key   VARCHAR(60) NOT NULL,
  config_value VARCHAR(255) NOT NULL,
  updated_by   INT NULL,
  updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (group_id, config_key),
  CONSTRAINT fk_group_rules_group FOREIGN KEY (group_id) REFERENCES equb_groups(group_id),
  CONSTRAINT fk_group_rules_user FOREIGN KEY (updated_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

INSERT INTO system_config (config_key, config_value, description) VALUES
 ('penalty_fixed_amount', '0', 'Fixed late penalty per cycle in santim. When above 0 it replaces the percentage penalty.'),
 ('vote_threshold_percent', '100', 'Share of voting members (percent) who must vote YES to award a round to a nominated member.'),
 ('vote_duration_days', '3', 'Days a group vote stays open before it closes.'),
 ('payment_reminder_days', '2', 'Days before the due date when members get an email reminder to pay.'),
 ('registration_link_days', '7', 'Days a one-time self-registration link stays valid.');

-- ---------- Member photos ----------
ALTER TABLE members ADD COLUMN photo_ref VARCHAR(255) NULL, ADD COLUMN id_photo_ref VARCHAR(255) NULL;

-- ---------- Self-registration ----------
CREATE TABLE registration_invites (
  invite_id   INT AUTO_INCREMENT PRIMARY KEY,
  token_hash  CHAR(64) NOT NULL UNIQUE,
  group_id    INT NULL,
  note        VARCHAR(150) NULL,
  created_by  INT NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at  DATETIME NOT NULL,
  used_at     DATETIME NULL,
  revoked_at  DATETIME NULL,
  INDEX idx_invites_created (created_at),
  CONSTRAINT fk_invite_group FOREIGN KEY (group_id) REFERENCES equb_groups(group_id),
  CONSTRAINT fk_invite_creator FOREIGN KEY (created_by) REFERENCES users(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE member_applications (
  application_id        INT AUTO_INCREMENT PRIMARY KEY,
  invite_id             INT NOT NULL UNIQUE,
  group_id              INT NULL,
  full_name             VARCHAR(150) NOT NULL,
  national_id           VARCHAR(30)  NOT NULL,
  phone                 VARCHAR(20)  NOT NULL,
  email                 VARCHAR(120) NOT NULL,
  address               TEXT NULL,
  date_of_birth         DATE NOT NULL,
  chapa_account_details VARCHAR(100) NOT NULL,
  password_hash         CHAR(60) NOT NULL,
  photo_ref             VARCHAR(255) NOT NULL,
  id_photo_ref          VARCHAR(255) NOT NULL,
  signature_ref         VARCHAR(255) NOT NULL,
  template_version      VARCHAR(20) NOT NULL,
  contract_text_hash    CHAR(64) NOT NULL,
  ip_address            VARCHAR(45) NULL,
  user_agent            TEXT NULL,
  signed_at             DATETIME NOT NULL,
  status                ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING',
  reviewed_by           INT NULL,
  reviewed_at           DATETIME NULL,
  review_note           TEXT NULL,
  member_id             INT NULL,
  submitted_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_app_status (status, submitted_at),
  INDEX idx_app_nid (national_id),
  INDEX idx_app_email (email),
  CONSTRAINT fk_app_invite FOREIGN KEY (invite_id) REFERENCES registration_invites(invite_id),
  CONSTRAINT fk_app_group FOREIGN KEY (group_id) REFERENCES equb_groups(group_id),
  CONSTRAINT fk_app_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(user_id),
  CONSTRAINT fk_app_member FOREIGN KEY (member_id) REFERENCES members(member_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------- Group votes (award a round to one member by agreement) ----------
CREATE TABLE winner_votes (
  vote_id            INT AUTO_INCREMENT PRIMARY KEY,
  group_id           INT NOT NULL,
  round_id           INT NOT NULL,
  nominee_member_id  INT NOT NULL,
  reason             TEXT NOT NULL,
  threshold_percent  INT NOT NULL,
  eligible_voters    INT NOT NULL,
  status             ENUM('OPEN','APPROVED','REJECTED','EXPIRED','CANCELLED','APPLIED') NOT NULL DEFAULT 'OPEN',
  created_by         INT NOT NULL,
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closes_at          DATETIME NOT NULL,
  decided_at         DATETIME NULL,
  INDEX idx_votes_round (round_id, status),
  INDEX idx_votes_group (group_id, status),
  CONSTRAINT fk_vote_group FOREIGN KEY (group_id) REFERENCES equb_groups(group_id),
  CONSTRAINT fk_vote_round FOREIGN KEY (round_id) REFERENCES rounds(round_id),
  CONSTRAINT fk_vote_nominee FOREIGN KEY (nominee_member_id) REFERENCES members(member_id),
  CONSTRAINT fk_vote_creator FOREIGN KEY (created_by) REFERENCES users(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE winner_vote_ballots (
  vote_id   INT NOT NULL,
  member_id INT NOT NULL,
  choice    ENUM('YES','NO') NOT NULL,
  cast_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (vote_id, member_id),
  CONSTRAINT fk_ballot_vote FOREIGN KEY (vote_id) REFERENCES winner_votes(vote_id),
  CONSTRAINT fk_ballot_member FOREIGN KEY (member_id) REFERENCES members(member_id)
) ENGINE=InnoDB;

ALTER TABLE lottery_results MODIFY triggered_by ENUM('SCHEDULER','ADMIN','VOTE') NOT NULL, ADD COLUMN vote_id INT NULL;

-- ---------- Email reminders (one per member, round and kind) ----------
CREATE TABLE email_reminders (
  member_id INT NOT NULL,
  round_id  INT NOT NULL,
  kind      VARCHAR(20) NOT NULL,
  sent_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (member_id, round_id, kind)
) ENGINE=InnoDB;

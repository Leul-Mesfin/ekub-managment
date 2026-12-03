-- Integrity guards (Section 2.7.4, 3.3.2.2): defence in depth on top of DB grants.
-- audit_log and lottery_results are insert-only; financial rows can never be deleted.

CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON audit_log FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_log is insert-only';

CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON audit_log FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_log is insert-only';

CREATE TRIGGER trg_lottery_no_update BEFORE UPDATE ON lottery_results FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'lottery_results is immutable';

CREATE TRIGGER trg_lottery_no_delete BEFORE DELETE ON lottery_results FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'lottery_results is immutable';

CREATE TRIGGER trg_contrib_no_delete BEFORE DELETE ON contributions FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'contributions can only be voided, never deleted';

CREATE TRIGGER trg_receipt_no_delete BEFORE DELETE ON receipts FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'receipts can only be voided, never deleted';

CREATE TRIGGER trg_payout_no_delete BEFORE DELETE ON payouts FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payouts can never be deleted';

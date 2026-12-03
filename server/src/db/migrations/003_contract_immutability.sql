-- Signed contracts are evidence (FR-2.4, Section 3.5.5.7): never deleted, and the signed
-- fields (text hash, signature image, IP, user agent, timestamp) never change once written.
-- Status (VOIDED) and the joint-liability flag may still change; the guarantor block may be
-- filled in once. The application account also loses DELETE on contracts (migrate.js GRANTS).

CREATE TRIGGER trg_contract_no_delete BEFORE DELETE ON contracts FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'contracts can only be voided, never deleted';

CREATE TRIGGER trg_contract_signed_fields BEFORE UPDATE ON contracts FOR EACH ROW BEGIN IF OLD.signed_at IS NOT NULL AND NOT (NEW.member_id <=> OLD.member_id AND NEW.template_version <=> OLD.template_version AND NEW.contract_text_hash <=> OLD.contract_text_hash AND NEW.signature_image_ref <=> OLD.signature_image_ref AND NEW.ip_address <=> OLD.ip_address AND NEW.user_agent <=> OLD.user_agent AND NEW.signed_at <=> OLD.signed_at) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'signed contract fields are immutable'; END IF; IF OLD.guarantor_signed_at IS NOT NULL AND NOT (NEW.guarantor_member_id <=> OLD.guarantor_member_id AND NEW.guarantor_text_hash <=> OLD.guarantor_text_hash AND NEW.guarantor_sig_ref <=> OLD.guarantor_sig_ref AND NEW.guarantor_signed_at <=> OLD.guarantor_signed_at AND NEW.guarantor_ip_address <=> OLD.guarantor_ip_address AND NEW.guarantor_user_agent <=> OLD.guarantor_user_agent) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'guarantor co-signature fields are immutable'; END IF; END;

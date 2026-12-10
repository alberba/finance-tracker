-- Drop columns that no code reads any more: the legacy-owner flag on users
-- and the billing day subscriptions kept only to recover pre-start-date rows.
ALTER TABLE users DROP COLUMN is_legacy_owner;--> statement-breakpoint
ALTER TABLE subscriptions DROP COLUMN billing_day;--> statement-breakpoint
-- The admission trigger from 0008 inserted the dropped column; recreate it without it.
DROP TRIGGER auth_admit;--> statement-breakpoint
CREATE TRIGGER auth_admit BEFORE INSERT ON auth_admission
WHEN NOT EXISTS (SELECT 1 FROM auth_admission WHERE user_id = NEW.user_id)
BEGIN
 SELECT RAISE(ABORT, 'EMAIL_NOT_VERIFIED')
 WHERE NOT EXISTS (SELECT 1 FROM auth_user WHERE id = NEW.user_id AND email_verified = 1);
 SELECT RAISE(ABORT, 'INVITATION_UNAVAILABLE')
 WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id)
 AND (
 (NEW.invitation_id IS NULL AND NOT EXISTS (SELECT 1 FROM auth_policy WHERE id = 'registration' AND public_registration = 1))
 OR (NEW.invitation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth_invitation WHERE id = NEW.invitation_id AND revoked = 0 AND expires_at > NEW.created_at AND uses < max_uses))
 );
 UPDATE auth_invitation SET uses = uses + 1
 WHERE id = NEW.invitation_id AND NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id);
 INSERT INTO users(id, email, display_name, created_at, updated_at)
 SELECT id, email, name, strftime('%Y-%m-%dT%H:%M:%fZ', NEW.created_at / 1000.0, 'unixepoch'), strftime('%Y-%m-%dT%H:%M:%fZ', NEW.created_at / 1000.0, 'unixepoch')
 FROM auth_user WHERE id = NEW.user_id AND NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id);
END;

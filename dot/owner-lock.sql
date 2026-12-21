-- One-time operator migration. Supply owner_email to psql, never from a browser.
\set ON_ERROR_STOP on
BEGIN;
LOCK TABLE users, invites, auth_identities IN SHARE ROW EXCLUSIVE MODE;
SELECT set_config('dot.reservation',lower(trim(:'owner_email')),true) IS NOT NULL AS configured;
DO $$
DECLARE addr text := current_setting('dot.reservation');
BEGIN
 IF addr IS NULL OR addr NOT LIKE '%@%.%' OR EXISTS (SELECT FROM users WHERE role='owner' OR lower(email)=addr)
    OR EXISTS (SELECT FROM invites WHERE (role='owner' AND (lower(email)<>addr OR status<>'pending')) OR (lower(email)=addr AND role<>'owner' AND status='pending')) THEN
    RAISE EXCEPTION 'Owner setup requires a fresh, unclaimed address and no competing invitations';
 END IF;
 IF NOT EXISTS (SELECT FROM invites WHERE role='owner') THEN
   INSERT INTO invites(email,role,status,token) VALUES(addr,'owner','pending',replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''));
 END IF;
 UPDATE invites SET expires_at=NULL WHERE role='owner';
END $$;
CREATE UNIQUE INDEX dot_one_owner ON users(role) WHERE role='owner';
CREATE UNIQUE INDEX dot_one_reservation ON invites(role) WHERE role='owner';

CREATE FUNCTION dot_owner_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_TABLE_NAME='invites' THEN
   IF TG_OP<>'INSERT' AND OLD.role='owner' THEN
     IF TG_OP='UPDATE' AND OLD.status='pending' AND NEW.status='accepted' AND NEW.accepted_at IS NOT NULL
       AND (to_jsonb(NEW)-ARRAY['status','accepted_at','accepted_by_user_id'])=(to_jsonb(OLD)-ARRAY['status','accepted_at','accepted_by_user_id'])
       AND EXISTS (SELECT FROM users u JOIN auth_identities a ON a.user_id=u.id WHERE u.id=NEW.accepted_by_user_id AND u.role='owner'
         AND lower(u.email)=lower(OLD.email) AND lower(a.verified_email)=lower(u.email) AND a.revoked_at IS NULL AND a.provider='clerk') THEN RETURN NEW; END IF;
     RAISE EXCEPTION 'The owner reservation is locked';
   END IF;
   IF TG_OP<>'DELETE' AND (NEW.role='owner' OR (NEW.status='pending' AND EXISTS(SELECT FROM invites WHERE role='owner' AND lower(email)=lower(NEW.email)))) THEN
     RAISE EXCEPTION 'The owner seat is reserved';
   END IF;
 ELSIF TG_TABLE_NAME='users' THEN
   IF TG_OP<>'INSERT' AND OLD.role='owner' THEN
     IF TG_OP='DELETE' OR (NEW.id,NEW.email,NEW.role,NEW.enabled) IS DISTINCT FROM (OLD.id,OLD.email,OLD.role,OLD.enabled) THEN RAISE EXCEPTION 'Owner is immutable'; END IF;
   ELSIF TG_OP<>'DELETE' THEN
     IF NEW.role='owner' THEN
       IF TG_OP<>'INSERT' OR NEW.enabled IS NOT TRUE OR NOT EXISTS(SELECT FROM invites WHERE role='owner' AND status='pending' AND lower(email)=lower(NEW.email)) THEN RAISE EXCEPTION 'Owner is reserved'; END IF;
     ELSIF EXISTS(SELECT FROM invites WHERE role='owner' AND lower(email)=lower(NEW.email)) THEN RAISE EXCEPTION 'Reserved address'; END IF;
   END IF;
 ELSE
   IF TG_OP<>'INSERT' AND EXISTS(SELECT FROM users WHERE id=OLD.user_id AND role='owner') THEN
     IF TG_OP='DELETE' OR (to_jsonb(NEW)-'last_seen_at') IS DISTINCT FROM (to_jsonb(OLD)-'last_seen_at') THEN RAISE EXCEPTION 'Owner sign-in is locked'; END IF;
   ELSIF TG_OP<>'DELETE' AND EXISTS(SELECT FROM users WHERE id=NEW.user_id AND role='owner') THEN
     IF TG_OP<>'INSERT' OR NEW.provider<>'clerk' OR NEW.linked_via<>'invite' OR NEW.revoked_at IS NOT NULL
       OR EXISTS(SELECT FROM auth_identities WHERE user_id=NEW.user_id)
       OR NOT EXISTS(SELECT FROM invites WHERE role='owner' AND status='pending' AND lower(email)=lower(NEW.verified_email)) THEN RAISE EXCEPTION 'Owner binding is reserved'; END IF;
   END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER dot_guard_invitation BEFORE INSERT OR UPDATE OR DELETE ON invites FOR EACH ROW EXECUTE FUNCTION dot_owner_guard();
CREATE TRIGGER dot_guard_owner BEFORE INSERT OR UPDATE OR DELETE ON users FOR EACH ROW EXECUTE FUNCTION dot_owner_guard();
CREATE TRIGGER dot_guard_identity BEFORE INSERT OR UPDATE OR DELETE ON auth_identities FOR EACH ROW EXECUTE FUNCTION dot_owner_guard();
CREATE FUNCTION dot_owner_claimed() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM invites WHERE role='owner' AND status='accepted' AND accepted_by_user_id=NEW.id) THEN RAISE EXCEPTION 'Owner claim must finish verified sign-in'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER dot_check_claim AFTER INSERT ON users DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.role='owner') EXECUTE FUNCTION dot_owner_claimed();
COMMIT;

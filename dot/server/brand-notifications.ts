import type { Queryable } from "./invite-create";

// Separate from legacy notifications: no arbitrary titles, metadata, URLs,
// customer IDs or organization-wide payloads can enter this inbox.
export const BRAND_NOTIFICATION_DDL = [
  `CREATE TABLE IF NOT EXISTS brand_notifications (
    id bigserial PRIMARY KEY,
    brand_id varchar NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK(kind IN ('branding_changed','offering_changed','contract_changed')),
    created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS brand_notifications_brand_idx ON brand_notifications(brand_id,id DESC)`,
  `CREATE TABLE IF NOT EXISTS brand_notification_reads (
    user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    notification_id bigint NOT NULL REFERENCES brand_notifications(id) ON DELETE CASCADE,
    PRIMARY KEY(user_id,notification_id))`,
  `CREATE OR REPLACE FUNCTION capture_brand_notification() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE old_brand varchar; new_brand varchar; event_kind text;
    BEGIN
      IF TG_TABLE_NAME='brands' THEN
        IF (OLD.primary_color,OLD.secondary_color,OLD.font_family,OLD.network_display_name,OLD.logo_url)
          IS NOT DISTINCT FROM
          (NEW.primary_color,NEW.secondary_color,NEW.font_family,NEW.network_display_name,NEW.logo_url)
          THEN RETURN NULL; END IF;
        new_brand:=NEW.id; event_kind:='branding_changed';
      ELSIF TG_TABLE_NAME='plans' THEN
        event_kind:='offering_changed';
        IF TG_OP <> 'INSERT' THEN
          IF OLD.status='active' THEN old_brand:=OLD.brand_id; END IF;
        END IF;
        IF TG_OP <> 'DELETE' THEN
          IF NEW.status='active' THEN new_brand:=NEW.brand_id; END IF;
        END IF;
        IF TG_OP='UPDATE' THEN
          IF (OLD.brand_id,OLD.name,OLD.status) IS NOT DISTINCT FROM (NEW.brand_id,NEW.name,NEW.status)
            THEN RETURN NULL; END IF;
        END IF;
      ELSIF TG_TABLE_NAME='wholesale_contracts' THEN
        event_kind:='contract_changed';
        IF TG_OP <> 'INSERT' THEN old_brand:=OLD.brand_id; END IF;
        IF TG_OP <> 'DELETE' THEN new_brand:=NEW.brand_id; END IF;
        IF TG_OP='UPDATE' THEN
          IF (OLD.brand_id,OLD.name,OLD.status) IS NOT DISTINCT FROM (NEW.brand_id,NEW.name,NEW.status)
            THEN RETURN NULL; END IF;
        END IF;
      ELSE RETURN NULL;
      END IF;
      INSERT INTO brand_notifications(brand_id,kind)
        SELECT b.id,event_kind FROM brands b JOIN organizations o ON o.id=b.organization_id
        WHERE (b.id=old_brand OR b.id=new_brand) AND b.status='active' AND o.status='active';
      RETURN NULL;
    END $$`,
  ...["brands", "plans", "wholesale_contracts"].flatMap(table => [
    `DROP TRIGGER IF EXISTS brand_notification_capture ON ${table}`,
    `CREATE TRIGGER brand_notification_capture AFTER ${table === "brands" ? "UPDATE" : "INSERT OR UPDATE OR DELETE"}
      ON ${table} FOR EACH ROW EXECUTE FUNCTION capture_brand_notification()`,
  ]),
];

export const BRAND_NOTIFICATION_COPY = {
  branding_changed: "Brand identity settings changed.",
  offering_changed: "Your brand’s offering list changed.",
  contract_changed: "Your brand’s contract list or status changed.",
} as const;

export async function listBrandNotifications(db: Queryable, brandId: string, userId: string) {
  const result = await db.query(`SELECT n.id::text,n.kind,n.created_at::text AS "createdAt",
    EXISTS(SELECT 1 FROM brand_notification_reads r WHERE r.notification_id=n.id AND r.user_id=$2) AS "isRead"
    FROM brand_notifications n WHERE n.brand_id=$1 ORDER BY n.id DESC LIMIT 100`, [brandId,userId]);
  return result.rows.map(row => ({
    id:row.id, kind:row.kind, createdAt:row.createdAt, isRead:row.isRead,
    message:BRAND_NOTIFICATION_COPY[row.kind as keyof typeof BRAND_NOTIFICATION_COPY],
  }));
}

export async function markBrandNotificationRead(db: Queryable, brandId: string, userId: string, id: string) {
  return db.query(`INSERT INTO brand_notification_reads(user_id,notification_id)
    SELECT $2,id FROM brand_notifications WHERE brand_id=$1 AND id=$3::bigint
    ON CONFLICT DO NOTHING`,[brandId,userId,id]);
}

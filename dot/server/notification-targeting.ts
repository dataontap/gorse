import type { InsertNotification, User } from "@shared/schema";
// BrandAdmins never join the legacy broadcast audience. Their dedicated inbox
// accepts only fixed projections of database-owned brand events.
export { listBrandNotifications, markBrandNotificationRead } from "./brand-notifications";

/**
 * Role-aware notification targeting (Task #404).
 *
 * Two distinct audiences live in the in-app notification system and they must
 * never blend:
 *
 *  1. Operational / broadcast notifications (network alerts, risk alerts,
 *     OXIO-sync alerts, investigation SLA breaches, new-article publishes, the
 *     in-app/content campaign channel) go ONLY to Owners and Admins. Users and
 *     Agents receive none of these for now.
 *
 *  2. Account-related notifications go to the affected user, REGARDLESS of role
 *     — whenever something changes on a person's own account, that specific
 *     person is notified (Users, Agents, Admins and Owners alike).
 *
 * This module is the single, obvious place that defines "who counts as an
 * operational recipient" so the audience can be expanded later in one edit.
 */

// The roles allowed to receive operational / broadcast notifications.
// Expand this list (and only this list) to widen the operational audience.
export const OPERATIONAL_NOTIFICATION_ROLES = ["owner", "admin"] as const;

export type OperationalRole = (typeof OPERATIONAL_NOTIFICATION_ROLES)[number];

/** True when the given role should receive operational/broadcast notifications. */
export function isOperationalRecipient(role?: string | null): boolean {
  return !!role && (OPERATIONAL_NOTIFICATION_ROLES as readonly string[]).includes(role);
}

/** Resolve the concrete list of users who should receive operational notifications. */
export async function getOperationalRecipients(): Promise<User[]> {
  const { getAllUsers } = await import("./storage");
  const users = await getAllUsers();
  return users.filter((u) => isOperationalRecipient(u.role));
}

// Payload for a notification without the recipient — the helpers below fill in
// `userId` so callers cannot accidentally cross the two audiences.
export type NotificationPayload = Omit<InsertNotification, "userId">;

/**
 * Broadcast an operational/broadcast notification to every Owner + Admin.
 * Returns the number of notifications actually delivered.
 */
export async function notifyOperational(payload: NotificationPayload): Promise<number> {
  const {storage} = await import("./storage");
  const recipients = await getOperationalRecipients();
  let delivered = 0;
  for (const recipient of recipients) {
    try {
      await storage.createNotification({
        ...payload,
        userId: recipient.id,
        isRead: payload.isRead ?? false,
      });
      delivered++;
    } catch (err) {
      console.error(`[notify] operational delivery failed for ${recipient.id}`, err);
    }
  }
  return delivered;
}

/**
 * Post a personal account notification to one specific user, regardless of
 * their role. This path is intentionally separate from the operational
 * broadcast so the Owner/Admin restriction can never suppress a personal
 * account notice addressed to a User or Agent.
 */
export async function notifyUser(
  userId: string | null | undefined,
  payload: NotificationPayload,
): Promise<void> {
  if (!userId) return;
  try {
    const {storage} = await import("./storage");
    await storage.createNotification({
      ...payload,
      userId,
      isRead: payload.isRead ?? false,
    });
  } catch (err) {
    console.error(`[notify] personal delivery failed for ${userId}`, err);
  }
}

/** Commit a requester-only result in the same transaction as the terminal transition. */
export async function notifyWalkthroughRequester(db: import('pg').PoolClient, run: {id:string;scenario_id:string;requested_by_user_id:string|null}, ready:boolean) {
  if (!run.requested_by_user_id) return;
  await db.query(`INSERT INTO notifications (id,user_id,category,title,message,metadata)
    SELECT $1,id,'walkthrough',$3,$4,$5::jsonb FROM users WHERE id=$2 AND enabled AND role=ANY($6::text[])
    ON CONFLICT(id) DO NOTHING`, [`walkthrough:${run.id}`,run.requested_by_user_id,ready?'Walkthrough ready':'Walkthrough request failed',ready?'Your new recording is ready to play.':'Open the scenario to see the reason and retry.',JSON.stringify({redirectUrl:`/admin/walkthroughs?scenario=${encodeURIComponent(run.scenario_id)}`}),[...OPERATIONAL_NOTIFICATION_ROLES]]);
}

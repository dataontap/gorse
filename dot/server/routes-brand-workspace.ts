import { portalRolloutReady } from './portal-rollout';
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { sessionPool } from "@shared/db";
import { brandAdvisorProvider } from "./brand-workspace-ai";
import { activeBrand, assertBrandContext, resolveBrandAccess } from "./brand-workspace-access";
import { requireOwner } from "./middleware/auth";
import { wsManager } from "./websocket";
import { listBrandNotifications, markBrandNotificationRead } from "./notification-targeting";

export const brandWorkspaceRouter = Router();
const router = brandWorkspaceRouter;
router.use((req,res,next) => {
  res.set("Cache-Control","private, no-store");
  if (!req.user) return res.status(401).json({error:"Authentication required"});
  if (Object.keys(req.query).length) return res.status(400).json({error:"Client scope overrides are not accepted"});
  next();
});
router.get("/context", async (req,res) => {
  const access = await resolveBrandAccess(req);
  if (!access?.scoped || !access.brand) return res.status(403).json({error:"Brand assignment unavailable"});
  res.json({brand:access.brand,contextKey:access.contextKey,ownerMode:access.ownerMode});
});
router.get("/brands", async (req,res) => {
  const access = await resolveBrandAccess(req);
  if (access?.realRole !== "owner") return res.status(403).json({error:"Owner required"});
  res.json((await sessionPool.query(`SELECT b.id,b.name FROM brands b JOIN organizations o ON o.id=b.organization_id
    WHERE b.status='active' AND o.status='active' ${await portalRolloutReady() ? 'AND NOT EXISTS (SELECT 1 FROM subscriber_portal_aliases a WHERE a.brand_id=b.id)' : ''} ORDER BY b.name`)).rows);
});
router.post("/switch", async (req,res) => {
  const db = await sessionPool.connect();
  try {
    await db.query("BEGIN");
    await db.query(`SELECT id FROM users WHERE id=$1 FOR SHARE`,[req.user!.id]);
    const access = await resolveBrandAccess(req,db);
    if (access?.realRole !== "owner") throw new Error("Owner required");
    const brand = await activeBrand(db,req.body?.brandId,true);
    if (!brand) throw new Error("Active brand required");
    await db.query(`INSERT INTO brand_workspace_sessions(session_id,user_id,brand_id,context_key)
      VALUES($1,$2,$3,$4) ON CONFLICT(session_id) DO UPDATE SET brand_id=EXCLUDED.brand_id,
      context_key=EXCLUDED.context_key,active=true`,[req.sessionID,access.actorId,brand.id,randomUUID()]);
    await db.query(`INSERT INTO brand_workspace_audit(actor_id,action,brand_id) VALUES($1,'enter_or_switch',$2)`,[access.actorId,brand.id]);
    await db.query("COMMIT");
    if (req.session.viewAsRole) {
      delete req.session.viewAsRole;
      await new Promise<void>((resolve,reject)=>req.session.save(error=>error?reject(error):resolve()));
    }
    wsManager.disconnectUser(access.actorId);
    res.json({ok:true});
  } catch (error) {
    await db.query("ROLLBACK"); res.status(403).json({error:(error as Error).message});
  } finally { db.release(); }
});
router.delete("/switch", async (req,res) => {
  const access = await resolveBrandAccess(req);
  if (access?.realRole !== "owner") return res.status(403).json({error:"Owner required"});
  await sessionPool.query(`UPDATE brand_workspace_sessions SET active=false,context_key=$1 WHERE session_id=$2 AND user_id=$3`,
    [randomUUID(),req.sessionID,access.actorId]);
  await sessionPool.query(`INSERT INTO brand_workspace_audit(actor_id,action) VALUES($1,'exit')`,[access.actorId]);
  if (req.session.viewAsRole) {
    delete req.session.viewAsRole;
    await new Promise<void>((resolve,reject)=>req.session.save(error=>error?reject(error):resolve()));
  }
  res.json({ok:true});
});

async function overview(db: any, brand: any) {
  const contracts = await db.query(`SELECT id,name,status FROM wholesale_contracts WHERE brand_id=$1 ORDER BY name LIMIT 200`,[brand.id]);
  const offerings = await db.query(`SELECT id,name,status FROM plans WHERE brand_id=$1 AND status='active' ORDER BY name LIMIT 200`,[brand.id]);
  return {brand,contracts:contracts.rows,offerings:offerings.rows,
    capabilities:["Brand identity and styling","Published brand offerings (read only)","Brand contract status (read only)","Read-only brand advisor"]};
}
router.get("/overview", async (req,res) => {
  try {
    const access = await assertBrandContext(req);
    const data = await overview(sessionPool,access.brand);
    await assertBrandContext(req);
    res.json(data);
  } catch (error) { res.status(403).json({error:(error as Error).message}); }
});
router.get("/notifications", async (req,res) => {
  try {
    const access = await assertBrandContext(req);
    const notifications = await listBrandNotifications(sessionPool,access.brand.id,access.actorId);
    await assertBrandContext(req);
    res.json({notifications});
  } catch { res.status(403).json({error:"Notification access changed or is unavailable"}); }
});
router.patch("/notifications", async (req,res) => {
  const parsed = z.object({id:z.string().regex(/^[1-9][0-9]{0,17}$/)}).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({error:"Notification ID required"});
  const db = await sessionPool.connect();
  try {
    await db.query("BEGIN");
    await db.query(`SELECT id FROM users WHERE id=$1 FOR SHARE`,[req.user!.id]);
    await db.query(`SELECT user_id FROM brand_admin_assignments WHERE user_id=$1 FOR SHARE`,[req.user!.id]);
    await db.query(`SELECT session_id FROM brand_workspace_sessions WHERE session_id=$1 FOR SHARE`,[req.sessionID]);
    const access = await assertBrandContext(req,db);
    if (!await activeBrand(db,access.brand.id,true)) throw new Error("Brand unavailable");
    await markBrandNotificationRead(db,access.brand.id,access.actorId,parsed.data.id);
    await db.query("COMMIT");
    res.json({ok:true});
  } catch { await db.query("ROLLBACK");res.status(403).json({error:"Notification access changed or is unavailable"}); }
  finally {db.release();}
});
router.patch("/branding", async (req,res) => {
  const schema = z.object({
    primaryColor:z.string().regex(/^#[0-9a-f]{6}$/i).nullable(),
    secondaryColor:z.string().regex(/^#[0-9a-f]{6}$/i).nullable(),
    fontFamily:z.enum(["Figtree","Inter","Arial","Roboto","Open Sans","Lato","Montserrat","Poppins","system-ui","Georgia","Verdana","Trebuchet MS","Nunito","Raleway","Source Sans Pro","Ubuntu","Oswald","Playfair Display"]).nullable(),
    networkDisplayName:z.string().trim().max(15).nullable().optional(),
  }).strict();
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({error:"Invalid branding settings"});
  const db = await sessionPool.connect();
  try {
    await db.query("BEGIN");
    // Lock authority through mutation; grant changes cannot race the write.
    await db.query(`SELECT id FROM users WHERE id=$1 FOR SHARE`,[req.user!.id]);
    await db.query(`SELECT user_id FROM brand_admin_assignments WHERE user_id=$1 FOR SHARE`,[req.user!.id]);
    await db.query(`SELECT session_id FROM brand_workspace_sessions WHERE session_id=$1 FOR SHARE`,[req.sessionID]);
    const access = await assertBrandContext(req,db);
    if (!await activeBrand(db,access.brand.id,true)) throw new Error("Brand unavailable");
    const d = parsed.data;
    await db.query(`UPDATE brands SET primary_color=$1,secondary_color=$2,font_family=$3,
      network_display_name=COALESCE($4,network_display_name),updated_at=now() WHERE id=$5`,
      [d.primaryColor,d.secondaryColor,d.fontFamily,d.networkDisplayName ?? null,access.brand.id]);
    await db.query(`INSERT INTO brand_workspace_audit(actor_id,action,brand_id) VALUES($1,'branding',$2)`,[access.actorId,access.brand.id]);
    await db.query("COMMIT"); res.json({ok:true});
  } catch (error) { await db.query("ROLLBACK");res.status(403).json({error:(error as Error).message}); }
  finally {db.release();}
});

router.get("/agent", async (req,res) => {
  try {
    const access = await assertBrandContext(req);
    const row = (await sessionPool.query(`SELECT messages FROM brand_workspace_threads WHERE actor_id=$1 AND context_key=$2`,[access.actorId,access.contextKey])).rows[0];
    await assertBrandContext(req);
    res.json({messages:row?.messages ?? []});
  } catch (error) {res.status(403).json({error:(error as Error).message});}
});
router.delete("/agent", async (req,res) => {
  try {
    const access = await assertBrandContext(req);
    await sessionPool.query(`DELETE FROM brand_workspace_threads WHERE actor_id=$1 AND context_key=$2`,[access.actorId,access.contextKey]);
    res.json({messages:[]});
  } catch (error) {res.status(403).json({error:(error as Error).message});}
});
router.post("/agent", async (req,res) => {
  const parsed = z.object({message:z.string().trim().min(1).max(2000)}).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({error:"A message is required"});
  try {
    const access = await assertBrandContext(req);
    const context = await overview(sessionPool,access.brand);
    // No retrieval, browsing, generic tools, user-provided history, IDs or confirmations.
    const answer = await brandAdvisorProvider.generate(context,parsed.data.message);
    await assertBrandContext(req);
    const messages = [{role:"user",content:parsed.data.message},{role:"assistant",content:answer}];
    const row = (await sessionPool.query(`INSERT INTO brand_workspace_threads(actor_id,context_key,messages)
      VALUES($1,$2,$3::jsonb) ON CONFLICT(actor_id,context_key) DO UPDATE SET messages=
      (SELECT COALESCE(jsonb_agg(value ORDER BY n),'[]') FROM (SELECT value,n FROM jsonb_array_elements(brand_workspace_threads.messages || EXCLUDED.messages)
       WITH ORDINALITY AS e(value,n) ORDER BY n DESC LIMIT 40) recent)
      RETURNING messages`,[access.actorId,access.contextKey,JSON.stringify(messages)])).rows[0];
    await assertBrandContext(req);
    res.json({messages:row.messages});
  } catch {res.status(503).json({error:"Brand advisor unavailable or access changed. Reload and try again."});}
});

export const brandAssignmentRouter = Router();
brandAssignmentRouter.use(requireOwner);
brandAssignmentRouter.get("/assignments", async (_req,res) => {
  res.json((await sessionPool.query(`SELECT u.id AS "userId",u.email,a.brand_id AS "brandId",b.name AS "brandName"
    FROM users u LEFT JOIN brand_admin_assignments a ON a.user_id=u.id
    LEFT JOIN brands b ON b.id=a.brand_id WHERE u.role='brandadmin' ORDER BY u.email`)).rows);
});
brandAssignmentRouter.put("/assignments/:userId", async (req,res) => {
  const parsed = z.object({brandId:z.string().min(1).nullable()}).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({error:"brandId required; null revokes access"});
  const db = await sessionPool.connect();
  try {
    await db.query("BEGIN");
    const actor = await resolveBrandAccess(req,db);
    if (actor?.realRole !== "owner" || actor.scoped) throw new Error("Unrestricted Owner required");
    const target = (await db.query(`SELECT role FROM users WHERE id=$1 FOR UPDATE`,[req.params.userId])).rows[0];
    if (!target || !["user","tester","brandadmin"].includes(target.role)) throw new Error("Privileged accounts must not be replaced");
    const id = parsed.data.brandId;
    if (id && !await activeBrand(db,id,true)) throw new Error("Active brand required");
    await db.query(`UPDATE users SET role='brandadmin',updated_at=now() WHERE id=$1`,[req.params.userId]);
    await db.query(`INSERT INTO brand_admin_assignments(user_id,brand_id,assigned_by,revision)
      VALUES($1,$2,$3,$4) ON CONFLICT(user_id) DO UPDATE SET brand_id=EXCLUDED.brand_id,
      assigned_by=EXCLUDED.assigned_by,revision=EXCLUDED.revision,updated_at=now()`,
      [req.params.userId,id,actor.actorId,randomUUID()]);
    await db.query(`INSERT INTO brand_workspace_audit(actor_id,action,brand_id,target_user_id)
      VALUES($1,'assignment',$2,$3)`,[actor.actorId,id,req.params.userId]);
    await db.query("COMMIT");
    wsManager.disconnectUser(req.params.userId);
    res.json({ok:true});
  } catch (error) {await db.query("ROLLBACK");res.status(409).json({error:(error as Error).message});}
  finally {db.release();}
});

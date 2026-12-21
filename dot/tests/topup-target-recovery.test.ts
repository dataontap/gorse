import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { Pool } from "pg";
import { build } from "esbuild";

// Bundle the real helpers with isolated adapters. No DB, carrier or secrets are
// accessed; unexpected writes fail, including every new reservation in recovery.
let directory: string;
let helpers: any;
const key = "__topupTargetRecoveryFixture";
const planId = "07e0b1a8-9958-4417-9571-b7d1c1bfa2c8";
const target = { lineId: "fixture-second-line", baseSubscriptionId: 2 };
function fixture() {
  const state = {
    plan: { id: planId, name: "Global PAYG", price: "2.00", currency: "USD" },
    subscriptions: [1, 2].map((id) => ({ id, userId: "owner", planId, status: "active", metadata: {} })),
    lines: [1, 2].map((id) => ({
      id: `row-${id}`, lineId: id === 2 ? target.lineId : "fixture-first-line",
      userId: "owner", subscriptionId: id, planId, status: "ACTIVE",
      archivedAt: null, oxioEnvironment: "production",
    })),
    active: [] as any[], created: [] as any[], terminal: [] as any[],
    before: [{ planId, userPlanId: "old" }] as any[],
    after: [{ planId, userPlanId: "old" }, { planId, userPlanId: "purchased" }] as any[],
    response: { planId, userPlanId: "purchased", lineId: target.lineId } as any,
    posted: false, allowPurchase: false, failConfirmation: false, baselineOnLock: false,
    catalogBlocked: false, carrierConfigured: true,
    nextReservationId: 44, orders: [] as Array<{id:number;subscriptionId:number}>,
    calls: [] as string[], queries: [] as any[],
  };
  (globalThis as any)[key] = state;
  return state;
}
const metadata = (extra: object = {}) => ({
  topUp: true, topUpOf: 2, lineId: target.lineId, topUpIntentId: "exact-intent",
  carrierEnvironment: "production", source: "auto_reload",
  paymentAmount: "2.00", paymentCurrency: "USD", ...extra,
});
const recover = (extra = {}) => helpers.performGlobalPaygTopUp("owner", { userId: "owner", role: "automation" },
  "auto_reload", { intentId: "exact-intent", target, recoveryOnly: true, ...extra });
const purchase = (intentId = "exact-intent") => helpers.performGlobalPaygTopUp("owner",
  {userId:"owner",role:"automation"}, "auto_reload", {intentId,target,beforeSubmit:async () => {}});

before(async () => {
  directory = await mkdtemp(resolve("tests/.topup-helper-"));
  const state = `const s = () => globalThis.${key};`;
  const stubs: Record<string, string> = {
    "@shared/db": `
      import {PgDialect} from "drizzle-orm/pg-core";
      ${state}
      const query = value => new PgDialect().sqlToQuery(value);
      export const db = {
        select() {
          let table, filter;
          const chain = {
            from(value) { table = value; return chain; },
            where(value) { filter = value; return chain; },
            orderBy() { return chain; }, limit() { return chain; },
            then(resolve) {
              if (filter) s().queries.push(query(filter));
              const rows = table === "plans" ? [s().plan] : table === "payments" ? [{
                userId: "owner", subscriptionId: Number(query(filter).params[0].split(":")[1]), amount: "2.00", currency: "USD",
                paymentMode: "test", settlementStatus: "simulated",
              }] : s().lines.filter(r => r.userId === "owner" && !r.archivedAt &&
                   r.oxioEnvironment === "production");
              return Promise.resolve(rows).then(resolve);
            },
          }; return chain;
        },
        async execute(value) {
          const q = query(value); s().queries.push(q);
          if (s().sqlExecute) return s().sqlExecute(q);
          if (/INSERT INTO topup_purchase_guards/.test(q.sql)) return {rows:[{claim_token:"fixture"}]};
          if (/UPDATE topup_purchase_guards/.test(q.sql)) return {rows:[]};
          if (/JOIN topup_purchase_guards/.test(q.sql)) return {rows:s().created.length ? [{}] : []};
          if (/FROM pg_indexes/.test(q.sql)) return {rows:[{}]};
          if (/SELECT id FROM user_subscriptions WHERE/.test(q.sql)) return {
            rows:[...s().created,...s().active,...s().terminal].filter(r => r.metadata.topUpIntentId === q.params[1]),
          };
          if (/UPDATE user_subscriptions/.test(q.sql) && /fulfillmentPath.*oxio_native_manual/.test(q.sql)) {
            const row=s().created.find(r => r.id===q.params[0]);
            if (!row) throw Error("Native marker must belong to a durable reservation");
            row.metadata.fulfillmentPath="oxio_native_manual";
            return {rows:[]};
          }
          if (/INSERT INTO user_subscriptions/.test(q.sql) && s().allowPurchase) {
            if (s().created.length) throw Error("Existing reservation fences a new purchase");
            const [userId,planId,topUpOf,lineId,source,reservationToken,topUpIntentId,paymentAmount,paymentCurrency,carrierEnvironment] = q.params;
            const id=s().nextReservationId++;
            s().created.push({id,status:"created",metadata:{
              topUp:true,userId,planId,topUpOf,lineId,source,reservationToken,topUpIntentId,
              paymentAmount,paymentCurrency,carrierEnvironment,
            }});
            s().calls.push("reserve");return {rows:[{id}]};
          }
          if (/UPDATE user_subscriptions s SET status='cancelled'/.test(q.sql)) {
            const row=s().created.find(r => r.id === q.params[0]);
            if (!row || ["attachBaseline","attachOutcome","_oxioPlanResponse","_oxioPlanAttached","unknownAt"]
              .some(k => Object.hasOwn(row.metadata,k))) return {rows:[]};
            if (!q.sql.includes("g.claim_token") || !q.sql.includes("metadata ?| ARRAY")) throw Error("Missing retirement fences");
            row.status="cancelled";row.metadata.attachNotSubmitted=true;row.metadata.retiredUnsubmitted=true;
            s().created=s().created.filter(r => r!==row);s().terminal.push(row);
            s().calls.push("retire");return {rows:[{id:row.id}]};
          }
          if (/FROM user_subscriptions s/.test(q.sql)) return {rows:s().active};
          if (/status = 'created' AND/.test(q.sql)) return {rows:s().created};
          if (/SELECT metadata FROM user_subscriptions/.test(q.sql)) return {rows:s().terminal};
          if (/FROM orders/.test(q.sql)) return {
            rows:[s().orders.find(o => o.subscriptionId === q.params[0]) || {id:55}],
          };
          if (/UPDATE user_subscriptions/.test(q.sql) && !/cancelled/.test(q.sql)) {
            const row = [...s().created,...s().active].find(r => r.id === q.params.at(-1)) ||
              [...s().created,...s().active].find(r => q.params.includes(r.id));
            if (row) {
              const m=row.metadata;
              if (/jsonb_build_object\\('attachBaseline'/.test(q.sql)) m.attachBaseline=q.params[0];
              if (/jsonb_build_object\\('_oxioPlanResponse'/.test(q.sql)) {
                m._oxioPlanResponse ??= JSON.parse(q.params[0]);s().calls.push("response-marker");
              }
              if (q.sql.includes("_oxioPlanAttached") && !q.sql.includes("_oxioPlanResponse")) {
                const encoded=q.params.find(v => typeof v==="string" && v.startsWith("{"));
                if (encoded) m._oxioPlanAttached ??= JSON.parse(encoded);
              }
              if (q.sql.includes("'attachOutcome', 'unknown'")) m.attachOutcome="unknown";
              else if (q.sql.includes("'attachOutcome'")) m.attachOutcome="attached";
            }
            s().calls.push("marker"); return {rows:[]};
          }
          throw Error("Forbidden or unexpected SQL in isolated recovery: " + q.sql);
        },
        update() { return {set() {return {where: async () => {}}}}; },
      };
      export const transactionDb = {transaction: async fn => fn(db)};
      export const sessionPool = {query: async () => {throw Error("Unexpected session query")}};
    `,
    "@shared/schema": `
      const columns = new Proxy({}, {get: (_, key) => String(key)});
      export const plans = columns, payments = columns, oxioLines = columns, userSubscriptions = columns;
    `,
    "@shared/database-url": `export const getDatabaseUrl = () => "fixture-only";`,
    "./storage": `
      ${state}
      export const getUserSubscriptions = async () => s().subscriptions;
      export const getUserSubscription = async id =>
        [...s().subscriptions,...s().created,...s().active].find(r => r.id === id);
      export const transitionSubscriptionState = async id => {
        const row=s().created.find(r => r.id === id) || {id};
        row.status="active";s().active.push(row);s().created=s().created.filter(r => r!==row);
        const order={id:55+s().orders.length,subscriptionId:id};s().orders.push(order);
        s().calls.push("activate"); return {subscription:row,order};
      };
      export const generateOrderNumber = async () => "fixture";
      export const createOrder = async () => {s().calls.push("order");return {id:55}};
      export const createUserSubscription = async () => {throw Error("New reservation forbidden")};
      export const createPayment = async () => {s().calls.push("payment")};
    `,
    "./notification-targeting": `${state} export const notifyUser = async () => {s().calls.push("notify")};
      export const notifyOperational = async () => {};`,
    "./oxio-client": `
      ${state}
      export const getOxioConfig = () => ({environment:"production",configured:s().carrierConfigured});
      export const getLineUserPlans = async () => {
        s().calls.push("get");
        if (s().posted && s().failConfirmation) throw Error("Confirmation GET unavailable");
        return s().posted ? s().after : s().before;
      };
      export const attachPlanToLine = async () => {
        s().calls.push("POST");
        if (s().posted) {
          s().response={...s().response,userPlanId:"purchased-"+s().calls.filter(c => c==="POST").length};
          s().after=[...s().after,s().response];
        }
        s().posted=true;return s().response;
      };
      export const isLineWrongStateError = () => false;
      export class OxioError extends Error {}
    `,
    "./canonical-catalog": `export const assignCanonicalSubscription = async () => ({id:"fixture"});`,
    "./service-order-orchestrator": `
      ${state}
      export const resolvePlanFulfillmentPlan = async () => {
        if (s().catalogBlocked) throw Error("canonical plan mapping or brand is missing");
        if (!s().allowPurchase) throw Error("Recovery cannot resolve a new purchase");
      };
      export const acknowledgeSubscriptionFulfillment = async () => {
        if (s().catalogBlocked) throw Error("canonical plan mapping or brand is missing");
        return {fulfillment:{id:"fixture"},replayed:true};
      };
      export const applyFulfillmentOperationOutcome = async () => {s().calls.push("settle")};
      export const linkFulfillmentLocalOrder = async () => {};
    `,
    pg: `${state} export default {Pool: class {on(){} async connect(){return {
      query: async sql => {
        if (sql.includes("pg_advisory_lock")) {
          s().calls.push("line-lock");
          if (s().baselineOnLock) Object.assign(s().created[0].metadata,{attachBaseline:1,attachOutcome:"unknown"});
        }
      },release: () => {}
    }}}};`,
  };
  // Preserve identity of schema tables while giving Drizzle usable columns.
  stubs["@shared/schema"] = `
    import {pgTable,text,integer} from "drizzle-orm/pg-core";
    export const plans = pgTable("plans",{id:text("id"),name:text("name"),planIdentifier:text("plan_identifier")});
    export const payments = pgTable("payments",{simulationReference:text("simulation_reference")});
    export const oxioLines = pgTable("oxio_lines", {
      id:text("id"),lineId:text("line_id"),status:text("status"),planId:text("plan_id"),
      subscriptionId:integer("subscription_id"),lastError:text("last_error"),userId:text("user_id"),
      archivedAt:text("archived_at"),oxioEnvironment:text("oxio_environment"),
    });
    export const userSubscriptions = pgTable("user_subscriptions",{id:integer("id")});
  `;
  stubs["@shared/db"] = stubs["@shared/db"].replace(
    `import {PgDialect}`, `import {getTableName} from "drizzle-orm"; import {PgDialect}`,
  ).replace("table = value;", "table = getTableName(value);");
  await build({
    stdin: { contents: `export * from "./server/topup"; export * from "./server/oxio-plan-attach";`, resolveDir: resolve(".") },
    outfile: resolve(directory, "helpers.mjs"), bundle: true, platform: "node", format: "esm", packages: "external",
    plugins: [{ name: "isolated-helper-adapters", setup(plugin) {
      // Expose private SQL boundaries only in this isolated test bundle.
      plugin.onLoad({filter: /\/server\/topup\.ts$/}, async (args) => ({
        contents: await readFile(args.path,"utf8") + `
          export {claimPurchaseGuard as testClaimPurchaseGuard,
            releasePurchaseGuard as testReleasePurchaseGuard,reserveTopUpRow as testReserveTopUpRow};`,
        loader:"ts",resolveDir:resolve("server"),
      }));
      plugin.onResolve({filter: /.*/}, (args) => args.path in stubs ? {path: args.path, namespace: "fixture"} : undefined);
      plugin.onLoad({filter: /.*/, namespace: "fixture"}, (args) => ({contents: stubs[args.path], loader: "js", resolveDir: resolve(".")}));
    }}],
  });
  helpers = await import(resolve(directory, "helpers.mjs"));
});

describe("distinct immediate human purchases", () => {
  const manual = (source: string, intentId?: string, role = "user") =>
    helpers.performGlobalPaygTopUp("owner", {userId:"operator",role}, source, {target,intentId});
  it("manual purchase and exact-intent replay work without catalogue lineage; automation remains gated", async () => {
    const s=fixture();s.allowPurchase=true;s.catalogBlocked=true;
    const result=await manual("self_service","native-sale");
    assert.equal(result.subscription.metadata.fulfillmentPath,"oxio_native_manual");
    const replay=await manual("self_service","native-sale");
    assert.equal(replay.subscription.id,result.subscription.id);
    assert.equal(s.calls.filter(c=>c==="POST").length,1);
    await assert.rejects(purchase(),/canonical plan mapping/);
  });
  it("native manual unknown outcomes recover without a replacement purchase or catalogue dependency", async () => {
    const s=fixture();s.allowPurchase=true;s.catalogBlocked=true;s.failConfirmation=true;
    await assert.rejects(manual("self_service","native-unknown"),(e:any)=>e.pendingReconcile);
    assert.equal(s.created[0].metadata.fulfillmentPath,"oxio_native_manual");
    s.failConfirmation=false;
    await manual("self_service","native-unknown");
    assert.equal(s.calls.filter(c=>c==="POST").length,1);
  });
  it("manual availability and purchase still require configured verified OXIO mapping", async () => {
    const s=fixture();s.allowPurchase=true;s.catalogBlocked=true;
    helpers.assertManualTopUpCarrierReady(planId);
    assert.throws(()=>helpers.assertManualTopUpCarrierReady("unverified"),/verified plan mapping/);
    s.carrierConfigured=false;
    assert.throws(()=>helpers.assertManualTopUpCarrierReady(planId),/carrier connection/);
    await assert.rejects(manual("self_service"),/carrier connection/);
    assert.equal(s.calls.filter(c=>c==="POST").length,0);
  });
  it("buys distinct reservations, orders and carrier plans for immediate human requests without intents", async () => {
    for (const [source,role] of [["self_service","user"],["admin","staff"],["admin","owner_agent"]]) {
      const s=fixture();s.allowPurchase=true;
      const first=await manual(source,undefined,role);
      const second=await manual(source,undefined,role);
      assert.notEqual(first.subscription.id,second.subscription.id);
      assert.equal(new Set(s.orders.map(o => o.id)).size,2);
      assert.equal(new Set(s.orders.map(o => o.subscriptionId)).size,2);
      assert.equal(s.calls.filter(c => c==="POST").length,2);
    }
  });
  it("manual after an automatic purchase is a new sale, while the same manual intent only replays", async () => {
    const s=fixture();s.allowPurchase=true;
    const automatic=await purchase();
    const human=await manual("self_service","human-intent");
    const replay=await manual("self_service","human-intent");
    assert.notEqual(automatic.subscription.id,human.subscription.id);
    assert.equal(replay.subscription.id,human.subscription.id);
    assert.equal(s.orders.length,2);
    assert.equal(s.calls.filter(c => c==="POST").length,2);
  });
  it("serializes two distinct simultaneous human requests but keeps unresolved intents fenced", async () => {
    const s=fixture();s.allowPurchase=true;
    const results=await Promise.all([manual("self_service","one"),manual("admin","two")]);
    assert.notEqual(results[0].subscription.id,results[1].subscription.id);
    assert.equal(s.calls.filter(c => c==="POST").length,2);
    const pending=fixture();pending.allowPurchase=true;
    pending.created=[{id:44,metadata:metadata({attachBaseline:1,attachOutcome:"unknown"})}];
    await assert.rejects(manual("self_service"),(error:any) => error.pendingReconcile);
    await assert.rejects(manual("admin","fresh"),(error:any) => error.pendingReconcile);
    assert.ok(!pending.calls.includes("POST") && !pending.calls.includes("reserve"));
    assert.equal(pending.created.length,1);
  });
});

describe("incoming-source SQL admission in isolated PostgreSQL", {concurrency:false}, () => {
  let dir: string;
  let pool: Pool;
  before(async () => {
    dir=await mkdtemp(join(tmpdir(),"topup-admission-offline-"));
    execFileSync("initdb",["-D",join(dir,"data"),"-A","trust","-U","fixture"],{stdio:"ignore"});
    execFileSync("pg_ctl",["-D",join(dir,"data"),"-l",join(dir,"postgres.log"),
      "-o",`-F -k ${dir} -h '' -p 55438`,"-w","start"],{stdio:"ignore"});
    pool=new Pool({host:dir,port:55438,user:"fixture",database:"postgres",max:2});
    await pool.query(`
      CREATE TABLE topup_purchase_guards (
        user_id text, plan_id text, claimed_at timestamptz, claim_token text, held boolean,
        PRIMARY KEY(user_id,plan_id));
      CREATE TABLE user_subscriptions (
        id serial PRIMARY KEY,user_id text,plan_id text,status text,activated_at timestamp,
        metadata jsonb,created_at timestamptz DEFAULT now());
      CREATE UNIQUE INDEX user_subscriptions_topup_reservation_uniq
        ON user_subscriptions(user_id,plan_id) WHERE status='created' AND metadata->>'topUp'='true';
    `);
  });
  beforeEach(async () => {
    await pool.query("TRUNCATE topup_purchase_guards,user_subscriptions RESTART IDENTITY");
    const s=fixture();
    (s as any).sqlExecute=(q:any) => pool.query(q.sql,q.params);
  });
  after(async () => {
    await pool?.end();
    if (dir) {
      try {execFileSync("pg_ctl",["-D",join(dir,"data"),"-m","immediate","-w","stop"],{stdio:"ignore"});}
      finally {await rm(dir,{recursive:true,force:true});}
    }
  });
  const claim=(source:string) => helpers.testClaimPurchaseGuard("owner",planId,source);
  const release=(token:string) => helpers.testReleasePurchaseGuard("owner",planId,token,true);
  const reserve=(source:string,intent:string) => helpers.testReserveTopUpRow(
    "owner",planId,2,target.lineId,source,`token-${intent}`,{amount:"2.00",currency:"USD"},
    intent,{userId:"operator",role:"staff"});
  it("manual bypasses a just-released automatic guard, but nobody bypasses a fresh held guard", async () => {
    const automatic=await claim("auto_reload");assert.ok(automatic);
    assert.equal(await claim("self_service"),null);
    assert.equal(await claim("admin"),null);
    assert.equal(await claim("auto_reload"),null);
    await release(automatic);
    assert.equal(await claim("auto_reload"),null);
    const human=await claim("self_service");assert.ok(human);
    await release(human);
    const staff=await claim("admin");assert.ok(staff);
    await release(staff);
    assert.equal(await claim("auto_reload"),null,"automatic cooldown applies after any completed sale");
  });
  it("manual recent-row predicate admits immediate distinct sales after either source; automated stays blocked", async () => {
    const automatic=await reserve("auto_reload","auto-first");assert.equal(automatic.rows.length,1);
    assert.equal((await reserve("self_service","held-manual")).rows.length,0,"created reservations fence every source");
    await pool.query("UPDATE user_subscriptions SET status='active'");
    assert.equal((await reserve("auto_reload","auto-second")).rows.length,0);
    const human=await reserve("self_service","human-first");assert.equal(human.rows.length,1);
    await pool.query("UPDATE user_subscriptions SET status='active'");
    const staff=await reserve("admin","human-second");assert.equal(staff.rows.length,1);
    assert.notEqual(human.rows[0].id,staff.rows[0].id);
    await pool.query("UPDATE user_subscriptions SET status='active'");
    assert.equal((await reserve("auto_reload","auto-third")).rows.length,0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM user_subscriptions")).rows[0].n,3);
  });
  it("two concurrent guard claims admit only one in-flight manual owner", async () => {
    const results=await Promise.all([claim("self_service"),claim("admin")]);
    assert.equal(results.filter(Boolean).length,1);
  });
});
after(async () => { delete (globalThis as any)[key]; await rm(directory, {recursive:true,force:true}); });

describe("explicit canonical top-up targeting", () => {
  it("selects the second owned base/line rather than the owner's first", async () => {
    const s = fixture();
    const result = await helpers.resolveTopUpEligibility("owner", planId, {
      getSubscriptions: async () => s.subscriptions, resolveLine: helpers.resolveTopUpTargetLine,
    }, target);
    assert.equal(result.baseSub.id, 2);
    assert.equal(result.line.lineId, target.lineId);
    const filter = s.queries[0];
    assert.match(filter.sql, /user_id.*archived_at.*oxio_environment/);
    assert.deepEqual(filter.params, ["owner", "production"]);
  });
  it("rejects foreign, archived, wrong-environment, inactive, wrong-plan and wrong-base targets", async () => {
    for (const changes of [
      {userId:"other"}, {archivedAt:"archived"}, {oxioEnvironment:"staging"},
      {status:"SUSPENDED"}, {planId:"other"}, {subscriptionId:1},
    ]) {
      const s = fixture(); Object.assign(s.lines[1], changes);
      await assert.rejects(helpers.resolveTopUpEligibility("owner", planId, {
        getSubscriptions: async () => s.subscriptions, resolveLine: helpers.resolveTopUpTargetLine,
      }, target));
    }
    const s = fixture(); s.subscriptions[1].planId = "other";
    await assert.rejects(helpers.resolveTopUpEligibility("owner", planId, {
      getSubscriptions: async () => s.subscriptions, resolveLine: helpers.resolveTopUpTargetLine,
    }, target));
  });
  it("allows an absent carrier line plan cache only with the exact canonical base linkage", async () => {
    const s = fixture();
    (s.lines[1] as any).planId = null;
    const result = await helpers.resolveTopUpEligibility("owner", planId, {
      getSubscriptions: async () => s.subscriptions, resolveLine: helpers.resolveTopUpTargetLine,
    }, target);
    assert.equal(result.baseSub.id, 2);
  });
});

describe("exact recovery-only boundary", () => {
  it("requires both the durable intent and explicit target", async () => {
    fixture();
    await assert.rejects(helpers.performGlobalPaygTopUp("owner", {}, "auto_reload",
      {recoveryOnly:true, intentId:"exact-intent"}), /exact durable intent/);
  });
  it("never POSTs, reserves, voids or replaces missing/pre-submit/unchanged/terminal intents", async () => {
    for (const variant of ["missing", "pre-submit", "unchanged", "terminal", "rejected"] as const) {
      const s = fixture();
      if (variant === "pre-submit") s.created = [{id:44,metadata:metadata()}];
      if (variant === "unchanged") s.created = [{id:44,metadata:metadata({attachBaseline:1,attachOutcome:"unknown"})}];
      if (variant === "terminal") s.terminal = [{metadata:metadata({attachOutcome:"unknown"})}];
      if (variant === "rejected") s.created = [{id:44,metadata:metadata({attachBaseline:1,attachOutcome:"definitive_rejection"})}];
      await assert.rejects(recover(), (error: any) => {
        assert.equal(error.definitelyNotSubmitted, variant === "missing");
        assert.equal(error.pendingReconcile, !error.definitelyNotSubmitted);
        return true;
      });
      assert.ok(!s.calls.includes("POST") && !s.calls.includes("activate") && !s.calls.includes("marker"));
      assert.ok(!s.queries.some(q => /INSERT INTO user_subscriptions|status = 'cancelled'/.test(q.sql)));
    }
  });
  it("resumes count-confirmed exact delivery without assigning IDs from a later snapshot", async () => {
    const s = fixture();
    s.created = [{id:44,metadata:metadata({attachBaseline:0,attachOutcome:"unknown"})}];
    const result = await recover();
    assert.equal(result.oxioPlan.outcome, "attached");
    assert.equal(result.purchasedUserPlanIds, undefined);
    assert.ok(s.calls.includes("activate") && s.calls.includes("notify"));
    assert.ok(!s.calls.includes("POST"));
  });
  it("replays immutable purchased IDs and refuses mismatched durable target binding", async () => {
    const s = fixture();
    s.active = [{id:44, metadata:metadata({attachOutcome:"attached",_oxioPlanAttached:{userPlanIds:["original-purchase"]}})}];
    assert.deepEqual((await recover()).purchasedUserPlanIds, ["original-purchase"]);
    assert.ok(!s.calls.includes("POST"));
    s.active[0].metadata.lineId = "unrelated";
    await assert.rejects(recover(), /canonical target or environment mismatch/);
  });
  it("retires only explicitly authorized pre-baseline automatic intent, then permits a fresh purchase", async () => {
    const s = fixture();
    s.created = [{id:43,status:"created",metadata:metadata()}];
    await assert.rejects(recover({retireUnsubmitted:true}), (error:any) => error.definitelyNotSubmitted === true);
    assert.equal(s.created.length, 0);
    assert.equal(s.terminal[0].metadata.retiredUnsubmitted, true);
    assert.ok(s.calls.indexOf("line-lock") < s.calls.indexOf("retire"));
    assert.ok(!s.calls.includes("POST"));
    s.allowPurchase=true;
    const result=await purchase("fresh-intent");
    assert.equal(result.oxioPlan.outcome,"attached");
    assert.equal(s.calls.filter(c => c==="POST").length,1);
    assert.ok(s.queries.find(q => /INSERT INTO user_subscriptions/.test(q.sql)).sql.includes("retiredUnsubmitted"));
  });
  it("never retires unknown, null, captured-response, manual or concurrently fenced reservations", async () => {
    for (const extra of [
      {attachOutcome:"unknown"}, {attachBaseline:1,attachOutcome:"unknown"},
      {attachBaseline:null}, {unknownAt:null}, {source:"self_service"},
      {_oxioPlanResponse:{lineId:target.lineId,planId,userPlanIds:["purchased"]}},
    ]) {
      const s=fixture();s.created=[{id:44,metadata:metadata(extra)}];
      await assert.rejects(recover({retireUnsubmitted:true}), (error:any) =>
        error.pendingReconcile && !error.definitelyNotSubmitted);
      assert.equal(s.created.length,1);
      assert.ok(!s.calls.includes("retire") && !s.calls.includes("POST"));
    }
    const s=fixture();s.created=[{id:44,metadata:metadata()}];s.baselineOnLock=true;
    await assert.rejects(recover({retireUnsubmitted:true}), (error:any) =>
      error.pendingReconcile && !error.definitelyNotSubmitted);
    assert.equal(s.created[0].metadata.attachOutcome,"unknown");
    assert.ok(!s.calls.includes("retire") && !s.calls.includes("POST"));
  });
  it("recovers captured POST identity after failed GET with a cancelled base and paused line using original price", async () => {
    const s=fixture();s.allowPurchase=true;s.failConfirmation=true;
    await assert.rejects(purchase(), (error:any) => error.pendingReconcile === true);
    const reservation=s.created[0];
    assert.deepEqual(reservation.metadata._oxioPlanResponse.userPlanIds,["purchased"]);
    assert.equal(reservation.metadata._oxioPlanAttached,undefined);
    assert.ok(s.calls.indexOf("response-marker") < s.calls.lastIndexOf("get"));
    s.failConfirmation=false;s.allowPurchase=false;
    s.subscriptions[1].status="cancelled";s.lines[1].status="PAUSED";s.plan.price="9.00";
    const result=await recover({retireUnsubmitted:true});
    assert.equal(result.oxioPlan.outcome,"attached");
    assert.deepEqual(result.purchasedUserPlanIds,["purchased"]);
    assert.deepEqual(s.active[0].metadata._oxioPlanAttached.userPlanIds,["purchased"]);
    assert.equal(result.plan.price,"2.00");
    assert.equal(s.calls.filter(c => c==="POST").length,1);
    assert.ok(s.calls.includes("activate") && s.calls.includes("notify"));
  });
  it("never substitutes a different late allocation for the captured original response", async () => {
    const s=fixture();s.posted=true;
    s.created=[{id:44,metadata:metadata({
      attachBaseline:1,attachOutcome:"unknown",
      _oxioPlanResponse:{lineId:target.lineId,planId,userPlanIds:["missing-original"]},
    })}];
    const result=await recover({retireUnsubmitted:true});
    assert.equal(result.oxioPlan.outcome,"attached");
    assert.equal(result.purchasedUserPlanIds,undefined);
    assert.ok(!s.calls.includes("POST") && !s.calls.includes("retire"));
  });
});

describe("original attach allocation identity", () => {
  it("returns and records valid POST identity only with positive count confirmation", async () => {
    const s = fixture();
    let recorded: string[] | undefined;
    const result = await helpers.attachTopUpPlanToLine({id:"row-2",lineId:target.lineId}, planId, {
      onAttachConfirmed: async (_count: number, ids: string[]) => {recorded=ids;},
    });
    assert.equal(result.outcome, "attached");
    assert.deepEqual(result.userPlanIds, ["purchased"]);
    assert.deepEqual(recorded, ["purchased"]);
    assert.equal(s.calls.filter(c => c === "POST").length, 1);
  });
  it("uses only a complete singleton original difference if POST lacks an ID", () => {
    const s = fixture();
    const ids = (before = s.before, after = s.after, response = {}) =>
      helpers.confirmedTopUpUserPlanIds(before, after, response, planId, target.lineId);
    assert.deepEqual(ids(), ["purchased"]);
    assert.equal(ids([{planId}], s.after), undefined);
    assert.equal(ids(s.before, [...s.after,{planId,userPlanId:"unrelated"}]), undefined);
    assert.equal(ids(s.before, s.after, {...s.response,planId:"wrong"}), undefined);
    assert.equal(ids(s.before, s.after, {...s.response,lineId:"wrong"}), undefined);
    assert.equal(ids(s.before, s.before, s.response), undefined);
  });
  it("confirms the POST identity when OXIO replaced the previous same-plan user-plan", () => {
    const s = fixture();
    const prior = {planId, userPlanId:"prior", lineId:target.lineId};
    const replaced = [{planId, userPlanId:(s.response as any).userPlanId, lineId:target.lineId}];
    assert.deepEqual(helpers.confirmedTopUpUserPlanIds([prior], replaced, s.response, planId, target.lineId), [(s.response as any).userPlanId]);
    assert.equal(helpers.confirmedTopUpUserPlanIds([prior], [prior], s.response, planId, target.lineId), undefined);
  });
  it("attaches when OXIO replaced the prior same-plan user-plan (live count flat)", async () => {
    const s = fixture(); s.after = [{ planId, userPlanId: "purchased" }];
    const result = await helpers.attachTopUpPlanToLine({id:"row-2",lineId:target.lineId}, planId, {});
    assert.equal(result.outcome, "attached");
    assert.deepEqual(result.userPlanIds, ["purchased"]);
  });
  it("unknown attachment does not confirm or return allocation IDs", async () => {
    const s = fixture(); s.after = s.before;
    let marked = false;
    const result = await helpers.attachTopUpPlanToLine({id:"row-2",lineId:target.lineId}, planId, {
      onAttachConfirmed: async () => {marked=true;},
    });
    assert.equal(result.outcome, "unknown");
    assert.equal(result.userPlanIds, undefined);
    assert.equal(marked, false);
  });
});
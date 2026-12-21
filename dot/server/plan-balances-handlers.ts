import type { Request, RequestHandler } from "express";
import type { UserPlanBalances } from "./oxio-plan-balances";
import type { RecordCpniAccessOptions } from "./cpni-audit";
import { staffScopeAllows } from "./user360-scope";

type BalanceReader = (userId: string, refresh?: boolean) => Promise<UserPlanBalances>;
interface BalanceActor { id: string; organizationId?: string | null }

export function selfPlanBalancesHandler(read: BalanceReader): RequestHandler {
  return async (req, res) => {
    const actor = req.user as BalanceActor | undefined;
    if (!actor?.id) return res.status(401).json({ message: "Authentication required" });
    res.setHeader("Cache-Control", "private, no-store");
    try {
      // No caller-supplied target, phone, line or subscription ID is accepted.
      res.json(await read(actor.id, req.query.refresh === "1"));
    } catch {
      res.status(500).json({ message: "Failed to load carrier plan balances" });
    }
  };
}

export function staffPlanBalancesHandler(deps: {
  read: BalanceReader;
  getUser: (id: string) => Promise<BalanceActor | undefined>;
  effectiveRole: (req: Request) => string | null | undefined;
  hasAck: (actorId: string, targetId: string) => boolean;
  audit: (opts: RecordCpniAccessOptions) => Promise<void>;
}): RequestHandler {
  return async (req, res) => {
    const actor = req.user as BalanceActor | undefined;
    if (!actor?.id) return res.status(401).json({ message: "Authentication required" });
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const targetId = req.params.id;
      const target = await deps.getUser(targetId);
      if (!target) return res.status(404).json({ message: "User not found" });
      if (!staffScopeAllows(deps.effectiveRole(req) ?? "user", actor.organizationId, target.organizationId)) {
        return res.status(403).json({ message: "Subscriber is outside your organization scope" });
      }
      if (!deps.hasAck(actor.id, targetId)) {
        return res.status(428).json({
          message: "CPNI acknowledgement required before viewing carrier plan balances",
          code: "CPNI_REQUIRED",
        });
      }
      // Scope and fresh acknowledgement are checked on EVERY request, before cached reads.
      const payload = await deps.read(targetId, req.query.refresh === "1");
      // Cached balances are still a new staff reveal. Await the insert-only,
      // actor-attributed peppered audit before allowing any response payload.
      await deps.audit({
        req,
        actorId: actor.id,
        actorType: "human",
        targetSubscriberId: targetId,
        surface: "user360-plan-balances",
        required: true,
      });
      res.json(payload);
    } catch {
      res.status(500).json({ message: "Failed to load carrier plan balances" });
    }
  };
}
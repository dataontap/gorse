import type { RequestHandler } from 'express';
import {isSubscriberPreview} from './portal-policy';
import {getUserSubscription, getUsageSummary, getUsageRemaining} from './storage';
import {syncOxioUsageForSubscriber} from './oxio-usage-sync';

const readers={getUserSubscription,getUsageSummary,getUsageRemaining,syncOxioUsageForSubscriber};
export function subscriberUsageHandler(remaining:boolean, deps=readers):RequestHandler {
  return async (req,res)=>{
    try {
      const userId=req.user!.id, subscriptionId=Number(req.params.subscriptionId);
      const sub=Number.isSafeInteger(subscriptionId)?await deps.getUserSubscription(subscriptionId):null;
      if (!sub || sub.userId!==userId) {res.status(404).json({message:'Subscription not found'});return;}
      // Even an explicit refresh is a saved-data-only read while previewing.
      const refresh=isSubscriberPreview(req)?{status:'cached',lastUpdatedAt:null,stale:true,refreshFailed:false}:
        await deps.syncOxioUsageForSubscriber(userId,subscriptionId,{force:req.query.refresh==='1'});
      if (remaining) {
        const {hasSavedUsage,...meters}=await deps.getUsageRemaining(userId,subscriptionId);
        res.json({...meters,refresh:{...refresh,hasSavedUsage}});
      } else {
        const summary=await deps.getUsageSummary(userId,subscriptionId);
        res.json({...summary,refresh:{...refresh,hasSavedUsage:summary.totalRecords>0}});
      }
    } catch {res.status(500).json({message:'Could not load subscriber usage'});}
  };
}

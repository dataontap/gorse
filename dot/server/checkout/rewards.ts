// DOTM rewards: 10.33% of every paid order, minted to the customer's own wallet.
// The sandbox uses the same contract address on the Sepolia test network.
import type {Express} from 'express';
import {rateLimit} from 'express-rate-limit';
import {clerkClient} from '@clerk/express';
import {createPublicClient,encodeFunctionData,getAddress,http,isAddress,keccak256,parseAbi,parseGwei,TransactionReceiptNotFoundError,type Hex} from 'viem';
import {privateKeyToAccount} from 'viem/accounts';
import {sessionPool as pool} from '@shared/db';
import {DOTM_TOKEN,rewardAmount,rewardUnits} from '@shared/rewards';
import {paymentReversed} from './access';
import {live} from './stripe';
import {createWallets,walletKey} from './wallets';

// Orders paid before rewards existed were not promised any.
const since='2026-12-22T21:40:00Z';
const abi=parseAbi(['function mint(address to, uint256 amount)']);
// The most Dot will pay per unit of gas. When the network is busier than this, rewards wait.
const limits=live?{max:parseGwei('5'),tip:parseGwei('0.1')}:{max:parseGwei('0.002'),tip:parseGwei('0.0001')};
const explorer=live?'https://etherscan.io':'https://sepolia.etherscan.io';

/** The parts of Ethereum this uses, replaceable in tests. */
function ethereum(){
  const {DOT_REWARD_KEY:key,INFURA_API_KEY:id,INFURA_API_KEY_SECRET:secret}=process.env;
  if(process.env.DOT_TOKEN_MINTING!=='enabled'||!key||!id||!secret)return null;
  const network=live?1:11155111; // Ethereum, or the Sepolia test network
  const account=privateKeyToAccount((key.startsWith('0x')?key:'0x'+key) as Hex);
  const client=createPublicClient({transport:http(`https://${live?'mainnet':'sepolia'}.infura.io/v3/${id}`,
    {timeout:10000,retryCount:1,fetchOptions:{headers:{Authorization:'Basic '+Buffer.from(':'+secret).toString('base64')}}})});
  return {
    owner:account.address,
    nonce:(blockTag:'latest'|'pending')=>client.getTransactionCount({address:account.address,blockTag}),
    /** Null until mined. Three blocks deep counts as final here. */
    async receipt(hash:Hex){
      try{
        const [found,head]=await Promise.all([client.getTransactionReceipt({hash}),client.getBlockNumber({cacheTime:0})]);
        return {ok:found.status==='success',final:head>=found.blockNumber+3n};
      }catch(error){if(error instanceof TransactionReceiptNotFoundError)return null;throw error}
    },
    async sign(to:string,units:bigint,nonce:number):Promise<Hex>{
      const data=encodeFunctionData({abi,functionName:'mint',args:[getAddress(to),units]});
      const [chainId,block,balance]=await Promise.all([client.getChainId(),client.getBlock(),client.getBalance({address:account.address})]);
      if(chainId!==network)throw Error('Unexpected network');
      if((block.baseFeePerGas??0n)+limits.tip>limits.max)throw Error('Network fees are high');
      // Fails here, before anything is sent, if this wallet may not mint.
      const gas=(await client.estimateGas({account:account.address,to:DOTM_TOKEN,data}))*12n/10n;
      if(balance<gas*limits.max)throw Error('The reward wallet needs more ETH for network fees');
      return account.signTransaction({chainId:network,type:'eip1559',to:DOTM_TOKEN,data,nonce,gas,maxFeePerGas:limits.max,maxPriorityFeePerGas:limits.tip});
    },
    send:(raw:Hex)=>client.sendRawTransaction({serializedTransaction:raw}),
  };
}
export type Chain=NonNullable<ReturnType<typeof ethereum>>;

const orders=`SELECT 'esim:'||id AS key,user_id,live,state,paid_at,session_id,100 AS cents FROM dot_esim_orders
  UNION ALL SELECT 'payg:'||id,user_id,live,state,paid_at,session_id,amount_cents FROM dot_payg_orders
  UNION ALL SELECT 'acp:'||o.id,CASE WHEN o.guest_attempt IS NOT NULL THEN o.user_id ELSE coalesce(o.user_id,(SELECT u.id FROM users u WHERE lower(u.email)=lower(o.email) LIMIT 1)) END,o.live,o.state,o.paid_at,o.session_id,100 FROM dot_acp_orders o`;
/** Give each paid order its reward, once. */
export async function recordRewards(){
  await pool.query(`INSERT INTO dot_rewards(order_key,user_id,live,amount_cents,session_id)
    SELECT key,user_id,live,cents,session_id FROM (${orders}) o
    WHERE live=$1 AND paid_at>=$2 AND state IN ('paid','activating','issued','review') AND user_id IS NOT NULL AND session_id IS NOT NULL
    ON CONFLICT DO NOTHING`,[live,since]);
}
const mark=(key:string,state:string,problem:string|null=null)=>
  pool.query('UPDATE dot_rewards SET state=$2,problem=$3,updated_at=now() WHERE order_key=$1',[key,state,problem]);

/** Follow the reward being sent, or send the next one. One at a time keeps the wallet's transactions in order. */
export async function mintRewards(chain:Chain|null=ethereum(),reversed=paymentReversed){
  await createWallets();
  await recordRewards();
  if(!chain)return;
  const lock=await pool.connect();
  try{
    await lock.query('BEGIN');
    const {rows:[{mine}]}=await lock.query(`SELECT pg_try_advisory_xact_lock(hashtext('dot-rewards')) AS mine`);
    if(!mine)return;
    const {rows:[sending]}=await pool.query(`SELECT * FROM dot_rewards WHERE state='sent' AND live=$1`,[live]);
    if(sending){
      const receipt=await chain.receipt(sending.tx_hash);
      if(receipt&&!receipt.final)return;
      if(!receipt){
        if(await chain.nonce('latest')<=sending.nonce){
          // Not mined yet. Sending the same signed transaction again is harmless.
          await chain.send(sending.raw_tx).catch(()=>undefined);
          return;
        }
        const settled=await chain.receipt(sending.tx_hash);
        if(settled)return;
        // Something else used this place in line. Never guess whether it minted.
        await mark(sending.order_key,'review','Another transaction used the same nonce');
      }else await mark(sending.order_key,receipt.ok?'minted':'review',receipt.ok?null:'The contract refused the mint');
    }
    // Rewards wait until the purchase is delivered. The sandbox never delivers, so paid is enough there.
    const {rows}=await pool.query(`UPDATE dot_rewards r SET checked_at=now() FROM dot_wallets w WHERE w.user_id=r.user_id AND r.order_key IN
      (SELECT r2.order_key FROM dot_rewards r2 JOIN dot_wallets USING(user_id) JOIN (${orders}) o ON o.key=r2.order_key
       WHERE o.user_id=r2.user_id AND r2.state='waiting' AND r2.live=$1 AND (o.state='issued' OR (NOT r2.live AND o.state='paid')) ORDER BY r2.checked_at NULLS FIRST,r2.created_at LIMIT 5)
      RETURNING r.*,w.address`,[live]);
    for(const reward of rows){
      try{
        if(await reversed(reward.session_id)){await mark(reward.order_key,'canceled','Payment was refunded or disputed');continue}
        const nonce=await chain.nonce('pending');
        const raw=await chain.sign(reward.address,rewardUnits(reward.amount_cents),nonce), hash=keccak256(raw);
        const saved=await pool.query(`UPDATE dot_rewards SET state='sent',wallet=$2,nonce=$3,raw_tx=$4,tx_hash=$5,problem=NULL,updated_at=now()
          WHERE order_key=$1 AND state='waiting'`,[reward.order_key,reward.address,nonce,raw,hash]);
        // If this fails, the next pass sends the same transaction again.
        if(saved.rowCount)await chain.send(raw).catch(()=>console.warn('[rewards] Send will be repeated'));
        return;
      }catch(error){
        // Library errors can include the service address, so keep only a short reason.
        const reason=(error as {shortMessage?:string}).shortMessage?'Ethereum service unavailable or mint refused':error instanceof Error?error.message:'unknown';
        console.warn(`[rewards] ${reward.order_key} will be retried: ${reason}`);
        await pool.query('UPDATE dot_rewards SET problem=$2 WHERE order_key=$1',[reward.order_key,reason.slice(0,200)]);
      }
    }
  }finally{await lock.query('ROLLBACK').catch(()=>undefined);lock.release()}
}
/** Rewards must never hold up or fail a payment or an eSIM. */
export const rewardPass=()=>mintRewards().catch(()=>console.warn('[rewards] Pass failed; will retry'));

/** A wallet address that can really receive tokens, in its standard spelling. */
export function walletAddress(value:unknown){
  if(typeof value!=='string'||!isAddress(value.trim()))return null;
  const address=getAddress(value.trim());
  return BigInt(address)<=0xffffn||address===DOTM_TOKEN?null:address;
}
export function rewardRoutes(app:Express){
  // Registered before the request loggers, which record response bodies. Keep it that way.
  app.post('/api/dot/rewards/key',rateLimit({windowMs:15*60000,limit:5,keyGenerator:req=>(req.user as {id:string}|undefined)?.id??'signed-out',message:{message:'Too many tries. Please wait 15 minutes.'}}));
  app.post('/api/dot/rewards/:action',rateLimit({windowMs:60000,limit:40}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    const user=req.user as {id:string}|undefined, subject=(req as any).clerkAuth?.userId;
    if(!user||!subject)return res.sendStatus(401);
    if(!['status','wallet','key'].includes(req.params.action))return res.sendStatus(404);
    try{
      const {rowCount}=await pool.query(`SELECT 1 FROM users u JOIN auth_identities a ON a.user_id=u.id
        WHERE u.id=$1 AND a.subject=$2 AND a.provider='clerk' AND a.revoked_at IS NULL AND u.enabled AND lower(u.email)=lower(a.verified_email)`,[user.id,subject]);
      if(!rowCount)return res.sendStatus(403);
      if(req.params.action==='key'){
        const password=req.body?.password;
        if(typeof password!=='string'||!password||password.length>200)return res.status(400).json({message:'Enter your Dot password.'});
        try{await clerkClient.users.verifyPassword({userId:subject,password})}
        catch(error){
          const status=(error as {status?:number}).status;
          if(!status||status>=500||status===429)throw error;
          return res.status(400).json({message:'That password is not correct. You can set a new one with “Forgot password” on the sign-in page.'});
        }
        const found=await walletKey(user.id);
        return found?res.json(found):res.sendStatus(404);
      }
      if(req.params.action==='wallet'){
        const address=walletAddress(req.body?.address);
        if(!address)return res.status(400).json({message:'Enter a valid Ethereum wallet address. It starts with 0x and has 42 characters.'});
        await pool.query(`INSERT INTO dot_wallets(user_id,address) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET address=excluded.address,updated_at=now()`,[user.id,address]);
      }
      await rewardPass();
      const [{rows:[wallet]},{rows}]=await Promise.all([pool.query('SELECT w.address,k.address AS made FROM dot_wallets w LEFT JOIN dot_wallet_keys k USING(user_id) WHERE w.user_id=$1',[user.id]),
        pool.query('SELECT amount_cents,state,tx_hash,created_at,order_key FROM dot_rewards WHERE user_id=$1 AND live=$2 ORDER BY created_at DESC LIMIT 50',[user.id,live])]);
      return res.json({wallet:wallet?.address??null,dotWallet:wallet?.made??null,test:!live,token:`${explorer}/token/${DOTM_TOKEN}`,rewards:rows.map(row=>({
        product:row.order_key.startsWith('payg:')?'GLOBAL PAYG':'Dot eSIM',amount:rewardAmount(row.amount_cents),state:row.state,date:row.created_at,
        link:row.tx_hash&&row.state!=='waiting'?`${explorer}/tx/${row.tx_hash}`:null}))});
    }catch(error){console.warn('[rewards] Request failed:',error instanceof Error?error.message:'unknown');return res.sendStatus(503)}
  });
}

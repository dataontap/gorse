import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Card,CardContent,CardDescription,CardHeader,CardTitle} from '@/components/ui/card';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {queryClient} from '@/lib/queryClient';

type Reward={product:string;amount:string;state:string;date:string;link:string|null};
type Rewards={wallet:string|null;test:boolean;token:string;rewards:Reward[]};
const key=['dot-rewards'];
async function call(action:string,body:object={}):Promise<Rewards>{
  const response=await fetch('/api/dot/rewards/'+action,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(!response.ok)throw Error(response.status===400?(await response.json()).message:'We couldn’t load your rewards. Please try again.');
  return response.json();
}
const labels:Record<string,string>={waiting:'Waiting to be sent',sent:'Sending',minted:'Sent',canceled:'Canceled',review:'Being checked'};

/** DOTM earned from purchases, and the wallet it is sent to. */
export function RewardsCard(){
  const query=useQuery({queryKey:key,queryFn:()=>call('status'),refetchInterval:q=>q.state.data?.wallet&&q.state.data.rewards.some(r=>['waiting','sent'].includes(r.state))?15000:false});
  const [address,setAddress]=useState(''), [editing,setEditing]=useState(false), [saving,setSaving]=useState(false), [problem,setProblem]=useState('');
  const data=query.data;
  async function save(event:React.FormEvent){
    event.preventDefault();setSaving(true);setProblem('');
    try{queryClient.setQueryData(key,await call('wallet',{address}));setEditing(false);setAddress('')}
    catch(error){setProblem(error instanceof Error?error.message:'Please try again.')}finally{setSaving(false)}
  }
  return <Card id="rewards" data-testid="card-dotm-rewards">
    <CardHeader><CardTitle>DOTM rewards</CardTitle><CardDescription>Every purchase earns 10.33% of its price in DOTM tokens, at 1 DOTM per US$1.{data?.test?' Test network only: these tokens are not real.':''}</CardDescription></CardHeader>
    <CardContent className="space-y-4 text-sm">
      {query.isLoading&&<p role="status">Loading…</p>}
      {query.isError&&<p role="alert">We couldn’t load your rewards. Please try again.</p>}
      {data&&<>
        {data.wallet&&!editing?<div className="flex flex-wrap items-center justify-between gap-2"><p className="min-w-0">Sent to<br/><span className="break-all font-mono" data-testid="text-dotm-wallet">{data.wallet}</span></p>
            <Button variant="outline" size="sm" onClick={()=>{setProblem('');setEditing(true)}}>Change wallet</Button></div>:
          <form onSubmit={save} className="space-y-2">
            <label htmlFor="dotm-wallet" className="font-medium">Your Ethereum wallet address</label>
            <Input id="dotm-wallet" value={address} onChange={e=>setAddress(e.target.value)} placeholder="0x…" autoComplete="off" spellCheck={false} required/>
            <p className="text-muted-foreground">Use a wallet you control, such as MetaMask. An exchange deposit address may lose your tokens. Never enter a private key or recovery phrase. Sent tokens can’t be returned, so check the address carefully.</p>
            {problem&&<p role="alert" className="text-destructive">{problem}</p>}
            <div className="flex gap-2"><Button type="submit" disabled={saving}>{saving?'Saving…':'Save wallet'}</Button>{editing&&<Button type="button" variant="ghost" onClick={()=>setEditing(false)}>Cancel</Button>}</div>
          </form>}
        {data.rewards.length?<ul className="divide-y">{data.rewards.map((reward,i)=><li key={i} className="flex flex-wrap justify-between gap-2 py-2">
            <span>{reward.product}<br/><span className="text-muted-foreground">{new Date(reward.date).toLocaleDateString()}</span></span>
            <span className="text-right">{reward.amount} DOTM<br/><span className="text-muted-foreground">{reward.state==='waiting'&&!data.wallet?'Add a wallet to receive it':labels[reward.state]}{reward.link&&<> · <a className="underline" href={reward.link} target="_blank" rel="noreferrer">View</a></>}</span></span>
          </li>)}</ul>:<p className="text-muted-foreground">Your next purchase will show here.</p>}
      </>}
    </CardContent>
  </Card>;
}

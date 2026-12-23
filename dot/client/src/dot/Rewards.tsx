import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Link} from 'wouter';
import {ArrowRight,Wallet} from 'lucide-react';
import {Card,CardContent,CardDescription,CardHeader,CardTitle} from '@/components/ui/card';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {queryClient} from '@/lib/queryClient';

type Reward={product:string;amount:string;state:string;date:string;link:string|null};
type Rewards={wallet:string|null;dotWallet:string|null;test:boolean;token:string;rewards:Reward[]};
const key=['dot-rewards'];
async function call<T=Rewards>(action:string,body:object={}):Promise<T>{
  const response=await fetch('/api/dot/rewards/'+action,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(!response.ok)throw Error([400,429].includes(response.status)?(await response.json().catch(()=>null))?.message??'Please try again in a minute.':'We couldn’t load your rewards. Please try again.');
  return response.json();
}
const labels:Record<string,string>={waiting:'Waiting to be sent',sent:'Sending',minted:'Sent',canceled:'Canceled',review:'Being checked'};

/** The private key of the wallet Dot created, shown only after the password is entered again. */
function WalletKey({address}:{address:string}){
  const [open,setOpen]=useState(false), [password,setPassword]=useState(''), [shown,setShown]=useState(''), [busy,setBusy]=useState(false), [problem,setProblem]=useState('');
  const close=()=>{setOpen(false);setPassword('');setShown('');setProblem('')};
  async function reveal(event:React.FormEvent){
    event.preventDefault();setBusy(true);setProblem('');
    try{setShown((await call<{key:string}>('key',{password})).key);setPassword('')}
    catch(error){setProblem(error instanceof Error?error.message:'Please try again.')}finally{setBusy(false)}
  }
  if(!open)return <Button variant="outline" size="sm" onClick={()=>setOpen(true)}>Show private key</Button>;
  return <div className="w-full space-y-2 rounded-md border p-3">
    <p>This key is for the wallet Dot made for you, <span className="break-all font-mono">{address}</span>. Import it into a wallet app such as MetaMask to use your tokens there. Anyone who has it can take everything in the wallet. Dot will never ask you for it.</p>
    {shown?<p className="break-all font-mono font-medium" data-testid="text-wallet-key">{shown}</p>:
      <form onSubmit={reveal} className="space-y-2"><label htmlFor="wallet-password" className="font-medium">Your Dot password</label>
        <Input id="wallet-password" type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/>
        {problem&&<p role="alert" className="text-destructive">{problem}</p>}
        <Button type="submit" size="sm" disabled={busy}>{busy?'Checking…':'Show key'}</Button></form>}
    <Button variant="ghost" size="sm" onClick={close}>Hide</Button>
  </div>;
}

function WalletActions({wallet,token}:{wallet:string;token:string}){
  const [copied,setCopied]=useState('');
  async function copy(){
    try{await navigator.clipboard.writeText(wallet);setCopied('Copied')}
    catch{setCopied('Select the address to copy it')}
  }
  return <div className="flex flex-wrap items-center gap-2">
    <Button variant="outline" size="sm" onClick={copy}>Copy address</Button>
    <Button asChild variant="outline" size="sm"><a href={`${token}?a=${wallet}`} target="_blank" rel="noreferrer">See balance on Etherscan</a></Button>
    <span role="status" className="text-muted-foreground">{copied}</span>
  </div>;
}

/** The customer's wallet on their account home page. Billing has the rewards list and wallet settings. */
export function WalletCard(){
  const {data}=useQuery({queryKey:key,queryFn:()=>call('status')});
  if(!data?.wallet)return null;
  const wallet=data.wallet;
  return <Card data-testid="card-wallet">
    <CardHeader><div className="flex items-center justify-between">
      <div className="flex items-center gap-2"><Wallet className="h-5 w-5 text-muted-foreground"/><CardTitle>My wallet</CardTitle></div>
      <Button asChild variant="ghost" size="sm"><Link to="/me/billing">Rewards <ArrowRight className="ml-1 h-3.5 w-3.5"/></Link></Button>
    </div><CardDescription>Your DOTM rewards are sent to this Ethereum wallet.{data.test?' Test network only.':''}</CardDescription></CardHeader>
    <CardContent className="space-y-3 text-sm">
      <p className="break-all font-mono" data-testid="text-home-wallet">{wallet}</p>
      <WalletActions key={wallet} wallet={wallet} token={data.token}/>
    </CardContent>
  </Card>;
}

/** DOTM earned from purchases, and the wallet it is sent to. */
export function RewardsCard({showWalletActions=false}:{showWalletActions?:boolean}){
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
        {data.wallet&&!editing?<div className="flex flex-wrap items-center justify-between gap-2"><p className="min-w-0">{data.wallet===data.dotWallet?'Your Dot wallet':'Sent to your own wallet'}<br/><span className="break-all font-mono" data-testid="text-dotm-wallet">{data.wallet}</span></p>
            <Button variant="outline" size="sm" onClick={()=>{setProblem('');setEditing(true)}}>Use a different wallet</Button></div>:
          <form onSubmit={save} className="space-y-2">
            <label htmlFor="dotm-wallet" className="font-medium">Your Ethereum wallet address</label>
            <Input id="dotm-wallet" value={address} onChange={e=>setAddress(e.target.value)} placeholder="0x…" autoComplete="off" spellCheck={false} required/>
            <p className="text-muted-foreground">Future rewards go here. Tokens already sent stay where they are. Use a wallet you control, such as MetaMask. An exchange deposit address may lose your tokens. Never enter a private key or recovery phrase. Sent tokens can’t be returned, so check the address carefully.</p>
            {problem&&<p role="alert" className="text-destructive">{problem}</p>}
            <div className="flex gap-2"><Button type="submit" disabled={saving}>{saving?'Saving…':'Save wallet'}</Button>{editing&&<Button type="button" variant="ghost" onClick={()=>setEditing(false)}>Cancel</Button>}</div>
          </form>}
        {showWalletActions&&data.wallet&&!editing&&<WalletActions key={data.wallet} wallet={data.wallet} token={data.token}/>}
        {data.dotWallet&&<WalletKey address={data.dotWallet}/>}
        {data.rewards.length?<ul className="divide-y">{data.rewards.map((reward,i)=><li key={i} className="flex flex-wrap justify-between gap-2 py-2">
            <span>{reward.product}<br/><span className="text-muted-foreground">{new Date(reward.date).toLocaleDateString()}</span></span>
            <span className="text-right">{reward.amount} DOTM<br/><span className="text-muted-foreground">{labels[reward.state]}{reward.link&&<> · <a className="underline" href={reward.link} target="_blank" rel="noreferrer">View</a></>}</span></span>
          </li>)}</ul>:<p className="text-muted-foreground">Your next purchase will show here.</p>}
      </>}
    </CardContent>
  </Card>;
}

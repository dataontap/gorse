// Every account gets its own Ethereum wallet. Its key is kept, encrypted, so the customer can always take it with them.
import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto';
import {generatePrivateKey,privateKeyToAccount} from 'viem/accounts';
import type {Hex} from 'viem';
import {sessionPool as pool} from '@shared/db';
import {live} from './stripe';

function secret(){
  // Only the preview may fall back to its temporary session secret.
  const value=process.env.CREDENTIAL_ENCRYPTION_KEY||(live?undefined:process.env.SESSION_SECRET);
  if(!value)throw Error('Wallet encryption is not configured');
  return Buffer.from(hkdfSync('sha256',value,'','dot-wallet-key-v1',32));
}
/** The address is part of the seal, so a stored key cannot be moved to another wallet. */
export function sealKey(key:Hex,address:string){
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',secret(),iv);cipher.setAAD(Buffer.from(address));
  const data=Buffer.concat([cipher.update(key,'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64');
}
export function openKey(sealed:string,address:string){
  const bytes=Buffer.from(sealed,'base64'), decipher=createDecipheriv('aes-256-gcm',secret(),bytes.subarray(0,12));
  decipher.setAAD(Buffer.from(address));decipher.setAuthTag(bytes.subarray(12,28));
  const key=Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8') as Hex;
  if(privateKeyToAccount(key).address!==address)throw Error('Wallet key does not match');
  return key;
}
/** Create the missing wallets. The key is saved before the address is used, so tokens never go to a wallet without one. */
export async function createWallets(){
  const {rows}=await pool.query(`SELECT id FROM users u WHERE NOT EXISTS (SELECT 1 FROM dot_wallets w WHERE w.user_id=u.id) LIMIT 50`);
  for(const {id} of rows){
    const key=generatePrivateKey(), address=privateKeyToAccount(key).address;
    await pool.query('INSERT INTO dot_wallet_keys(address,user_id,sealed_key) VALUES($1,$2,$3) ON CONFLICT(user_id) DO NOTHING',[address,id,sealKey(key,address)]);
    await pool.query('INSERT INTO dot_wallets(user_id,address) SELECT user_id,address FROM dot_wallet_keys WHERE user_id=$1 ON CONFLICT(user_id) DO NOTHING',[id]);
  }
}
export async function walletKey(userId:string){
  const {rows:[row]}=await pool.query('SELECT address,sealed_key FROM dot_wallet_keys WHERE user_id=$1',[userId]);
  return row?{address:row.address as string,key:openKey(row.sealed_key,row.address)}:null;
}

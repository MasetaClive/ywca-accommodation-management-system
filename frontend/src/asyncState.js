// Resource-local ownership. Unrelated lanes never invalidate each other.
export function createAsyncState(getScope){
 const versions=new Map(),groups=new Map();
 const signature=value=>JSON.stringify(value);
 function begin(key,identity=()=>null){
  const scope=getScope(),epoch=scope.epoch,version=(versions.get(key)||0)+1,parameters=signature(identity());versions.set(key,version);
  const active=()=>getScope()===scope&&scope.active&&scope.epoch===epoch;
  return {key,version,active,current:()=>active()&&versions.get(key)===version&&signature(identity())===parameters};
 }
 function invalidate(...keys){for(const key of keys){versions.set(key,(versions.get(key)||0)+1);for(const entries of groups.values()){const entry=entries.get(key);if(entry){entries.delete(key);if(entry.ticket.active())entry.write([...entries.values()].some(e=>e.ticket.current()));}}}}
 function loading(ticket,write,group='main'){
  let entries=groups.get(group);if(!entries){entries=new Map();groups.set(group,entries);}entries.set(ticket.key,{ticket,write});if(ticket.active())write(true);
  return ()=>{if(entries.get(ticket.key)?.ticket===ticket)entries.delete(ticket.key);if(ticket.active())write([...entries.values()].some(e=>e.ticket.current()));};
 }
 return {begin,invalidate,loading};
}
// Account-scoped retry identity survives session remounts and tab reloads.
// Tab storage holds only a random key under a SHA-256 fingerprint, never payment details or credentials.
const paymentAttempts=new Map();
export async function paymentAttemptFor(userId,signature,random,storage=globalThis.sessionStorage){
 const digest=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(signature));
 const fingerprint=[...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
 const slot='ywca.pending-payment.'+String(userId)+'.'+fingerprint;
 let attempt=paymentAttempts.get(slot);if(attempt)return attempt;
 let key;const stored=storage?.getItem(slot);
 if(stored){try{key=JSON.parse(stored).key;}catch{throw Error('Payment retry identity is invalid. Review saved payments before recording another payment.');}if(typeof key!=='string'||key.length<8||key.length>80)throw Error('Payment retry identity is invalid. Review saved payments before recording another payment.');}
 else{key=random();if(storage)storage.setItem(slot,JSON.stringify({key}));}
 attempt={signature,key,slot,storage};paymentAttempts.set(slot,attempt);return attempt;
}
export function finishPaymentAttempt(userId,signature,attempt){
 if(attempt.signature!==signature||!attempt.slot.startsWith('ywca.pending-payment.'+String(userId)+'.'))return;
 if(paymentAttempts.get(attempt.slot)!==attempt)return;
 // A storage failure leaves the old key available for reconciliation; never convert a saved payment into a failed write.
 try{if(attempt.storage&&JSON.parse(attempt.storage.getItem(attempt.slot)||'null')?.key===attempt.key)attempt.storage.removeItem(attempt.slot);}catch{return;}
 paymentAttempts.delete(attempt.slot);
}

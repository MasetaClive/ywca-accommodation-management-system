export function decimalCents(value) {

  const m=String(value).match(/^([+]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i);

  if(!m) fail('A payment has an invalid monetary amount; reconciliation is required.');

  const fraction=m[3]||'', exponent=Number(m[4]||0), scale=2+exponent-fraction.length;

  if(Math.abs(scale)>100) fail('Payment amount is outside the supported range.');

  let n=BigInt(m[2]+fraction);

  if(scale>=0) n*=10n**BigInt(scale);

  else {const divisor=10n**BigInt(-scale);if(n%divisor) fail('A payment has sub-cent precision; reconcile before reporting.');n/=divisor;}

  if(n<=0n) fail('Payment amounts must be positive.');
  if(n>9007199254740991n) fail('Payment amount exceeds safe source precision; reconciliation is required.');

  return n;

}

export const money = n => {const sign=n<0n?'-':'';n=n<0n?-n:n;return `${sign}${n/100n}.${String(n%100n).padStart(2,'0')}`;};
export function safeCents(value) {return Number(decimalCents(value));}
const fail=(message,status=409)=>{throw Object.assign(new Error(message),{status});};

// Einmalcodes nach RFC 6238 (TOTP, HMAC-SHA1, 6 Stellen, 30 Sekunden),
// kompatibel mit üblichen Authenticator-Apps.
import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const step=30;

export function base32Encode(bytes){
  let bits=0,value=0,output='';
  for(const byte of bytes){
    value=(value<<8)|byte;bits+=8;
    while(bits>=5){output+=alphabet[(value>>>(bits-5))&31];bits-=5;}
  }
  if(bits>0)output+=alphabet[(value<<(5-bits))&31];
  return output;
}

export function base32Decode(text){
  let bits=0,value=0;
  const output=[];
  for(const char of text.replace(/[\s=]/g,'').toUpperCase()){
    const index=alphabet.indexOf(char);
    if(index<0)throw Error('Ungültiges Base32-Zeichen.');
    value=(value<<5)|index;bits+=5;
    if(bits>=8){output.push((value>>>(bits-8))&255);bits-=8;}
  }
  return Buffer.from(output);
}

export const newSecret=()=>base32Encode(randomBytes(20));
export const counterAt=(time=Date.now())=>Math.floor(time/1000/step);

export function codeFor(secret,counter){
  const message=Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest=createHmac('sha1',base32Decode(secret)).update(message).digest();
  const offset=digest[digest.length-1]&15;
  const number=(digest.readUInt32BE(offset)&0x7fffffff)%1_000_000;
  return String(number).padStart(6,'0');
}

// Prüft einen Code mit einem Zeitschritt Toleranz. Liefert den verwendeten
// Zähler, damit ein Code nicht zweimal verwendet werden kann, sonst null.
export function verifyCode(secret,code,{lastCounter=null,time=Date.now()}={}){
  const clean=String(code??'').replace(/\s/g,'');
  if(!/^\d{6}$/.test(clean))return null;
  const now=counterAt(time);
  for(const counter of [now-1,now,now+1]){
    if(lastCounter!==null&&counter<=lastCounter)continue;
    if(timingSafeEqual(Buffer.from(codeFor(secret,counter)),Buffer.from(clean)))return counter;
  }
  return null;
}

export const otpauthUri=({secret,issuer,account})=>'otpauth://totp/'+encodeURIComponent(issuer+':'+account)+
  '?secret='+secret+'&issuer='+encodeURIComponent(issuer)+'&algorithm=SHA1&digits=6&period='+step;

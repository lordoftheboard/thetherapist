import {randomBytes, scryptSync, timingSafeEqual} from 'node:crypto';

export const minimumPasswordLength=12;
// Fester Salt für Prüfungen ohne Benutzer, damit die Antwortzeit nicht verrät,
// ob es den Benutzer gibt.
const dummySalt=randomBytes(16).toString('hex');
const dummyHash=scryptSync('',dummySalt,64).toString('hex');

export function hashPassword(password){
  const salt=randomBytes(16).toString('hex');
  return {salt,hash:scryptSync(password,salt,64).toString('hex')};
}

export function verifyPassword(password,user){
  const salt=user?.hash?user.salt:dummySalt;
  const expected=Buffer.from(user?.hash||dummyHash,'hex');
  const actual=scryptSync(String(password??'').slice(0,512),salt,64);
  return Boolean(user?.hash)&&timingSafeEqual(actual,expected);
}

export function passwordProblem(password){
  if(typeof password!=='string'||password.length<minimumPasswordLength)return 'Das Passwort muss mindestens '+minimumPasswordLength+' Zeichen lang sein.';
  if(password.length>512)return 'Das Passwort ist zu lang.';
  return null;
}

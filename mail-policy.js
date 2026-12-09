export const cleanEmail=value=>typeof value==='string'?value.trim():'';
export const validEmail=value=>value.length<=254&&/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(value);
export const sameEmail=(a,b)=>cleanEmail(a).toLowerCase()===cleanEmail(b).toLowerCase();

export function allowedRecipients(patient){
  if(!patient?.emailConsentAddress||!sameEmail(patient.emailConsentAddress,patient.email))return [];
  return [patient.emailConsentAddress,patient.emailAlternate].filter(address=>address&&validEmail(address));
}

import {prescriptions} from './prescriptions.js';
import {records} from './db/records.js';
import {draftSessionIds,invoicedSessionIds,isBillableSession,isDraftInvoice,receivableInvoices} from './invoice-units.js';
import {prescriptionService,prescriptionTypes} from './prescription-types.js';
import {rates} from './db/billing.js';
import {houseVisitType} from './tariff-types.js';

export class PrescriptionBillingError extends Error {}

const wallClock=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Europe/Berlin',dateStyle:'short',timeStyle:'short'
});

export function pricePrescription(db,{id,patient,prescription},today){
  const entry=prescriptions.get(db,prescription,patient);
  if(!entry?.date||entry.date>today)throw new PrescriptionBillingError('Bitte eine gültige Verordnung dieser Patientenakte auswählen.');
  const invoices=records.all(db,'invoices').filter(invoice=>invoice.id!==id&&invoice.patient===patient);
  if([...receivableInvoices(invoices),...invoices.filter(isDraftInvoice)].some(invoice=>invoice.prescription===prescription)){
    throw new PrescriptionBillingError('Für diese Verordnung gibt es bereits einen aktiven Beleg oder Entwurf.');
  }

  const now=wallClock.format();
  const linked=records.all(db,'findings').filter(item=>item.prescription===prescription);
  if(linked.some(item=>item.planned||item.date+' '+(item.time||'')>now)){
    throw new PrescriptionBillingError('Diese Verordnung enthält noch zukünftige oder nur geplante Behandlungen.');
  }
  const sessions=linked.filter(item=>item.date>=entry.date&&isBillableSession(item,patient,today));
  if(!sessions.length)throw new PrescriptionBillingError('Ordne der Verordnung zuerst mindestens eine erbrachte Behandlung zu.');
  const billed=invoicedSessionIds(invoices,patient);
  const drafted=draftSessionIds(invoices,patient);
  if(sessions.some(item=>billed.has(item.id)||drafted.has(item.id))){
    throw new PrescriptionBillingError('Eine zugeordnete Behandlung ist bereits in einem anderen Beleg oder Entwurf enthalten.');
  }

  const available=rates.forPricing(db);
  const lookup=(therapy,duration)=>available.find(rate=>rate.therapy===therapy&&rate.duration===duration&&rate.starts<=entry.date);
  const positions=entry.services.map(service=>{
    const treated=sessions.filter(item=>prescriptionService(entry.services,item.therapy,item.prescriptionService)===service);
    if(!treated.length)throw new PrescriptionBillingError('Für '+prescriptionTypes[service.therapy]+' fehlt eine zugeordnete, erbrachte Behandlung.');
    const rate=lookup(service.therapy,service.duration);
    if(!rate)throw new PrescriptionBillingError('Kein gültiger Tarif am Verordnungsdatum für '+prescriptionTypes[service.therapy]+' · '+service.duration+' min.');
    const house=service.houseVisit?lookup(houseVisitType,0):null;
    if(service.houseVisit&&!house)throw new PrescriptionBillingError('Am Verordnungsdatum fehlt ein gültiger Hausbesuchszuschlag.');
    const treatmentDates=JSON.stringify([...new Set(treated.map(item=>item.date))].sort());
    return {therapy:service.therapy,duration:service.duration,quantity:service.units,priceCents:rate.cents,houseCents:house?.cents||0,treatmentDates};
  });
  return {
    sessionIds:sessions.map(item=>item.id),
    positions,
    totalCents:positions.reduce((total,position)=>total+position.quantity*(position.priceCents+position.houseCents),0)
  };
}

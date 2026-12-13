export const sessionDurations=[15,30,45,50,60];
export const defaultSessionDuration=50;

const sessionClock=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Europe/Berlin',dateStyle:'short',timeStyle:'short'
});
export function sessionStart(now=Date.now()){
  const quarterHour=15*60*1000;
  const [date,time]=sessionClock.format(Math.round(now/quarterHour)*quarterHour).split(' ');
  return {date,time};
};

export const isDraftInvoice=invoice=>invoice.status==='Entwurf';
export const invoiceState=invoice=>isDraftInvoice(invoice)?'Entwurf':invoice.status==='Storniert'?'Storniert':'Ausgestellt';
export const invoiceTitle=invoice=>isDraftInvoice(invoice)?'Rechnungsentwurf':(invoice.creditFor?'Gutschrift ':'Rechnung ')+invoice.number;

const invoiceNumberOrder=new Intl.Collator('de',{numeric:true});
export function compareInvoicesDescending(a,b){
  const number=invoice=>isDraftInvoice(invoice)?'':invoice.number||'';
  return invoiceNumberOrder.compare(number(b),number(a))||b.date.localeCompare(a.date);
}

export const isIssuedInvoice=invoice=>['Offen','Bezahlt'].includes(invoice.status);

export function receivableInvoices(invoices){
  const issued=invoices.filter(isIssuedInvoice);
  const credited=new Set(issued.filter(invoice=>invoice.creditFor).map(invoice=>invoice.creditFor));
  return issued.filter(invoice=>!invoice.creditFor&&!credited.has(invoice.id));
}

export function invoicedSessionIds(invoices,patientId,skipInvoice){
  const active=invoices.filter(invoice=>invoice.patient===patientId&&invoice.id!==skipInvoice&&isIssuedInvoice(invoice));
  const credited=new Set(active.filter(invoice=>invoice.creditFor).map(invoice=>invoice.creditFor));
  return new Set(active.filter(invoice=>!invoice.creditFor&&!credited.has(invoice.id)).flatMap(invoice=>invoice.sessionIds||[]));
}

export function draftSessionIds(invoices,patientId){
  return new Set(invoices.filter(invoice=>invoice.patient===patientId&&isDraftInvoice(invoice)).flatMap(invoice=>invoice.sessionIds||[]));
}

export function isDocumentedSession(session,patientId,today){
  return session?.kind==='session'&&!session.planned&&session.patient===patientId&&session.date<=today;
}

export function isBillableSession(session,patientId,today){
  return isDocumentedSession(session,patientId,today)&&!session.freeOfCharge;
}

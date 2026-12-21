// Zuordnung zwischen den Fachobjekten der API (camelCase, wie sie das Frontend
// kennt) und den relationalen Tabellen (snake_case).
//
// Feldarten:
//   text   – Zeichenkette
//   int    – ganze Zahl
//   bool   – 0/1 in der Datenbank, true/false im Objekt
//   cents  – Betrag in Cent in der Datenbank, in Euro im Objekt
//
// Ein Spaltenwert NULL bedeutet, dass das Feld im Objekt fehlt. So bleiben die
// Objekte genau so aufgebaut wie zuvor in der JSON-Spalte von records.
// Felder, die keiner Spalte zugeordnet sind, stehen in der Spalte legacy.
// Sie stammen nur aus Altbeständen; neue Felder brauchen eine eigene Spalte.

export const entities={
  patients:{
    table:'patients',
    fields:[
      ['name','name','text'],['email','email','text'],['phone','phone','text'],['birth','birth','text'],
      ['sms','sms','bool'],['iban','iban','text'],['street','street','text'],['postcode','postcode','text'],
      ['city','city','text'],['country','country','text'],['emailConsentAddress','email_consent_address','text'],
      ['emailAlternate','email_alternate','text'],['date','date','text'],
      // Vergibt records.save beim Anlegen; bleibt danach unverändert.
      ['number','number','int']
    ]
  },
  appointments:{
    table:'appointments',
    fields:[
      ['patient','patient','text'],['date','date','text'],['time','time','text'],['title','title','text'],
      ['duration','duration','int'],['sms','sms','bool'],['notes','notes','text'],['cancelled','cancelled','bool'],
      ['houseVisit','house_visit','bool']
    ]
  },
  findings:{
    table:'findings',
    fields:[
      ['patient','patient','text'],['kind','kind','text'],['title','title','text'],['date','date','text'],
      ['time','time','text'],['duration','duration','int'],['therapy','therapy','text'],['houseVisit','house_visit','bool'],
      ['planned','planned','bool'],['prescription','prescription','text'],['prescriptionService','prescription_service','text'],['freeOfCharge','free_of_charge','bool'],['notes','notes','text'],['created','created','int']
    ]
  },
  invoices:{
    table:'invoices',
    fields:[
      ['patient','patient','text'],['title','title','text'],['date','date','text'],['amount','amount_cents','cents'],
      ['status','status','text'],['number','number','text'],['positionMode','position_mode','text'],
      ['creditFor','credit_for','text'],['referenceNumber','reference_number','text'],['cancelledOn','cancelled_on','text'],['prescription','prescription','text'],
      ['editedRows','edited_rows','text'],['footerText','footer_text','text'],['customPaymentText','custom_payment_text','bool'],['paymentTerms','payment_terms','text'],
      ['paymentIban','payment_iban','text'],['paymentReference','payment_reference','text']
    ],
    // Als eigene Tabellen gespeichert, siehe records.js.
    children:['sessionIds','positions']
  }
};

export const positionFields=[
  ['sessionId','session','text'],['date','date','text'],['duration','duration','int'],['therapy','therapy','text'],
  ['priceCents','price_cents','int'],['houseCents','house_cents','int'],['quantity','quantity','int'],['treatmentDates','treatment_dates','text']
];

function toColumn(kind,value){
  if(value===undefined||value===null)return null;
  if(kind==='bool')return value?1:0;
  if(kind==='int'){
    const number=Number(value);
    return Number.isFinite(number)?number:null;
  }
  if(kind==='cents'){
    const number=Number(value);
    return Number.isFinite(number)?Math.round(number*100):null;
  }
  return typeof value==='string'?value:String(value);
}

function fromColumn(kind,value){
  if(kind==='bool')return value!==0;
  if(kind==='cents')return value/100;
  return value;
}

export function readFields(fields,row,target={}){
  for(const [property,column,kind] of fields){
    if(row[column]!==null&&row[column]!==undefined)target[property]=fromColumn(kind,row[column]);
  }
  return target;
}

export function writeFields(fields,object){
  return fields.map(([property,,kind])=>toColumn(kind,object[property]));
}

// Objekt aus einer Tabellenzeile. Altfelder zuerst, damit Spalten Vorrang haben.
export function fromRow(entity,row){
  const object={id:row.id};
  if(row.legacy)Object.assign(object,JSON.parse(row.legacy));
  readFields(entity.fields,row,object);
  object.revision=row.revision;
  return object;
}

// Felder ohne eigene Spalte (nur aus Altbeständen) für die Spalte legacy.
export function legacyFields(entity,object){
  const known=new Set(['id','revision',...entity.fields.map(([property])=>property),...(entity.children||[])]);
  const rest=Object.fromEntries(Object.entries(object).filter(([key,value])=>!known.has(key)&&value!==undefined));
  return Object.keys(rest).length?JSON.stringify(rest):null;
}

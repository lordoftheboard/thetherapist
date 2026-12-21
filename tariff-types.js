import {prescriptionTypes} from './prescription-types.js';

export const therapyTypes={
  physio:'Physiotherapie',
  neuro:prescriptionTypes.neuro,
  neuropsychology:prescriptionTypes.neuropsychology
};
export const tariffTherapyTypes=therapyTypes;
export const defaultTherapyType='physio';
export const houseVisitType='house';
export const houseVisitLabel='Hausbesuchszuschlag';
export const positionModes={grouped:'Gruppierte Positionen',individual:'Einzelpositionen'};

export function invoicePositions(units,mode){
  const groups=new Map();
  for(const unit of units){
    const base={date:unit.date,duration:unit.duration,label:tariffTherapyTypes[unit.therapy]||unit.therapy,cents:unit.priceCents};
    const lines=unit.houseCents?[base,{date:unit.date,duration:null,label:houseVisitLabel,cents:unit.houseCents}]:[base];
    for(const line of lines){
      const key=mode==='individual'?groups.size:JSON.stringify([line.label,line.duration,line.cents]);
      const row=groups.get(key)||{label:line.label,duration:line.duration,priceCents:line.cents,dates:[],quantity:0,totalCents:0};
      const quantity=unit.quantity||1;
      if(unit.treatmentDates)row.dates.push(...JSON.parse(unit.treatmentDates));
      else if(line.date)row.dates.push(line.date);
      row.quantity+=quantity;
      row.totalCents+=line.cents*quantity;
      groups.set(key,row);
    }
  }
  return [...groups.values()];
}

export function invoiceDisplayRows(invoice){
  if(invoice.editedRows)return JSON.parse(invoice.editedRows);
  const rows=invoicePositions(invoice.positions||[],invoice.positionMode);
  if(rows.length)return rows;
  const priceCents=Math.round(Number(invoice.amount)*100);
  return [{label:invoice.title,dates:[],duration:null,quantity:1,priceCents,totalCents:priceCents}];
}

const invoiceDateClock=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'});

export function isPastTreatmentDate(date){
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<'0001-01-01'||date>invoiceDateClock.format())return false;
  const parsed=new Date(date);
  return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===date;
}

export function prepareInvoiceRows(invoice,edited){
  const original=invoiceDisplayRows({...invoice,editedRows:null});
  if(!Array.isArray(edited)||edited.length!==original.length)return null;
  const rows=[];
  for(const [index,row] of edited.entries()){
    const source=original[index];
    const addedDates=row?.addedDates??[];
    if(!row||row.label!==source.label||!Number.isInteger(row.quantity)||row.quantity<1||row.quantity>999||
      (row.duration!==null&&(!Number.isInteger(row.duration)||row.duration<1||row.duration>480))||
      !Number.isSafeInteger(row.priceCents)||row.priceCents<0||row.priceCents>100000000||
      !Array.isArray(row.dates)||new Set(row.dates).size!==row.dates.length||
      !Array.isArray(addedDates)||addedDates.length>999||
      addedDates.some(date=>!isPastTreatmentDate(date)||!row.dates.includes(date))||
      row.dates.some(date=>!source.dates.includes(date)&&!addedDates.includes(date)))return null;
    const {label,quantity,duration,priceCents}=row;
    rows.push({label,quantity,duration,priceCents,...(addedDates.length?{addedDates:[...new Set(addedDates)]}:{}),dates:[...row.dates].sort(),totalCents:quantity*priceCents});
  }
  const totalCents=rows.reduce((total,row)=>total+row.totalCents,0);
  return totalCents>0&&totalCents<=100000000?{rows,totalCents}:null;
}

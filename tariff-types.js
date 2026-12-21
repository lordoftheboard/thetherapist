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

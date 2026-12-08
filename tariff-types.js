export const therapyTypes={
  physio:'Physiotherapie',
  neuro:'Neurophysiologische Therapie'
};
export const defaultTherapyType='physio';
export const houseVisitType='house';
export const houseVisitLabel='Hausbesuchszuschlag';
export const positionModes={grouped:'Gruppierte Positionen',individual:'Einzelpositionen'};

export function invoicePositions(units,mode){
  const groups=new Map();
  for(const unit of units){
    const base={date:unit.date,duration:unit.duration,label:therapyTypes[unit.therapy]||unit.therapy,cents:unit.priceCents};
    const lines=unit.houseCents?[base,{date:unit.date,duration:null,label:houseVisitLabel,cents:unit.houseCents}]:[base];
    for(const line of lines){
      const key=mode==='individual'?groups.size:JSON.stringify([line.label,line.duration,line.cents]);
      const row=groups.get(key)||{label:line.label,duration:line.duration,priceCents:line.cents,dates:[],totalCents:0};
      row.dates.push(line.date);
      row.totalCents+=line.cents;
      groups.set(key,row);
    }
  }
  return [...groups.values()];
}

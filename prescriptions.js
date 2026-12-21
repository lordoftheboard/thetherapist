import {records} from './db/records.js';
import {openRow,sealValue} from './db/fields.js';
export {prescriptionTypes} from './prescription-types.js';

function readService({therapy,units,duration,house_visit}){
  return {therapy,units:Number(units),duration:Number(duration),houseVisit:house_visit==='1'};
}

function readPrescription(db,row){
  const entry=openRow(db,'prescriptions',row);
  const primary=readService(entry);
  const secondary=db.prepare('SELECT * FROM prescription_services WHERE prescription=? ORDER BY position').all(entry.id)
    .map(service=>readService(openRow(db,'prescription_services',service)));
  const {id,patient,document,date,created,doctor}=entry;
  return {id,patient,document,date,created,doctor,...primary,services:[primary,...secondary]};
}

export const prescriptions={
  list(db){
    return db.prepare('SELECT * FROM prescriptions ORDER BY created DESC,rowid DESC').all().map(row=>readPrescription(db,row));
  },
  get(db,id,patient){
    const row=db.prepare('SELECT * FROM prescriptions WHERE id=? AND patient=?').get(id,patient);
    return row?readPrescription(db,row):null;
  },
  remove(db,id,patient){
    return db.prepare('DELETE FROM prescriptions WHERE id=? AND patient=?').run(id,patient).changes>0;
  },
  save(db,{id,patient,document,services,date,doctor}){
    const [primary,...secondary]=services;
    const seal=(column,value)=>sealValue(db,'prescriptions',column,[id],value);
    db.prepare(`INSERT INTO prescriptions (id,patient,document,therapy,units,duration,house_visit,created,date,doctor)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document,therapy=excluded.therapy,
      units=excluded.units,duration=excluded.duration,house_visit=excluded.house_visit,date=excluded.date,doctor=excluded.doctor`)
      .run(id,patient,document,seal('therapy',primary.therapy),seal('units',String(primary.units)),seal('duration',String(primary.duration)),
        seal('house_visit',primary.houseVisit?'1':'0'),Date.now(),date,seal('doctor',doctor));
    db.prepare('DELETE FROM prescription_services WHERE prescription=?').run(id);
    const insert=db.prepare('INSERT INTO prescription_services (prescription,position,therapy,units,duration,house_visit) VALUES (?,?,?,?,?,?)');
    secondary.forEach((service,index)=>{
      const sealService=(column,value)=>sealValue(db,'prescription_services',column,[id,index],value);
      insert.run(id,index,sealService('therapy',service.therapy),sealService('units',String(service.units)),
        sealService('duration',String(service.duration)),sealService('house_visit',service.houseVisit?'1':'0'));
    });
  }
};

export function prescriptionReferences(db,invoice){
  const ids=invoice.prescription?[invoice.prescription]:[...new Set((invoice.sessionIds||[])
    .map(id=>records.get(db,'findings',id)?.prescription).filter(Boolean))];
  return ids.map(id=>prescriptions.get(db,id,invoice.patient)).filter(Boolean)
    .map(({date,doctor})=>({date,doctor}))
    .sort((a,b)=>(a.date||'').localeCompare(b.date||'')||(a.doctor||'').localeCompare(b.doctor||'','de'));
}

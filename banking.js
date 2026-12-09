import {isIssuedInvoice,receivableInvoices,compareInvoicesDescending} from './invoice-units.js';
import {createHash,randomUUID} from 'node:crypto';
import {parse} from 'csv-parse/sync';
import express from 'express';

export const bankingSchema=`
  CREATE TABLE IF NOT EXISTS bank_accounts (id TEXT PRIMARY KEY, label TEXT NOT NULL, bank TEXT NOT NULL, iban TEXT NOT NULL UNIQUE);
  CREATE TABLE IF NOT EXISTS bank_bookings (account TEXT NOT NULL REFERENCES bank_accounts(id), fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, date TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(account,fingerprint,occurrence));
  CREATE INDEX IF NOT EXISTS bank_bookings_date ON bank_bookings(date);
  CREATE TABLE IF NOT EXISTS bank_patient_assignments (
    account TEXT NOT NULL, fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, patient TEXT,
    PRIMARY KEY(account,fingerprint,occurrence),
    FOREIGN KEY(account,fingerprint,occurrence) REFERENCES bank_bookings(account,fingerprint,occurrence) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS bank_receipt_assignments (
    account TEXT NOT NULL, fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, invoice TEXT,
    PRIMARY KEY(account,fingerprint,occurrence),
    FOREIGN KEY(account,fingerprint,occurrence) REFERENCES bank_bookings(account,fingerprint,occurrence) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS bank_session_assignments (
    account TEXT NOT NULL, fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, session TEXT,
    PRIMARY KEY(account,fingerprint,occurrence),
    FOREIGN KEY(account,fingerprint,occurrence) REFERENCES bank_bookings(account,fingerprint,occurrence) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS bank_prepayments (
    account TEXT NOT NULL, fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, invoice TEXT NOT NULL,
    PRIMARY KEY(account,fingerprint,occurrence),
    FOREIGN KEY(account,fingerprint,occurrence) REFERENCES bank_bookings(account,fingerprint,occurrence) ON DELETE CASCADE
  );
`;
export function migrateBankAssignments(db){
  db.exec('BEGIN IMMEDIATE');
  try{
    if(!db.prepare("SELECT 1 FROM settings WHERE key='bank-patient-assignments-v1'").get()){
      db.exec(`
        INSERT OR IGNORE INTO bank_patient_assignments
          SELECT a.account,a.fingerprint,a.occurrence,json_extract(r.body,'$.patient')
          FROM bank_receipt_assignments a LEFT JOIN records r ON r.type='invoices' AND r.id=a.invoice;
        INSERT OR IGNORE INTO bank_patient_assignments
          SELECT a.account,a.fingerprint,a.occurrence,json_extract(r.body,'$.patient')
          FROM bank_session_assignments a LEFT JOIN records r ON r.type='findings' AND r.id=a.session;
        INSERT OR IGNORE INTO bank_patient_assignments
          SELECT a.account,a.fingerprint,a.occurrence,json_extract(r.body,'$.patient')
          FROM bank_prepayments a JOIN records r ON r.type='invoices' AND r.id=a.invoice;
        INSERT INTO settings (key,value) VALUES ('bank-patient-assignments-v1','1');
      `);
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
}

const formats=['bawag','erste','other'];
const countryLengths={AT:20,DE:22,CH:21,LI:21,IT:27,FR:27,BE:16,NL:18,ES:24,SK:24,CZ:24,SI:19,HU:28,PL:28,GB:22,IE:22,RO:24,HR:21};
export const normalizeIban=value=>String(value??'').replace(/\s/g,'').toUpperCase();
export function validIban(value){
  if(!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(value))return false;
  const length=countryLengths[value.slice(0,2)];
  if(length&&length!==value.length)return false;
  const reordered=value.slice(4)+value.slice(0,4);
  let remainder=0;
  for(const char of reordered)remainder=(remainder*(char>='A'?100:10)+(char>='A'?char.charCodeAt(0)-55:Number(char)))%97;
  return remainder===1;
}
const normalize=value=>String(value??'').normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const aliases={
  date:['buchungsdatum','buchungstag','buchung','datum','bookingdate','transactiondate','transaktionsdatum','buchungstagdatum','buchungdatum','wertstellung','valutadatum','valuta','valuedate'],
  amount:['betrag','betrag in eur','umsatz','umsatzbetrag','buchungsbetrag','amount','betrag eur','transaktionsbetrag','umsatz in eur','umsatz eur'],
  credit:['haben','gutschrift','credit','eingang','gutschriften','habenbetrag','betraghaben'],
  debit:['soll','lastschrift','debit','ausgang','belastungen','sollbetrag','betragsoll'],
  direction:['sollhaben','buchungsrichtung','creditdebitindicator','shkennzeichen','sollhabenkennzeichen'],
  currency:['währung','waehrung','currency','iso currency','währungscode'],
  partner:['partner iban','gegenkonto iban','auftraggeber iban','empfänger iban','empfaenger iban','gegeniban','gegenkonto','iban','iban bic','kontonummer gegenkonto','kontrahenten iban','counterpartyiban','zahlungspartner iban'],
  purpose:['buchungstext','buchungsdetails','verwendungszweck','zahlungsreferenz','kundenreferenz','text','beschreibung','umsatztext','buchungsinformation','buchungszeile','zweck','paymentreference','remittanceinformation','description','details','nachricht'],
  name:['zahlungspartner','name gegenkonto','empfänger','empfaenger','auftraggeber','kontoinhaber gegenkonto','counterpartyname','partnername','name','zahlungspflichtiger','zahlungsempfänger','auftraggeber empfänger'],
  external:['transaktionsid','umsatzid','buchungsid','transactionid','entryreference','bankreferenz']
};
function readHeader(row){
  const cols=row.map(normalize);
  return Object.fromEntries(Object.entries(aliases).map(([field,labels])=>[field,labels.flatMap(label=>{
    const normalized=normalize(label);
    const index=cols.indexOf(normalized);
    return index<0?[]:[index];
  })]));
}
function csvRows(bytes){
  let input;
  try{input=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{input=new TextDecoder('windows-1252').decode(bytes);}
  for(const delimiter of [';',',','\t']){
    const lines=input.split(/\r?\n/,30);
    let offset=0;
    for(const line of lines){
      let fields;
      try{
        const head=parse(line,{delimiter,bom:true,trim:true,skip_empty_lines:true})[0];
        if(head)fields=readHeader(head);
      }catch{}
      if(fields?.date.length&&(fields.amount.length||fields.credit.length||fields.debit.length)){
        try{
          const rows=parse(input.split(/\r?\n/).slice(offset+1).join('\n'),{delimiter,trim:true,skip_empty_lines:true,relax_column_count:true,max_record_size:32000});
          return {fields,rows};
        }catch(error){
          if(error.code==='CSV_MAX_RECORD_SIZE')throw Error('Eine CSV-Zeile ist zu lang.');
          throw Error('Die CSV-Datei ist beschädigt oder enthält nicht geschlossene Anführungszeichen.');
        }
      }
      offset++;
    }
  }
  throw Error('CSV-Spalten nicht erkannt. Benötigt werden Buchungsdatum und Betrag oder Soll/Haben.');
}
function dateValue(value){
  const input=value.trim();
  const iso=input.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/);
  const local=input.match(/^(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})$/);
  let date;
  if(iso)date=iso.slice(1).join('-');
  else if(local){
    const [,day,month,year]=local;
    date=(year.length===2?'20'+year:year)+'-'+month.padStart(2,'0')+'-'+day.padStart(2,'0');
  }
  const timestamp=Date.parse(date);
  return Number.isFinite(timestamp)&&new Date(timestamp).toISOString().slice(0,10)===date?date:null;
}
function centsValue(input){
  let value=input.trim().replace(/\bEUR\b|[€\s'’]/gi,'').replace(/−/g,'-');
  if(value.endsWith('-'))value='-'+value.slice(0,-1);
  if(/^\(.*\)$/.test(value))value='-'+value.slice(1,-1);
  const comma=value.lastIndexOf(','),dot=value.lastIndexOf('.');
  const separator=comma>dot?',':'.';
  if(comma>=0&&dot>=0)value=value.replace(separator===','?/\./g:/,/g,'').replace(',','.');
  else if(separator===',')value=value.replace(',','.');
  if(!/^[+-]?\d+(?:\.\d{1,2})?$/.test(value))return null;
  const cents=Math.round(Number(value)*100);
  return Number.isSafeInteger(cents)&&Math.abs(cents)<=100000000000?cents:null;
}
function findIbans(text,own){
  const source=text.toUpperCase();
  const matches=new Set();
  for(const found of source.matchAll(/(?=\b([A-Z]{2}\d{2}(?:[ \t]?[A-Z0-9]){11,30}))/g)){
    const compact=normalizeIban(found[1]);
    const length=countryLengths[compact.slice(0,2)];
    const candidate=length?compact.slice(0,length):compact;
    if(candidate!==own&&validIban(candidate))matches.add(candidate);
  }
  return [...matches].sort();
}
function parseBookings(bytes,account){
  const {fields,rows}=csvRows(bytes);
  if(rows.length>15000)throw Error('Bitte höchstens 15.000 Buchungen je Datei importieren.');
  const result=[],invalidRows=[];
  rows.forEach((row,index)=>{
    const values=field=>fields[field].map(col=>row[col]?.trim()).filter(Boolean);
    const value=field=>values(field)[0]||'';
    const date=dateValue(value('date'));
    const direct=value('amount');
    const credit=value('credit'),debit=value('debit');
    const creditCents=credit?centsValue(credit):0,debitCents=debit?centsValue(debit):0;
    let cents=direct?centsValue(direct):(credit||debit)&&creditCents!==null&&debitCents!==null?Math.abs(creditCents)-Math.abs(debitCents):null;
    const direction=normalize(value('direction'));
    if(cents!==null&&['s','soll','debit','dbit','d'].includes(direction))cents=-Math.abs(cents);
    const currency=(value('currency')||'EUR').toUpperCase();
    if(!date||cents===null||!/^[A-Z]{3}$/.test(currency)){
      if(row.some(cell=>cell.trim()))invalidRows.push(index+1);
      return;
    }
    const purpose=[...new Set(values('purpose'))].join(' · ').slice(0,4000);
    const name=value('name').slice(0,300);
    const explicit=findIbans(values('partner').join(' | '),account.iban);
    const embedded=findIbans(purpose,account.iban);
    const ibans=explicit.length?explicit:embedded;
    const numbers=account.bank==='bawag'?[...new Set([
      ...Array.from(purpose.matchAll(/(?:konto(?:nummer|\s*nr\.?)?|kto\.?)(?:\s*[:=/-])?\s*(\d{4,11})(?!\d)/gi),match=>match[1]),
      ...Array.from(purpose.matchAll(/(?<![A-Z0-9])\d{11}(?![A-Z0-9])/gi),match=>match[0])
    ])]:[];
    const external=value('external').slice(0,250);
    const stable=external?['bank-id',external]:[date,cents,currency,purpose.replace(/\s+/g,' ').toUpperCase(),ibans,name.replace(/\s+/g,' ').toUpperCase()];
    const fingerprint=createHash('sha256').update(JSON.stringify(stable)).digest('hex');
    result.push({date,cents,currency,purpose,name,ibans,numbers,fingerprint,external,sourceCells:row});
  });
  return {result,invalidRows};
}
const invoiceCents=invoice=>Math.round(invoice.amount*100);
const chronological=(a,b)=>a.date.localeCompare(b.date);
const searchable=value=>String(value??'').normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase();
const nameParts=value=>searchable(value).match(/[\p{L}]+/gu)||[];

function matchingName(patientName,booking){
  const patient=nameParts(patientName);
  if(!patient.length)return false;
  const partner=nameParts(booking.name);
  if(partner.length)return partner.sort().join(' ')===patient.toSorted().join(' ');
  if(patient.length<2)return false;
  const purpose=' '+nameParts(booking.purpose).join(' ')+' ';
  const reversed=[patient.at(-1),...patient.slice(0,-1)];
  return [patient,reversed].some(parts=>purpose.includes(' '+parts.join(' ')+' '));
}

function reportsFor(db,records,withSource=false){
  const patients=records(db,'patients'), invoices=records(db,'invoices');
  const accountNames=new Map(db.prepare('SELECT id,label FROM bank_accounts').all().map(row=>[row.id,row.label]));
  const byIban=new Map(), byNumber=new Map();
  for(const patient of patients){
    if(!patient.iban)continue;
    const iban=normalizeIban(patient.iban);
    if(!byIban.has(iban))byIban.set(iban,[]);
    byIban.get(iban).push(patient.id);
    if(iban.startsWith('AT')){
      const number=iban.slice(9).replace(/^0+/,'');
      if(!byNumber.has(number))byNumber.set(number,[]);
      byNumber.get(number).push(patient.id);
    }
  }
  const reports=new Map(patients.map(patient=>[patient.id,{id:patient.id,name:patient.name,iban:patient.iban||'',openCents:0,openCount:0,invoices:[],bookings:[]}]));
  const unmatched=[];
  const bookings=db.prepare(`SELECT b.account,b.fingerprint,b.occurrence,b.body,
    a.account IS NOT NULL AS overridden,a.patient
    FROM bank_bookings b LEFT JOIN bank_patient_assignments a USING(account,fingerprint,occurrence)
    ORDER BY b.date,b.rowid`).all();
  for(const row of bookings){
    const {sourceCells,...fields}=JSON.parse(row.body);
    const booking={...fields,id:row.fingerprint+':'+row.occurrence,account:row.account,accountLabel:accountNames.get(row.account),allocations:[]};
    if(withSource)booking.sourceCells=sourceCells;
    if(row.overridden){
      booking.override=row.patient?'patient':'unassigned';
      const report=reports.get(row.patient);
      if(report)report.bookings.push(booking);
      else unmatched.push(booking);
      continue;
    }
    const ibanMatches=new Set(booking.ibans.flatMap(iban=>byIban.get(iban)||[]));
    const numberMatches=new Set(booking.numbers.flatMap(number=>byNumber.get(number.replace(/^0+/,''))||[]));
    const candidates=booking.ibans.length?ibanMatches:numberMatches;
    const matching=[...candidates].filter(id=>matchingName(reports.get(id)?.name,booking));
    if(matching.length===1)reports.get(matching[0]).bookings.push(booking);
    else unmatched.push(booking);
  }
  for(const invoice of invoices){
    const report=reports.get(invoice.patient);
    if(report)report.invoices.push({...invoice,cents:invoiceCents(invoice),allocatedCents:0,openCents:0});
  }
  for(const report of reports.values()){
    const credits=new Map(report.invoices.filter(invoice=>invoice.creditFor&&isIssuedInvoice(invoice)).map(invoice=>[invoice.creditFor,invoice]));
    const available=receivableInvoices(report.invoices).filter(invoice=>invoice.status==='Offen'&&invoice.cents>0)
      .sort((a,b)=>chronological(a,b)||compareInvoicesDescending(b,a));
    let target=0;
    const assigned=[];
    for(const booking of report.bookings){
      if(booking.cents>0&&(!available[target]||available[target].date>booking.date)){
        booking.noPriorInvoice=true;
        booking.oldestOpenInvoiceDate=available[target]?.date;
        if(!booking.override){
          unmatched.push(booking);
          continue;
        }
      }
      assigned.push(booking);
      if(booking.cents<=0||booking.currency!=='EUR')continue;
      let remaining=booking.cents;
      while(remaining>0&&target<available.length&&available[target].date<=booking.date){
        const invoice=available[target];
        const allocation=Math.min(remaining,invoice.cents-invoice.allocatedCents);
        if(allocation>0){
          invoice.allocatedCents+=allocation;
          booking.allocations.push({invoice:invoice.number,cents:allocation});
          remaining-=allocation;
        }
        if(invoice.allocatedCents>=invoice.cents)target++;
      }
      booking.unallocatedCents=remaining;
    }
    for(const invoice of report.invoices){
      invoice.creditedCents=-(credits.get(invoice.id)?.cents||0);
      if(!invoice.creditFor&&invoice.status==='Offen'){
        invoice.openCents=Math.max(0,invoice.cents-invoice.creditedCents-invoice.allocatedCents);
        if(invoice.openCents){report.openCents+=invoice.openCents;report.openCount++;}
      }
      let paid=invoice.status==='Bezahlt'&&!invoice.creditedCents?invoice.cents:invoice.allocatedCents;
      invoice.settledSessionIds=[];
      for(const unit of invoice.positions||[]){
        const amount=unit.priceCents+unit.houseCents;
        if(amount<=0||paid<amount)break;
        invoice.settledSessionIds.push(unit.sessionId);
        paid-=amount;
      }
    }
    report.invoices.sort((a,b)=>chronological(b,a)||(b.number||'').localeCompare(a.number||''));
    report.bookings=assigned.reverse();
  }
  return {reports,unmatched:unmatched.reverse().sort((a,b)=>chronological(b,a))};
}

function bookingKey({account,booking}={}){
  const match=typeof booking==='string'&&booking.match(/^([a-f0-9]{64}):(\d{1,5})$/);
  return match&&typeof account==='string'?[account,match[1],Number(match[2])]:null;
}

export function registerBanking(app,records){
  app.get('/api/banking/accounts',(req,res)=>{
    const accounts=req.db.prepare('SELECT * FROM bank_accounts ORDER BY label').all();
    if(req.query.only==='1')return res.json({accounts});
    const {unmatched}=reportsFor(req.db,records);
    res.json({accounts,unmatched:unmatched.slice(0,100),unmatchedCount:unmatched.length});
  });
  app.post('/api/banking/accounts',(req,res)=>{
    const {id,bank}=req.body||{};
    const label=String(req.body?.label||'').trim(),iban=normalizeIban(req.body?.iban);
    if(!label||label.length>120||!formats.includes(bank)||!validIban(iban))return res.status(400).json({error:'Bitte Kontoname, Bank und eine gültige IBAN angeben.'});
    const old=id&&req.db.prepare('SELECT * FROM bank_accounts WHERE id=?').get(id);
    if(id&&!old)return res.sendStatus(404);
    if(old&&old.iban!==iban&&req.db.prepare('SELECT 1 FROM bank_bookings WHERE account=? LIMIT 1').get(id)){
      return res.status(409).json({error:'Für dieses Konto gibt es Importe. Lege für eine andere IBAN ein neues Konto an.'});
    }
    if(req.db.prepare('SELECT 1 FROM bank_accounts WHERE iban=? AND id<>?').get(iban,id||''))return res.status(409).json({error:'Dieses Praxiskonto ist bereits hinterlegt.'});
    const account={id:id||randomUUID(),label,bank,iban};
    req.db.prepare('INSERT INTO bank_accounts VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label, bank=excluded.bank, iban=excluded.iban').run(account.id,label,bank,iban);
    res.json(account);
  });
  app.post('/api/banking/accounts/:id/import',express.raw({type:'text/csv',limit:'5mb'}),(req,res)=>{
    const db=req.db;
    const account=db.prepare('SELECT * FROM bank_accounts WHERE id=?').get(req.params.id);
    if(!account)return res.sendStatus(404);
    if(!Buffer.isBuffer(req.body)||!req.body.length)return res.status(400).json({error:'Bitte eine CSV-Datei auswählen.'});
    let result,invalidRows;
    try{({result,invalidRows}=parseBookings(req.body,account));}
    catch(cause){return res.status(400).json({error:cause.message||'Die CSV-Datei konnte nicht gelesen werden.'});}
    if(!result.length)return res.status(400).json({error:'Keine gültigen Buchungszeilen in der Datei gefunden.'});
    const occurrences=new Map();
    const insert=db.prepare('INSERT OR IGNORE INTO bank_bookings VALUES (?,?,?,?,?)');
    const backfill=db.prepare(`UPDATE bank_bookings SET body=json_set(body,'$.sourceCells',json(?))
      WHERE account=? AND fingerprint=? AND occurrence=? AND json_type(body,'$.sourceCells') IS NULL`);
    let imported=0;
    db.exec('BEGIN IMMEDIATE');
    try{
      for(const {fingerprint,external,...booking} of result){
        const occurrence=external?1:(occurrences.get(fingerprint)||0)+1;
        occurrences.set(fingerprint,occurrence);
        const changes=insert.run(account.id,fingerprint,occurrence,booking.date,JSON.stringify({...booking,external})).changes;
        imported+=changes;
        if(!changes)backfill.run(JSON.stringify(booking.sourceCells),account.id,fingerprint,occurrence);
      }
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    const {reports,unmatched}=reportsFor(db,records);
    const assigned=[...reports.values()].reduce((count,report)=>count+report.bookings.filter(booking=>booking.account===account.id).length,0);
    res.json({imported,duplicates:result.length-imported,invalid:invalidRows.length,assigned,unmatched:unmatched.filter(booking=>booking.account===account.id).length});
  });
  function filteredReceipts(db,filters){
    const {reports,unmatched}=reportsFor(db,records,true);
    const terms=searchable(typeof filters.q==='string'?filters.q.slice(0,250):'').split(/\s+/).filter(Boolean);
    const purpose=searchable(typeof filters.purpose==='string'?filters.purpose.trim().slice(0,250):'');
    const from=typeof filters.from==='string'?dateValue(filters.from):null;
    const to=typeof filters.to==='string'?dateValue(filters.to):null;
    const rows=[...unmatched,...[...reports.values()].flatMap(report=>report.bookings.map(booking=>({...booking,patientId:report.id,patientName:report.name})))];
    return rows.filter(booking=>{
      if(filters.all!=='1'&&booking.cents<=0)return false;
      if((from&&booking.date<from)||(to&&booking.date>to)||(purpose&&!searchable(booking.purpose).includes(purpose)))return false;
      if(!terms.length)return true;
      const text=searchable([...(booking.sourceCells||[]),booking.purpose,booking.name,booking.date,booking.cents/100,
        booking.currency,booking.external,booking.accountLabel,booking.patientName,...booking.ibans,...booking.numbers].join(' '));
      return terms.every(term=>text.includes(term));
    });
  }
  app.get('/api/banking/receipts',(req,res)=>{
    const rows=filteredReceipts(req.db,req.query).sort((a,b)=>chronological(b,a));
    const offset=Math.max(0,Number.parseInt(req.query.offset,10)||0);
    res.json({total:rows.length,rows:rows.slice(offset,offset+50).map(({sourceCells,...booking})=>booking)});
  });
  app.post('/api/banking/receipts/automatic',(req,res)=>{
    const rows=filteredReceipts(req.db,req.body||{}).filter(booking=>booking.cents>0);
    const pending=rows.filter(booking=>!booking.override);
    res.json({
      checked:pending.length,
      matched:pending.filter(booking=>booking.patientId).length,
      beforeInvoice:pending.filter(booking=>booking.oldestOpenInvoiceDate>booking.date).length,
      noOpenInvoice:pending.filter(booking=>booking.noPriorInvoice&&!booking.oldestOpenInvoiceDate).length,
      protected:rows.length-pending.length
    });
  });
  app.delete('/api/banking/receipts',(req,res)=>{
    const rows=req.body?.bookings;
    if(!Array.isArray(rows)||!rows.length||rows.length>50)return res.status(400).json({error:'Bitte bis zu 50 Zahlungseingänge auswählen.'});
    const keys=new Map();
    for(const row of rows){
      const key=bookingKey(row||{});
      if(!key)return res.status(400).json({error:'Ungültiger Zahlungseingang.'});
      keys.set(JSON.stringify(key),key);
    }
    const db=req.db;
    const remove=db.prepare(`DELETE FROM bank_bookings WHERE account=? AND fingerprint=? AND occurrence=?
      AND json_extract(body,'$.cents')>0`);
    db.exec('BEGIN IMMEDIATE');
    try{
      for(const key of keys.values()){
        if(!remove.run(...key).changes){
          db.exec('ROLLBACK');
          return res.status(409).json({error:'Mindestens ein Zahlungseingang ist nicht mehr verfügbar. Bitte aktualisiere die Liste.'});
        }
      }
      db.exec('COMMIT');
      res.json({deleted:keys.size});
    }catch(error){db.exec('ROLLBACK');throw error;}
  });
  app.put('/api/banking/receipts/assignment',(req,res)=>{
    const {account,booking,action,patient}=req.body||{};
    const key=bookingKey({account,booking});
    if(!key||!['assign','unlink','automatic'].includes(action)||(action==='assign'&&typeof patient!=='string')){
      return res.status(400).json({error:'Ungültige Zahlungszuordnung.'});
    }
    const db=req.db;
    db.exec('BEGIN IMMEDIATE');
    try{
      const row=db.prepare('SELECT body FROM bank_bookings WHERE account=? AND fingerprint=? AND occurrence=?').get(...key);
      if(!row||JSON.parse(row.body).cents<=0){
        db.exec('ROLLBACK');return res.status(404).json({error:'Zahlungseingang nicht gefunden.'});
      }
      if(action==='assign'&&!db.prepare("SELECT 1 FROM records WHERE type='patients' AND id=?").get(patient)){
        db.exec('ROLLBACK');return res.status(400).json({error:'Bitte einen gültigen Patienten auswählen.'});
      }
      if(action==='automatic')db.prepare('DELETE FROM bank_patient_assignments WHERE account=? AND fingerprint=? AND occurrence=?').run(...key);
      else db.prepare(`INSERT INTO bank_patient_assignments VALUES (?,?,?,?)
        ON CONFLICT(account,fingerprint,occurrence) DO UPDATE SET patient=excluded.patient`).run(...key,action==='assign'?patient:null);
      db.exec('COMMIT');
      res.json({ok:true});
    }catch(error){db.exec('ROLLBACK');throw error;}
  });
  app.get('/api/banking/outstanding',(req,res)=>{
    const {reports}=reportsFor(req.db,records);
    res.json([...reports.values()].filter(report=>report.openCents>0).map(({id,name,openCents,openCount})=>({id,name,openCents,openCount})).sort((a,b)=>b.openCents-a.openCents||a.name.localeCompare(b.name)));
  });
  app.get('/api/banking/patients/:id',(req,res)=>{
    const report=reportsFor(req.db,records).reports.get(req.params.id);
    if(!report)return res.sendStatus(404);
    if(req.query.summary==='1'){
      const {openCents,invoices}=report;
      return res.json({openCents,invoices:invoices.map(({id,status,allocatedCents,openCents,creditedCents})=>({id,status,allocatedCents,openCents,creditedCents}))});
    }
    res.json(report);
  });
  app.put('/api/banking/patients/:id/prepayments',(_req,res)=>{
    res.status(410).json({error:'Zahlungen werden über den Patienten automatisch auf offene Rechnungen angerechnet.'});
  });
}

import {isIssuedInvoice,isDraftInvoice} from './invoice-units.js';
import {createHash,randomUUID} from 'node:crypto';
import {parse} from 'csv-parse/sync';
import express from 'express';

export const bankingSchema=`
  CREATE TABLE IF NOT EXISTS bank_accounts (id TEXT PRIMARY KEY, label TEXT NOT NULL, bank TEXT NOT NULL, iban TEXT NOT NULL UNIQUE);
  CREATE TABLE IF NOT EXISTS bank_bookings (account TEXT NOT NULL REFERENCES bank_accounts(id), fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, date TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(account,fingerprint,occurrence));
  CREATE INDEX IF NOT EXISTS bank_bookings_date ON bank_bookings(date);
  CREATE TABLE IF NOT EXISTS bank_prepayments (
    account TEXT NOT NULL, fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, invoice TEXT NOT NULL,
    PRIMARY KEY(account,fingerprint,occurrence),
    FOREIGN KEY(account,fingerprint,occurrence) REFERENCES bank_bookings(account,fingerprint,occurrence) ON DELETE CASCADE
  );
`;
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
    result.push({date,cents,currency,purpose,name,ibans,numbers,fingerprint,external});
  });
  return {result,invalidRows};
}
const invoiceCents=invoice=>Math.round(invoice.amount*100);
const chronological=(a,b)=>a.date.localeCompare(b.date);
const escapeRegex=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function reportsFor(db,records){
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
  const invoiceReferences=invoices.filter(invoice=>!isDraftInvoice(invoice)&&invoice.number).map(invoice=>({invoice,pattern:new RegExp('(^|[^A-Z0-9])'+escapeRegex(invoice.number)+'(?=$|[^A-Z0-9])','i')}));
  const reports=new Map(patients.map(patient=>[patient.id,{id:patient.id,name:patient.name,iban:patient.iban||'',openCents:0,openCount:0,invoices:[],bookings:[]}]));
  const unmatched=[];
  const bookings=db.prepare(`SELECT b.account,b.fingerprint,b.occurrence,b.body,m.invoice AS manual_invoice
    FROM bank_bookings b LEFT JOIN bank_prepayments m USING(account,fingerprint,occurrence) ORDER BY b.date,b.rowid`).all();
  for(const row of bookings){
    const booking={...JSON.parse(row.body),id:row.fingerprint+':'+row.occurrence,account:row.account,accountLabel:accountNames.get(row.account),allocations:[]};
    const matches=invoiceReferences.filter(record=>record.pattern.test(booking.purpose)).map(record=>record.invoice);
    const reference=matches.length===1?matches[0]:null;
    const ibanMatches=new Set(booking.ibans.flatMap(iban=>byIban.get(iban)||[]));
    const numberMatches=new Set(booking.numbers.flatMap(number=>byNumber.get(number.replace(/^0+/,''))||[]));
    const candidates=booking.ibans.length?ibanMatches:numberMatches;
    let patientId;
    if(candidates.size===1){
      const id=[...candidates][0];
      if(!reference||reference.patient===id)patientId=id;
    }else if(reference&&(candidates.has(reference.patient)||(!candidates.size&&!booking.ibans.length))){
      patientId=reference.patient;
    }
    if(!patientId){unmatched.push(booking);continue;}
    reports.get(patientId)?.bookings.push({...booking,reference:reference?.id||null,hasReference:matches.length>0,manualInvoice:row.manual_invoice});
  }
  for(const invoice of invoices){
    const report=reports.get(invoice.patient);
    if(report)report.invoices.push({...invoice,cents:invoiceCents(invoice),allocatedCents:0,openCents:0});
  }
  for(const report of reports.values()){
    const credits=new Map(report.invoices.filter(invoice=>invoice.creditFor&&isIssuedInvoice(invoice)).map(invoice=>[invoice.creditFor,invoice]));
    const available=report.invoices.filter(invoice=>isIssuedInvoice(invoice)&&!invoice.creditFor).sort((a,b)=>chronological(a,b)||a.number.localeCompare(b.number));
    const byId=new Map(available.map(invoice=>[invoice.id,invoice]));
    const movements=report.bookings.filter(booking=>booking.cents>0&&booking.currency==='EUR');
    const assigned=movements.filter(booking=>booking.hasReference||byId.has(booking.manualInvoice));
    const regular=movements.filter(booking=>!booking.hasReference&&!byId.has(booking.manualInvoice));
    for(const booking of [...assigned,...regular]){
      const manual=byId.has(booking.manualInvoice)?booking.manualInvoice:null;
      const specific=booking.reference||manual;
      const targets=specific?[byId.get(specific)].filter(Boolean):booking.hasReference?[]:available.filter(invoice=>invoice.date<=booking.date&&(!credits.has(invoice.id)||booking.date<=credits.get(invoice.id).date));
      let remaining=booking.cents;
      for(const invoice of targets){
        const allocation=Math.min(remaining,invoice.cents-invoice.allocatedCents);
        if(allocation>0){
          invoice.allocatedCents+=allocation;
          booking.allocations.push({invoice:invoice.number,cents:allocation});
          remaining-=allocation;
        }
        if(!remaining)break;
      }
      booking.manualInvoice=manual;
      booking.unallocatedCents=remaining;
      booking.beforeInvoice=!booking.hasReference&&!manual&&available.length>0&&available.every(invoice=>invoice.date>booking.date);
    }
    for(const invoice of available){
      invoice.creditedCents=-(credits.get(invoice.id)?.cents||0);
      invoice.openCents=invoice.status==='Offen'?Math.max(0,invoice.cents-invoice.creditedCents-invoice.allocatedCents):0;
      if(invoice.openCents){report.openCents+=invoice.openCents;report.openCount++;}
    }
    report.invoices.sort((a,b)=>chronological(b,a)||(b.number||'').localeCompare(a.number||''));
    report.bookings.reverse();
  }
  return {reports,unmatched:unmatched.reverse()};
}

export function registerBanking(app,records){
  app.get('/api/banking/accounts',(req,res)=>{
    const accounts=req.db.prepare('SELECT * FROM bank_accounts ORDER BY label').all();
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
    let imported=0;
    db.exec('BEGIN IMMEDIATE');
    try{
      for(const {fingerprint,external,...booking} of result){
        const occurrence=external?1:(occurrences.get(fingerprint)||0)+1;
        occurrences.set(fingerprint,occurrence);
        imported+=insert.run(account.id,fingerprint,occurrence,booking.date,JSON.stringify(booking)).changes;
      }
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    const {reports,unmatched}=reportsFor(db,records);
    const assigned=[...reports.values()].reduce((count,report)=>count+report.bookings.filter(booking=>booking.account===account.id).length,0);
    res.json({imported,duplicates:result.length-imported,invalid:invalidRows.length,assigned,unmatched:unmatched.filter(booking=>booking.account===account.id).length});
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
  app.put('/api/banking/patients/:id/prepayments',(req,res)=>{
    const {account,booking,invoice}=req.body||{};
    const match=typeof booking==='string'&&booking.match(/^([a-f0-9]{64}):(\d{1,5})$/);
    if(!match||typeof account!=='string'||(invoice!==null&&typeof invoice!=='string'))return res.status(400).json({error:'Ungültige Zahlungszuordnung.'});
    const db=req.db;
    db.exec('BEGIN IMMEDIATE');
    try{
      const {reports}=reportsFor(db,records);
      const report=reports.get(req.params.id);
      const payment=report?.bookings.find(item=>item.id===booking&&item.account===account);
      const target=report?.invoices.find(item=>item.id===invoice&&item.openCents>0);
      if(!payment||payment.cents<=0||payment.currency!=='EUR'||(invoice===null?!payment.manualInvoice:(!payment.beforeInvoice||!target))){
        db.exec('ROLLBACK');
        return res.status(409).json({error:'Die Gutschrift ist nicht mehr für diese Zuordnung verfügbar.'});
      }
      const key=[account,match[1],Number(match[2])];
      if(invoice===null)db.prepare('DELETE FROM bank_prepayments WHERE account=? AND fingerprint=? AND occurrence=?').run(...key);
      else db.prepare('INSERT INTO bank_prepayments VALUES (?,?,?,?)').run(...key,invoice);
      const updated=reportsFor(db,records).reports.get(req.params.id);
      db.exec('COMMIT');
      res.json(updated);
    }catch(error){db.exec('ROLLBACK');throw error;}
  });

}

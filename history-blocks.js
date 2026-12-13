// Therapieverlauf aus Textdokumenten: Datumsblöcke erkennen
// (ARCHITEKTUR.md, Abschnitt 4). Von Server (Import) und Oberfläche genutzt.
//
// Ein Block beginnt mit einer Zeile, die mit einem Datum anfängt, z. B.
// „22. 02. 2023“, „08.03.23“, „1.12.26   60`HB“, „8. März 2023“ oder
// „2023-03-08“. Alles bis zum nächsten solchen Datum gehört zum Block; Text
// in derselben Zeile hinter dem Datum auch. Ein Datum mitten in einer Zeile
// („Schein vom 7.12.2022“) beginnt keinen Block. Text vor dem ersten Block ist
// die Vorgeschichte. Daten in der Zukunft oder vor 1950 gelten nicht als Datum.

// Text in UTF-8, sonst Windows-1252 (ältere Windows-Dateien mit Umlauten).
export function decodeText(bytes){
  const utf8=new TextDecoder('utf-8').decode(bytes);
  return utf8.includes('�')?new TextDecoder('windows-1252').decode(bytes):utf8;
}

// Sehr einfache RTF-Umwandlung: Steuerwörter und Gruppen für Schriften,
// Farben und Metadaten entfernen, Absätze und Sonderzeichen erhalten.
export function rtfToText(rtf){
  let text=rtf.replace(/\r?\n/g,'');
  text=text.replace(/\{\\\*[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g,'');
  for(const group of ['fonttbl','colortbl','stylesheet','info','listtable','listoverridetable','pict'])
    text=text.replace(new RegExp('\\{\\\\'+group+'(?:[^{}]|\\{(?:[^{}]|\\{[^{}]*\\})*\\})*\\}','g'),'');
  text=text.replace(/\\'([0-9a-f]{2})/gi,(match,hex)=>new TextDecoder('windows-1252').decode(new Uint8Array([parseInt(hex,16)])))
    .replace(/\\u(-?\d+)\??/g,(match,code)=>String.fromCharCode(Number(code)<0?Number(code)+65536:Number(code)))
    .replace(/\\(?:par|line)\b ?/g,'\n').replace(/\\tab\b ?/g,'\t')
    .replace(/\\[a-z]+-?\d* ?/gi,'').replace(/\\([{}\\])/g,'$1').replace(/[{}]/g,'');
  return text.replace(/\n{3,}/g,'\n\n').trim();
}

const monthNames={jan:1,jän:1,januar:1,jänner:1,jaenner:1,feb:2,feber:2,februar:2,mär:3,mrz:3,märz:3,maerz:3,apr:4,april:4,mai:5,
  jun:6,juni:6,jul:7,juli:7,aug:8,august:8,sep:9,sept:9,september:9,okt:10,oktober:10,nov:11,november:11,dez:12,dezember:12};
const monthPattern=Object.keys(monthNames).sort((a,b)=>b.length-a.length).join('|');
const lead='^[ \\t>*•·–—-]*';
const datePatterns=[
  {regex:new RegExp(lead+'(\\d{1,2})[ \\t]*\\.[ \\t]*(\\d{1,2})[ \\t]*\\.[ \\t]*(\\d{4}|\\d{2})(?![\\d.])'),parts:match=>[match[1],match[2],match[3]]},
  {regex:new RegExp(lead+'(\\d{1,2})\\.?[ \\t]*('+monthPattern+')\\.?[ \\t]+(\\d{4})(?!\\d)','i'),parts:match=>[match[1],monthNames[match[2].toLowerCase()],match[3]]},
  {regex:new RegExp(lead+'(\\d{4})-(\\d{2})-(\\d{2})(?!\\d)'),parts:match=>[match[3],match[2],match[1]]}
];

const pad=value=>String(value).padStart(2,'0');

// Datum am Zeilenanfang: {date:'JJJJ-MM-TT', rest} oder null.
export function leadingDate(line,today){
  for(const {regex,parts} of datePatterns){
    const match=line.match(regex);
    if(!match)continue;
    let [day,month,year]=parts(match).map(Number);
    if(year<100){const now=Number(today.slice(2,4));year+=year<=now+1?2000:1900;}
    const date=year+'-'+pad(month)+'-'+pad(day);
    const check=new Date(Date.UTC(year,month-1,day));
    if(check.getUTCFullYear()!==year||check.getUTCMonth()!==month-1||check.getUTCDate()!==day)return null;
    if(year<1950||date>today)return null;
    return {date,rest:line.slice(match[0].length).replace(/^[ \t]*(?:[:,;–—-][ \t]*)?/,'')};
  }
  return null;
}

const tidy=text=>text.replace(/[ \t]+$/gm,'').replace(/\n{3,}/g,'\n\n').trim();

// {preamble, blocks:[{date, text}]}; Blöcke ohne Text entfallen.
export function historyBlocks(text,today){
  const lines=String(text).replace(/\r\n?|[\u2028\u2029\v\f]/g,'\n').replace(/\u00a0/g,' ').split('\n');
  const preamble=[], blocks=[];
  for(const line of lines){
    const found=leadingDate(line,today);
    if(found)blocks.push({date:found.date,lines:found.rest.trim()?[found.rest]:[]});
    else (blocks.at(-1)?.lines||preamble).push(line);
  }
  return {preamble:tidy(preamble.join('\n')),blocks:blocks.map(block=>({date:block.date,text:tidy(block.lines.join('\n'))})).filter(block=>block.text)};
}

// Teilt langen Text an Absätzen in Stücke von höchstens max Zeichen.
export function splitText(text,max=20000){
  if(text.length<=max)return [text];
  const parts=[];
  let current='';
  for(const paragraph of text.split(/\n(?=\S)|\n\n/)){
    for(let piece=paragraph;piece.length;){
      const room=max-(current?current.length+1:0);
      if(piece.length<=room){current=current?current+'\n'+piece:piece;piece='';}
      else if(current){parts.push(current);current='';}
      else{parts.push(piece.slice(0,max));piece=piece.slice(max);}
    }
  }
  if(current)parts.push(current);
  return parts;
}

// Dateien, aus denen „Verlauf extrahieren“ Text liest.
export const textDocumentTypes=new Set(['doc','docx','docm','dot','dotx','odt','ott','fodt','rtf','txt','text','md','pages','wps','wpd','abw']);
export const isTextDocument=name=>textDocumentTypes.has(String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]);

// Verlaufseinträge aus dem Text eines Dokuments: je Datumsblock einer, die
// Vorgeschichte davor als eigener Eintrag am Tag des ersten Blocks. Ohne
// Datumsblöcke wird alles ein Eintrag am Änderungsdatum der Datei.
// Sehr lange Texte werden geteilt (ein Eintrag fasst höchstens 20 000 Zeichen).
export function historyEntries(text,{name,modified,today}){
  const base=String(name).split('/').pop().replace(/\.[^.]+$/,'');
  const {preamble,blocks}=historyBlocks(text,today);
  const entries=[];
  if(blocks.length){
    if(preamble)entries.push({date:blocks.map(block=>block.date).sort()[0],title:'Vorgeschichte aus „'+base+'“',notes:preamble,preamble:true});
    for(const block of blocks)entries.push({date:block.date,title:'Verlauf aus „'+base+'“',notes:block.text});
  }else{
    const notes=tidy(String(text).replace(/\r\n?/g,'\n'));
    if(notes)entries.push({date:modified&&modified<=today?modified:today,title:'Verlauf aus „'+base+'“',notes});
  }
  return entries.flatMap(entry=>{
    const parts=splitText(entry.notes);
    return parts.map((notes,index)=>({...entry,notes,title:parts.length>1?entry.title+' (Teil '+(index+1)+')':entry.title}));
  });
}

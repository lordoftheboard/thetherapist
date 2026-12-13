// Text aus Textdokumenten für „Verlauf extrahieren“ beim Import
// (ARCHITEKTUR.md, Abschnitt 4). Nur auf dem Server.
//
//   Word .docx   mammoth
//   Word .doc    word-extractor
//   OpenDocument content.xml
//   Pages        Index/Document.iwa bzw. index.xml (iwork-text.js)
//   RTF, Text    direkt
// Klappt das nicht und ist LibreOffice installiert, liest LibreOffice den Text.
import {unzipSync,strFromU8} from 'fflate';
import {decodeText,rtfToText,isTextDocument} from './history-blocks.js';
import {pagesText,decodeXml} from './iwork-text.js';
import {officeText} from './document-preview.js';

const extension=name=>String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]||'';

// Absätze aus OpenDocument-XML (content.xml oder .fodt).
export function odfText(xml){
  const body=xml.match(/<office:text\b[\s\S]*?<\/office:text>/)?.[0]||xml;
  return decodeXml(body
    .replace(/<text:s(?:\s+text:c="(\d+)")?\s*\/>/g,(match,count)=>' '.repeat(Number(count||1)))
    .replace(/<text:tab\s*\/>/g,'\t').replace(/<text:line-break\s*\/>/g,'\n')
    .replace(/<\/text:(?:p|h)>/g,'\n').replace(/<[^>]+>/g,''))
    .replace(/\n{3,}/g,'\n\n').trim();
}

async function direct(name,bytes){
  const type=extension(name);
  if(['docx','docm','dotx'].includes(type)){
    const mammoth=(await import('mammoth')).default;
    // mammoth trennt Absätze mit einer Leerzeile; eine Zeile je Absatz genügt.
    return (await mammoth.extractRawText({buffer:bytes})).value.replace(/\n\n/g,'\n');
  }
  if(type==='doc'||type==='dot'){
    const {default:WordExtractor}=await import('word-extractor');
    return (await new WordExtractor().extract(bytes)).getBody();
  }
  if(type==='odt'||type==='ott')return odfText(strFromU8(unzipSync(new Uint8Array(bytes))['content.xml']));
  if(type==='fodt')return odfText(decodeText(bytes));
  if(type==='pages')return pagesText(bytes);
  if(type==='rtf')return rtfToText(decodeText(bytes));
  if(['txt','text','md'].includes(type))return decodeText(bytes).replace(/^﻿/,'');
  return null;
}

// Text des Dokuments; null, wenn es kein Textdokument ist oder nichts lesbar war.
export async function extractText(name,bytes){
  if(!isTextDocument(name))return null;
  let text=null;
  try{text=await direct(name,bytes);}catch{/* weiter mit LibreOffice */}
  if(!text?.trim()&&!['txt','text','md'].includes(extension(name))){
    try{text=await officeText(name,bytes);}catch{/* nicht lesbar */}
  }
  return text?.trim()?text:null;
}

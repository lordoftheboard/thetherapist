// Vorschau von Dokumenten aus der Patientenakte, ohne Herunterladen.
// Mit ← und → (oder den Pfeilknöpfen) blättert man durch alle Dokumente.
//
// Was der Browser selbst kann, zeigt er direkt: PDF (pdf.js, wie die
// Rechnungsvorschau), JPEG/PNG/GIF/WebP/AVIF und Text. Alles andere wandelt
// der Server um (document-preview.js): mit LibreOffice in ein PDF, Bilder wie
// HEIC oder TIFF in PNG, am Mac notfalls mit Quick Look. Fehlt dort ein
// Programm, springt der Browser ein, so gut es geht:
//   Word (.docx)    mammoth → HTML in einem abgeschotteten iframe
//   OpenDocument    Text aus content.xml
//   Excel/Calc      Tabellen aus .xlsx und .ods
//   Pages           eingebettete Vorschau (PDF oder Bild)
//   RTF             als Text
//   HEIC            direkt im Browser (klappt in Safari)
// Was dann noch übrig bleibt, lässt sich herunterladen.
import React,{useEffect,useState} from 'react';
import {ChevronLeft,ChevronRight,Download} from 'lucide-react';
import {InvoicePreview} from './invoice-preview.jsx';

const extension=name=>String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]||'';
const browserImages={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',avif:'image/avif'};
const textTypes=new Set(['txt','csv','tsv','md','log','json','xml','ini','cfg','vcf','ics']);
const localFallbacks={docx:'docx',docm:'docx',dotx:'docx',odt:'odt',ott:'odt',pages:'pages',rtf:'rtf',
  xlsx:'sheet',xlsm:'sheet',ods:'sheet',heic:'image',heif:'image',tif:'image',tiff:'image',bmp:'image'};

// pdf, image, text oder server (Umwandlung auf dem Server nötig).
export function previewKind(document){
  const type=extension(document.name);
  if(document.mime==='application/pdf'||type==='pdf')return 'pdf';
  if(browserImages[type])return 'image';
  if(textTypes.has(type)||document.mime.startsWith('text/'))return 'text';
  return 'server';
}

// Text in UTF-8, sonst Windows-1252 (ältere Windows-Dateien mit Umlauten).
function decodeText(bytes){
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

// Absätze und Überschriften aus dem content.xml einer OpenDocument-Datei.
function odtParagraphs(xml){
  const document=new DOMParser().parseFromString(xml,'application/xml');
  const textNs='urn:oasis:names:tc:opendocument:xmlns:text:1.0';
  const read=node=>[...node.childNodes].map(child=>{
    if(child.nodeType===3)return child.nodeValue;
    if(child.namespaceURI===textNs&&child.localName==='tab')return '\t';
    if(child.namespaceURI===textNs&&child.localName==='line-break')return '\n';
    if(child.namespaceURI===textNs&&child.localName==='s')return ' '.repeat(Number(child.getAttributeNS(textNs,'c')||1));
    return read(child);
  }).join('');
  return [...document.getElementsByTagNameNS(textNs,'*')].filter(node=>node.localName==='p'||node.localName==='h')
    .map(node=>({heading:node.localName==='h',text:read(node)}));
}

// HTML aus Word in einem iframe ohne Skripte, ohne Netz und ohne Zugriff auf Praxisraum.
function isolatedHtml(body){
  return '<!doctype html><html lang="de"><head><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">'+
    '<style>body{font:15px/1.5 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;color:#242338;margin:24px;max-width:780px}'+
    'img{max-width:100%;height:auto}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:4px 6px;vertical-align:top}'+
    'p{margin:0 0 .6em}h1,h2,h3{line-height:1.25}</style></head><body>'+body+'</body></html>';
}

// Tabellen aus .xlsx (sharedStrings + Blätter) oder .ods (content.xml).
function sheetTables(files,strFromU8){
  const parse=xml=>new DOMParser().parseFromString(xml,'application/xml');
  const limit=rows=>rows.slice(0,500).map(row=>row.slice(0,40));
  if(files['content.xml']){
    const table='urn:oasis:names:tc:opendocument:xmlns:table:1.0';
    return [...parse(strFromU8(files['content.xml'])).getElementsByTagNameNS(table,'table')].map(sheet=>({
      name:sheet.getAttributeNS(table,'name'),
      rows:limit([...sheet.getElementsByTagNameNS(table,'table-row')].flatMap(row=>{
        const cells=[...row.children].filter(cell=>cell.localName==='table-cell'||cell.localName==='covered-table-cell').flatMap(cell=>
          Array(Math.min(Number(cell.getAttributeNS(table,'number-columns-repeated')||1),40)).fill(cell.textContent));
        while(cells.length&&!cells.at(-1))cells.pop();
        return Array(Math.min(Number(row.getAttributeNS(table,'number-rows-repeated')||1),cells.length?500:1)).fill(cells);
      })).filter((row,index,all)=>row.length||all.slice(index).some(next=>next.length))
    }));
  }
  const shared=files['xl/sharedStrings.xml']?[...parse(strFromU8(files['xl/sharedStrings.xml'])).getElementsByTagName('si')].map(item=>
    [...item.getElementsByTagName('t')].map(text=>text.textContent).join('')):[];
  const workbook=files['xl/workbook.xml']?parse(strFromU8(files['xl/workbook.xml'])):null;
  const names=workbook?[...workbook.getElementsByTagName('sheet')].map(sheet=>sheet.getAttribute('name')):[];
  // Datumszellen: Excel speichert Tage seit 1900; erkennbar am Zahlenformat.
  const styles=files['xl/styles.xml']?parse(strFromU8(files['xl/styles.xml'])):null;
  const customFormats=Object.fromEntries(styles?[...styles.getElementsByTagName('numFmt')].map(format=>[format.getAttribute('numFmtId'),format.getAttribute('formatCode')]):[]);
  const dateStyles=styles?[...(styles.getElementsByTagName('cellXfs')[0]?.getElementsByTagName('xf')||[])].map(xf=>{
    const id=Number(xf.getAttribute('numFmtId'));
    return (id>=14&&id<=22)||(id>=45&&id<=47)||/(^|[^\\"])[dmy]/i.test((customFormats[id]||'').replace(/"[^"]*"|\[[^\]]*\]/g,''));
  }):[];
  const excelDate=serial=>{
    const date=new Date(Date.UTC(1899,11,30)+Math.round(Number(serial)*86400000));
    const day=new Intl.DateTimeFormat('de-AT',{timeZone:'UTC',day:'2-digit',month:'2-digit',year:'numeric'}).format(date);
    return Number(serial)%1?day+' '+new Intl.DateTimeFormat('de-AT',{timeZone:'UTC',hour:'2-digit',minute:'2-digit'}).format(date):day;
  };
  const column=reference=>[...reference.replace(/\d+$/,'')].reduce((sum,letter)=>sum*26+letter.charCodeAt(0)-64,0)-1;
  return Object.keys(files).filter(file=>/^xl\/worksheets\/sheet\d+\.xml$/.test(file))
    .sort((a,b)=>Number(a.match(/\d+/)[0])-Number(b.match(/\d+/)[0])).map((file,index)=>({
      name:names[index]||'Blatt '+(index+1),
      rows:limit([...parse(strFromU8(files[file])).getElementsByTagName('row')].map(row=>{
        const cells=[];
        for(const cell of row.getElementsByTagName('c')){
          const value=cell.getElementsByTagName('v')[0]?.textContent??[...cell.getElementsByTagName('t')].map(text=>text.textContent).join('');
          const kind=cell.getAttribute('t');
          cells[column(cell.getAttribute('r')||'A')]=kind==='s'?shared[Number(value)]
            :(!kind||kind==='n')&&value!==''&&dateStyles[Number(cell.getAttribute('s')||0)]?excelDate(value):value;
        }
        return Array.from(cells,value=>value??'');
      }))
    }));
}

const blobUrl=(bytes,type)=>URL.createObjectURL(new Blob([bytes],{type}));

async function fetchBytes(url,signal){
  const response=await fetch(url,{signal});
  if(!response.ok)throw Error(response.status===423?'Die Praxisdaten sind gesperrt.':'Das Dokument konnte nicht geladen werden.');
  return new Uint8Array(await response.arrayBuffer());
}

// Darstellung im Browser, wenn der Server nicht umwandeln kann.
async function local(document,bytes){
  const type=extension(document.name), kind=localFallbacks[type];
  if(kind==='image')return {kind:'image',url:blobUrl(bytes,document.mime.startsWith('image/')?document.mime:'image/'+type)};
  if(kind==='rtf')return {kind:'text',text:rtfToText(decodeText(bytes))};
  if(kind==='docx'){
    const mammoth=(await import('mammoth/mammoth.browser.js')).default;
    const result=await mammoth.convertToHtml({arrayBuffer:bytes.buffer});
    return {kind:'html',html:isolatedHtml(result.value),note:'Vereinfachte Darstellung: Kopf- und Fußzeilen, Seitenumbrüche und manche Formatierungen fehlen.'};
  }
  if(!kind)return null;
  const {unzipSync,strFromU8}=await import('fflate');
  const files=unzipSync(bytes);
  if(kind==='odt'){
    if(!files['content.xml'])throw Error('Die Datei enthält keinen lesbaren Text.');
    return {kind:'paragraphs',paragraphs:odtParagraphs(strFromU8(files['content.xml'])),note:'Nur der Text, ohne Formatierung und Bilder.'};
  }
  if(kind==='sheet')return {kind:'sheets',sheets:sheetTables(files,strFromU8),note:'Nur die Werte, ohne Formatierung und Diagramme.'};
  // Pages: eingebettete Vorschau, je nach Version als PDF oder Bild.
  const pdf=files['QuickLook/Preview.pdf'];
  if(pdf)return {kind:'pdf',url:blobUrl(pdf,'application/pdf'),note:'Vorschau, die Pages in der Datei gespeichert hat.'};
  const image=files['preview.jpg']||files['QuickLook/Thumbnail.jpg']||files['preview-web.jpg'];
  if(image)return {kind:'image',url:blobUrl(image,'image/jpeg'),note:'Pages speichert nur ein Vorschaubild der ersten Seite. Das ganze Dokument öffnest du nach dem Herunterladen in Pages.'};
  throw Error('Diese Pages-Datei enthält keine Vorschau.');
}

async function load(document,signal){
  const url='/api/documents/'+encodeURIComponent(document.id);
  const kind=previewKind(document);
  if(kind==='pdf')return {kind:'pdf',url};
  if(kind==='image')return {kind:'image',url:blobUrl(await fetchBytes(url+'?download',signal),browserImages[extension(document.name)])};
  if(kind==='text')return {kind:'text',text:decodeText(await fetchBytes(url+'?download',signal))};
  const response=await fetch(url+'/preview',{signal});
  if(response.status===423)throw Error('Die Praxisdaten sind gesperrt.');
  const type=response.headers.get('Content-Type')||'';
  if(response.ok&&!type.startsWith('application/json')){
    const bytes=new Uint8Array(await response.arrayBuffer());
    const note=response.headers.get('X-Preview-Note')?decodeURIComponent(response.headers.get('X-Preview-Note')):undefined;
    if(type.startsWith('application/pdf'))return {kind:'pdf',url:blobUrl(bytes,'application/pdf'),note};
    if(type.startsWith('image/'))return {kind:'image',url:blobUrl(bytes,'image/png'),note};
    if(type.startsWith('text/html'))return {kind:'html',html:isolatedHtml(new DOMParser().parseFromString(decodeText(bytes),'text/html').body.innerHTML),note};
    return {kind:'text',text:decodeText(bytes),note};
  }
  const reason=response.ok?(await response.json()).reason||'Für diesen Dateityp gibt es keine Vorschau.':'Die Vorschau konnte nicht erstellt werden.';
  const fallback=localFallbacks[extension(document.name)]?await local(document,await fetchBytes(url+'?download',signal)).catch(()=>null):null;
  if(fallback)return fallback;
  return {kind:'none',reason};
}

const dateFormat=new Intl.DateTimeFormat('de-AT',{day:'2-digit',month:'2-digit',year:'numeric'});
const sizeLabel=bytes=>bytes<1024*1024?Math.max(1,Math.round(bytes/1024))+' KB':(bytes/1024/1024).toLocaleString('de-AT',{maximumFractionDigits:1})+' MB';

// documents: alle Dokumente der Akte, index: das angezeigte.
export function DocumentViewer({documents,index,onIndex,Dialog,onClose}){
  const document=documents[index];
  const base=document.name.split('/').pop();
  const previous=index>0, next=index<documents.length-1;
  const go=step=>{const target=index+step;if(target>=0&&target<documents.length)onIndex(target);};
  function keys(event){
    if(event.altKey||event.ctrlKey||event.metaKey||event.target.closest?.('input,textarea,select'))return;
    if(event.key==='ArrowLeft'){event.preventDefault();go(-1);}
    if(event.key==='ArrowRight'){event.preventDefault();go(1);}
  }
  return <Dialog title={base} className="documentViewer" onClose={onClose} onKeyDown={keys}>
    <div className="documentViewerBar">
      {documents.length>1&&<span className="documentStepper">
        <button type="button" className="iconBtn" disabled={!previous} onClick={()=>go(-1)} aria-label="Vorheriges Dokument (Pfeil links)" title="Vorheriges Dokument (←)"><ChevronLeft size={18}/></button>
        <span aria-live="polite">{index+1} / {documents.length}</span>
        <button type="button" className="iconBtn" disabled={!next} onClick={()=>go(1)} aria-label="Nächstes Dokument (Pfeil rechts)" title="Nächstes Dokument (→)"><ChevronRight size={18}/></button>
      </span>}
      <small className="documentMeta">{document.name.includes('/')&&document.name.slice(0,document.name.lastIndexOf('/'))+' · '}{document.modified||document.created?dateFormat.format(new Date(document.modified||document.created)):''} · {sizeLabel(document.size)}</small>
      <a className="outline small" href={'/api/documents/'+encodeURIComponent(document.id)+'?download'} download={base}><Download size={15}/> Herunterladen</a>
    </div>
    <DocumentContent key={document.id} document={document} name={base}/>
  </Dialog>;
}

function DocumentContent({document,name}){
  const [state,setState]=useState({loading:true});
  useEffect(()=>{
    const controller=new AbortController();
    let created;
    load(document,controller.signal).then(result=>{
      if(controller.signal.aborted){if(result.url?.startsWith('blob:'))URL.revokeObjectURL(result.url);return;}
      if(result.url?.startsWith('blob:'))created=result.url;
      setState(result);
    }).catch(cause=>{if(!controller.signal.aborted)setState({error:cause.message||'Die Vorschau ist nicht möglich.'});});
    return ()=>{controller.abort();if(created)URL.revokeObjectURL(created);};
  },[]);
  return <>
    {state.note&&<p className="hint documentNote">{state.note}</p>}
    <div className="documentViewerBody">
      {state.error?<p className="error" role="alert">{state.error} Lade die Datei herunter und öffne sie mit dem passenden Programm.</p>
        :state.loading?<p role="status">Vorschau wird erstellt …</p>
        :state.kind==='none'?<div className="documentNone"><p><strong>{name}</strong></p><p>{state.reason}</p><p>Lade die Datei herunter und öffne sie mit dem passenden Programm.</p></div>
        :state.kind==='pdf'?<InvoicePreview url={state.url}/>
        :state.kind==='image'?<ImagePreview url={state.url} name={name}/>
        :state.kind==='html'?<iframe className="documentFrame" title={name} sandbox="" srcDoc={state.html}/>
        :state.kind==='paragraphs'?<div className="documentText">{state.paragraphs.map((paragraph,index)=>paragraph.heading
          ?<h3 key={index}>{paragraph.text}</h3>:<p key={index}>{paragraph.text||' '}</p>)}</div>
        :state.kind==='sheets'?state.sheets.map((sheet,index)=><section key={index} className="documentSheet">
          {state.sheets.length>1&&<h3>{sheet.name}</h3>}
          <table><tbody>{sheet.rows.map((row,rowIndex)=><tr key={rowIndex}>{row.map((cell,cellIndex)=><td key={cellIndex}>{cell}</td>)}</tr>)}</tbody></table>
        </section>)
        :<pre className="documentText">{state.text}</pre>}
    </div>
  </>;
}

function ImagePreview({url,name}){
  const [failed,setFailed]=useState(false);
  if(failed)return <p className="error" role="alert">Dieses Bildformat kann der Browser nicht anzeigen (z. B. HEIC außerhalb von Safari). Lade die Datei herunter.</p>;
  return <img className="documentImage" src={url} alt={name} onError={()=>setFailed(true)}/>;
}

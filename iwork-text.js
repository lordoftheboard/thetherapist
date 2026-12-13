// Text aus Pages-Dokumenten (ARCHITEKTUR.md, Abschnitt 4).
//
// Pages ab Version 5 (2013) speichert den Inhalt in Index/*.iwa: Protobuf-
// Nachrichten, in Blöcken mit Snappy komprimiert. Der Fließtext steht in
// Nachrichten vom Typ TSWP.StorageArchive (Typ-ID 2001), Feld 3. Ältere
// Dateien (Pages '09) enthalten stattdessen index.xml(.gz) mit <sf:p>-Absätzen.
// Formatierung, Bilder und Tabellen werden ignoriert.
import {unzipSync,gunzipSync,strFromU8} from 'fflate';

const storageArchive=2001;

// Snappy-Rohformat (ohne Rahmen und Prüfsummen), wie es iWork verwendet.
export function snappyDecompress(input){
  let position=0, length=0, shift=0, byte;
  do{byte=input[position++];length|=(byte&0x7f)<<shift;shift+=7;}while(byte&0x80);
  const output=new Uint8Array(length);
  let written=0;
  while(position<input.length){
    const tag=input[position++], type=tag&3;
    if(type===0){
      let size=tag>>2;
      if(size>=60){const bytes=size-59;size=0;for(let i=0;i<bytes;i++)size|=input[position++]<<(8*i);}
      size+=1;
      output.set(input.subarray(position,position+size),written);
      position+=size;written+=size;
      continue;
    }
    let size, offset;
    if(type===1){size=((tag>>2)&7)+4;offset=((tag>>5)<<8)|input[position++];}
    else if(type===2){size=(tag>>2)+1;offset=input[position]|(input[position+1]<<8);position+=2;}
    else{size=(tag>>2)+1;offset=input[position]|(input[position+1]<<8)|(input[position+2]<<16)|(input[position+3]<<24);position+=4;}
    if(!offset||offset>written)throw Error('Ungültige Snappy-Daten.');
    for(let i=0;i<size;i++,written++)output[written]=output[written-offset];
  }
  return output.subarray(0,written);
}

// Eine .iwa-Datei besteht aus Blöcken: 0x00, Länge (3 Byte), Snappy-Daten.
function iwaStream(bytes){
  const parts=[];
  for(let position=0;position+4<=bytes.length;){
    const length=bytes[position+1]|(bytes[position+2]<<8)|(bytes[position+3]<<16);
    if(bytes[position]!==0)throw Error('Unbekanntes IWA-Format.');
    parts.push(snappyDecompress(bytes.subarray(position+4,position+4+length)));
    position+=4+length;
  }
  const output=new Uint8Array(parts.reduce((sum,part)=>sum+part.length,0));
  let offset=0;
  for(const part of parts){output.set(part,offset);offset+=part.length;}
  return output;
}

function varint(bytes,state){
  let value=0, multiplier=1, byte;
  do{
    if(state.position>=bytes.length)throw Error('Unerwartetes Ende.');
    byte=bytes[state.position++];
    value+=(byte&0x7f)*multiplier;multiplier*=128;
  }while(byte&0x80);
  return value;
}

// Felder einer Protobuf-Nachricht: [{field, wire, value}] (value: Zahl oder Bytes).
function fields(bytes){
  const state={position:0}, result=[];
  while(state.position<bytes.length){
    const key=varint(bytes,state), field=Math.floor(key/8), wire=key&7;
    if(wire===0)result.push({field,wire,value:varint(bytes,state)});
    else if(wire===1){state.position+=8;}
    else if(wire===2){const length=varint(bytes,state);result.push({field,wire,value:bytes.subarray(state.position,state.position+length)});state.position+=length;}
    else if(wire===5){state.position+=4;}
    else throw Error('Unbekannter Protobuf-Typ.');
  }
  return result;
}

// Alle Nachrichten einer .iwa-Datei mit ihrem Typ.
function messages(bytes){
  const stream=iwaStream(bytes), result=[], state={position:0};
  while(state.position<stream.length){
    const infoLength=varint(stream,state);
    const info=fields(stream.subarray(state.position,state.position+infoLength));
    state.position+=infoLength;
    for(const entry of info.filter(item=>item.field===2&&item.wire===2)){
      const message=fields(entry.value);
      const type=message.find(item=>item.field===1)?.value, length=message.find(item=>item.field===3)?.value??0;
      result.push({type,bytes:stream.subarray(state.position,state.position+length)});
      state.position+=length;
    }
  }
  return result;
}

const decoder=new TextDecoder('utf-8');
const clean=text=>text.replace(/\uFFFC/g,'').replace(/[\u2028\u2029\r]/g,'\n').replace(/\n{3,}/g,'\n\n').trim();

// Text eines Pages-Dokuments (Zip-Datei). Liefert '' wenn nichts gefunden.
export function pagesText(bytes){
  const files=unzipSync(bytes instanceof Uint8Array?bytes:new Uint8Array(bytes));
  // Pages 5 und neuer: Index/Document.iwa direkt oder in Index.zip.
  let index=files;
  if(!files['Index/Document.iwa']&&files['Index.zip'])index=unzipSync(files['Index.zip']);
  const document=index['Index/Document.iwa'];
  if(document){
    const texts=messages(document).filter(message=>message.type===storageArchive).map(message=>
      fields(message.bytes).filter(item=>item.field===3&&item.wire===2).map(item=>decoder.decode(item.value)).join(''))
      .map(clean).filter(Boolean);
    // Der Fließtext ist die längste Textspeicherung; Textfelder folgen danach.
    return texts.sort((a,b)=>b.length-a.length).join('\n\n');
  }
  // Pages '09: index.xml oder index.xml.gz.
  const xml=files['index.xml']?strFromU8(files['index.xml']):files['index.xml.gz']?strFromU8(gunzipSync(files['index.xml.gz'])):null;
  if(!xml)return '';
  const body=xml.match(/<sf:text-body[\s\S]*?<\/sf:text-body>/)?.[0]||xml;
  return clean([...body.matchAll(/<sf:p\b[^>]*>([\s\S]*?)<\/sf:p>/g)].map(([,inner])=>decodeXml(inner
    .replace(/<sf:tab\/>/g,'\t').replace(/<sf:(?:br|lnbr)\/>/g,'\n').replace(/<[^>]+>/g,''))).join('\n'));
}

export function decodeXml(text){
  return text.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi,(match,entity)=>({lt:'<',gt:'>',amp:'&',quot:'"',apos:"'"})[entity.toLowerCase()]??
    String.fromCodePoint(entity[1].toLowerCase()==='x'?parseInt(entity.slice(2),16):Number(entity.slice(1))));
}

// Fotos aus dem Import von Patientenordnern für die Sitzungsfotos
// (ARCHITEKTUR.md, Abschnitt 4): einheitlich als JPEG, richtig gedreht,
// höchstens 3000 Pixel, ohne Metadaten (also auch ohne GPS-Position).
import sharp from 'sharp';
import {isPhotoFile} from './patient-import.js';

export const isPhoto=isPhotoFile;

// Aufnahmetag aus den EXIF-Daten (JPEG und HEIC speichern ihn als Text
// „JJJJ:MM:TT hh:mm:ss“). Der früheste gültige Wert ist das Aufnahmedatum.
export function photoDate(bytes,today){
  const head=Buffer.from(bytes.buffer,bytes.byteOffset,Math.min(bytes.length,512*1024)).toString('latin1');
  const dates=[...head.matchAll(/(\d{4}):(\d{2}):(\d{2}) \d{2}:\d{2}:\d{2}/g)].map(([,year,month,day])=>year+'-'+month+'-'+day)
    .filter(date=>date>='1990-01-01'&&date<=today&&!isNaN(Date.parse(date)));
  return dates.sort()[0]||null;
}

export async function galleryPhoto(name,bytes){
  let input=bytes;
  if(/\.hei[cf]$/i.test(name)){
    try{input=Buffer.from(await (await import('heic-convert')).default({buffer:bytes,format:'JPEG',quality:0.92}));}
    catch{/* AVIF in .heif: sharp versuchen */}
  }
  const output=await sharp(input,{failOn:'none',limitInputPixels:150_000_000}).rotate()
    .resize(3000,3000,{fit:'inside',withoutEnlargement:true}).flatten({background:'#ffffff'}).jpeg({quality:85,mozjpeg:true}).toBuffer();
  if(output.length>5*1024*1024)throw Error('Foto zu groß.');
  return {mime:'image/jpeg',bytes:output};
}

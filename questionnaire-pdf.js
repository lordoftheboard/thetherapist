import {readFile} from 'node:fs/promises';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';

function formatAnswer(question,value){
  if(question.type==='image') return question.images.map(image=>{
    const count=value.filter(point=>point.image===image.id).length;
    return count?image.label+' ('+count+' '+(count===1?'Markierung':'Markierungen')+')':'';
  }).filter(Boolean).join(', ');
  return Array.isArray(value)?value.join(', '):value;
}

export function documentedAnswers(template,answers){
  return template.questions.filter(question=>Object.hasOwn(answers,question.id)).map(question=>({
    label:question.label,text:formatAnswer(question,answers[question.id])
  }));
}

async function annotatedImage(bytes,points){
  const {data,info}=await sharp(bytes,{limitInputPixels:20_000_000})
    .rotate().resize({width:1400,height:1400,fit:'inside',withoutEnlargement:true})
    .png().toBuffer({resolveWithObject:true});
  const {width,height}=info;
  const radius=Math.max(5,Math.round(Math.min(width,height)*.019));
  const dots=points.map(point=>`<circle cx="${Math.max(radius,Math.min(width-radius,point.x*width))}" cy="${Math.max(radius,Math.min(height-radius,point.y*height))}" r="${radius}" fill="#b41851" stroke="white" stroke-width="2"/>`).join('');
  const overlay=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${dots}</svg>`);
  return sharp(data).composite([{input:overlay}]).png().toBuffer();
}

async function makePainImages(template,answers,loadImage){
  const attachments=[];
  for(const question of template.questions){
    if(question.type!=='image'||!answers[question.id])continue;
    for(const image of question.images){
      const points=answers[question.id].filter(point=>point.image===image.id);
      if(!points.length)continue;
      const bytes=image.id==='body-reference'
        ?await readFile(new URL('./public/questionnaire/body-reference.png',import.meta.url))
        :loadImage(image.id)?.bytes;
      if(!bytes)throw Error('Das markierte Bild ist nicht mehr verfügbar.');
      attachments.push({label:'Schmerzbild · '+image.label,mime:'image/png',bytes:await annotatedImage(bytes,points)});
    }
  }
  return attachments;
}

function renderPdf({template,rows,images,signature,created,patientName,source,edition}){
  return new Promise((resolve,reject)=>{
    const doc=new PDFDocument({size:'A4',margin:48,info:{Title:template.title+' – '+edition}});
    const chunks=[];
    doc.on('data',chunk=>chunks.push(chunk));
    doc.on('end',()=>resolve(Buffer.concat(chunks)));
    doc.on('error',reject);
    try{
      const width=doc.page.width-96;
      const ensureSpace=height=>{
        if(doc.y+height>doc.page.height-48)doc.addPage();
      };
      const date=new Intl.DateTimeFormat('de-DE',{dateStyle:'long',timeStyle:'short',timeZone:'Europe/Berlin'}).format(created);
      doc.font('Helvetica-Bold').fontSize(20).text(template.title);
      doc.moveDown(.3).font('Helvetica-Bold').fontSize(11).text(edition);
      doc.moveDown(.5).font('Helvetica').fontSize(11).text('Patient/in: '+patientName);
      doc.text('Erfasst am '+date+' Uhr · '+(source==='patient'?'Vom Patienten ausgefüllt':'In der Praxis ausgefüllt')).moveDown();
      if(!rows.length)doc.text('Keine Fragen beantwortet.').moveDown();
      for(const row of rows){
        ensureSpace(43);
        doc.font('Helvetica-Bold').fontSize(11).text(row.label);
        doc.font('Helvetica').fontSize(10).text(row.text).moveDown(.65);
      }
      for(const image of images){
        ensureSpace(260);
        doc.font('Helvetica-Bold').fontSize(11).text(image.label).moveDown(.35);
        doc.image(image.bytes,{fit:[width,205],align:'center'});
        doc.moveDown(.6);
      }
      ensureSpace(146);
      doc.font('Helvetica-Bold').fontSize(12).text('Unterschrift').moveDown(.35);
      const left=48,top=doc.y,signatureWidth=Math.min(width,380),height=108;
      doc.roundedRect(left,top,signatureWidth,height,5).strokeColor('#c2bccf').stroke();
      doc.save().lineWidth(1.7).lineCap('round').lineJoin('round').strokeColor('#292238');
      for(const stroke of signature){
        stroke.forEach((point,index)=>{
          const x=left+5+point.x*(signatureWidth-10),y=top+5+point.y*(height-10);
          if(index===0)doc.moveTo(x,y);
          else doc.lineTo(x,y);
        });
        doc.stroke();
      }
      doc.restore();
      doc.end();
    }catch(error){doc.destroy();reject(error);}
  });
}

export async function buildQuestionnaireAttachments({template,answers,rows,signature,created,patientName,source,loadImage}){
  const images=await makePainImages(template,answers,loadImage);
  const shared={template,images,signature,created,patientName,source};
  const allRows=template.questions.map(question=>({
    label:question.label,
    text:Object.hasOwn(answers,question.id)?formatAnswer(question,answers[question.id]):'Nicht beantwortet'
  }));
  const short=await renderPdf({...shared,rows,edition:'Kurzfassung'});
  const full=await renderPdf({...shared,rows:allRows,edition:'Langfassung'});
  return [
    {label:'Anamnese-Fragebogen – Kurzfassung.pdf',mime:'application/pdf',bytes:short},
    {label:'Anamnese-Fragebogen – Langfassung.pdf',mime:'application/pdf',bytes:full},
    ...images
  ];
}

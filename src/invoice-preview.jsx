import React,{useEffect,useRef,useState} from 'react';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

export function InvoicePreview({url}){
  const [pdf,setPdf]=useState(null);
  const [page,setPage]=useState(1);
  const [error,setError]=useState(false);
  useEffect(()=>{
    let active=true;
    let loading;
    const load=async()=>{
      try{
        const {getDocument,GlobalWorkerOptions}=await import('pdfjs-dist/legacy/build/pdf.mjs');
        if(!active)return;
        GlobalWorkerOptions.workerSrc=pdfWorkerUrl;
        loading=getDocument({url});
        const document=await loading.promise;
        if(active)setPdf(document);
      }catch{if(active)setError(true);}
    };
    load();
    return ()=>{active=false;loading?.destroy().catch(()=>{});};
  },[url]);
  const failure=<p role="alert">Die PDF-Vorschau konnte nicht geladen werden. <a href={url} target="_blank" rel="noreferrer">PDF separat öffnen</a></p>;
  if(error)return failure;
  if(!pdf)return <p role="status">PDF wird geladen …</p>;
  return <section aria-label="PDF-Vorschau">
    {pdf.numPages>1&&<div className="invoicePdfNavigation">
      <button type="button" className="outline small" disabled={page===1} onClick={()=>setPage(value=>value-1)}>Zurück</button>
      <span aria-live="polite">Seite {page} von {pdf.numPages}</span>
      <button type="button" className="outline small" disabled={page===pdf.numPages} onClick={()=>setPage(value=>value+1)}>Weiter</button>
    </div>}
    <InvoicePage key={page} pdf={pdf} page={page} failure={failure}/>
  </section>;
}

function InvoicePage({pdf,page,failure}){
  const surface=useRef(null);
  const [width,setWidth]=useState(0);
  const [loaded,setLoaded]=useState(false);
  const [error,setError]=useState(false);
  const [text,setText]=useState('');
  useEffect(()=>{
    const observer=new ResizeObserver(([entry])=>setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(surface.current);
    return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    if(width<=0)return;
    const container=surface.current;
    let active=true;
    let rendering;
    const draw=async()=>{
      try{
        const sheet=await pdf.getPage(page);
        if(!active)return;
        const scale=width/sheet.getViewport({scale:1}).width;
        const viewport=sheet.getViewport({scale:scale*Math.min(window.devicePixelRatio||1,3)});
        const canvas=document.createElement('canvas');
        canvas.width=Math.ceil(viewport.width);
        canvas.height=Math.ceil(viewport.height);
        canvas.setAttribute('aria-hidden','true');
        rendering=sheet.render({canvas,viewport});
        const [,content]=await Promise.all([rendering.promise,sheet.getTextContent()]);
        if(!active)return;
        container.replaceChildren(canvas);
        setText(content.items.map(item=>item.str+(item.hasEOL?'\n':' ')).join(''));
        setLoaded(true);
      }catch{if(active)setError(true);}
    };
    draw();
    return ()=>{active=false;rendering?.cancel();};
  },[pdf,page,width]);
  return <>
    {error?failure:!loaded&&<p role="status">Seite wird geladen …</p>}
    <div ref={surface} className="invoicePdfPage"/>
    {text&&<div className="invoicePdfText">{text}</div>}
  </>;
}

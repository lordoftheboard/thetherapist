import React,{useRef} from 'react';

export function SignaturePad({strokes,onChange,disabled=false,readOnly=false}){
  const pointer=useRef(null);
  function point(event){
    const bounds=event.currentTarget.getBoundingClientRect();
    const clamp=value=>Math.min(1,Math.max(0,value));
    return {x:clamp((event.clientX-bounds.left)/bounds.width),y:clamp((event.clientY-bounds.top)/bounds.height)};
  }
  function finish(event){
    if(pointer.current===event.pointerId)pointer.current=null;
  }
  return <div className="signaturePad">
    <svg className="signatureSurface" viewBox="0 0 600 170" preserveAspectRatio="none" role="img" aria-label="Unterschriftsfeld"
      onPointerDown={event=>{
        if(readOnly||disabled||event.button!==0||pointer.current!==null||strokes.length>=60||strokes.reduce((size,stroke)=>size+stroke.length,0)>=4000)return;
        pointer.current=event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        const first=point(event);
        onChange(previous=>[...previous,[first]]);
      }}
      onPointerMove={event=>{
        if(readOnly||disabled||pointer.current!==event.pointerId)return;
        const next=point(event);
        onChange(previous=>{
          const stroke=previous.at(-1),last=stroke?.at(-1);
          if(!last||Math.hypot(next.x-last.x,next.y-last.y)<.002||previous.reduce((size,line)=>size+line.length,0)>=4000)return previous;
          return [...previous.slice(0,-1),[...stroke,next]];
        });
      }}
      onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
      {strokes.map((stroke,index)=><polyline key={index} points={stroke.map(({x,y})=>x*600+','+y*170).join(' ')}
        fill="none" stroke="#262137" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>)}
    </svg>
    {!readOnly&&<button type="button" className="outline small" disabled={disabled||!strokes.length} onClick={()=>{pointer.current=null;onChange([]);}}>Unterschrift löschen</button>}
  </div>;
}

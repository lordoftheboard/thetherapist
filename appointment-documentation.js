const practiceClock=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Europe/Berlin',dateStyle:'short',timeStyle:'short'
});
const minute=60_000;
// Compare the wall-clock times stored in the practice's calendar and session records.
const localTime=(date,time)=>Date.parse(date+'T'+time+':00Z');
const groupKey=item=>item.patient+'|'+item.date;

export function appointmentsWithoutProtocol(appointments,sessions,now=new Date()){
  const [date,time]=practiceClock.format(now).split(' ');
  const current=localTime(date,time);
  const groups=new Map();
  for(const appointment of appointments){
    if(appointment.status==='Abgesagt'||appointment.date>date)continue;
    const start=localTime(appointment.date,appointment.time);
    if(!Number.isFinite(start))continue;
    const key=groupKey(appointment);
    if(!groups.has(key))groups.set(key,{appointments:[],sessions:[]});
    groups.get(key).appointments.push({appointment,start,end:start+appointment.duration*minute});
  }
  for(const session of sessions){
    if(session.kind==='session'&&!session.planned)groups.get(groupKey(session))?.sessions.push(session);
  }
  const missing=[];
  for(const group of groups.values()){
    const candidates=[];
    for(const session of group.sessions){
      const recorded=localTime(session.date,session.time);
      if(!session.time){
        if(group.appointments.length===1)candidates.push({slot:group.appointments[0],session,distance:Infinity});
        continue;
      }
      for(const slot of group.appointments){
        if(slot.start<=current&&recorded>=slot.start-8*minute&&recorded<=slot.end+8*minute){
          candidates.push({slot,session,distance:Math.abs(slot.start-recorded)});
        }
      }
    }
    const documented=new Set();
    const used=new Set();
    for(const {slot,session} of candidates.sort((a,b)=>a.distance-b.distance)){
      if(documented.has(slot)||used.has(session))continue;
      documented.add(slot);
      used.add(session);
    }
    for(const slot of group.appointments){
      if(slot.end<=current&&!documented.has(slot))missing.push(slot);
    }
  }
  return missing.sort((a,b)=>b.start-a.start).map(slot=>slot.appointment);
}

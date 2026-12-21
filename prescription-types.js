export const prescriptionTypes={
  physio:'Physiotherapie',
  neuro:'Neurophysiologische Therapie',
  neuropsychology:'Neuropsychologische Behandlung'
};

export const selectablePrescriptionTypes=['physio','neuro'];

// Bei älteren Verordnungen mit nur einer Position bestand keine Typbindung.
export function prescriptionService(services,therapy,selected){
  if(selected)return services.find(service=>service.therapy===selected);
  if(services.length===1)return services[0];
  return services.find(service=>service.therapy===(therapy||'physio'));
}

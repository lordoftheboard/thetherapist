export const profileFields=[
  {key:'name',label:'Vollständiger Name',input:'text',autoComplete:'name',maxLength:150},
  {key:'phone',label:'Telefonnummer',input:'tel',autoComplete:'tel',maxLength:50},
  {key:'email',label:'E-Mail-Adresse',input:'email',autoComplete:'email',maxLength:254},
  {key:'street',label:'Straße und Hausnummer',input:'text',autoComplete:'street-address',maxLength:160},
  {key:'postcode',label:'Postleitzahl',input:'text',autoComplete:'postal-code',maxLength:20},
  {key:'city',label:'Ort',input:'text',autoComplete:'address-level2',maxLength:100},
  {key:'country',label:'Land',input:'text',autoComplete:'country-name',maxLength:100},
  {key:'birth',label:'Geburtsdatum',input:'date',autoComplete:'bday',maxLength:10}
].map(field=>({...field,id:'profile-'+field.key,type:'text',required:true}));

const legacyNames={
  name:['name','vollständiger name','vor- und nachname','vorname und nachname'],
  phone:['telefon','telefonnummer','handynummer'],
  email:['email','e-mail','e-mail-adresse','email-adresse'],
  address:['adresse','anschrift'],
  street:['straße und hausnummer','straße, hausnummer','straße'],
  postcode:['postleitzahl','plz'],
  city:['ort','wohnort'],
  country:['land'],
  birth:['geburtsdatum','geboren am']
};

export function legacyProfileKey(question){
  if(question.type!=='text'||typeof question.label!=='string')return undefined;
  const label=question.label.trim().toLocaleLowerCase('de').replace(/[:?]+$/,'').trim();
  return Object.keys(legacyNames).find(key=>legacyNames[key].includes(label));
}

export function isProfileQuestion(question){
  return profileFields.some(field=>field.id===question.id)||!!legacyProfileKey(question);
}

export const questionnaireDate=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format();

// Rollen und Berechtigungen. Der Server prüft sie bei jeder Anfrage
// (siehe permissionFor in server.js); die Oberfläche blendet nur aus.

export const roles={
  owner:{label:'Praxisleitung',permissions:['patients','clinical','billing','settings','users']},
  therapist:{label:'Therapeut/in',permissions:['patients','clinical','billing']},
  office:{label:'Verwaltung',permissions:['patients','billing']}
};

export const permissionLabels={
  patients:'Patientenstammdaten, Termine und Patientenfotos',
  clinical:'Verlauf, Befunde, Anamnese, Fragebögen, Scans und Behandlungsfotos',
  billing:'Rechnungen, Zahlungseingänge und Mail-Ausgang',
  settings:'Praxiseinstellungen, Tarife, Praxiskonten und Fragebogenvorlage',
  users:'Benutzerverwaltung und Zugriffsprotokoll'
};

export const isRole=role=>Object.hasOwn(roles,role);
export const can=(role,permission)=>Boolean(roles[role]?.permissions.includes(permission));

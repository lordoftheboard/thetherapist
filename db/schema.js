// Einstufung jeder Spalte für die Feldverschlüsselung (siehe ARCHITEKTUR.md, Abschnitt 4).
//
//   structure – IDs, Fremdschlüssel, Zeitstempel, Status, Revisionen, Beträge.
//               Bleibt Klartext, weil Datenbank und Server damit arbeiten.
//   general   – Einstellungen und Vorlagen ohne Patientenbezug. Klartext.
//   sensitive – Patientenbezogene Inhalte. Werden in Phase 4 verschlüsselt.
//
// test/schema.test.js prüft, dass jede Spalte jeder Tabelle hier eingestuft ist.
// Eine neue Spalte ohne Einstufung lässt den Test fehlschlagen.

const S='structure', G='general', X='sensitive';

export const tenantColumns={
  patients:{id:S,revision:S,name:X,email:X,phone:X,birth:X,sms:S,iban:X,street:X,postcode:X,city:X,country:X,
    email_consent_address:X,email_alternate:X,date:S,legacy:X},
  appointments:{id:S,revision:S,patient:S,date:S,time:S,duration:S,title:X,sms:S,notes:X,cancelled:S,house_visit:S,legacy:X},
  findings:{id:S,revision:S,patient:S,kind:S,title:X,date:S,time:S,duration:S,therapy:X,house_visit:S,planned:S,notes:X,created:S,legacy:X},
  invoices:{id:S,revision:S,patient:S,title:X,date:S,amount_cents:S,status:S,number:S,position_mode:S,credit_for:S,
    reference_number:S,cancelled_on:S,legacy:X},
  invoice_sessions:{invoice:S,position:S,session:S},
  invoice_positions:{invoice:S,position:S,session:S,date:S,duration:S,therapy:X,price_cents:S,house_cents:S},
  invoice_sequences:{year:S,last:S},
  invoice_documents:{id:S,presentation:X},

  photos:{patient:S,mime:S,bytes:X},
  session_photos:{id:S,type:S,entry:S,mime:S,bytes:X},
  anamnesis_scans:{photo:S,status:S,text:X},
  shipments:{appointment:S,status:S},
  // Achtung: Unter dem Schlüssel 'google' liegt ein OAuth-Token. Es zieht in
  // Phase 4 in eine eigene, verschlüsselte Tabelle um.
  settings:{key:S,value:G},

  questionnaire_templates:{id:S,body:G},
  questionnaire_images:{id:S,mime:S,bytes:G},
  questionnaire_invitations:{id:S,patient:S,template:G,expires:S,used:S},
  questionnaire_responses:{id:S,patient:S,finding:S,created:S,source:S,template:G,answers:X,signature:X},
  questionnaire_attachments:{photo:S,label:G},

  bank_accounts:{id:S,label:G,bank:G,iban:G},
  // Der Betrag steckt heute im verschlüsselten body und wird per json_extract
  // gefiltert. Vor Phase 4 als eigene Strukturspalte herausziehen.
  bank_bookings:{account:S,fingerprint:S,occurrence:S,date:S,body:X},
  bank_patient_assignments:{account:S,fingerprint:S,occurrence:S,patient:S},
  bank_receipt_assignments:{account:S,fingerprint:S,occurrence:S,invoice:S},
  bank_session_assignments:{account:S,fingerprint:S,occurrence:S,session:S},
  bank_prepayments:{account:S,fingerprint:S,occurrence:S,invoice:S},

  billing_rates:{id:S,therapy:G,duration:G,starts:G,cents:G},

  // Nur IDs, Routen und Status. user_name ist der Name von Praxispersonal.
  audit_log:{id:S,at:S,user:S,user_name:G,role:S,method:S,route:S,target:S,status:S},

  sent_mail:{id:S,invoice:S,number:S,recipient:X,subject:X,body:X,sentAt:S,filename:X,pdf:X},
  mail_delivery:{id:S,sender:G,mode:S,state:S}
};

export const registryColumns={
  accounts:{id:S,slug:S,name:G,demo:S},
  // Das TOTP-Geheimnis ist ein Anmeldegeheimnis und wird in Phase 4 mit
  // einem Schlüssel des Servers verschlüsselt.
  users:{id:S,tenant:S,username:S,display_name:G,role:S,salt:S,hash:S,must_change_password:S,
    totp_secret:X,totp_pending:X,totp_last:S,active:S,created:S},
  sessions:{token:S,user:S,expires:S},
  questionnaire_tokens:{id:S,tenant:S,expires:S}
};

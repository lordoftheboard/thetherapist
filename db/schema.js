// Einstufung jeder Spalte für die Feldverschlüsselung (siehe ARCHITEKTUR.md, Abschnitt 4).
//
//   structure – IDs, Fremdschlüssel, Zeitstempel, Status, Revisionen, Beträge.
//               Bleibt Klartext, weil Datenbank und Server damit arbeiten.
//   general   – Einstellungen und Vorlagen ohne Patientenbezug. Klartext.
//   sensitive – Patientenbezogene Inhalte. Im Modus aead verschlüsselt.
//   dispatch  – Patientendaten, die bewusst Klartext bleiben, weil
//               Hintergrundaufgaben sie ohne entsperrte Praxis brauchen.
//   token     – Mit einem Schlüssel aus einem Link verschlüsselt, den nur der
//               Empfänger kennt. Unabhängig vom Modus der Praxis.
//
// test/schema.test.js prüft, dass jede Spalte jeder Tabelle hier eingestuft ist.
// Eine neue Spalte ohne Einstufung lässt den Test fehlschlagen.

const S='structure', G='general', X='sensitive', D='dispatch', T='token';

export const tenantColumns={
  patients:{id:S,revision:S,name:X,email:X,phone:X,birth:X,sms:S,iban:X,street:X,postcode:X,city:X,country:X,
    email_consent_address:X,email_alternate:X,date:S,legacy:X,number:S},
  appointments:{id:S,revision:S,patient:S,date:S,time:S,duration:S,title:X,sms:S,notes:X,cancelled:S,house_visit:S,legacy:X},
  findings:{id:S,revision:S,patient:S,kind:S,title:X,date:S,time:S,duration:S,therapy:X,house_visit:S,free_of_charge:S,planned:S,prescription:S,prescription_service:X,notes:X,created:S,legacy:X},
  invoices:{id:S,revision:S,patient:S,title:X,date:S,amount_cents:S,status:S,number:S,position_mode:S,credit_for:S,
    reference_number:S,cancelled_on:S,prescription:S,edited_rows:X,footer_text:X,custom_payment_text:S,payment_terms:X,payment_iban:X,payment_reference:X,legacy:X},
  invoice_sessions:{invoice:S,position:S,session:S},
  invoice_positions:{invoice:S,position:S,session:S,date:S,duration:S,therapy:X,price_cents:S,house_cents:S,quantity:S,treatment_dates:X},
  invoice_sequences:{year:S,last:S},
  invoice_documents:{id:S,presentation:X},

  photos:{patient:S,mime:S,bytes:X},
  session_photos:{id:S,type:S,entry:S,mime:S,bytes:X,date:S},
  anamnesis_scans:{photo:S,status:S,text:X},
  shipments:{appointment:S,status:S},
  settings:{key:S,value:G},
  // Geheimnisse wie das Google-OAuth-Token.
  secrets:{name:S,value:X},
  // Versandaufträge für SMS-Erinnerungen. Die Rufnummer ist bewusst Klartext,
  // damit der Versand ohne entsperrten Praxisschlüssel läuft (ARCHITEKTUR.md, Abschnitt 5).
  sms_jobs:{appointment:S,phone:D},

  // Schlüsselverwaltung. Alle Schlüssel liegen hier nur verpackt.
  key_wraps:{holder:S,kind:S,salt:S,params:S,wrapped:S,created:S},
  practice_keys:{id:S,purpose:S,public:S,wrapped:S,created:S},
  inbox:{id:S,kind:S,created:S,body:X},

  questionnaire_templates:{id:S,body:G},
  questionnaire_images:{id:S,mime:S,bytes:G},
  questionnaire_invitations:{id:S,patient:S,template:G,expires:S,used:S},
  questionnaire_responses:{id:S,patient:S,finding:S,created:S,source:S,template:G,answers:X,signature:X},
  questionnaire_attachments:{photo:S,label:G},

  bank_accounts:{id:S,label:G,bank:G,iban:G},
  // fingerprint ist im Modus aead ein HMAC mit dem Indexschlüssel.
  bank_bookings:{account:S,fingerprint:S,occurrence:S,date:S,body:X,cents:S},
  bank_patient_assignments:{account:S,fingerprint:S,occurrence:S,patient:S},
  bank_receipt_assignments:{account:S,fingerprint:S,occurrence:S,invoice:S},
  bank_session_assignments:{account:S,fingerprint:S,occurrence:S,session:S},
  bank_prepayments:{account:S,fingerprint:S,occurrence:S,invoice:S},

  billing_rates:{id:S,therapy:G,duration:G,starts:G,cents:G},

  // Nur IDs, Routen und Status. user_name ist der Name von Praxispersonal.
  audit_log:{id:S,at:S,user:S,user_name:G,role:S,method:S,route:S,target:S,status:S},

  sent_mail:{id:S,invoice:S,number:S,recipient:X,subject:X,body:X,sentAt:S,filename:X,pdf:X,sent_pdf:X,download_url:X,delivery:S,protected:S},
  patient_secrets:{patient:S,pdf_password:X},
  downloads:{id:S,invoice:S,mail:S,filename:S,pdf:T,protected:S,created:S,expires:S,max_downloads:S,downloads:S},
  mail_delivery:{id:S,sender:G,mode:S,state:S},
  // message ist die Meldung des Anbieters (z. B. „Karte abgelehnt“).
  card_payments:{id:S,invoice:S,provider:S,external:S,details:S,cents:S,status:S,message:G,created:S,finished:S,user:S},

  // Dateien in der Patientenakte (z. B. aus dem Import von Patientenordnern).
  prescriptions:{id:S,patient:S,document:S,date:S,doctor:X,therapy:X,units:X,duration:X,house_visit:X,created:S},
  prescription_services:{prescription:S,position:S,therapy:X,units:X,duration:X,house_visit:X},
  patient_documents:{id:S,patient:S,name:X,mime:S,size:S,modified:S,created:S,import:S,sha256:X,bytes:X},
  imports:{id:S,created:S,user:S,user_name:G,undone:S},
  import_patients:{import:S,patient:S},
  import_findings:{finding:S,import:S,role:S},
  imported_photos:{photo:S,import:S,patient:S,sha256:X}
};

// Zeilenschlüssel der Tabellen mit sensiblen Spalten. Er geht als Kontext in
// die Verschlüsselung ein, damit Werte nicht zwischen Zeilen kopierbar sind.
export const rowKeys={
  patients:['id'],appointments:['id'],findings:['id'],invoices:['id'],
  invoice_positions:['invoice','position'],invoice_documents:['id'],
  photos:['patient'],session_photos:['id'],anamnesis_scans:['photo'],
  secrets:['name'],inbox:['id'],patient_secrets:['patient'],questionnaire_responses:['id'],
  bank_bookings:['account','fingerprint','occurrence'],sent_mail:['id'],
  prescriptions:['id'],prescription_services:['prescription','position'],patient_documents:['id'],imported_photos:['photo']
};

export const registryColumns={
  accounts:{id:S,slug:S,name:G,demo:S,mfa_required:S},
  // Das TOTP-Geheimnis ist ein Anmeldegeheimnis. Es wird mit dem Schlüssel
  // des Servers verschlüsselt (crypto/server-key.js), nicht mit dem
  // Praxisschlüssel, weil es vor dem Entsperren gebraucht wird.
  users:{id:S,tenant:S,username:S,display_name:G,role:S,salt:S,hash:S,must_change_password:S,
    totp_secret:X,totp_pending:X,totp_last:S,active:S,created:S},
  sessions:{token:S,user:S,expires:S},
  questionnaire_tokens:{id:S,tenant:S,expires:S},
  download_tokens:{id:S,tenant:S,expires:S}
};

const text=(id,label)=>({id,label,type:'text'});
const choice=(id,label,options,type='multiple')=>({id,label,options,type});
const standardFactors=['Bewegung','Stehen','Liegen','Sitzen','Nachts','Morgens'];
export const defaultQuestionnaire={
  version:'initial',
  title:'Anamnese-Fragebogen – Physiotherapie',
  introduction:'Bitte beantworte die Fragen, die auf dich zutreffen. Du kannst mehrere Beschwerdestellen markieren.',
  questions:[
    text('age','Alter'),
    text('doctor','Überweisende Ärztin oder überweisender Arzt'),
    text('occupation','Beruf'),
    text('hobbies','Hobbys und regelmäßige Aktivitäten'),
    text('reason','Aus welchem Anlass kommst du zur Behandlung?'),
    text('onset','Seit wann bestehen deine Beschwerden?'),
    choice('intensity','Wie stark sind deine Schmerzen aktuell? (0 = keine Schmerzen, 10 = stärkste vorstellbare Schmerzen)',Array.from({length:11},(_,n)=>String(n)),'single'),
    {id:'body',label:'Markiere den Ort deiner Beschwerden.',type:'image',images:[{id:'body-reference',label:'Körperansichten, Hände und Wirbelsäule'}]},
    choice('previous-treatment','Welche Untersuchungen oder Behandlungen wurden bereits durchgeführt?',['Röntgen','CT','MRT','Spritzen','Massage','Physiotherapie','Andere']),
    choice('course','Wie haben sich die Schmerzen seit dem ersten Auftreten verändert?',['Zugenommen','Abgenommen','Gleich geblieben'],'single'),
    choice('frequency','Wie oft sind die Schmerzen spürbar?',['Ständig','Zeitweise','Aktuell nicht'],'single'),
    choice('quality','Wie fühlt sich der Schmerz an?',['Stechend','Dumpf','Pochend','Krampfend','Ziehend','Kribbeln','Wärme oder Kälte','Schweregefühl','Brennend','Taubheit','Steifigkeit']),
    choice('worse','Wann werden die Beschwerden stärker?',[...standardFactors,'Bei Stress']),
    choice('better','Wann werden die Beschwerden besser?',[...standardFactors,'Bei Ablenkung']),
    text('trigger','Kannst du die Schmerzen gezielt auslösen? Wenn ja, wie?'),
    choice('provocation','Bei welchen Vorgängen treten Schmerzen auf?',['Husten','Niesen','Pressen','Einatmen','Schlucken']),
    choice('ent','Welche HNO-Beschwerden bestehen oder bestanden?',['Nasennebenhöhlenbeschwerden','Kieferhöhlenbeschwerden','Stirnhöhlenbeschwerden','Mittelohrbeschwerden','Ohrgeräusche','Laufende Nase','Schwerhörigkeit']),
    choice('dizziness','Wann tritt Schwindel auf?',['Ständig','Bei Lagewechsel','Manchmal','Abhängig vom Blutdruck']),
    choice('respiratory','Welche Beschwerden der Atemwege bestehen oder bestanden?',['Häufige Bronchitis','Lungenentzündung','Asthma','Allergische Atembeschwerden','Atemnot']),
    choice('circulation','Welche Herz-Kreislauf-Beschwerden bestehen oder bestanden?',['Bluthochdruck','Niedriger Blutdruck','Beklemmungen','Spürbare Herzschläge','Herzinfarkt','Herz-Kreislauf-Operation','Krampfadern','Gestaute Beine','Thrombosen','Embolien']),
    choice('digestion','Welche Verdauungsbeschwerden treffen zu?',['Blähungen, Völlegefühl oder Krämpfe','Verstopfung, Durchfall oder Blut im Stuhl','Sodbrennen','Nahrungsmittelallergie','Nahrungsmittelunverträglichkeit']),
    choice('urology','Welche urologischen Beschwerden treffen zu?',['Blasenentzündungen','Nierensteine','Reizblase','Ständiger Harndrang','Probleme beim Wasserlassen oder -halten','Prostatabeschwerden']),
    text('bladder-frequency','Falls zutreffend: Wie häufig treten Blasenentzündungen auf?'),
    choice('gynecology','Welche gynäkologischen Beschwerden oder Eingriffe treffen zu?',['Schmerzen vor oder während der Regel','Beschwerden beim Eisprung','Operation','Beschwerden in der Schwangerschaft']),
    text('births','Falls zutreffend: Gab es Geburten oder Fehlgeburten? Bitte Anzahl angeben.'),
    choice('illnesses','Welche Erkrankungen oder Beschwerden treffen zu?',['Schilddrüsenerkrankung','Tumorerkrankung','Diabetes','Infektanfälligkeit','Schlaganfall','Multiple Sklerose','Osteoporose','Rheuma','Bluterkrankheit']),
    text('other-illnesses','Welche weiteren Erkrankungen möchtest du angeben?'),
    text('surgery','Welche Operationen hattest du? Bitte nenne den ungefähren Zeitpunkt und die Körperstelle.'),
    text('injuries','Gab es Unfälle, Stürze oder Schleudertraumen? Bitte nenne, wenn möglich, den Zeitpunkt.'),
    choice('medications','Welche Medikamente nimmst du?',['Blutdruckmittel','Blutverdünner','Magensäurehemmende Mittel','Pille','Schmerzmittel','Andere']),
    text('medication-details','Welche weiteren Medikamente oder Einzelheiten möchtest du angeben?'),
    choice('general','Welche allgemeinen Beschwerden treffen zu?',['Schlafprobleme','Müdigkeit','Ruhelosigkeit','Nachtschweiß','Wiederholt leicht erhöhte Temperatur','Geschwollene oder schmerzhafte Lymphknoten'])
  ]
};

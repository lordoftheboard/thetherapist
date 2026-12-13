// Erkennung von Patientennamen aus Ordnernamen beim Import von
// Patientenordnern. Wird von Server und Oberfläche verwendet.
//
// Normalfall ist „Vorname Nachname“. Erkannt werden außerdem
// „Nachname, Vorname“ und „Nachname Vorname“ (über eine Liste häufiger
// Vornamen oder einen groß geschriebenen Nachnamen), Anreden und Titel sowie
// ein Geburtsdatum oder Geburtsjahr im Ordnernamen.

// Häufige Vornamen im deutschsprachigen Raum, klein geschrieben und ohne Akzente.
const firstNameList=`
aaron abdullah adam adele adelheid adrian adriana agnes ahmed ahmet aileen alan albert alberta albin aleksandar aleksandra alena alessandro alex alexa alexander alexandra alexandros alfons alfred alfreda ali alice alicia alina aline alisa alma alois aloisia amalia amelie amina amir amra ana anastasia andrea andreas andrej andrija angela angelika angelina anja anke ann anna anne annegret anneliese annemarie annette anni annika anselm anton antonia antonio arif armin arne arnold arthur astrid august augusta aurelia ayse aylin
barbara bastian beate beatrice beatrix bela ben benedikt benjamin bennet bernadette bernd bernhard berta bertha bettina bianca birgit bjoern blanka boris branka brigitta brigitte bruno burak
carina carl carla carlo carmen carolin carolina caroline catharina cecilia celina charlotte chiara christa christian christiane christina christine christoph christopher cindy clara claudia claudio clemens constanze cornelia corinna cristina
dagmar damian daniel daniela danijel danilo dario david dejan denis denise dennis diana dieter dietmar dietrich dimitri dina dirk dominik dominika doris dorothea dragan
ecaterina edda edeltraud edgar edith edmund eduard egon ekaterina elena eleonore elfriede elias elif elisa elisabeth elise elke ella ellen elmar elsa else elvira emil emilia emily emine emir emma emanuel engelbert enrico erich erik erika ernst ernestine erwin esra esther eugen eva evelin evelyn ewald
fabian fabienne fatima fatma felix ferdinand filip finn florian franz franziska frank freya frida frieda friederike friedrich fritz
gabi gabriel gabriela gabriele georg georgia gerald gerda gerhard gerlinde gernot gero gerrit gertraud gertrud gisela gitta goran gottfried greta gretl gudrun guenter guenther guido gustav
hakan halil hana hanna hannah hannelore hannes hans harald harry hasan hedwig heide heidemarie heidi heike heiko heinrich heinz helena helene helga helmut helmuth henri henrik henriette henry herbert hermann hermine hertha hilda hilde hildegard horst hubert hugo hulda huseyin
ida ilona ilse imke ines inge ingeborg ingo ingrid irene iris irma irmgard isabel isabell isabella isolde ivan ivana ivo
jacob jakob jan jana janina jasmin jasmina jelena jennifer jens jessica joachim jochen johann johanna johannes jonas jonathan josef josefa josefine joseph josephine judith julia julian juliane julius jurgen juergen justus jutta
kai karin karina karl karla karolina karoline kaspar katarina katharina kathrin katja katrin kemal kerstin kevin kilian kim klara klaus konrad konstantin kristina kurt
lara larissa laura lea leah lena leni leo leon leonard leonhard leonie leopold lili lilli lina linda lisa liselotte lorenz lotte louis louisa luca lucas lucia ludwig luis luisa lukas luise luka lydia
magdalena maja malte manfred manuel manuela marc marcel marco marcus margarete margareta margarethe margit margot maria mariana marianne marie marija marina mario marion marius mark marko markus marlene marta martha martin martina mathias mathilde matthias mattias max maximilian mehmet melanie melina melissa merve mia michael michaela michelle mila milan milena miriam mirjam mohamed mohammad moritz murat
nadine nadja natalie natalia natascha nathalie nele nico nicola nicolas nicole niklas nikola nikolaus nikolai nils nina noah nora norbert
olga oliver olivia oskar oswald otmar otto
pamela pascal patricia patrick paul paula pauline peter petra philipp philippa pia
rafael raimund rainer ralf ralph ramona raphael rebecca rebekka regina reinhard reinhold renate rene richard rita robert roberta robin roland rolf roman romana rosa rosalia rosemarie rosina rudolf ruth
sabine sabrina samuel sandra sara sarah sascha sebastian selina selma sergej silke silvia simon simone sofia sonja sophia sophie stefan stefanie stephan stephanie susanne svenja sven sylvia
tamara tanja tatjana teresa theo theodor theresa therese thomas thorsten tibor tim timo tina tobias tomas tomislav toni torsten traude traudl trude
ulla ulrich ulrike ursula ute uwe
valentin valentina valerie vanessa vera verena veronika vesna viktor viktoria vincent vinzenz viola
walburga walter waltraud waltraut wanda werner wilfried wilhelm wilhelmine willi willibald wolfgang
xaver yasemin yusuf yvonne zeynep zoe zoran
`.trim().split(/\s+/);
const firstNames=new Set(firstNameList);

const titleWords=new Set(['fr','frau','hr','herr','dr','mag','mmag','di','dipl','ing','prof','univ','med','msc','bsc','ma','ba','phd','mba','dkfm','ddr','dr med','fh']);

// Kleinbuchstaben ohne Akzente, ß als ss; für Vergleiche.
export function plain(text){
  return String(text||'').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/ß/g,'ss').toLowerCase();
}
const firstNamePart=token=>plain(token).split('-')[0].replace(/[^a-z]/g,'');
export const isFirstName=token=>firstNames.has(firstNamePart(token));

function titleCase(token){
  return token.split('-').map(part=>part?part[0].toLocaleUpperCase('de')+part.slice(1).toLocaleLowerCase('de'):part).join('-');
}

const fourDigitYear=(value,today)=>{
  const year=Number(value);
  if(value.length===4)return year;
  const current=today.getFullYear()%100;
  return year>current?1900+year:2000+year;
};

function isoDate(day,month,year){
  const date=new Date(Date.UTC(year,month-1,day));
  if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return '';
  return date.toISOString().slice(0,10);
}

// Liest einen Ordnernamen. Ergebnis:
//   name       erkannter Name in der Form „Vorname Nachname“
//   birth      Geburtsdatum (JJJJ-MM-TT), falls im Ordnernamen
//   birthYear  Geburtsjahr, falls im Ordnernamen
//   swapped    Vor- und Nachname wurden getauscht
//   uncertain  die Reihenfolge ließ sich nicht sicher erkennen
export function parseFolderName(folder,today=new Date()){
  let text=String(folder||'').normalize('NFC').replace(/[_]+/g,' ').replace(/\s+/g,' ').trim();
  let birth='',birthYear=null;
  // Geburtsdatum wie 17.2.1943, 17. 02. 43 oder 1943-02-17.
  const dotted=text.match(/(?:^|[\s(,])(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?=$|[\s),])/);
  const iso=text.match(/(?:^|[\s(,])(\d{4})-(\d{2})-(\d{2})(?=$|[\s),])/);
  if(dotted){
    const year=fourDigitYear(dotted[3],today);
    birth=isoDate(Number(dotted[1]),Number(dotted[2]),year);
    if(birth)birthYear=year;
    text=text.replace(dotted[0],' ');
  }else if(iso){
    birth=isoDate(Number(iso[3]),Number(iso[2]),Number(iso[1]));
    if(birth)birthYear=Number(iso[1]);
    text=text.replace(iso[0],' ');
  }
  if(!birth){
    const year=text.match(/(?:^|[\s(,])((?:19|20)\d{2})(?=$|[\s),])/);
    if(year){birthYear=Number(year[1]);text=text.replace(year[0],' ');}
  }
  // Leere Klammern und Reste von Datumsangaben entfernen.
  text=text.replace(/\(\s*\)|\[\s*\]/g,' ').replace(/[()[\]]/g,' ').replace(/\s+-\s+/g,' ').replace(/\s+/g,' ').replace(/^[\s,.-]+|[\s,.-]+$/g,'').trim();

  let swapped=false,uncertain=false,parts;
  const comma=text.indexOf(',');
  if(comma>0){
    const last=text.slice(0,comma),first=text.slice(comma+1);
    parts=[...clean(first),...clean(last)];
    swapped=clean(first).length>0;
  }else{
    parts=clean(text);
    if(parts.length>=2){
      const head=parts[0],tail=parts[parts.length-1];
      const upperHead=head.length>1&&head===head.toLocaleUpperCase('de')&&head!==head.toLocaleLowerCase('de');
      const upperTail=tail.length>1&&tail===tail.toLocaleUpperCase('de')&&tail!==tail.toLocaleLowerCase('de');
      if(isFirstName(head)&&!isFirstName(tail)){
        // Normalfall: Vorname Nachname.
      }else if(isFirstName(tail)&&!isFirstName(head)){
        // Nachname vorne: die Vornamen am Ende nach vorne holen.
        let start=parts.length-1;
        while(start>1&&isFirstName(parts[start-1]))start--;
        parts=[...parts.slice(start),...parts.slice(0,start)];
        swapped=true;
      }else if(upperHead&&!upperTail&&!parts.every(part=>part===part.toLocaleUpperCase('de'))){
        // „HUBER Anna“: groß geschriebener Nachname vorne.
        parts=[...parts.slice(1),head];
        swapped=true;
      }else if(!(isFirstName(head)&&isFirstName(tail)&&parts.length>2)){
        // Beide oder keiner ist ein bekannter Vorname: Normalfall annehmen.
        uncertain=!isFirstName(head)||isFirstName(tail);
      }
    }else uncertain=true;
  }
  // Durchgehend groß oder klein geschriebene Namen in übliche Schreibweise bringen.
  const name=parts.map(part=>part===part.toLocaleUpperCase('de')||part===part.toLocaleLowerCase('de')?titleCase(part):part).join(' ');
  return {folder:String(folder||''),name,birth,birthYear,swapped,uncertain};
}

function clean(text){
  return String(text).split(/\s+/).map(token=>token.replace(/^[.,;:]+|[,;:]+$/g,'')).filter(token=>{
    if(!token)return false;
    const bare=plain(token).replace(/\.$/,'').replace(/\./g,' ').trim();
    return !titleWords.has(bare)&&!/^\d+$/.test(token);
  });
}

// Vergleichsschlüssel: Namensteile ohne Akzente, Satzzeichen und Reihenfolge.
// Umschreibungen wie ue für ü zählen gleich („Mueller“ = „Müller“ = „Muller“).
export function nameKey(name){
  return plain(name).replace(/ae/g,'a').replace(/oe/g,'o').replace(/ue/g,'u')
    .replace(/[^a-z\s-]/g,' ').split(/[\s-]+/).filter(Boolean).sort().join(' ');
}

// Passende vorhandene Patienten zu einem erkannten Ordnernamen. Bei mehreren
// Treffern mit gleichem Namen entscheidet ein Geburtsdatum oder -jahr.
export function matchPatients(parsed,patients){
  const key=nameKey(parsed.name);
  if(!key)return [];
  let found=patients.filter(patient=>nameKey(patient.name)===key);
  if(found.length>1&&(parsed.birth||parsed.birthYear)){
    const narrowed=found.filter(patient=>parsed.birth?patient.birth===parsed.birth:String(patient.birth||'').startsWith(String(parsed.birthYear)));
    if(narrowed.length)found=narrowed;
  }
  return found;
}

// Systemdateien und Platzhalter, die nicht importiert werden.
// Liefert einen Grund oder null.
export function skipReason(fileName,size){
  const base=String(fileName).split('/').pop();
  if(/^(?:\.DS_Store|Thumbs\.db|desktop\.ini|Icon\r?)$/i.test(base)||base.startsWith('._'))return 'Systemdatei';
  if(/^\..+\.icloud$/i.test(base))return 'Nur in iCloud, nicht heruntergeladen';
  if(base.startsWith('~$')||base.startsWith('.~lock'))return 'Temporäre Datei';
  if(/\.(?:gdoc|gsheet|gslides|gdraw|gform|gmap|gsite|gjam)$/i.test(base))return 'Verknüpfung zu Google Docs ohne Inhalt';
  if(base.startsWith('.'))return 'Versteckte Datei';
  if(size===0)return 'Leere Datei';
  return null;
}

// Bilder kommen beim Import zu den Sitzungsfotos, alles andere zu den Dokumenten.
const photoExtensions=new Set(['jpg','jpeg','png','webp','gif','heic','heif','tif','tiff','bmp','avif']);
export const isPhotoFile=name=>photoExtensions.has(String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]);

export const maxDocumentBytes=50*1024*1024;

// SPDX-License-Identifier: GPL-3.0-only
// Short holiday names for small slots on a watch: at most 8 characters.
'use strict';

const MAX_LENGTH = 8;

// Common names, checked first. Anything else is cut down by rule.
const COMMON = [
  [/^chinese new year's eve/i, 'LNY Eve'], [/^new year's eve/i, 'NYE'],
  [/^new year's day/i, 'New Year'], [/^day after new year|^january 2nd/i, 'New Yr 2'],
  [/^christmas day/i, 'Xmas'], [/^christmas eve/i, 'Xmas Eve'], [/^boxing day/i, 'Boxing'],
  [/^(second|2nd) (day of christmas|christmas day)/i, 'Xmas 2'], [/^st\.? stephen/i, 'Stephen'],
  [/^orthodox christmas/i, 'Orth Xms'], [/^good friday|^orthodox good friday/i, 'Good Fri'],
  [/^easter monday|^orthodox easter monday/i, 'East Mon'], [/^easter saturday|^holy saturday/i, 'East Sat'],
  [/easter/i, 'Easter'], [/^maundy thursday/i, 'Holy Thu'], [/^ascension day/i, 'Ascensn'],
  [/^whit monday|^pentecost monday/i, 'Whit Mon'], [/^pentecost|^whit sunday/i, 'Pentecst'],
  [/^corpus christi/i, 'Corpus'], [/^assumption/i, 'Assumptn'], [/^all saints/i, 'Saints'],
  [/^immaculate conception/i, 'Immac Cn'], [/^epiphany/i, 'Epiphany'], [/^shrove monday/i, 'Shrove M'],
  [/^shrove tuesday/i, 'Shrove T'], [/^independence day/i, 'Indep.'],
  [/^national day/i, 'National'], [/^constitution day/i, 'Constitn'], [/^republic day/i, 'Republic'],
  [/^liberation day/i, 'Libertn'], [/^revolution day/i, 'Revolutn'], [/^victory day/i, 'Victory'],
  [/^international women|^women/i, "Women's"], [/^eid al.?fitr|^id el fitr/i, 'Eid Fitr'],
  [/^eid al.?adha|^id el kabir/i, 'Eid Adha'], [/^islamic new year/i, 'Islam NY'],
  [/^birthday of (the prophet )?muhammad/i, 'Mawlid'], [/^laylat al-mi/i, 'Isra'],
  [/^(chinese|lunar|korean|vietnamese) new year|^spring festival/i, 'Lunar NY'],
  [/^early may/i, 'May Bank'], [/^spring bank/i, 'Bank hol'], [/^summer bank/i, 'Bank hol'],
  [/^king.{0,3} birthday/i, 'King Bd'], [/^(queen|sovereign).{0,3} birthday/i, 'Royal Bd'], [/ anniversary day$/i, 'Annivers'],
  [/^christchurch show/i, 'Show Day'],
  [/^waitangi/i, 'Waitangi'], [/^thanksgiving/i, 'Thanksgv'], [/^day after thanksgiving/i, 'Thanks 2'],
  [/^washington/i, 'Washngtn'], [/^martin luther king/i, 'MLK Day'], [/^juneteenth/i, 'Junetnth'],
  [/^veterans/i, 'Veterans'], [/^canada day/i, 'Canada'], [/^st\.? patrick/i, 'Patrick'],
  [/^st\.? andrew/i, 'Andrew'], [/^st\.? david/i, 'David'], [/^st\.? george/i, 'George'],
  [/^bridge public holiday/i, 'Bridge'], [/^remembrance/i, 'Remembr.'], [/^armistice/i, 'Armistce'],
  [/^reformation/i, 'Reformtn'], [/^substitute/i, 'Substit.'],
];
// Days whose name has no word that fits or says enough by itself.
const BY_HAND = [
  [/^Foundation of/, 'Founding'], [/^City Birthday/, 'City Day'], [/^Primer viernes de Cuaresma/, 'Cuaresma'],
  [/Consciência/, 'Consciên'], [/O'Higgins$/, 'Higgins'],
  [/San Mart[ií]n$/, 'S Martín'], [/Belgrano$/, 'Belgrano'], [/Güemes$/, 'Güemes'], [/Lumumba$/, 'Lumumba'],
  [/Laurent Kabila$/, 'Kabila'], [/Upper Voltan/, 'Uprising'], [/death of Dessalines$/, 'Dessalin'],
  [/^Day before the Commemoration of the Assault/, 'Moncada'], [/Moncada garrison$/, 'Moncada'],
  [/^Celebration of the Birthday/, 'Royal Bd'], [/^Official Birthday of His Majesty King/, 'King Bd'],
  [/Crown Prince/, 'Royal Bd'], [/^King's Day|^Kings Day/, "King's"], [/^Day After Christmas/i, 'Xmas 2'],
  [/Martin Luther King|^Robert E\. Lee/, 'MLK Day'], [/^George Washington/, 'Washngtn'], [/^Day before Chinese/, 'LNY Eve'],
  [/second day of the Chinese/, 'Lunar 2'], [/third day of the Chinese/, 'Lunar 3'], [/^Commemoration of the deceased/, 'Souls'],
  [/Pope Leo/, 'Pope'], [/Vatican City$/, 'Vatican'], [/Stoutt$/, 'Stoutt'], [/Sobhuza$/, 'Sobhuza'], [/Bol[ií]var$/, 'Bolívar'],
  [/^Natalicio de/, 'Natalic.'], [/W\.H\. Lini/, 'Lini'], [/^First Monday of the Uast/, 'Uastyrdz'], [/^Republic of (\w+)/, 'Republic'], [/^Day following Vesak/, 'Vesak 2'], [/Vesak Full Moon/, 'Vesak'],
  [/Hong Kong Special Administrative/, 'HKSAR'], [/first day of January$/, 'New Year'],
  [/^The second day of Lunar/, 'Lunar 2'], [/^The third day of Lunar/, 'Lunar 3'], [/^The fourth day of Lunar/, 'Lunar 4'],
  [/^Birthday of the Buddha|following Birthday of the Buddha/i, 'Buddha'], [/following Good Friday$/, 'East Sat'],
  [/following Easter Monday$/, 'Easter'], [/Ching Ming/, 'ChngMing'], [/Tuen Ng/, 'Tuen Ng'],
  [/Chung Yeung/, 'Yeung'], [/following National Day$/, 'National'], [/following Labour Day$/, 'Labour'],
  [/Mid-Autumn/, 'MidAutmn'], [/weekday after Christmas/, 'Xmas 2'], [/^2nd day of the Labour/, 'Labour 2'],
  [/^2nd day of the New Year/, 'New Yr 2'], [/^Second New Year/, 'New Yr 2'], [/^January 3rd/, 'New Yr 3'],
  [/^2 Janvier/, 'New Yr 2'], [/^All Souls/, 'Souls'], [/^May Revolution|May Revolution$/, 'May Rev'],
  [/^First day of Ramadan/, 'Ramadan'], [/^Holyday for Fetr/, 'Eid Fitr'], [/^Id-Ul-Fitr/, 'Eid Fitr'],
  [/^Id-Ul-Alha/, 'Eid Adha'], [/Yom Kippur/, 'Y Kippur'], [/Sukkot/, 'Sukkot'], [/^Rosh Hashanah/, 'Rosh Hsh'],
  [/^Saints? Cyril/, 'Cyril'], [/^Saints Peter/, 'Peter'], [/^Our Lady/, 'Our Lady'], [/^Melbourne Cup/, 'Melb Cup'],
  [/^Eight Hours/, '8 Hours'], [/^Western Australia/, 'WA Day'], [/^Santa Cruz/, 'Sta Cruz'],
  [/^British Columbia/, 'BC Day'], [/^New Brunswick/, 'NB Day'], [/^Tourist Trophy/, 'TT Race'],
  [/^Coming of Age/, 'Coming/A'], [/^(First )?Monday in (\w+)/, 'Bank hol'], [/^Last Monday in October/, 'Bank hol'],
  [/^Public Holiday|^Bank Holiday|^National Holiday/i, 'Holiday'], [/^Orthodox New Year/, 'Orth NY'],
  [/^Orthodox Epiphany/, 'Epiphany'], [/^Mardi Gras/, 'Mardi G'], [/^Lundi Gras/, 'Lundi G'],
  [/^La Paz/, 'La Paz'], [/Universities' Day/, 'Flag'], [/GDR uprising/, 'Uprising'], [/^World Cup/, 'Bank hol'],
  [/^Late Summer Bank/, 'Bank hol'], [/^Laylat al-Qadr|^Lailat al-Qadr/, 'Qadr'], [/^Hari Raya Puasa/, 'Raya Pua'],
  [/^Hari Raya Haji/, 'Raya Haj'], [/^Hari Maulaud/, 'Maulaud'], [/^Carnival (Monday|Tuesday)/, 'Carnival'],
  [/João Pessoa$/, 'J Pessoa'], [/^Criação do (estado|Território)/i, 'Criação'], [/^Aniversário do estado/, 'Estado'],
  [/^Data magna/, 'Estado'], [/Zumbi/, 'Zumbi'], [/^Fundação da Cidade/, 'Goiás'], [/^Lançamento/, 'Goiânia'],
  [/^New Year's Holiday|^Jour de l'an/, 'New Year'], [/^New Caledonia/, 'Caledon.'], [/^Il Full Moon/, 'Il Poya'],
  [/^J\. J\. Robert/, 'Roberts'], [/Sovereign Prince/, 'Prince'], [/^Jour de l'Afrique/, 'Africa'],
  [/^V\.C Bird/, 'VC Bird'], [/^Guru Gobind/, 'Gobind'], [/^Guru Ghasidas/, 'Ghasidas'], [/^Eid-Ul-Fitr/, 'Eid Fitr'],
  [/^General Prayer/, 'Prayer'], [/^Great Prayer/, 'Prayer'], [/^Yang di/, 'Agong'], [/^Day of Race/, 'Race'],
  [/^Eid Ul Adha/, 'Eid Adha'], [/^Eid al-Ghadeer/, 'Ghadeer'],
  [/^Independen|^Indépendance|^Independência|^Day of Independence/i, 'Indep.'], [/Thanksgiving, Repentance/, 'Thanksgv'],
];
// Words in front of the part of a name that tells days apart, in the languages the source data uses.
const FILLER = new RegExp('^(' + [
  'a|al|an|and|ao|as|at|by|d|da|das|de|del|der|des|di|do|dos|du|e|el|en|et|for|from|i|il|in|into|l|la|las|le|les|los|o|of|on|os|the|to|y',
  'day|days|dia|día|jour|journée|journee|tag|festa|festival|fête|fiesta|feast|giorno|holiday|holidays|holyday|date|data',
  'public|national|nacional|nationale|international|internacional|official|civil|special|general|federal',
  'saint|saints|san|santa|santo|sant|são|st|sir|president|prime|minister|imam|prophet|king|queen|prince|princess|general',
  'anniversary|aniversário|aniversario|anniversaire|birthday|commemoration|commémoration|celebration|martyrdom|demise|death',
  'establishment|proclamation|adesão|criação|fundação|homenagem|memória|dedicatoria|festivo|alusivo|nossa|nuestra|senhora|señora|notre|dame',
  'first|second|third|fourth|1st|2nd|3rd|4th|before|after|following|additional|adicional|event|his|her|majesty',
].join('|') + ')$', 'i');

// A word that doesn't fit keeps its start and gets a full stop.
function cut(word) {
  return word.length <= MAX_LENGTH ? word : word.slice(0, MAX_LENGTH - 1).replace(/[^\p{L}\p{N}]$/u, '') + '.';
}

function shortName(fullName) {
  const name = fullName.replace(/ \((observed|from \d\d:\d\d)\)$/, '');
  if (/^labor\b/i.test(name)) return 'Labor';
  if (/^labour\b/i.test(name) && !/Vesak/.test(name)) return 'Labour';
  for (const [pattern, short] of BY_HAND) if (pattern.test(name)) return short;
  for (const [pattern, short] of COMMON) if (pattern.test(name)) return short;

  const words = name.replace(/\(.*?\)/g, ' ').split(/[\s,./]+/).filter(Boolean);
  while (words.length > 1 && FILLER.test(words[0])) words.shift();
  while (words.length > 1 && FILLER.test(words[words.length - 1])) words.pop();
  if (!words.length || FILLER.test(words[0])) return 'Holiday';
  for (let count = Math.min(words.length, 3); count > 1; count--) {
    const phrase = words.slice(0, count).join(' ');
    if (phrase.length <= MAX_LENGTH && !FILLER.test(words[count - 1])) return phrase;
  }
  const word = cut(words[0].replace(/['’′]s?$/, ''));
  return word[0].toUpperCase() + word.slice(1);
}

module.exports = { shortName };

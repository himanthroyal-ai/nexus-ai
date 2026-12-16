/**
 * Why a message may hold something worth remembering (ARCHITECTURE §9): the user asked for it,
 * said something lasting about themselves, or set a standing preference for answers.
 */
export type MemorySignal = 'asked' | 'about_me' | 'preference';

/** The user asks NEXUS to keep something. */
const ASKED: readonly RegExp[] = [
  /\b(?:remember|memori[sz]e)\b/i,
  /\b(?:don'?t|do not) forget\b/i,
  /\b(?:keep|bear) in mind\b/i,
  /\b(?:note|make a note) (?:that|of)\b/i,
  // "Make a note in your memory of…", "add this to your memory" (Phase 10): not a question.
  /\b(?:in|to|into) your memor(?:y|ies)\b(?![^?]*\?)/i,
  // "Save my deposit to memory", but not "save a file to memory" or "load it into memory".
  /\b(?:save|store|add|put|keep)\s+(?:this|that|these|my)\b[^.?!\n]{0,60}\b(?:to|in|into)\s+(?:my\s+)?memor(?:y|ies)\b/i,
  /\b(?:from now on|going forward|in (?:the )?future)\b/i,
  /\b(?:always|never) (?:answer|reply|respond|use|write|call|give|include|explain|show|format|keep|start|end|add|mention|say|speak|talk|suggest|recommend)\b/i,
];

/**
 * Lasting things the user says about themselves. The first-person patterns skip questions and
 * hypotheticals ("should I use…?", "if I am…"): the lookbehind at their start.
 */
const ABOUT_ME: readonly RegExp[] = [
  /\bmy name(?:'s| is)\b/i,
  /\bcall me\b/i,
  /(?<!\b(?:if|should|could|would|can|do|did|does|may|might|must|shall|will|when|how|where|why|what)\s+)\bi(?:'m| am) (?:an? (?!bit\b|little\b|lot\b|question\b)|from\b|based in\b|originally\b|vegetarian\b|vegan\b|allergic\b|lactose\b|learning\b|studying\b|working (?:as|at|on|for)\b|retired\b|married\b|single\b|divorced\b|pregnant\b|left-handed\b|colou?r ?blind\b|\d{1,3} (?:years? old|yo)\b)/i,
  /(?<!\b(?:if|should|could|would|can|do|did|does|may|might|must|shall|will|when|how|where|why|what)\s+)\bi (?:live|work|study|teach|grew up|was born|speak|use|prefer|like|love|enjoy|hate|dislike|own|drive|play|cook|run|swim|practi[cs]e|follow|support|can'?t (?:eat|drink|stand)|cannot (?:eat|drink)|(?:don'?t|do not) (?:eat|drink|like|use)|eat|drink)\b/i,
  /(?<!\b(?:if|should|could|would|can|do|did|does|may|might|must|shall|will|when|how|where|why|what)\s+)\bi(?:'ve| have) (?:been (?:working|living|learning|using|studying)|(?:a|an|two|three|four|\d+) (?!question\b|doubt\b|problem\b|issue\b|query\b|request\b|quick\b|small\b|follow\b|few\b|couple\b|minute\b|second\b|moment\b))/i,
  /\bmy (?:wife|husband|partner|spouse|son|daughter|kids?|children|baby|mother|mom|mum|father|dad|parents?|brother|sister|family|dog|cat|pet|job|work|company|employer|team|boss|role|profession|degree|major|favou?rite|birthday|hometown|city|country|native language|first language|goal|goals|diet)\b/i,
  // Plans and commitments: things to recall for a while.
  /(?<!\b(?:if|should|could|would|can|do|did|does|may|might|must|shall|will|when|how|where|why|what)\s+)\b(?:i(?:'m| am)|we(?:'re| are)) (?:going to (?!ask\b|need\b|try\b|have to\b)|moving\b|relocating\b|travell?ing\b|visiting\b|getting married\b|expecting\b|starting\b|joining\b|retiring\b)/i,
  /(?<!\b(?:if|should|could|would|can|do|did|does|may|might|must|shall|will|when|how|where|why|what)\s+)\b(?:i|we)(?:'ve| have)? (?:signed up|registered|enrolled|booked|been accepted|got (?:into|a job|married))\b/i,
  // Changes in their life, which may replace what was remembered.
  /(?<!\b(?:if|should|could|would|can|do|did|does|may|might|must|shall|will|when|how|where|why|what)\s+)\b(?:i|we)(?:'ve| have)? (?:just |recently )?(?:moved (?:to|from|into|out|back|abroad|away|house|home|in with)|relocated|switched (?:to|from)|changed (?:jobs?|careers?|teams?)|started (?:a new|my|working|learning|studying)|quit (?:my|smoking|drinking)|graduated|retired|stopped (?:eating|drinking|using))\b/i,
];

/** Standing preferences for how NEXUS answers. */
const PREFERENCE: readonly RegExp[] = [
  /\b(?:answer|reply|respond|write|explain|talk) (?:to me )?(?:in|with|using) (?:\w+ ){0,2}(?:english|hindi|tamil|telugu|kannada|marathi|bengali|gujarati|spanish|french|german|simple|plain|bullet|short|metric|imperial)\b/i,
  /\b(?:be|keep (?:it|answers|replies)) (?:more |less |very )?(?:brief|concise|short|detailed|formal|casual)\b/i,
  /\buse (?:metric|imperial|celsius|fahrenheit|british|american|indian|24-hour|12-hour)\b/i,
  /\bwhen you (?:show|write|give|answer|reply|explain|suggest|recommend)\b/i,
  // "Use TypeScript rather than JavaScript", but not a question about it.
  /\b(?:use|prefer|write|answer|reply)\b[^?]{1,40}\b(?:rather than|instead of)\b[^?]*$/i,
];

// ── Other languages (Phase 12, known issue 11) ─────────────────────────────────────────────
// Hindi (also written in Latin letters), Marathi, Bengali, Tamil, Telugu, Spanish, French, German
// and Portuguese: asking to remember, "from now on" and "always", a name, family, where one lives
// or works, diet and allergies, and how to answer. Scripts without spaces before their vowel
// signs take a stem ("याद रख" for याद रखना, याद रखो, याद रखें). Measured offline on labelled
// messages (`eval:signals`).

/** Not inside a longer word, in any script. */
const START = String.raw`(?<![\p{L}\p{M}])`;

const OTHER_ASKED: readonly RegExp[] = [
  /याद रख|(?:भूलना|भूलिए|भूलिएगा) (?:मत|नहीं)|मत भूलना|ध्यान (?:रख|में रख)|नोट कर (?:लो|लें|लीजिए|लेना|ले)|(?:^[\s\p{P}]*|[,।]\s*)(?:आगे से|अब से)(?!\s*(?:\d|[०-९]|एक|दो|तीन|चार|पाँच|पांच|दस|कुछ))/u,
  /\b(?:yaad|yad) (?:rakh|rakhna|rakho|rakhiye|rakhein)|\b(?:bhoolna|bhulna) mat\b|\bmat (?:bhoolna|bhulna)\b|\bdhyan (?:rakh|me rakh|mein rakh)|\bnote kar (?:lo|lena|lijiye|le|len)\b|(?:^[\s\p{P}]*|[,.]\s*)(?:aage|ab) se\b(?!\s*(?:\d|ek|do|teen|char|paanch|das|kuch)\b)/iu,
  /लक्षात ठेव|विसरू नको|यापुढे/u,
  /মনে রেখ|ভুলো না|ভুলবে না|এখন থেকে/u,
  /நினைவில் வை|நினைவு வை|மறக்காத|மறக்க வேண்டாம்|இனிமேல்/u,
  /గుర్తుంచుకో|గుర్తు పెట్టుకో|మర్చిపోకు|మరచిపోవద్దు|ఇక ?నుండి/u,
  new RegExp(
    `${START}(?:recu[ée]rda(?:me|lo|le)?(?![\\p{L}\\p{M}])|no olvides|ten en cuenta que|toma nota(?: de)? que|apunta que|a partir de ahora|` +
      `de ahora en adelante|siempre (?:resp[óo]ndeme|cont[ée]stame|escr[íi]beme|h[áa]blame))`,
    'iu',
  ),
  new RegExp(
    `${START}(?:souviens-toi|rappelle-toi|n['’]oublie pas|note que|garde en t[êe]te|retiens que|` +
      `d[ée]sormais|[àa] partir de maintenant|dor[ée]navant|toujours (?:r[ée]pond|utilis|[ée]cri))`,
    'iu',
  ),
  new RegExp(
    `${START}(?:merk dir|merke dir|vergiss nicht|denk daran|notier(?:e)? dir|ab jetzt|von jetzt an|ab sofort|` +
      `k[üu]nftig|immer (?:antwort|kurz))`,
    'iu',
  ),
  new RegExp(
    `${START}(?:lembre-se|lembra que|n[ãa]o (?:se )?esque[çc]a|anot[ea] (?:que|a[íi])|tenha em mente|` +
      `a partir de agora|de agora em diante|sempre (?:respond|use|escrev))`,
    'iu',
  ),
];

const OTHER_ABOUT_ME: readonly RegExp[] = [
  /मेरा नाम|मेरी (?:पत्नी|बीवी|बेटी|माँ|मां|बहन|शादी|नौकरी|कंपनी)|मेरा (?:बेटा|पति|भाई|परिवार|जन्मदिन|कुत्ता)|मेरे (?:पति|पिता|पापा|बच्चे|माता-पिता)|मैं .{0,40}(?:रहता|रहती|रहते|काम करता|काम करती|पढ़ता|पढ़ती|पढ़ाता|पढ़ाती)|मैं एक (?!सवाल|प्रश्न|बात|छोटा|मिनट)\S+|एलर्जी (?:है|हैं|हो)|(?:शाकाहारी|मांसाहारी|डायबिटिक|डायबिटीज़?) (?:हूँ|हूं|हैं|है)/u,
  /\bmera naam\b|\bmeri (?:wife|biwi|patni|beti|maa|mummy|behen|shaadi|job|company)\b|\bmera (?:beta|bhai|pati|husband|ghar|birthday)\b|\bmain\b.{0,40}\b(?:rehta|rehti|rahta|rahti|kaam karta|kaam karti|padhta|padhti)\b|\bmain \w+ se hoon\b|\bmain ek (?!sawal|sawaal|question|doubt|minute|baat)\w+|\b(?:vegetarian|vegan|allergic|diabetic) (?:hoon|hun|hu|hai|hain)\b|\bmujhe\b.{0,30}\ballergy\b/i,
  /माझं नाव|माझे नाव|माझा (?:मुलगा|नवरा|भाऊ|वाढदिवस)|माझी (?:बायको|मुलगी|आई|बहीण)|मी .{0,40}(?:राहतो|राहते|काम करतो|काम करते)|मी एक \S+/u,
  /আমার নাম|আমার (?:স্ত্রী|স্বামী|ছেলে|মেয়ে|মা|বাবা|ভাই|বোন|জন্মদিন)|আমি .{0,40}(?:থাকি|কাজ করি|পড়ি|পড়াই)|আমি একজন|নিরামিষ|অ্যালার্জি/u,
  /என் பெயர்|என் (?:மனைவி|கணவர்|மகன்|மகள்|அம்மா|அப்பா|பிறந்தநாள்)|நான் .{0,40}(?:வசிக்கிறேன்|வேலை செய்கிறேன்|படிக்கிறேன்)|நான் ஒரு|சைவம்|ஒவ்வாமை/u,
  /నా పేరు|నా (?:భార్య|భర్త|కొడుకు|కూతురు|అమ్మ|నాన్న|పుట్టినరోజు)|నేను .{0,40}(?:ఉంటాను|పని చేస్తాను|నివసిస్తున్నాను|చదువుతున్నాను)|అలర్జీ|శాకాహారి/u,
  new RegExp(
    `${START}(?:me llamo|mi nombre es|mis? (?:esposa|esposo|marido|mujer|hij[oa]s?|madre|padre|` +
      `herman[oa]s?|cumpleaños|perro|gato|trabajo)|vivo en|trabajo (?:como|en)|soy (?:de|un (?!poco)|una (?!poco)|` +
      `vegetarian|vegan|al[ée]rgic|diab[ée]tic|m[ée]dic|profesor|enfermer|ingenier|estudiante|` +
      `abogad)|tengo \\d+ años)`,
    'iu',
  ),
  new RegExp(
    `${START}(?:je m['’]appelle|mon nom est|mon (?:mari|fils|fr[èe]re|p[èe]re|chien|chat|travail|` +
      `anniversaire)|ma (?:femme|fille|m[èe]re|s[œo]e?ur)|j['’]habite|je vis [àa]|je travaille|` +
      `je suis (?:un (?!peu)|une |de |d['’]|originaire|v[ée]g[ée]tarien|v[ée]gan|allergique|diab[ée]tique|` +
      `infirmi|m[ée]decin|professeur|enseignant|ing[ée]nieur|[ée]tudiant|avocat|retrait[ée])|` +
      `j['’]ai \\d+ ans)`,
    'iu',
  ),
  new RegExp(
    `${START}(?:ich hei[ßs]e|mein name ist|meine (?:frau|tochter|mutter|schwester|familie)|` +
      `mein (?:mann|sohn|vater|bruder|hund|geburtstag)|ich wohne|ich lebe in|ich arbeite (?:als|bei|in)|` +
      `ich komme aus|ich bin (?:allergisch|vegetarier|veganer|diabetiker|\\d+ jahre))`,
    'iu',
  ),
  // German writes nouns with a capital: "Ich bin Lehrer" says who someone is, "ich bin müde" not.
  /(?<![\p{L}\p{M}])[Ii]ch bin (?:ein |eine )?\p{Lu}/u,
  new RegExp(
    `${START}(?:meu nome [ée]|me chamo|meu (?:marido|filho|pai|irm[ãa]o|anivers[áa]rio|cachorro|` +
      `trabalho)|minha (?:esposa|mulher|filha|m[ãa]e|irm[ãa])|moro em|vivo em|trabalho (?:como|em|na|no)|` +
      `sou (?:de|do|da|um (?!pouco)|uma (?!pouca)|vegetarian|vegan|al[ée]rgic|diab[ée]tic|professor|m[ée]dic|enfermeir|` +
      `engenheir|estudante|advogad)|tenho \\d+ anos)`,
    'iu',
  ),
];

const OTHER_PREFERENCE: readonly RegExp[] = [
  // "Always" alone is common ("why does it always crash?"): only with a word for answering.
  /हमेशा .{0,30}(?:जवाब|बात कर|लिख|बोल|समझा)|नेहमी .{0,30}(?:उत्तर|बोल|लिह)|সবসময় .{0,30}(?:উত্তর|বল|লেখ)|எப்போதும் .{0,30}(?:பதில்|பேசு|எழுது)|ఎప్పుడూ .{0,30}(?:సమాధానం|జవాబు|మాట్లాడు|రాయి)/u,
  /\bhamesha\b.{0,30}\b(?:jawab|baat|likh|bol|samjha)/i,
  /छोटे जवाब|छोटा जवाब|संक्षेप में|(?:हिंदी|हिन्दी|अंग्रेज़ी|अंग्रेजी) में (?:जवाब|बात)/u,
  /\b(?:hindi|english) (?:mein|me) (?:jawab|baat)|\bchhota jawab|\bshort (?:mein|me) (?:jawab|batao)/i,
  new RegExp(
    `${START}(?:resp[óo]ndeme|cont[ée]stame|responde en|s[ée] (?:breve|m[áa]s breve)|respuestas cortas)`,
    'iu',
  ),
  new RegExp(
    `${START}(?:r[ée]ponds(?:-moi)? (?:en|toujours|plus)|sois (?:bref|br[èe]ve)|r[ée]ponses courtes)`,
    'iu',
  ),
  new RegExp(`${START}(?:antworte (?:mir )?(?:immer|auf|kurz|ab)|kurze antworten)`, 'iu'),
  new RegExp(`${START}(?:responda (?:em|sempre|de forma)|seja breve|respostas curtas)`, 'iu'),
];

/** A hypothetical: "अगर मैं दिल्ली जाऊँ…", "Si yo fuera médico…", "Wenn ich…". */
const CONDITIONAL = new RegExp(
  `^[\\s\\p{P}]*(?:अगर|यदि|agar|jodi|যদি|si|wenn|falls|se)${String.raw`(?![\p{L}\p{M}])`}`,
  'iu',
);

/**
 * A quick look for something lasting in the user's message, so that most turns make no extra
 * model call. It errs towards yes: the extraction model then decides, and may find nothing.
 * Its patterns are English and, since Phase 12, the languages above; the evaluations
 * (`packages/eval`) measure what it misses.
 */
export function memorySignal(message: string): MemorySignal | null {
  if (ASKED.some((pattern) => pattern.test(message))) return 'asked';
  if (PREFERENCE.some((pattern) => pattern.test(message))) return 'preference';
  if (ABOUT_ME.some((pattern) => pattern.test(message))) return 'about_me';
  if (OTHER_ASKED.some((pattern) => pattern.test(message))) return 'asked';
  if (OTHER_PREFERENCE.some((pattern) => pattern.test(message))) return 'preference';
  if (!CONDITIONAL.test(message) && OTHER_ABOUT_ME.some((pattern) => pattern.test(message))) {
    return 'about_me';
  }
  return null;
}

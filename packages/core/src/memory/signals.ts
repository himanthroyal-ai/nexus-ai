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

/**
 * A quick look for something lasting in the user's message, so that most turns make no extra
 * model call. It errs towards yes: the extraction model then decides, and may find nothing.
 * Its patterns are English; the evaluation (`packages/eval`) measures what it misses.
 */
export function memorySignal(message: string): MemorySignal | null {
  if (ASKED.some((pattern) => pattern.test(message))) return 'asked';
  if (PREFERENCE.some((pattern) => pattern.test(message))) return 'preference';
  if (ABOUT_ME.some((pattern) => pattern.test(message))) return 'about_me';
  return null;
}

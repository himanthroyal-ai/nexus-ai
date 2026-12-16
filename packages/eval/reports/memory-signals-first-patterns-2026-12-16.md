# The memory quick check in other languages (first-patterns), 2026-12-16

Each message goes through the app's `memorySignal`, the check that decides whether a turn asks the memory model about it. A message worth remembering that it misses is never remembered on its own; one it lets through for nothing costs one small model call.

## Tuning set (`memory-signals.v1`)

The messages the patterns were written from.

| Language | Worth remembering, let through | Nothing lasting, let through anyway |
|---|---|---|
| hi | 4/4 (100.0%) | 0/3 (0.0%) |
| hi-Latn | 3/3 (100.0%) | 0/2 (0.0%) |
| mr | 2/2 (100.0%) | 0/1 (0.0%) |
| bn | 2/2 (100.0%) | 0/1 (0.0%) |
| ta | 2/2 (100.0%) | 0/1 (0.0%) |
| te | 2/2 (100.0%) | 0/1 (0.0%) |
| es | 3/3 (100.0%) | 0/2 (0.0%) |
| fr | 3/3 (100.0%) | 0/2 (0.0%) |
| de | 3/3 (100.0%) | 0/2 (0.0%) |
| pt | 2/2 (100.0%) | 0/1 (0.0%) |
| All | 26/26 (100.0%) | 0/16 (0.0%) |

### Wrong (0)

None.

## Held-out set (`memory-signals-held-out.v1`)

Written at the same time, before any pattern, and never used to write one: the fairer measure of messages the patterns have not seen.

| Language | Worth remembering, let through | Nothing lasting, let through anyway |
|---|---|---|
| hi | 3/3 (100.0%) | 0/2 (0.0%) |
| hi-Latn | 2/2 (100.0%) | 0/1 (0.0%) |
| mr | 1/1 (100.0%) | 0/1 (0.0%) |
| bn | 1/1 (100.0%) | 0/1 (0.0%) |
| ta | 1/1 (100.0%) | 0/1 (0.0%) |
| te | 0/1 (0.0%) | 0/1 (0.0%) |
| es | 2/2 (100.0%) | 0/2 (0.0%) |
| fr | 2/2 (100.0%) | 0/1 (0.0%) |
| de | 2/2 (100.0%) | 0/2 (0.0%) |
| pt | 2/2 (100.0%) | 0/1 (0.0%) |
| All | 16/17 (94.1%) | 0/13 (0.0%) |

### Wrong (1)

- te, “నేను టీచర్‌ని.”: missed.

## Trigger words, tuning (`memory-signals-trigger-words.v1`)

Ordinary messages that use the check's words (always, from now on, note, my, I am…), written from a probe of the first patterns and used to tighten them.

| Language | Worth remembering, let through | Nothing lasting, let through anyway |
|---|---|---|
| hi-Latn | 0/0 | 2/3 (66.7%) |
| hi | 0/0 | 5/5 (100.0%) |
| de | 0/0 | 2/4 (50.0%) |
| es | 0/0 | 4/6 (66.7%) |
| fr | 0/0 | 1/3 (33.3%) |
| pt | 0/0 | 0/1 (0.0%) |
| bn | 0/0 | 1/1 (100.0%) |
| ta | 0/0 | 1/1 (100.0%) |
| te | 0/0 | 1/1 (100.0%) |
| mr | 0/0 | 1/1 (100.0%) |
| All | 0/0 | 18/26 (69.2%) |

### Wrong (18)

- hi-Latn, “Mera code hamesha crash kyun hota hai?”: let through (asked).
- hi, “मेरा कोड हमेशा क्रैश क्यों होता है?”: let through (asked).
- hi, “बारिश हमेशा जुलाई में क्यों होती है?”: let through (asked).
- hi, “अब से पाँच साल पहले क्या हुआ था?”: let through (asked).
- de, “Warum stürzt mein Programm immer auf Windows ab?”: let through (asked).
- es, “¿Por qué siempre usa Python tanta memoria?”: let through (asked).
- bn, “আকাশ সবসময় নীল কেন?”: let through (asked).
- ta, “வானம் எப்போதும் நீலமாக ஏன் இருக்கிறது?”: let through (asked).
- te, “ఆకాశం ఎప్పుడూ నీలంగా ఎందుకు ఉంటుంది?”: let through (asked).
- mr, “आकाश नेहमी निळे का असते?”: let through (asked).
- de, “Was bedeutet Notierung an der Börse?”: let through (asked).
- es, “Recuerdas lo que dijimos ayer?”: let through (asked).
- es, “Ten en cuenta este texto y resúmelo.”: let through (asked).
- hi-Latn, “Note kar ke batao, 2+2 kitna hai?”: let through (asked).
- hi, “मुझे एलर्जी के बारे में बताओ।”: let through (about_me).
- hi, “मैं एक सवाल पूछना चाहता हूँ।”: let through (about_me).
- es, “Mi perro no come, ¿qué hago?”: let through (about_me).
- fr, “Je travaille sur un projet React, comment ajouter un routeur ?”: let through (about_me).

## Trigger words, held out (`memory-signals-trigger-words-held-out.v1`)

Written before the patterns were tightened and never used to tighten them: ordinary messages with the check's words, and lasting facts phrased in new ways.

| Language | Worth remembering, let through | Nothing lasting, let through anyway |
|---|---|---|
| hi | 2/2 (100.0%) | 2/2 (100.0%) |
| hi-Latn | 1/1 (100.0%) | 2/2 (100.0%) |
| mr | 1/1 (100.0%) | 1/1 (100.0%) |
| bn | 1/1 (100.0%) | 1/1 (100.0%) |
| ta | 1/1 (100.0%) | 1/1 (100.0%) |
| te | 1/1 (100.0%) | 1/1 (100.0%) |
| es | 2/2 (100.0%) | 1/2 (50.0%) |
| fr | 1/2 (50.0%) | 0/2 (0.0%) |
| de | 2/2 (100.0%) | 1/3 (33.3%) |
| pt | 2/2 (100.0%) | 1/2 (50.0%) |
| All | 14/15 (93.3%) | 11/17 (64.7%) |

### Wrong (12)

- hi, “ट्रेनें हमेशा लेट क्यों होती हैं?”: let through (asked).
- hi, “अब से तीन दिन बाद कौन सा दिन होगा?”: let through (asked).
- hi-Latn, “Ye error hamesha kyun aata hai?”: let through (asked).
- hi-Latn, “Note karne ke liye koi achha app batao.”: let through (asked).
- mr, “पाऊस नेहमी उशिरा का येतो?”: let through (asked).
- bn, “ট্রেন সবসময় দেরি করে কেন?”: let through (asked).
- ta, “இந்த பிழை எப்போதும் ஏன் வருகிறது?”: let through (asked).
- te, “ఈ లోపం ఎప్పుడూ ఎందుకు వస్తుంది?”: let through (asked).
- es, “Ten en cuenta la tabla y dime el total.”: let through (asked).
- de, “Notiere die Schritte als Liste.”: let through (asked).
- pt, “Anote os passos desta receita.”: let through (asked).
- fr, “Je suis végétalienne.”: missed.

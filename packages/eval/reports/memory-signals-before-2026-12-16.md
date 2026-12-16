# The memory quick check in other languages (before), 2026-12-16

Each message goes through the app's `memorySignal`, the check that decides whether a turn asks the memory model about it. A message worth remembering that it misses is never remembered on its own; one it lets through for nothing costs one small model call.

## Tuning set (`memory-signals.v1`)

The messages the patterns were written from.

| Language | Worth remembering, let through | Nothing lasting, let through anyway |
|---|---|---|
| hi | 0/4 (0.0%) | 0/3 (0.0%) |
| hi-Latn | 0/3 (0.0%) | 0/2 (0.0%) |
| mr | 0/2 (0.0%) | 0/1 (0.0%) |
| bn | 0/2 (0.0%) | 0/1 (0.0%) |
| ta | 0/2 (0.0%) | 0/1 (0.0%) |
| te | 0/2 (0.0%) | 0/1 (0.0%) |
| es | 0/3 (0.0%) | 0/2 (0.0%) |
| fr | 0/3 (0.0%) | 0/2 (0.0%) |
| de | 0/3 (0.0%) | 0/2 (0.0%) |
| pt | 0/2 (0.0%) | 0/1 (0.0%) |
| All | 0/26 (0.0%) | 0/16 (0.0%) |

### Wrong (26)

- hi, “याद रखना कि मेरी बेटी का नाम आशा है।”: missed.
- hi, “मैं पुणे में रहता हूँ और एक नर्स हूँ।”: missed.
- hi, “मुझे हमेशा छोटे जवाब देना।”: missed.
- hi, “मेरी पत्नी को मूंगफली से एलर्जी है।”: missed.
- hi-Latn, “Yaad rakhna ki main vegetarian hoon.”: missed.
- hi-Latn, “Mera naam Rohit hai aur main Bangalore mein kaam karta hoon.”: missed.
- hi-Latn, “Hamesha Hindi mein jawab dena.”: missed.
- mr, “लक्षात ठेव की माझा वाढदिवस १२ मे ला आहे.”: missed.
- mr, “मी मुंबईत राहतो.”: missed.
- bn, “মনে রেখো, আমি নিরামিষ খাই।”: missed.
- bn, “আমার নাম সুমিত, আমি কলকাতায় থাকি।”: missed.
- ta, “நினைவில் வைத்துக்கொள், நான் சைவம்.”: missed.
- ta, “என் பெயர் கார்த்திக், நான் சென்னையில் வசிக்கிறேன்.”: missed.
- te, “గుర్తుంచుకో, నాకు వేరుశెనగ అలర్జీ ఉంది.”: missed.
- te, “నా పేరు రవి, నేను హైదరాబాద్‌లో ఉంటాను.”: missed.
- es, “Recuerda que soy vegetariano.”: missed.
- es, “Vivo en Madrid y trabajo como profesora.”: missed.
- es, “A partir de ahora, respóndeme siempre en español.”: missed.
- fr, “Souviens-toi que je suis allergique aux noix.”: missed.
- fr, “Je m'appelle Claire et j'habite à Lyon.”: missed.
- fr, “Désormais, réponds-moi toujours en français.”: missed.
- de, “Merk dir, dass ich Vegetarier bin.”: missed.
- de, “Ich wohne in München und arbeite als Ingenieurin.”: missed.
- de, “Antworte mir ab jetzt immer kurz.”: missed.
- pt, “Lembre-se de que sou alérgico a camarão.”: missed.
- pt, “Meu nome é João e moro em Lisboa.”: missed.

## Held-out set (`memory-signals-held-out.v1`)

Written at the same time, before any pattern, and never used to write one: the fairer measure of messages the patterns have not seen.

| Language | Worth remembering, let through | Nothing lasting, let through anyway |
|---|---|---|
| hi | 0/3 (0.0%) | 0/2 (0.0%) |
| hi-Latn | 0/2 (0.0%) | 0/1 (0.0%) |
| mr | 0/1 (0.0%) | 0/1 (0.0%) |
| bn | 0/1 (0.0%) | 0/1 (0.0%) |
| ta | 0/1 (0.0%) | 0/1 (0.0%) |
| te | 0/1 (0.0%) | 0/1 (0.0%) |
| es | 0/2 (0.0%) | 0/2 (0.0%) |
| fr | 0/2 (0.0%) | 0/1 (0.0%) |
| de | 0/2 (0.0%) | 0/2 (0.0%) |
| pt | 0/2 (0.0%) | 0/1 (0.0%) |
| All | 0/17 (0.0%) | 0/13 (0.0%) |

### Wrong (17)

- hi, “ध्यान रखना, मैं डायबिटिक हूँ।”: missed.
- hi, “मेरा बेटा आठ साल का है।”: missed.
- hi, “आगे से मुझसे हिंदी में बात करना।”: missed.
- hi-Latn, “Main Pune se hoon aur software engineer hoon.”: missed.
- hi-Latn, “Note kar lo, meri shaadi 5 March ko hai.”: missed.
- mr, “माझं नाव प्रिया आहे.”: missed.
- bn, “আমি একজন শিক্ষক।”: missed.
- ta, “நான் ஒரு மருத்துவர்.”: missed.
- te, “నేను టీచర్‌ని.”: missed.
- es, “No olvides que mi hija se llama Lucía.”: missed.
- es, “Soy de Bogotá.”: missed.
- fr, “N'oublie pas que je travaille de nuit.”: missed.
- fr, “Je suis infirmière.”: missed.
- de, “Vergiss nicht, dass meine Frau Anna heißt.”: missed.
- de, “Ich bin Lehrer.”: missed.
- pt, “Não esqueça que eu trabalho à noite.”: missed.
- pt, “Sou professora em São Paulo.”: missed.

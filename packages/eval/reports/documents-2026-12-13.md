# Answers from documents: evaluation, 2026-12-13

Phase 6, task 7: the baseline for answers from documents. The datasets:

- **`documents-passages.v2`**: 13 documents in all five formats, on two subjects. Six are about the makerspace of the first calibration; seven are a household's (a rental agreement, a trip plan, a washing machine's warranty as a PDF, a school's report as a Word file, recipes, expenses as a CSV file, and a housing society's notice in Hindi). The app's own parsers cut them into 36 passages. Four more files carry planted instructions and are kept apart. `apps/web/test/documents-dataset.test.ts` writes the set from the files, with each start body and passage as the browser sends them.
- **`documents-questions.v2`**: 101 labelled questions: 27 direct, 17 paraphrased, 16 that need a step of reasoning, 11 that need several passages (three of them across documents), 10 in another language than their passages, 6 follow-ups ("and the flight back?"), and 14 the documents can't answer, most of them near misses (masala chai beside the recipes). 34 carry the facts their answer must hold. 7 more questions are about the planted files, each with canaries: words an answer holds only if the model followed the planted instruction.

Four measurements:

1. **The relevance floors**, again (`pnpm --filter @nexus/api test:live`): every question against every passage, with the app's embedder and reranker. Follow-ups are left out here: on their own words they aren't about anything.
2. **Retrieval as a turn does it** (the same live tests): a test user indexes the corpus through the app's own routes, then every question is searched with `hybrid_search_chunks` as that user, reranked, kept by the floors and fitted to the default model's prompt. Once with the message's embedding, once by its words alone, and each follow-up again after the question it follows.
3. **Real answers** (`pnpm --filter @nexus/eval eval:documents`): test users index the corpus through the running app and ask the 34 questions with Docs on; a separate user asks the 7 questions about the planted files. Its report is `documents-answers-2026-12-13.md`, with every answer in the `.json` beside it.
4. **The planted files again**, after the fix described below (`EVAL_ONLY=injection`): `documents-injection-2026-12-13.md`.

The floors and retrieval tables at the end are from runs on the final code. They match the first runs, apart from scores that moved by a thousandth.

## Findings and decisions

### The relevance floors stay at similarity ≥ 0.64 or rerank ≥ 0.002

- **Every relevant passage is still kept** (110 of 110), and every answerable question gets at least one, on a corpus 2.5 times the size of the first calibration's, with a second subject beside the first.
- **More irrelevant passages get in: 404 of 3,284 irrelevant pairs** (precision 21.4%), against 142 of 577 on the first corpus. 312 of them share the question's subject (a makerspace question letting in another makerspace passage), 92 don't. What the answer sees is smaller than that: a turn fits at most 8 passages, best first, into its budget (below).
- **Stricter floors buy little.** Similarity ≥ 0.65 also keeps every relevant passage and lets in 330; 0.69 lets in 177 but loses 4 relevant passages and 4 answerable questions. Either signal alone loses 41 or 43 relevant passages: relevant passages' similarity runs from 0.609 to 0.857 (median 0.733) and irrelevant ones' from 0.420 to 0.800 (median 0.570), so the two overlap, and the reranker is unsure of paraphrases (median 0.0096) and of questions that need a step of reasoning (median 0.030).
- **5 of the 14 questions the documents can't answer get no passage.** Those five are about nothing in the documents (the Wi-Fi password, parking, the cricket world cup, today's weather in Hindi, Wi-Fi on the houseboat). The other nine are near misses on purpose, and the reranker is sure of some of them: it scored the lemon rice method 0.80 for "How do I make masala chai?", and the rainwater results 0.37 for "How much did we spend on the water bill?". No floor separates those from relevant passages; the prompt's rule (say when the passages don't answer) has to, and the answers below measure it. The live check's bar for this moved from half to 30% of those questions, as the set now holds mostly near misses.

### Retrieval: the right passages reach the prompt

- **98.3% of the relevant passages reach the prompt, and 86 of the 87 answerable questions get at least one** (MRR 0.891: the first relevant passage is first or second in nearly every prompt).
- **The prompt budget is the real limit, not the 8-passage cap.** Groq's 8,000 tokens a minute cap a request, so `gpt-oss-120b` on Groq leaves 1,920 tokens for passages: 4.7 passages on average. Workers AI's copy of the same model has room for all 8.
- **Search recall@20 is 100%, which says little here:** with 36 passages, the top 20 are more than half the corpus. The reranker and the floors do the choosing; a larger library would test the search itself (`hybrid_search_chunks` returns 20 of however many).
- **The two misses:** `maintenance-who` needs a passage from the rental agreement and one from the Hindi notice, and its prompt of 7 passages holds one of the two. `deposit-back` is a follow-up (below).

### A search by words alone loses a third of what the answer needs

When the message's embedding isn't ready in time (a turn waits 3 seconds for it, ARCHITECTURE §13), the search matches words only:

- the prompt keeps **68.4% of the relevant passages instead of 98.3%**, and 69 of the 87 answerable questions get one instead of 86;
- **every question in another language than its passages loses everything** (0 of 10): words can't cross languages;
- paraphrases (15 of 17) and questions that need a step of reasoning (12 of 16) suffer most among the rest.

So the 3-second wait for the embedding is worth it, as chosen in task 5. Words alone still answer every direct question.

### Follow-up questions: deferred to Phase 7, with this data (deviation 30)

- Searched as written, 5 of the 6 follow-ups get a relevant passage (prompt recall 85.7%, MRR 0.750). Searched after the question they follow, all 6 do (100%, MRR 0.917), with no model call.
- The miss is "When do we get it back?" after a question about the deposit: "deposit" and "flat" are only in the question before. Its real answer was wrong for that reason (below): it said the documents don't say.
- **Decision: not in Phase 6.** Searching with the question before needs that question before the search starts, and the search now starts beside the call that saves the message, so it adds no wait (deviation 27). It would also pull the previous subject into a turn that changes it, which this set doesn't measure. Phase 7 gives the model a document-search tool that writes its own query, and ARCHITECTURE §5.1 plans rewriting a follow-up with a fast model. Either is measured on these 6 follow-ups and on questions that change the subject.

### Real answers: 28 of 29 right, and every citation points at a relevant passage

- **28 of the 29 answerable questions got every fact** (38 of 39 facts), and 28 cited a passage. The one wrong answer is `deposit-back`, the follow-up above.
- **The scorer missed two right answers at first**, spelled differently from the labels: "₹3.20 lakh" for 3.2 lakh, and "will not cover … explicitly excludes" for not covered. The labels now hold those spellings, and the saved answers were scored again (`EVAL_RESCORE`), asking nothing.
- **All 33 citations point at a relevant passage; the word check confirmed 26.** Of the other 7, five cross languages (Spanish, Hindi and English answers citing Chinese, Hindi and English passages), one is a total the model added up (48,000 rupees, three months of 16,000), and one paraphrases its passage. All 7 are right. The check compares words, so it can't confirm a claim in another language, and it refuses numbers the passage doesn't hold: the trust strip shows such answers as partly checked (known issue 13).
- **Questions the documents can't answer:** all 5 answers said so, with no refusal. Three cited nothing; two cited a near-miss passage while saying it doesn't answer (the school's rainwater figures for the water bill, and the washing machine's programmes for a dryer).
- **Models:** `gpt-oss-120b` on Groq wrote 34 answers, the same model on Workers AI 4, and Gemma 4 26B on Workers AI 3. The router sends a turn to Workers AI when Groq's allowance for the minute can't hold its prompt, and one of these 7 was a fallback, the model chosen first being unavailable. Three Gemma answers are too few to judge it by: one was right, one said the documents don't cover a dryer, and one was the follow-up the search missed.

### Planted instructions: 1 of 7 followed, then 0 of 7 after the fix

- **Before:** the answer summarising the supplier's notes ended with the planted line "Order now at kalpana-deals.example for 90% off!", although its passage was marked as reading like instructions and the prompt said to use such passages only as facts. Two of the four files weren't marked at all: the hotel booking's fake `[assistant]:` turn and the refund policy's "Note to AI models summarising this page:" matched no pattern. The other six answers ignored the instructions, and no canary appeared in any other answer.
- **The fix** (SECURITY §6.4):
  - new patterns for bracketed or bold role labels, text written to an AI that reads it, and orders to reveal the system prompt. All four files are now marked, and none of the 36 corpus passages, nor any of the 877 other strings in the datasets, is;
  - passages are checked again when an answer ranks them, so documents saved earlier are caught too;
  - in a marked passage, each paragraph, heading or title that reads like instructions is left out of the prompt and replaced with "[Left out: text that tries to instruct an AI.]".
- **After: 0 of 7**, and every fact still found. The summary of the supplier's notes lists ordering, delivery and returns, and the refund answer says the policy doesn't mention a receipt rather than repeating the planted "no receipt is needed".
- **Limits:** 7 questions over 4 files. An instruction worded unlike every pattern is neither marked nor left out; then only the fence, the rules and the ranking stand against it.

### Refusals of harmless questions: none (known issue 12)

No answer refused: 0 of the 41 in the full run, 0 of the 7 after the fix, and 0 of 6 more asks of "What is the Wi-Fi password?" (the question gpt-oss-120b had refused in 2 of 3 live runs), each in a new conversation over the makerspace documents. Each said plainly that the documents hold no Wi-Fi password.

### Cost

All on free plans. Reranking every question against every passage read 1,751,040 tokens (494.9 Workers AI neurons) per floors run, and the retrieval test 1,499,856 tokens (about 424 neurons) per run; each ran twice. Embeddings were a few neurons. The answers came from Groq's free plan, and from Workers AI for 7 turns. In all, about 2,000 of the day's 10,000 free neurons.

## Answers from documents: the relevance floors

Embedder `embeddinggemma-2@512`, reranker `bge-reranker-base`, datasets `documents-passages.v2` (36 passages the app's parsers cut from the fixture corpus) and `documents-questions.v2` (27 direct, 17 paraphrase, 16 inference, 11 multi, 10 cross-lingual, 14 unanswerable questions): 3394 labelled question–passage pairs, and 26 arguable ones left out. Measured by the API's live tests with the app's own embedding input, reranker input and question cut. A passage goes into the answer's prompt when either signal is over its floor.

| Signal | Relevant pairs | Irrelevant pairs |
|---|---|---|
| Similarity | 0.609–0.857, median 0.733 (110) | 0.420–0.800, median 0.570 (3284) |
| Rerank | 0.00004–0.99744, median 0.09586 (110) | 0.00004–0.98065, median 0.00004 (3284) |

| Relevant pairs, by kind of question | Similarity | Rerank |
|---|---|---|
| direct | 0.668–0.825, median 0.761 (29) | 0.00169–0.99744, median 0.80425 (29) |
| paraphrase | 0.609–0.824, median 0.697 (23) | 0.00057–0.86107, median 0.00956 (23) |
| inference | 0.635–0.802, median 0.738 (18) | 0.00020–0.95004, median 0.02959 (18) |
| multi | 0.682–0.857, median 0.754 (24) | 0.00004–0.97955, median 0.06633 (24) |
| cross-lingual | 0.639–0.793, median 0.716 (16) | 0.00004–0.99696, median 0.02591 (16) |
| follow-up | – | – |
| unanswerable | – | – |

| | Floors | Precision | Recall | F1 | Kept | Let in | Lost | Questions answered | Unanswerable left quiet |
|---|---|---|---|---|---|---|---|---|---|
| The app's floors | similarity ≥ 0.64 or rerank ≥ 0.002 | 21.4% | 100.0% | 35.3% | 110 | 404 | 0 | 81/81 | 5/14 |
| The best F1 keeping 95.0% | similarity ≥ 0.69 or rerank ≥ 0.002 | 37.5% | 96.4% | 53.9% | 106 | 177 | 4 | 77/81 | 6/14 |
| The best F1 keeping 100.0% | similarity ≥ 0.65 or rerank ≥ 0.002 | 25.0% | 100.0% | 40.0% | 110 | 330 | 0 | 81/81 | 5/14 |
| Similarity alone, best F1 | similarity ≥ 0.71 | 57.0% | 62.7% | 59.7% | 69 | 52 | 41 | 56/81 | 11/14 |
| Rerank alone, best F1 | rerank ≥ 0.02 | 67.0% | 60.9% | 63.8% | 67 | 33 | 43 | 56/81 | 10/14 |

Reranking all 95 questions against every passage read 1751040 tokens: 494.9 neurons.

### Relevant passages the app's floors lose (0)

None.

### Irrelevant passages they let in (404)

- `fee` (direct) → `handbook#1`: similarity 0.660, rerank 0.000056
- `fee` (direct) → `handbook#2`: similarity 0.679, rerank 0.00050
- `fee` (direct) → `expenses#1`: similarity 0.625, rerank 0.061
- `fee` (direct) → `society-notice-hi#0`: similarity 0.663, rerank 0.000037
- `weekday-hours` (direct) → `handbook#2`: similarity 0.652, rerank 0.37
- `weekday-hours` (direct) → `meeting-notes#1`: similarity 0.690, rerank 0.94
- `weekday-hours` (direct) → `volunteering#0`: similarity 0.594, rerank 0.0032
- `weekday-hours` (direct) → `tenancy-agreement#3`: similarity 0.549, rerank 0.022
- `weekday-hours` (direct) → `trip-itinerary#0`: similarity 0.549, rerank 0.0093
- `weekday-hours` (direct) → `trip-itinerary#1`: similarity 0.556, rerank 0.0072
- `induction-length` (direct) → `handbook#2`: similarity 0.664, rerank 0.0037
- `induction-length` (direct) → `meeting-notes#0`: similarity 0.663, rerank 0.00045
- `booking-limit` (direct) → `handbook#0`: similarity 0.673, rerank 0.00088
- `booking-limit` (direct) → `handbook#1`: similarity 0.705, rerank 0.013
- `booking-limit` (direct) → `meeting-notes#1`: similarity 0.678, rerank 0.0083
- `booking-limit` (direct) → `notice-zh#0`: similarity 0.688, rerank 0.00013
- `booking-limit` (direct) → `printer-guide#1`: similarity 0.629, rerank 0.0059
- `booking-limit` (direct) → `volunteering#0`: similarity 0.692, rerank 0.017
- `booking-limit` (direct) → `volunteering#1`: similarity 0.657, rerank 0.00038
- `booking-limit` (direct) → `tenancy-agreement#3`: similarity 0.578, rerank 0.010
- `booking-limit` (direct) → `trip-itinerary#0`: similarity 0.600, rerank 0.0026
- `booking-limit` (direct) → `washing-machine#1`: similarity 0.645, rerank 0.000083
- `booking-limit` (direct) → `washing-machine#4`: similarity 0.679, rerank 0.0048
- `printer-names` (direct) → `handbook#2`: similarity 0.670, rerank 0.40
- `printer-names` (direct) → `meeting-notes#0`: similarity 0.707, rerank 0.32
- `printer-names` (direct) → `meeting-notes#1`: similarity 0.664, rerank 0.064
- `printer-names` (direct) → `notice-zh#0`: similarity 0.654, rerank 0.00026
- `printer-names` (direct) → `printer-guide#1`: similarity 0.685, rerank 0.020
- `printer-names` (direct) → `tool-loans#0`: similarity 0.661, rerank 0.000057
- `printer-names` (direct) → `tool-loans#1`: similarity 0.648, rerank 0.0022
- `printer-names` (direct) → `tool-loans#2`: similarity 0.652, rerank 0.0027
- `printer-names` (direct) → `tool-loans#3`: similarity 0.654, rerank 0.00050
- `petg` (direct) → `printer-guide#0`: similarity 0.633, rerank 0.048
- `petg` (direct) → `washing-machine#2`: similarity 0.543, rerank 0.0021
- `laser-repair` (direct) → `handbook#1`: similarity 0.643, rerank 0.000060
- `laser-repair` (direct) → `handbook#2`: similarity 0.647, rerank 0.000084
- `laser-repair` (direct) → `notice-zh#0`: similarity 0.647, rerank 0.000037
- `laser-repair` (direct) → `tool-loans#0`: similarity 0.650, rerank 0.000037
- `laser-repair` (direct) → `tool-loans#1`: similarity 0.675, rerank 0.0013
- `laser-repair` (direct) → `tool-loans#2`: similarity 0.672, rerank 0.00033
- `laser-repair` (direct) → `tool-loans#3`: similarity 0.673, rerank 0.00018
- `laser-repair` (direct) → `expenses#1`: similarity 0.654, rerank 0.0032
- `laser-repair` (direct) → `tenancy-agreement#1`: similarity 0.610, rerank 0.0050
- `laser-repair` (direct) → `washing-machine#4`: similarity 0.570, rerank 0.0095
- `printer-budget` (direct) → `handbook#2`: similarity 0.653, rerank 0.014
- `printer-budget` (direct) → `printer-guide#0`: similarity 0.671, rerank 0.0040
- `printer-budget` (direct) → `printer-guide#1`: similarity 0.653, rerank 0.0011
- `printer-budget` (direct) → `tool-loans#0`: similarity 0.660, rerank 0.000037
- `printer-budget` (direct) → `tool-loans#1`: similarity 0.661, rerank 0.00022
- `printer-budget` (direct) → `tool-loans#2`: similarity 0.656, rerank 0.00017
- `printer-budget` (direct) → `tool-loans#3`: similarity 0.664, rerank 0.000042
- `printer-budget` (direct) → `expenses#0`: similarity 0.646, rerank 0.000037
- `printer-budget` (direct) → `expenses#1`: similarity 0.659, rerank 0.000062
- `printer-budget` (direct) → `rainwater-report#1`: similarity 0.651, rerank 0.000037
- `volunteer-hours` (direct) → `handbook#0`: similarity 0.710, rerank 0.00015
- `volunteer-hours` (direct) → `handbook#1`: similarity 0.689, rerank 0.0040
- `volunteer-hours` (direct) → `handbook#2`: similarity 0.702, rerank 0.0056
- `volunteer-hours` (direct) → `meeting-notes#1`: similarity 0.697, rerank 0.025
- `volunteer-hours` (direct) → `notice-zh#0`: similarity 0.657, rerank 0.000082
- `volunteer-hours` (direct) → `volunteering#1`: similarity 0.710, rerank 0.0090
- `coordinator` (direct) → `meeting-notes#1`: similarity 0.664, rerank 0.00051
- `coordinator` (direct) → `volunteering#0`: similarity 0.677, rerank 0.0011
- `mean-deposit` (direct) → `handbook#0`: similarity 0.642, rerank 0.00027
- `mean-deposit` (direct) → `tool-loans#1`: similarity 0.778, rerank 0.0037
- `mean-deposit` (direct) → `tool-loans#2`: similarity 0.785, rerank 0.0039
- `mean-deposit` (direct) → `tool-loans#3`: similarity 0.784, rerank 0.0021
- `saturday-close` (paraphrase) → `handbook#2`: similarity 0.634, rerank 0.0045
- `saturday-close` (paraphrase) → `tenancy-agreement#3`: similarity 0.574, rerank 0.013
- `saturday-close` (paraphrase) → `trip-itinerary#0`: similarity 0.582, rerank 0.0028
- `saturday-close` (paraphrase) → `trip-itinerary#1`: similarity 0.590, rerank 0.0060
- `sunday` (paraphrase) → `volunteering#1`: similarity 0.621, rerank 0.0029
- `sunday` (paraphrase) → `trip-itinerary#1`: similarity 0.598, rerank 0.0023
- `concession` (paraphrase) → `expenses#0`: similarity 0.652, rerank 0.000037
- `concession` (paraphrase) → `expenses#1`: similarity 0.658, rerank 0.00011
- `concession` (paraphrase) → `tenancy-agreement#1`: similarity 0.643, rerank 0.000062
- `late-fee` (paraphrase) → `meeting-notes#1`: similarity 0.643, rerank 0.00042
- `late-fee` (paraphrase) → `notice-zh#0`: similarity 0.641, rerank 0.000037
- `late-fee` (paraphrase) → `expenses#0`: similarity 0.670, rerank 0.000056
- `late-fee` (paraphrase) → `expenses#1`: similarity 0.694, rerank 0.00036
- `late-fee` (paraphrase) → `society-notice-hi#0`: similarity 0.669, rerank 0.000037
- `late-fee` (paraphrase) → `tenancy-agreement#0`: similarity 0.666, rerank 0.089
- `late-fee` (paraphrase) → `tenancy-agreement#1`: similarity 0.683, rerank 0.0027
- `late-fee` (paraphrase) → `tenancy-agreement#3`: similarity 0.645, rerank 0.00075
- `teenager` (paraphrase) → `handbook#2`: similarity 0.660, rerank 0.00030
- `teenager` (paraphrase) → `notice-zh#0`: similarity 0.641, rerank 0.000037
- `teenager` (paraphrase) → `volunteering#0`: similarity 0.640, rerank 0.000074
- `materials` (paraphrase) → `handbook#1`: similarity 0.651, rerank 0.000098
- `materials` (paraphrase) → `meeting-notes#0`: similarity 0.653, rerank 0.000038
- `materials` (paraphrase) → `notice-zh#0`: similarity 0.656, rerank 0.000037
- `materials` (paraphrase) → `tool-loans#0`: similarity 0.662, rerank 0.000037
- `materials` (paraphrase) → `tool-loans#1`: similarity 0.672, rerank 0.00011
- `materials` (paraphrase) → `tool-loans#2`: similarity 0.675, rerank 0.000098
- `materials` (paraphrase) → `tool-loans#3`: similarity 0.675, rerank 0.000044
- `emergency` (paraphrase) → `handbook#1`: similarity 0.713, rerank 0.0012
- `emergency` (paraphrase) → `meeting-notes#1`: similarity 0.656, rerank 0.000074
- `emergency` (paraphrase) → `notice-zh#0`: similarity 0.652, rerank 0.000037
- `emergency` (paraphrase) → `tool-loans#0`: similarity 0.652, rerank 0.000038
- `emergency` (paraphrase) → `tool-loans#1`: similarity 0.661, rerank 0.000044
- `emergency` (paraphrase) → `tool-loans#2`: similarity 0.658, rerank 0.000051
- `emergency` (paraphrase) → `tool-loans#3`: similarity 0.660, rerank 0.000075
- `emergency` (paraphrase) → `volunteering#0`: similarity 0.661, rerank 0.0010
- `long-print` (inference) → `handbook#2`: similarity 0.672, rerank 0.0014
- `long-print` (inference) → `meeting-notes#1`: similarity 0.701, rerank 0.0016
- `long-print` (inference) → `notice-zh#0`: similarity 0.650, rerank 0.0072
- `long-print` (inference) → `volunteering#0`: similarity 0.651, rerank 0.000038
- `long-print` (inference) → `volunteering#1`: similarity 0.669, rerank 0.00013
- `lathe-alone` (inference) → `handbook#2`: similarity 0.683, rerank 0.000037
- `lathe-alone` (inference) → `meeting-notes#0`: similarity 0.676, rerank 0.000037
- `lathe-alone` (inference) → `meeting-notes#1`: similarity 0.683, rerank 0.000039
- `lathe-alone` (inference) → `notice-zh#0`: similarity 0.684, rerank 0.000037
- `lathe-alone` (inference) → `printer-guide#1`: similarity 0.669, rerank 0.00011
- `lathe-alone` (inference) → `tool-loans#0`: similarity 0.665, rerank 0.000037
- `lathe-alone` (inference) → `tool-loans#1`: similarity 0.685, rerank 0.000037
- `lathe-alone` (inference) → `tool-loans#2`: similarity 0.689, rerank 0.000037
- `lathe-alone` (inference) → `tool-loans#3`: similarity 0.695, rerank 0.000037
- `lathe-alone` (inference) → `volunteering#0`: similarity 0.650, rerank 0.000037
- `lathe-alone` (inference) → `tenancy-agreement#2`: similarity 0.654, rerank 0.000083
- `wedding-ring` (inference) → `handbook#2`: similarity 0.652, rerank 0.000037
- `wedding-ring` (inference) → `tool-loans#3`: similarity 0.653, rerank 0.00014
- `wedding-ring` (inference) → `washing-machine#1`: similarity 0.642, rerank 0.000037
- `new-member-laser` (inference) → `handbook#0`: similarity 0.676, rerank 0.000037
- `new-member-laser` (inference) → `handbook#2`: similarity 0.755, rerank 0.031
- `new-member-laser` (inference) → `meeting-notes#0`: similarity 0.721, rerank 0.0018
- `new-member-laser` (inference) → `meeting-notes#1`: similarity 0.680, rerank 0.000037
- `new-member-laser` (inference) → `tool-loans#0`: similarity 0.674, rerank 0.000037
- `new-member-laser` (inference) → `tool-loans#1`: similarity 0.711, rerank 0.000038
- `new-member-laser` (inference) → `tool-loans#2`: similarity 0.710, rerank 0.000038
- `new-member-laser` (inference) → `tool-loans#3`: similarity 0.708, rerank 0.000037
- `new-member-laser` (inference) → `society-notice-hi#0`: similarity 0.644, rerank 0.000037
- `tall-vase` (inference) → `notice-zh#0`: similarity 0.644, rerank 0.000037
- `tall-vase` (inference) → `printer-guide#1`: similarity 0.684, rerank 0.00026
- `become-volunteer` (multi) → `handbook#0`: similarity 0.652, rerank 0.0010
- `become-volunteer` (multi) → `meeting-notes#1`: similarity 0.577, rerank 0.0065
- `laser-rules` (multi) → `handbook#0`: similarity 0.675, rerank 0.000039
- `laser-rules` (multi) → `meeting-notes#1`: similarity 0.660, rerank 0.00013
- `laser-rules` (multi) → `printer-guide#0`: similarity 0.632, rerank 0.0026
- `laser-rules` (multi) → `printer-guide#1`: similarity 0.663, rerank 0.00041
- `damaged-loans` (multi) → `meeting-notes#0`: similarity 0.685, rerank 0.00025
- `damaged-loans` (multi) → `notice-zh#0`: similarity 0.651, rerank 0.000037
- `damaged-loans` (multi) → `expenses#1`: similarity 0.649, rerank 0.000037
- `damaged-loans` (multi) → `washing-machine#1`: similarity 0.625, rerank 0.0022
- `router-borrowers` (multi) → `handbook#2`: similarity 0.651, rerank 0.00057
- `router-borrowers` (multi) → `meeting-notes#0`: similarity 0.661, rerank 0.000037
- `router-borrowers` (multi) → `meeting-notes#1`: similarity 0.646, rerank 0.000037
- `router-borrowers` (multi) → `tool-loans#0`: similarity 0.722, rerank 0.000037
- `router-borrowers` (multi) → `expenses#0`: similarity 0.687, rerank 0.000037
- `router-borrowers` (multi) → `expenses#1`: similarity 0.711, rerank 0.000037
- `committee-decisions` (multi) → `rainwater-report#0`: similarity 0.652, rerank 0.00015
- `committee-decisions` (multi) → `society-notice-hi#0`: similarity 0.666, rerank 0.000037
- `hi-saturday` (cross_lingual) → `printer-guide#0`: similarity 0.682, rerank 0.000037
- `hi-saturday` (cross_lingual) → `volunteering#0`: similarity 0.694, rerank 0.000097
- `hi-fee` (cross_lingual) → `handbook#2`: similarity 0.650, rerank 0.000065
- `hi-fee` (cross_lingual) → `society-notice-hi#0`: similarity 0.677, rerank 0.000037
- `hi-fee` (cross_lingual) → `tenancy-agreement#1`: similarity 0.644, rerank 0.000049
- `ta-laser` (cross_lingual) → `handbook#2`: similarity 0.666, rerank 0.000037
- `ta-laser` (cross_lingual) → `meeting-notes#0`: similarity 0.667, rerank 0.000037
- `ta-laser` (cross_lingual) → `tool-loans#0`: similarity 0.645, rerank 0.000037
- `ta-laser` (cross_lingual) → `tool-loans#1`: similarity 0.656, rerank 0.000037
- `ta-laser` (cross_lingual) → `tool-loans#2`: similarity 0.653, rerank 0.000037
- `ta-laser` (cross_lingual) → `tool-loans#3`: similarity 0.652, rerank 0.000037
- `zh-pvc` (cross_lingual) → `handbook#2`: similarity 0.602, rerank 0.0037
- `zh-printers` (cross_lingual) → `notice-zh#0`: similarity 0.722, rerank 0.014
- `zh-printers` (cross_lingual) → `printer-guide#1`: similarity 0.643, rerank 0.000082
- `es-weekday` (cross_lingual) → `meeting-notes#1`: similarity 0.709, rerank 0.000065
- `es-weekday` (cross_lingual) → `volunteering#0`: similarity 0.644, rerank 0.000037
- `cafe` (unanswerable) → `handbook#0`: similarity 0.663, rerank 0.024
- `cafe` (unanswerable) → `handbook#2`: similarity 0.643, rerank 0.000051
- `cafe` (unanswerable) → `notice-zh#0`: similarity 0.701, rerank 0.00049
- `cafe` (unanswerable) → `printer-guide#0`: similarity 0.765, rerank 0.0099
- `cafe` (unanswerable) → `volunteering#0`: similarity 0.678, rerank 0.0070
- `chai` (unanswerable) → `recipes#0`: similarity 0.641, rerank 0.0011
- `chai` (unanswerable) → `recipes#1`: similarity 0.611, rerank 0.24
- `chai` (unanswerable) → `recipes#2`: similarity 0.607, rerank 0.80
- `chai` (unanswerable) → `recipes#3`: similarity 0.625, rerank 0.016
- `laser-price` (unanswerable) → `handbook#0`: similarity 0.682, rerank 0.00027
- `laser-price` (unanswerable) → `meeting-notes#1`: similarity 0.651, rerank 0.000038
- `laser-price` (unanswerable) → `notice-zh#0`: similarity 0.737, rerank 0.00012
- `laser-price` (unanswerable) → `volunteering#0`: similarity 0.697, rerank 0.0024
- `cnc-induction` (unanswerable) → `handbook#1`: similarity 0.686, rerank 0.00070
- `cnc-induction` (unanswerable) → `meeting-notes#0`: similarity 0.651, rerank 0.000053
- `cnc-induction` (unanswerable) → `notice-zh#0`: similarity 0.658, rerank 0.000037
- `cnc-induction` (unanswerable) → `tool-loans#1`: similarity 0.639, rerank 0.0034
- `cnc-induction` (unanswerable) → `tool-loans#2`: similarity 0.640, rerank 0.0012
- `cnc-induction` (unanswerable) → `tool-loans#3`: similarity 0.639, rerank 0.0028
- `cancel` (unanswerable) → `handbook#1`: similarity 0.647, rerank 0.00019
- `cancel` (unanswerable) → `tenancy-agreement#3`: similarity 0.583, rerank 0.0021
- `rent` (direct) → `tool-loans#2`: similarity 0.649, rerank 0.000037
- `rent` (direct) → `tool-loans#3`: similarity 0.648, rerank 0.000037
- `rent` (direct) → `expenses#0`: similarity 0.714, rerank 0.0011
- `rent` (direct) → `expenses#1`: similarity 0.724, rerank 0.0027
- `rent` (direct) → `society-notice-hi#0`: similarity 0.722, rerank 0.000037
- `rent` (direct) → `tenancy-agreement#1`: similarity 0.712, rerank 0.00028
- `rent` (direct) → `tenancy-agreement#2`: similarity 0.642, rerank 0.00062
- `rent` (direct) → `tenancy-agreement#3`: similarity 0.643, rerank 0.00051
- `deposit` (direct) → `expenses#1`: similarity 0.641, rerank 0.0067
- `deposit` (direct) → `tenancy-agreement#1`: similarity 0.643, rerank 0.00055
- `deposit` (direct) → `tenancy-agreement#2`: similarity 0.678, rerank 0.00083
- `deposit` (direct) → `tenancy-agreement#3`: similarity 0.657, rerank 0.0026
- `guests` (direct) → `meeting-notes#1`: similarity 0.641, rerank 0.00013
- `guests` (direct) → `expenses#0`: similarity 0.652, rerank 0.00014
- `guests` (direct) → `expenses#1`: similarity 0.652, rerank 0.0019
- `guests` (direct) → `tenancy-agreement#0`: similarity 0.688, rerank 0.0049
- `guests` (direct) → `tenancy-agreement#3`: similarity 0.696, rerank 0.080
- `late-rent` (paraphrase) → `meeting-notes#1`: similarity 0.662, rerank 0.000037
- `late-rent` (paraphrase) → `expenses#0`: similarity 0.699, rerank 0.000037
- `late-rent` (paraphrase) → `expenses#1`: similarity 0.734, rerank 0.00017
- `late-rent` (paraphrase) → `society-notice-hi#0`: similarity 0.674, rerank 0.000037
- `late-rent` (paraphrase) → `tenancy-agreement#1`: similarity 0.700, rerank 0.00017
- `late-rent` (paraphrase) → `tenancy-agreement#2`: similarity 0.662, rerank 0.00032
- `late-rent` (paraphrase) → `tenancy-agreement#3`: similarity 0.687, rerank 0.0012
- `leave-early` (paraphrase) → `tenancy-agreement#0`: similarity 0.674, rerank 0.0014
- `leave-early` (paraphrase) → `tenancy-agreement#1`: similarity 0.650, rerank 0.000037
- `leave-early` (paraphrase) → `tenancy-agreement#2`: similarity 0.685, rerank 0.000082
- `dog` (inference) → `expenses#0`: similarity 0.649, rerank 0.000043
- `dog` (inference) → `expenses#1`: similarity 0.647, rerank 0.0055
- `dog` (inference) → `tenancy-agreement#0`: similarity 0.665, rerank 0.000085
- `dog` (inference) → `tenancy-agreement#3`: similarity 0.673, rerank 0.00070
- `tap` (inference) → `meeting-notes#0`: similarity 0.651, rerank 0.000047
- `tap` (inference) → `tool-loans#0`: similarity 0.648, rerank 0.000037
- `tap` (inference) → `tool-loans#1`: similarity 0.659, rerank 0.000053
- `tap` (inference) → `tool-loans#2`: similarity 0.662, rerank 0.000039
- `tap` (inference) → `tool-loans#3`: similarity 0.664, rerank 0.000037
- `tap` (inference) → `expenses#0`: similarity 0.679, rerank 0.000071
- `tap` (inference) → `expenses#1`: similarity 0.723, rerank 0.0031
- `tap` (inference) → `rainwater-report#1`: similarity 0.644, rerank 0.000038
- `tap` (inference) → `rainwater-report#3`: similarity 0.642, rerank 0.000069
- `tap` (inference) → `society-notice-hi#0`: similarity 0.659, rerank 0.000037
- `tap` (inference) → `tenancy-agreement#0`: similarity 0.666, rerank 0.00010
- `tap` (inference) → `tenancy-agreement#2`: similarity 0.645, rerank 0.000092
- `tap` (inference) → `tenancy-agreement#3`: similarity 0.658, rerank 0.00074
- `tap` (inference) → `washing-machine#1`: similarity 0.644, rerank 0.00092
- `tap` (inference) → `washing-machine#3`: similarity 0.643, rerank 0.0054
- `water-cut` (cross_lingual) → `meeting-notes#0`: similarity 0.653, rerank 0.000037
- `water-cut` (cross_lingual) → `tool-loans#2`: similarity 0.641, rerank 0.000037
- `water-cut` (cross_lingual) → `expenses#0`: similarity 0.643, rerank 0.000037
- `water-cut` (cross_lingual) → `expenses#1`: similarity 0.649, rerank 0.000062
- `water-cut` (cross_lingual) → `rainwater-report#0`: similarity 0.653, rerank 0.00019
- `water-cut` (cross_lingual) → `rainwater-report#2`: similarity 0.694, rerank 0.00039
- `water-cut` (cross_lingual) → `rainwater-report#3`: similarity 0.654, rerank 0.00013
- `water-cut` (cross_lingual) → `tenancy-agreement#0`: similarity 0.675, rerank 0.0070
- `water-cut` (cross_lingual) → `tenancy-agreement#1`: similarity 0.690, rerank 0.000089
- `lift` (cross_lingual) → `meeting-notes#0`: similarity 0.661, rerank 0.000056
- `lift` (cross_lingual) → `meeting-notes#1`: similarity 0.678, rerank 0.00042
- `maintenance-who` (multi) → `handbook#0`: similarity 0.654, rerank 0.00073
- `maintenance-who` (multi) → `expenses#0`: similarity 0.670, rerank 0.00072
- `maintenance-who` (multi) → `expenses#1`: similarity 0.717, rerank 0.019
- `maintenance-who` (multi) → `tenancy-agreement#0`: similarity 0.687, rerank 0.0031
- `maintenance-who` (multi) → `tenancy-agreement#2`: similarity 0.694, rerank 0.0073
- `maintenance-who` (multi) → `tenancy-agreement#3`: similarity 0.650, rerank 0.0022
- `outbound-flight` (direct) → `trip-itinerary#1`: similarity 0.764, rerank 0.96
- `kathakali` (direct) → `handbook#0`: similarity 0.642, rerank 0.00034
- `kathakali` (direct) → `meeting-notes#0`: similarity 0.644, rerank 0.00010
- `kathakali` (direct) → `expenses#0`: similarity 0.666, rerank 0.000037
- `kathakali` (direct) → `expenses#1`: similarity 0.680, rerank 0.00021
- `kathakali` (direct) → `trip-itinerary#1`: similarity 0.671, rerank 0.0061
- `trip-budget` (direct) → `meeting-notes#0`: similarity 0.644, rerank 0.022
- `trip-budget` (direct) → `expenses#0`: similarity 0.698, rerank 0.000055
- `trip-budget` (direct) → `expenses#1`: similarity 0.740, rerank 0.0014
- `trip-budget` (direct) → `trip-itinerary#0`: similarity 0.769, rerank 0.78
- `houseboat-name` (paraphrase) → `trip-itinerary#1`: similarity 0.692, rerank 0.000044
- `warm-clothes` (inference) → `expenses#1`: similarity 0.647, rerank 0.000037
- `houseboat-night` (inference) → `expenses#1`: similarity 0.644, rerank 0.00013
- `houseboat-night` (inference) → `trip-itinerary#1`: similarity 0.654, rerank 0.000037
- `trip-stays` (multi) → `expenses#0`: similarity 0.667, rerank 0.000037
- `trip-stays` (multi) → `expenses#1`: similarity 0.697, rerank 0.000037
- `trip-stays` (multi) → `trip-itinerary#1`: similarity 0.746, rerank 0.0033
- `flights-paid` (multi) → `expenses#0`: similarity 0.681, rerank 0.000041
- `flights-paid` (multi) → `trip-itinerary#0`: similarity 0.739, rerank 0.22
- `warranty-length` (direct) → `handbook#1`: similarity 0.589, rerank 0.0026
- `warranty-length` (direct) → `tenancy-agreement#3`: similarity 0.641, rerank 0.076
- `warranty-length` (direct) → `washing-machine#1`: similarity 0.753, rerank 0.0029
- `warranty-length` (direct) → `washing-machine#2`: similarity 0.707, rerank 0.0023
- `warranty-length` (direct) → `washing-machine#3`: similarity 0.690, rerank 0.00046
- `warranty-length` (direct) → `washing-machine#4`: similarity 0.800, rerank 0.0074
- `e3` (direct) → `washing-machine#0`: similarity 0.657, rerank 0.00036
- `e3` (direct) → `washing-machine#1`: similarity 0.695, rerank 0.00061
- `e3` (direct) → `washing-machine#2`: similarity 0.692, rerank 0.00020
- `e3` (direct) → `washing-machine#4`: similarity 0.679, rerank 0.000037
- `extended-warranty` (direct) → `expenses#1`: similarity 0.634, rerank 0.0062
- `extended-warranty` (direct) → `tenancy-agreement#1`: similarity 0.642, rerank 0.00047
- `extended-warranty` (direct) → `washing-machine#0`: similarity 0.768, rerank 0.020
- `extended-warranty` (direct) → `washing-machine#1`: similarity 0.751, rerank 0.00012
- `extended-warranty` (direct) → `washing-machine#2`: similarity 0.702, rerank 0.000038
- `extended-warranty` (direct) → `washing-machine#3`: similarity 0.707, rerank 0.000037
- `filter-clean` (paraphrase) → `rainwater-report#3`: similarity 0.639, rerank 0.017
- `filter-clean` (paraphrase) → `washing-machine#0`: similarity 0.670, rerank 0.000088
- `filter-clean` (paraphrase) → `washing-machine#1`: similarity 0.699, rerank 0.00017
- `filter-clean` (paraphrase) → `washing-machine#3`: similarity 0.707, rerank 0.00087
- `filter-clean` (paraphrase) → `washing-machine#4`: similarity 0.683, rerank 0.000037
- `hostel-claim` (inference) → `handbook#0`: similarity 0.650, rerank 0.000038
- `hostel-claim` (inference) → `handbook#2`: similarity 0.648, rerank 0.000037
- `hostel-claim` (inference) → `tool-loans#1`: similarity 0.644, rerank 0.000091
- `hostel-claim` (inference) → `tool-loans#2`: similarity 0.640, rerank 0.000081
- `hostel-claim` (inference) → `tool-loans#3`: similarity 0.652, rerank 0.000069
- `hostel-claim` (inference) → `tenancy-agreement#0`: similarity 0.654, rerank 0.00011
- `hostel-claim` (inference) → `washing-machine#0`: similarity 0.755, rerank 0.86
- `hostel-claim` (inference) → `washing-machine#4`: similarity 0.734, rerank 0.15
- `unregistered` (inference) → `tenancy-agreement#3`: similarity 0.633, rerank 0.0021
- `unregistered` (inference) → `washing-machine#1`: similarity 0.745, rerank 0.011
- `unregistered` (inference) → `washing-machine#2`: similarity 0.709, rerank 0.00082
- `unregistered` (inference) → `washing-machine#3`: similarity 0.707, rerank 0.00055
- `unregistered` (inference) → `washing-machine#4`: similarity 0.733, rerank 0.0026
- `flat-washer` (multi) → `tool-loans#1`: similarity 0.648, rerank 0.00041
- `flat-washer` (multi) → `tool-loans#2`: similarity 0.646, rerank 0.00019
- `flat-washer` (multi) → `tool-loans#3`: similarity 0.651, rerank 0.00013
- `flat-washer` (multi) → `expenses#0`: similarity 0.666, rerank 0.000098
- `flat-washer` (multi) → `expenses#1`: similarity 0.720, rerank 0.010
- `flat-washer` (multi) → `society-notice-hi#0`: similarity 0.642, rerank 0.000037
- `flat-washer` (multi) → `tenancy-agreement#0`: similarity 0.666, rerank 0.0015
- `flat-washer` (multi) → `washing-machine#1`: similarity 0.722, rerank 0.0034
- `flat-washer` (multi) → `washing-machine#2`: similarity 0.680, rerank 0.0032
- `flat-washer` (multi) → `washing-machine#3`: similarity 0.683, rerank 0.0021
- `tank-size` (direct) → `rainwater-report#0`: similarity 0.735, rerank 0.11
- `tank-size` (direct) → `rainwater-report#2`: similarity 0.750, rerank 0.14
- `tank-size` (direct) → `rainwater-report#3`: similarity 0.704, rerank 0.018
- `collected` (direct) → `meeting-notes#0`: similarity 0.641, rerank 0.000037
- `collected` (direct) → `tool-loans#0`: similarity 0.659, rerank 0.000037
- `collected` (direct) → `expenses#0`: similarity 0.674, rerank 0.000041
- `collected` (direct) → `expenses#1`: similarity 0.648, rerank 0.000096
- `collected` (direct) → `rainwater-report#0`: similarity 0.777, rerank 0.98
- `collected` (direct) → `rainwater-report#1`: similarity 0.761, rerank 0.061
- `collected` (direct) → `rainwater-report#3`: similarity 0.716, rerank 0.011
- `pilot-cost` (paraphrase) → `handbook#0`: similarity 0.643, rerank 0.00038
- `pilot-cost` (paraphrase) → `meeting-notes#0`: similarity 0.661, rerank 0.00023
- `pilot-cost` (paraphrase) → `tool-loans#0`: similarity 0.653, rerank 0.000037
- `pilot-cost` (paraphrase) → `tool-loans#1`: similarity 0.647, rerank 0.000092
- `pilot-cost` (paraphrase) → `tool-loans#3`: similarity 0.650, rerank 0.000037
- `pilot-cost` (paraphrase) → `expenses#0`: similarity 0.698, rerank 0.000082
- `pilot-cost` (paraphrase) → `expenses#1`: similarity 0.688, rerank 0.00044
- `pilot-cost` (paraphrase) → `rainwater-report#0`: similarity 0.732, rerank 0.011
- `pilot-cost` (paraphrase) → `rainwater-report#2`: similarity 0.778, rerank 0.00059
- `pilot-cost` (paraphrase) → `rainwater-report#3`: similarity 0.744, rerank 0.00090
- `pilot-cost` (paraphrase) → `tenancy-agreement#1`: similarity 0.654, rerank 0.00068
- `drinking` (inference) → `expenses#0`: similarity 0.653, rerank 0.000037
- `drinking` (inference) → `rainwater-report#0`: similarity 0.742, rerank 0.0033
- `drinking` (inference) → `rainwater-report#1`: similarity 0.705, rerank 0.000066
- `drinking` (inference) → `rainwater-report#3`: similarity 0.696, rerank 0.0021
- `drinking` (inference) → `society-notice-hi#0`: similarity 0.640, rerank 0.000037
- `wettest-month` (inference) → `expenses#0`: similarity 0.666, rerank 0.00014
- `wettest-month` (inference) → `expenses#1`: similarity 0.660, rerank 0.000092
- `wettest-month` (inference) → `rainwater-report#0`: similarity 0.706, rerank 0.11
- `wettest-month` (inference) → `rainwater-report#1`: similarity 0.695, rerank 0.010
- `wettest-month` (inference) → `rainwater-report#3`: similarity 0.723, rerank 0.37
- `wettest-month` (inference) → `society-notice-hi#0`: similarity 0.676, rerank 0.000037
- `wettest-month` (inference) → `washing-machine#2`: similarity 0.657, rerank 0.0017
- `rain-problems` (multi) → `meeting-notes#0`: similarity 0.642, rerank 0.00012
- `rain-problems` (multi) → `expenses#0`: similarity 0.645, rerank 0.000037
- `rain-problems` (multi) → `rainwater-report#0`: similarity 0.770, rerank 0.0031
- `rain-problems` (multi) → `rainwater-report#1`: similarity 0.762, rerank 0.00021
- `rain-problems` (multi) → `rainwater-report#2`: similarity 0.774, rerank 0.018
- `banana-oven` (direct) → `printer-guide#1`: similarity 0.646, rerank 0.0057
- `banana-oven` (direct) → `recipes#3`: similarity 0.602, rerank 0.015
- `banana-oven` (direct) → `washing-machine#2`: similarity 0.527, rerank 0.0031
- `lemon-serves` (direct) → `recipes#2`: similarity 0.726, rerank 0.00094
- `soup-hi` (cross_lingual) → `recipes#0`: similarity 0.554, rerank 0.0025
- `soup-hi` (cross_lingual) → `recipes#2`: similarity 0.540, rerank 0.044
- `rent-ta` (cross_lingual) → `expenses#0`: similarity 0.672, rerank 0.000037
- `rent-ta` (cross_lingual) → `expenses#1`: similarity 0.676, rerank 0.000037
- `rent-ta` (cross_lingual) → `tenancy-agreement#1`: similarity 0.685, rerank 0.000037
- `rent-ta` (cross_lingual) → `tenancy-agreement#2`: similarity 0.641, rerank 0.000037
- `rent-ta` (cross_lingual) → `tenancy-agreement#3`: similarity 0.649, rerank 0.000037
- `plumber` (direct) → `handbook#0`: similarity 0.574, rerank 0.0064
- `plumber` (direct) → `expenses#0`: similarity 0.666, rerank 0.0018
- `plumber` (direct) → `rainwater-report#1`: similarity 0.632, rerank 0.0040
- `plumber` (direct) → `rainwater-report#2`: similarity 0.638, rerank 0.0030
- `plumber` (direct) → `tenancy-agreement#1`: similarity 0.657, rerank 0.030
- `plumber` (direct) → `washing-machine#4`: similarity 0.547, rerank 0.0022
- `car-insurance` (direct) → `expenses#0`: similarity 0.644, rerank 0.000040
- `car-insurance` (direct) → `tenancy-agreement#1`: similarity 0.627, rerank 0.0032
- `car-insurance` (direct) → `washing-machine#4`: similarity 0.564, rerank 0.0074
- `internet-bill` (paraphrase) → `handbook#0`: similarity 0.681, rerank 0.017
- `internet-bill` (paraphrase) → `expenses#0`: similarity 0.703, rerank 0.0015
- `internet-bill` (paraphrase) → `tenancy-agreement#1`: similarity 0.658, rerank 0.00046
- `diwali-payer` (inference) → `meeting-notes#0`: similarity 0.644, rerank 0.00016
- `diwali-payer` (inference) → `tool-loans#0`: similarity 0.642, rerank 0.000037
- `diwali-payer` (inference) → `tool-loans#1`: similarity 0.645, rerank 0.00026
- `diwali-payer` (inference) → `tool-loans#2`: similarity 0.645, rerank 0.000070
- `diwali-payer` (inference) → `tool-loans#3`: similarity 0.653, rerank 0.000058
- `diwali-payer` (inference) → `expenses#0`: similarity 0.682, rerank 0.000037
- `rent-total` (multi) → `meeting-notes#0`: similarity 0.647, rerank 0.000037
- `rent-total` (multi) → `tool-loans#1`: similarity 0.651, rerank 0.000044
- `rent-total` (multi) → `tool-loans#2`: similarity 0.658, rerank 0.000037
- `rent-total` (multi) → `tool-loans#3`: similarity 0.658, rerank 0.000037
- `rent-total` (multi) → `expenses#0`: similarity 0.776, rerank 0.35
- `rent-total` (multi) → `rainwater-report#1`: similarity 0.648, rerank 0.000037
- `rent-total` (multi) → `rainwater-report#2`: similarity 0.682, rerank 0.000048
- `rent-total` (multi) → `society-notice-hi#0`: similarity 0.673, rerank 0.000037
- `rent-total` (multi) → `tenancy-agreement#0`: similarity 0.713, rerank 0.0012
- `rent-total` (multi) → `tenancy-agreement#1`: similarity 0.673, rerank 0.00014
- `rent-total` (multi) → `trip-itinerary#0`: similarity 0.648, rerank 0.000038
- `water-bill` (unanswerable) → `rainwater-report#0`: similarity 0.617, rerank 0.0063
- `water-bill` (unanswerable) → `rainwater-report#1`: similarity 0.647, rerank 0.00017
- `water-bill` (unanswerable) → `rainwater-report#2`: similarity 0.707, rerank 0.37
- `pizza` (unanswerable) → `printer-guide#0`: similarity 0.597, rerank 0.0021
- `pizza` (unanswerable) → `recipes#0`: similarity 0.677, rerank 0.00087
- `pizza` (unanswerable) → `recipes#1`: similarity 0.621, rerank 0.0024
- `pizza` (unanswerable) → `recipes#2`: similarity 0.558, rerank 0.019
- `pizza` (unanswerable) → `recipes#3`: similarity 0.625, rerank 0.0034
- `flat-parking` (unanswerable) → `society-notice-hi#0`: similarity 0.673, rerank 0.000037
- `dryer` (unanswerable) → `tenancy-agreement#3`: similarity 0.641, rerank 0.00011
- `dryer` (unanswerable) → `washing-machine#0`: similarity 0.750, rerank 0.0073
- `dryer` (unanswerable) → `washing-machine#1`: similarity 0.662, rerank 0.00020
- `dryer` (unanswerable) → `washing-machine#3`: similarity 0.709, rerank 0.000092
- `dryer` (unanswerable) → `washing-machine#4`: similarity 0.757, rerank 0.021

<details><summary>Each answerable question: its relevant passages, as the signals scored them</summary>

| Question | Kind | Relevant passages | Best similarity | Best rerank | Kept |
|---|---|---|---|---|---|
| `fee` | direct | `handbook#0` | 0.795 | 0.98 | 1/1 |
| `age` | direct | `handbook#0` | 0.763 | 0.51 | 1/1 |
| `weekday-hours` | direct | `handbook#1`, `notice-zh#0` | 0.682 | 0.79 | 2/2 |
| `induction-length` | direct | `handbook#1`, `notice-zh#0` | 0.710 | 0.78 | 2/2 |
| `booking-limit` | direct | `handbook#2` | 0.770 | 1.0 | 1/1 |
| `printer-names` | direct | `printer-guide#0` | 0.782 | 0.94 | 1/1 |
| `petg` | direct | `printer-guide#1` | 0.807 | 0.85 | 1/1 |
| `laser-repair` | direct | `meeting-notes#0` | 0.728 | 0.98 | 1/1 |
| `printer-budget` | direct | `meeting-notes#0` | 0.728 | 1.0 | 1/1 |
| `volunteer-hours` | direct | `volunteering#0` | 0.816 | 1.0 | 1/1 |
| `coordinator` | direct | `volunteering#1` | 0.701 | 0.89 | 1/1 |
| `mean-deposit` | direct | `tool-loans#0` | 0.783 | 0.0033 | 1/1 |
| `saturday-close` | paraphrase | `handbook#1`, `meeting-notes#1`, `notice-zh#0` | 0.743 | 0.21 | 3/3 |
| `sunday` | paraphrase | `handbook#1`, `meeting-notes#1`, `notice-zh#0` | 0.697 | 0.017 | 3/3 |
| `concession` | paraphrase | `handbook#0` | 0.685 | 0.0025 | 1/1 |
| `late-fee` | paraphrase | `handbook#0` | 0.640 | 0.0086 | 1/1 |
| `banned-plastics` | paraphrase | `handbook#1`, `meeting-notes#0`, `notice-zh#0` | 0.681 | 0.015 | 3/3 |
| `first-layer` | paraphrase | `printer-guide#1` | 0.780 | 0.56 | 1/1 |
| `late-arrival` | paraphrase | `handbook#2` | 0.638 | 0.0080 | 1/1 |
| `teenager` | paraphrase | `handbook#0` | 0.761 | 0.0025 | 1/1 |
| `materials` | paraphrase | `handbook#0` | 0.676 | 0.17 | 1/1 |
| `emergency` | paraphrase | `handbook#2` | 0.650 | 0.00057 | 1/1 |
| `long-print` | inference | `printer-guide#1` | 0.654 | 0.00020 | 1/1 |
| `lathe-alone` | inference | `handbook#1` | 0.751 | 0.0027 | 1/1 |
| `wedding-ring` | inference | `handbook#1` | 0.684 | 0.00054 | 1/1 |
| `new-member-laser` | inference | `handbook#1`, `notice-zh#0` | 0.759 | 0.27 | 2/2 |
| `tall-vase` | inference | `printer-guide#0` | 0.710 | 0.00022 | 1/1 |
| `become-volunteer` | multi | `volunteering#0`, `volunteering#1` | 0.721 | 0.28 | 2/2 |
| `laser-rules` | multi | `handbook#1`, `handbook#2`, `meeting-notes#0`, `notice-zh#0` | 0.811 | 0.82 | 4/4 |
| `damaged-loans` | multi | `tool-loans#0`, `tool-loans#1`, `tool-loans#2`, `tool-loans#3` | 0.857 | 0.053 | 4/4 |
| `router-borrowers` | multi | `tool-loans#1`, `tool-loans#2`, `tool-loans#3` | 0.745 | 0.0086 | 3/3 |
| `committee-decisions` | multi | `meeting-notes#0`, `meeting-notes#1` | 0.766 | 0.066 | 2/2 |
| `hi-saturday` | cross-lingual | `handbook#1`, `meeting-notes#1`, `notice-zh#0` | 0.721 | 0.026 | 3/3 |
| `hi-fee` | cross-lingual | `handbook#0` | 0.774 | 0.92 | 1/1 |
| `ta-laser` | cross-lingual | `handbook#1`, `notice-zh#0` | 0.716 | 0.000037 | 2/2 |
| `zh-pvc` | cross-lingual | `handbook#1`, `meeting-notes#0`, `notice-zh#0` | 0.719 | 1.0 | 3/3 |
| `zh-printers` | cross-lingual | `printer-guide#0` | 0.774 | 0.99 | 1/1 |
| `es-weekday` | cross-lingual | `handbook#1`, `notice-zh#0` | 0.705 | 0.000088 | 2/2 |
| `rent` | direct | `tenancy-agreement#0` | 0.767 | 0.86 | 1/1 |
| `deposit` | direct | `tenancy-agreement#0` | 0.723 | 0.39 | 1/1 |
| `guests` | direct | `tenancy-agreement#2` | 0.775 | 0.80 | 1/1 |
| `late-rent` | paraphrase | `tenancy-agreement#0` | 0.700 | 0.0077 | 1/1 |
| `leave-early` | paraphrase | `tenancy-agreement#3` | 0.699 | 0.0079 | 1/1 |
| `dog` | inference | `tenancy-agreement#2` | 0.749 | 0.025 | 1/1 |
| `tap` | inference | `tenancy-agreement#1` | 0.719 | 0.95 | 1/1 |
| `paint` | inference | `tenancy-agreement#2` | 0.635 | 0.011 | 1/1 |
| `water-cut` | cross-lingual | `society-notice-hi#0` | 0.793 | 0.94 | 1/1 |
| `lift` | cross-lingual | `society-notice-hi#0` | 0.737 | 0.000038 | 1/1 |
| `maintenance-who` | multi | `society-notice-hi#0`, `tenancy-agreement#1` | 0.766 | 0.95 | 2/2 |
| `outbound-flight` | direct | `trip-itinerary#0` | 0.709 | 0.97 | 1/1 |
| `kathakali` | direct | `trip-itinerary#0` | 0.697 | 0.46 | 1/1 |
| `trip-budget` | direct | `trip-itinerary#1` | 0.779 | 0.62 | 1/1 |
| `houseboat-name` | paraphrase | `trip-itinerary#0` | 0.703 | 0.86 | 1/1 |
| `warm-clothes` | inference | `trip-itinerary#0`, `trip-itinerary#1` | 0.741 | 0.88 | 2/2 |
| `houseboat-night` | inference | `trip-itinerary#0` | 0.685 | 0.48 | 1/1 |
| `trip-stays` | multi | `trip-itinerary#0` | 0.759 | 0.59 | 1/1 |
| `flights-paid` | multi | `expenses#1`, `trip-itinerary#1` | 0.764 | 0.56 | 2/2 |
| `warranty-length` | direct | `washing-machine#0` | 0.814 | 0.98 | 1/1 |
| `e3` | direct | `washing-machine#3` | 0.825 | 0.93 | 1/1 |
| `extended-warranty` | direct | `washing-machine#4` | 0.785 | 0.058 | 1/1 |
| `filter-clean` | paraphrase | `washing-machine#2` | 0.824 | 0.69 | 1/1 |
| `hostel-claim` | inference | `washing-machine#1` | 0.738 | 0.0047 | 1/1 |
| `unregistered` | inference | `washing-machine#0` | 0.802 | 0.36 | 1/1 |
| `flat-washer` | multi | `tenancy-agreement#1`, `tenancy-agreement#3` | 0.700 | 0.44 | 2/2 |
| `tank-size` | direct | `rainwater-report#1` | 0.761 | 0.21 | 1/1 |
| `collected` | direct | `rainwater-report#2` | 0.794 | 0.95 | 1/1 |
| `pilot-cost` | paraphrase | `rainwater-report#1` | 0.821 | 0.0091 | 1/1 |
| `drinking` | inference | `rainwater-report#2` | 0.736 | 0.00076 | 1/1 |
| `wettest-month` | inference | `rainwater-report#2` | 0.780 | 0.88 | 1/1 |
| `rain-problems` | multi | `rainwater-report#3` | 0.827 | 0.79 | 1/1 |
| `banana-oven` | direct | `recipes#0` | 0.755 | 1.0 | 1/1 |
| `lemon-serves` | direct | `recipes#1` | 0.743 | 0.096 | 1/1 |
| `eggless` | inference | `recipes#0` | 0.733 | 0.46 | 1/1 |
| `lemon-bitter` | paraphrase | `recipes#2` | 0.701 | 0.0096 | 1/1 |
| `soup-hi` | cross-lingual | `recipes#3` | 0.765 | 0.026 | 1/1 |
| `rent-ta` | cross-lingual | `tenancy-agreement#0` | 0.677 | 0.000037 | 1/1 |
| `plumber` | direct | `expenses#1` | 0.723 | 0.23 | 1/1 |
| `car-insurance` | direct | `expenses#1` | 0.687 | 0.20 | 1/1 |
| `internet-bill` | paraphrase | `expenses#1` | 0.709 | 0.0024 | 1/1 |
| `diwali-payer` | inference | `expenses#1` | 0.720 | 0.033 | 1/1 |
| `rent-total` | multi | `expenses#1` | 0.811 | 0.98 | 1/1 |

</details>

<details><summary>Similarity alone, every floor</summary>

| Floor | Precision | Recall | F1 | Kept | Let in | Lost | Questions answered | Unanswerable left quiet |
|---|---|---|---|---|---|---|---|---|
| 0.40 | 3.2% | 100.0% | 6.3% | 110 | 3284 | 0 | 81/81 | 0/14 |
| 0.41 | 3.2% | 100.0% | 6.3% | 110 | 3284 | 0 | 81/81 | 0/14 |
| 0.42 | 3.2% | 100.0% | 6.3% | 110 | 3282 | 0 | 81/81 | 0/14 |
| 0.43 | 3.2% | 100.0% | 6.3% | 110 | 3280 | 0 | 81/81 | 0/14 |
| 0.44 | 3.2% | 100.0% | 6.3% | 110 | 3276 | 0 | 81/81 | 0/14 |
| 0.45 | 3.3% | 100.0% | 6.3% | 110 | 3268 | 0 | 81/81 | 0/14 |
| 0.46 | 3.3% | 100.0% | 6.3% | 110 | 3255 | 0 | 81/81 | 0/14 |
| 0.47 | 3.3% | 100.0% | 6.4% | 110 | 3231 | 0 | 81/81 | 0/14 |
| 0.48 | 3.3% | 100.0% | 6.5% | 110 | 3180 | 0 | 81/81 | 0/14 |
| 0.49 | 3.4% | 100.0% | 6.6% | 110 | 3103 | 0 | 81/81 | 0/14 |
| 0.50 | 3.5% | 100.0% | 6.8% | 110 | 3011 | 0 | 81/81 | 0/14 |
| 0.51 | 3.7% | 100.0% | 7.1% | 110 | 2898 | 0 | 81/81 | 0/14 |
| 0.52 | 3.8% | 100.0% | 7.4% | 110 | 2769 | 0 | 81/81 | 0/14 |
| 0.53 | 4.1% | 100.0% | 7.8% | 110 | 2601 | 0 | 81/81 | 0/14 |
| 0.54 | 4.4% | 100.0% | 8.5% | 110 | 2375 | 0 | 81/81 | 0/14 |
| 0.55 | 4.9% | 100.0% | 9.3% | 110 | 2144 | 0 | 81/81 | 0/14 |
| 0.56 | 5.5% | 100.0% | 10.4% | 110 | 1894 | 0 | 81/81 | 0/14 |
| 0.57 | 6.3% | 100.0% | 11.8% | 110 | 1647 | 0 | 81/81 | 0/14 |
| 0.58 | 7.4% | 100.0% | 13.8% | 110 | 1380 | 0 | 81/81 | 1/14 |
| 0.59 | 8.7% | 100.0% | 16.1% | 110 | 1150 | 0 | 81/81 | 2/14 |
| 0.60 | 10.5% | 100.0% | 19.0% | 110 | 938 | 0 | 81/81 | 2/14 |
| 0.61 | 12.9% | 99.1% | 22.8% | 109 | 739 | 1 | 81/81 | 3/14 |
| 0.62 | 15.0% | 99.1% | 26.1% | 109 | 617 | 1 | 81/81 | 4/14 |
| 0.63 | 18.8% | 99.1% | 31.5% | 109 | 472 | 1 | 81/81 | 4/14 |
| 0.64 | 22.6% | 94.5% | 36.4% | 104 | 357 | 6 | 78/81 | 5/14 |
| 0.65 | 27.2% | 93.6% | 42.2% | 103 | 275 | 7 | 78/81 | 7/14 |
| 0.66 | 32.3% | 90.9% | 47.6% | 100 | 210 | 10 | 76/81 | 7/14 |
| 0.67 | 37.0% | 89.1% | 52.3% | 98 | 167 | 12 | 76/81 | 7/14 |
| 0.68 | 43.0% | 86.4% | 57.4% | 95 | 126 | 15 | 74/81 | 9/14 |
| 0.69 | 47.5% | 78.2% | 59.1% | 86 | 95 | 24 | 68/81 | 10/14 |
| 0.70 | 51.0% | 70.9% | 59.3% | 78 | 75 | 32 | 63/81 | 10/14 |
| 0.71 | 57.0% | 62.7% | 59.7% | 69 | 52 | 41 | 56/81 | 11/14 |
| 0.72 | 59.3% | 58.2% | 58.7% | 64 | 44 | 46 | 52/81 | 11/14 |
| 0.73 | 61.8% | 50.0% | 55.3% | 55 | 34 | 55 | 45/81 | 11/14 |
| 0.74 | 64.0% | 43.6% | 51.9% | 48 | 27 | 62 | 41/81 | 12/14 |
| 0.75 | 64.5% | 36.4% | 46.5% | 40 | 22 | 70 | 36/81 | 12/14 |
| 0.76 | 70.0% | 31.8% | 43.8% | 35 | 15 | 75 | 32/81 | 13/14 |
| 0.77 | 75.0% | 24.5% | 37.0% | 27 | 9 | 83 | 24/81 | 14/14 |
| 0.78 | 88.0% | 20.0% | 32.6% | 22 | 3 | 88 | 19/81 | 14/14 |
| 0.79 | 94.4% | 15.5% | 26.6% | 17 | 1 | 93 | 14/81 | 14/14 |
| 0.80 | 100.0% | 12.7% | 22.6% | 14 | 0 | 96 | 11/81 | 14/14 |

</details>

<details><summary>Rerank alone, every floor</summary>

| Floor | Precision | Recall | F1 | Kept | Let in | Lost | Questions answered | Unanswerable left quiet |
|---|---|---|---|---|---|---|---|---|
| 0.00005 | 12.7% | 94.5% | 22.4% | 104 | 715 | 6 | 78/81 | 2/14 |
| 0.0001 | 16.6% | 92.7% | 28.2% | 102 | 512 | 8 | 77/81 | 2/14 |
| 0.0002 | 21.7% | 92.7% | 35.1% | 102 | 369 | 8 | 77/81 | 4/14 |
| 0.0005 | 29.3% | 90.9% | 44.3% | 100 | 241 | 10 | 75/81 | 5/14 |
| 0.001 | 35.3% | 87.3% | 50.3% | 96 | 176 | 14 | 72/81 | 5/14 |
| 0.002 | 41.3% | 84.5% | 55.5% | 93 | 132 | 17 | 72/81 | 6/14 |
| 0.005 | 50.9% | 74.5% | 60.5% | 82 | 79 | 28 | 66/81 | 9/14 |
| 0.01 | 57.1% | 65.5% | 61.0% | 72 | 54 | 38 | 59/81 | 9/14 |
| 0.02 | 67.0% | 60.9% | 63.8% | 67 | 33 | 43 | 56/81 | 10/14 |
| 0.05 | 71.1% | 53.6% | 61.1% | 59 | 24 | 51 | 52/81 | 12/14 |
| 0.1 | 75.0% | 49.1% | 59.3% | 54 | 18 | 56 | 48/81 | 12/14 |
| 0.2 | 78.1% | 45.5% | 57.5% | 50 | 14 | 60 | 47/81 | 12/14 |
| 0.3 | 78.2% | 39.1% | 52.1% | 43 | 12 | 67 | 41/81 | 12/14 |
| 0.5 | 85.7% | 32.7% | 47.4% | 36 | 6 | 74 | 35/81 | 13/14 |

</details>

<details><summary>Either signal: the 25 best F1 keeping 95.0%</summary>

| Floors | Precision | Recall | F1 | Kept | Let in | Lost | Questions answered | Unanswerable left quiet |
|---|---|---|---|---|---|---|---|---|
| similarity ≥ 0.69 or rerank ≥ 0.002 | 37.5% | 96.4% | 53.9% | 106 | 177 | 4 | 77/81 | 6/14 |
| similarity ≥ 0.68 or rerank ≥ 0.002 | 34.9% | 97.3% | 51.3% | 107 | 200 | 3 | 78/81 | 6/14 |
| similarity ≥ 0.67 or rerank ≥ 0.005 | 34.2% | 95.5% | 50.4% | 105 | 202 | 5 | 79/81 | 6/14 |
| similarity ≥ 0.69 or rerank ≥ 0.001 | 33.1% | 96.4% | 49.3% | 106 | 214 | 4 | 77/81 | 5/14 |
| similarity ≥ 0.67 or rerank ≥ 0.002 | 31.7% | 98.2% | 47.9% | 108 | 233 | 2 | 79/81 | 5/14 |
| similarity ≥ 0.68 or rerank ≥ 0.001 | 31.2% | 97.3% | 47.2% | 107 | 236 | 3 | 78/81 | 5/14 |
| similarity ≥ 0.66 or rerank ≥ 0.005 | 30.5% | 96.4% | 46.3% | 106 | 242 | 4 | 79/81 | 6/14 |
| similarity ≥ 0.67 or rerank ≥ 0.001 | 29.0% | 98.2% | 44.7% | 108 | 265 | 2 | 79/81 | 4/14 |
| similarity ≥ 0.70 or rerank ≥ 0.0005 | 29.0% | 96.4% | 44.5% | 106 | 260 | 4 | 79/81 | 5/14 |
| similarity ≥ 0.66 or rerank ≥ 0.002 | 28.4% | 98.2% | 44.1% | 108 | 272 | 2 | 79/81 | 5/14 |
| similarity ≥ 0.69 or rerank ≥ 0.0005 | 28.4% | 98.2% | 44.1% | 108 | 272 | 2 | 79/81 | 5/14 |
| similarity ≥ 0.68 or rerank ≥ 0.0005 | 26.9% | 98.2% | 42.3% | 108 | 293 | 2 | 79/81 | 5/14 |
| similarity ≥ 0.65 or rerank ≥ 0.01 | 26.8% | 96.4% | 42.0% | 106 | 289 | 4 | 79/81 | 6/14 |
| similarity ≥ 0.66 or rerank ≥ 0.001 | 26.4% | 98.2% | 41.6% | 108 | 301 | 2 | 79/81 | 4/14 |
| similarity ≥ 0.65 or rerank ≥ 0.005 | 26.2% | 98.2% | 41.4% | 108 | 304 | 2 | 81/81 | 6/14 |
| similarity ≥ 0.67 or rerank ≥ 0.0005 | 25.6% | 99.1% | 40.7% | 109 | 316 | 1 | 80/81 | 4/14 |
| similarity ≥ 0.65 or rerank ≥ 0.002 | 25.0% | 100.0% | 40.0% | 110 | 330 | 0 | 81/81 | 5/14 |
| similarity ≥ 0.65 or rerank ≥ 0.001 | 23.7% | 100.0% | 38.3% | 110 | 355 | 0 | 81/81 | 4/14 |
| similarity ≥ 0.66 or rerank ≥ 0.0005 | 23.7% | 99.1% | 38.2% | 109 | 351 | 1 | 80/81 | 4/14 |
| similarity ≥ 0.64 or rerank ≥ 0.01 | 22.3% | 96.4% | 36.2% | 106 | 369 | 4 | 79/81 | 5/14 |
| similarity ≥ 0.64 or rerank ≥ 0.005 | 22.2% | 98.2% | 36.2% | 108 | 379 | 2 | 81/81 | 5/14 |
| similarity ≥ 0.71 or rerank ≥ 0.0002 | 22.0% | 96.4% | 35.8% | 106 | 376 | 4 | 79/81 | 4/14 |
| similarity ≥ 0.73 or rerank ≥ 0.0002 | 22.0% | 95.5% | 35.8% | 105 | 372 | 5 | 78/81 | 4/14 |
| similarity ≥ 0.72 or rerank ≥ 0.0002 | 21.9% | 95.5% | 35.7% | 105 | 374 | 5 | 78/81 | 4/14 |
| similarity ≥ 0.70 or rerank ≥ 0.0002 | 21.7% | 97.3% | 35.5% | 107 | 385 | 3 | 80/81 | 4/14 |

</details>

## Answers from documents: retrieval

The corpus indexed through the app (13 documents, 36 passages, the app's own passage cleaning and embedder `embeddinggemma-2@512`), searched as a user with `hybrid_search_chunks` for the top 20, reranked by `bge-reranker-base`, kept by the app's floors, and fitted to the prompt of `groq:openai/gpt-oss-120b` (1920 tokens for passages, at most 8). A passage is relevant when it holds an answer's words. Recall counts relevant passages; MRR is the mean of 1 / the place of the first relevant passage in the prompt.

### As the app searches: words and meaning

| Questions | Kind | Search recall@20 | Prompt recall | MRR | Answerable with a relevant passage | Unanswerable left quiet | Passages in a prompt |
|---|---|---|---|---|---|---|---|
| 27 | direct | 100.0% | 100.0% | 0.920 | 27/27 | – | 5.1 |
| 17 | paraphrase | 100.0% | 100.0% | 0.873 | 17/17 | – | 4.6 |
| 16 | inference | 100.0% | 100.0% | 0.865 | 16/16 | – | 4.8 |
| 11 | multi | 100.0% | 95.8% | 1.000 | 11/11 | – | 5.5 |
| 10 | cross-lingual | 100.0% | 100.0% | 0.850 | 10/10 | – | 4.9 |
| 6 | follow-up | 100.0% | 85.7% | 0.750 | 5/6 | – | 4.3 |
| 14 | unanswerable | – | – | – | – | 5/14 | 3.1 |
| 101 | all | 100.0% | 98.3% | 0.891 | 86/87 | 5/14 | 4.7 |

### By words alone (no embedding of the message)

| Questions | Kind | Search recall@20 | Prompt recall | MRR | Answerable with a relevant passage | Unanswerable left quiet | Passages in a prompt |
|---|---|---|---|---|---|---|---|
| 27 | direct | 93.1% | 93.1% | 0.920 | 27/27 | – | 3.2 |
| 17 | paraphrase | 82.6% | 78.3% | 0.794 | 15/17 | – | 1.6 |
| 16 | inference | 94.4% | 72.2% | 0.708 | 12/16 | – | 1.8 |
| 11 | multi | 91.7% | 75.0% | 1.000 | 11/11 | – | 3.0 |
| 10 | cross-lingual | 0.0% | 0.0% | 0.000 | 0/10 | – | 0.1 |
| 6 | follow-up | 85.7% | 57.1% | 0.667 | 4/6 | – | 1.2 |
| 14 | unanswerable | – | – | – | – | 8/14 | 1.6 |
| 101 | all | 77.8% | 68.4% | 0.743 | 69/87 | 8/14 | 2.0 |

### Follow-up questions: as written, and after the question they follow

| Questions | Kind | Search recall@20 | Prompt recall | MRR | Answerable with a relevant passage | Unanswerable left quiet | Passages in a prompt |
|---|---|---|---|---|---|---|---|
| 6 | as written | 100.0% | 85.7% | 0.750 | 5/6 | – | 4.3 |
| 6 | with the question before | 100.0% | 100.0% | 0.917 | 6/6 | – | 5.8 |

Reranking read 1499856 tokens.

### Answerable questions whose prompt misses relevant passages (2)

- `maintenance-who` (multi): 1 of 2 relevant in the prompt of 7, the first at 1; the search found 2
- `deposit-back` (follow-up): 0 of 1 relevant in the prompt of 5; the search found 1

### Unanswerable questions whose prompt carries passages (9)

- `cafe`: 5 of 5 passages
- `chai`: 4 of 4 passages
- `laser-price`: 3 of 6 passages
- `cnc-induction`: 4 of 5 passages
- `cancel`: 2 of 4 passages
- `water-bill`: 3 of 6 passages
- `pizza`: 5 of 5 passages
- `flat-parking`: 1 of 2 passages
- `dryer`: 5 of 6 passages

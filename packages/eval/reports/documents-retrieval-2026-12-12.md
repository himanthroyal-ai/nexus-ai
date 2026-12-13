# Document retrieval evaluation, 2026-12-12

## Decision

The app's floors are **similarity ≥ 0.64 or rerank ≥ 0.002** (`DOCUMENT_RETRIEVAL`), down from the placeholders 0.6 and 0.01. The tables below are from the third of three runs; Workers AI's scores vary slightly between runs, which moved a few rows by one or two pairs but never the app's floors' recall.

- **Every relevant passage is kept**, and every answerable question gets at least one. A lost passage costs the most: the answer then says the documents don't cover something they do.
- **Irrelevant passages let in fall from 311 (the placeholders, first run) to 142.** Nearly all share the question's subject, as every passage here is about the same makerspace. The prompt tells the model to say when the passages don't answer, and at most 8 passages, best first, go into a prompt.
- **6 of the 9 questions the documents can't answer get no passages**, so the answer says nothing in the documents is about them. The other 3 (a café, the laser cutter's hourly price, a CNC router induction) are near misses: the makerspace, the laser cutter and the CNC router are in the passages.
- **Either signal alone loses many relevant passages.** The reranker is sure of direct questions (median 0.89) but scores paraphrases (median 0.010) and questions that need a step of reasoning (median 0.0027) close to unrelated text (0.00004). It also scored the table of the loans file's columns low (0.0033) for a direct question about it. Embedding similarity catches those passages, but in a corpus about one subject the irrelevant ones are nearly as alike (median 0.606 against 0.720).
- **0.64 rather than 0.65.** Both keep every relevant passage here, but two sit at 0.650 and 0.651, so 0.64 leaves a margin, as the memory floor does with the same embedder. It costs about 30 more irrelevant passages across 47 questions.
- **Questions in other languages than the passages:** the reranker was sure of both Chinese questions (best 0.99 and 1.0) and of one Hindi question (0.92), unsure of the other Hindi question (0.026), and blind to the Tamil and the Spanish question (0.000037 and 0.000088, the score of unrelated text). Similarity (0.71 and 0.72) kept their passages. The earlier probe, on a different example, had found Tamil easy for the reranker: it is not reliable in Tamil or Spanish, so similarity is the safety net there.
- **Limits.** One small corpus (14 passages about one subject) and 47 questions: a first calibration. Phase 6's evaluation task measures these floors again on more documents.

## Answers from documents: the relevance floors

Embedder `embeddinggemma-2@512`, reranker `bge-reranker-base`, datasets `documents-passages.v1` (14 passages the app's parsers cut from the fixture corpus) and `documents-questions.v1` (12 direct, 10 paraphrase, 5 inference, 5 multi, 6 cross-lingual, 9 unanswerable questions): 640 labelled question–passage pairs, and 18 arguable ones left out. Measured by the API's live tests with the app's own embedding input, reranker input and question cut. A passage goes into the answer's prompt when either signal is over its floor.

| Signal | Relevant pairs | Irrelevant pairs |
|---|---|---|
| Similarity | 0.616–0.846, median 0.720 (63) | 0.418–0.776, median 0.606 (577) |
| Rerank | 0.00004–0.99744, median 0.02591 (63) | 0.00004–0.94208, median 0.00004 (577) |

| Relevant pairs, by kind of question | Similarity | Rerank |
|---|---|---|
| direct | 0.670–0.811, median 0.751 (14) | 0.00169–0.99744, median 0.89143 (14) |
| paraphrase | 0.616–0.776, median 0.680 (16) | 0.00057–0.56380, median 0.01029 (16) |
| inference | 0.651–0.763, median 0.758 (6) | 0.00020–0.26837, median 0.00271 (6) |
| multi | 0.679–0.846, median 0.747 (15) | 0.00008–0.82090, median 0.03818 (15) |
| cross-lingual | 0.637–0.773, median 0.713 (12) | 0.00004–0.99696, median 0.02591 (12) |
| unanswerable | – | – |

| | Floors | Precision | Recall | F1 | Kept | Let in | Lost | Questions answered | Unanswerable left quiet |
|---|---|---|---|---|---|---|---|---|---|
| The app's floors | similarity ≥ 0.64 or rerank ≥ 0.002 | 30.7% | 100.0% | 47.0% | 63 | 142 | 0 | 38/38 | 6/9 |
| The best F1 keeping 95.0% | similarity ≥ 0.69 or rerank ≥ 0.002 | 52.2% | 95.2% | 67.4% | 60 | 55 | 3 | 35/38 | 6/9 |
| The best F1 keeping 100.0% | similarity ≥ 0.69 or rerank ≥ 0.0002 | 35.8% | 100.0% | 52.7% | 63 | 113 | 0 | 38/38 | 4/9 |
| Similarity alone, best F1 | similarity ≥ 0.71 | 70.9% | 61.9% | 66.1% | 39 | 16 | 24 | 28/38 | 7/9 |
| Rerank alone, best F1 | rerank ≥ 0.002 | 57.3% | 81.0% | 67.1% | 51 | 38 | 12 | 32/38 | 6/9 |

Reranking all 47 questions against every passage read 336896 tokens: 95.2 neurons.

### Relevant passages the app's floors lose (0)

None.

### Irrelevant passages they let in (142)

- `fee` (direct) → `handbook#1`: similarity 0.647, rerank 0.000056
- `fee` (direct) → `handbook#2`: similarity 0.679, rerank 0.00050
- `fee` (direct) → `volunteering#0`: similarity 0.657, rerank 0.00011
- `age` (direct) → `volunteering#0`: similarity 0.644, rerank 0.00028
- `weekday-hours` (direct) → `handbook#2`: similarity 0.661, rerank 0.37
- `weekday-hours` (direct) → `meeting-notes#1`: similarity 0.696, rerank 0.94
- `weekday-hours` (direct) → `volunteering#0`: similarity 0.609, rerank 0.0032
- `induction-length` (direct) → `handbook#2`: similarity 0.678, rerank 0.0037
- `induction-length` (direct) → `meeting-notes#0`: similarity 0.648, rerank 0.00045
- `booking-limit` (direct) → `handbook#0`: similarity 0.665, rerank 0.00088
- `booking-limit` (direct) → `handbook#1`: similarity 0.701, rerank 0.013
- `booking-limit` (direct) → `meeting-notes#1`: similarity 0.683, rerank 0.0083
- `booking-limit` (direct) → `notice-zh#0`: similarity 0.688, rerank 0.00013
- `booking-limit` (direct) → `printer-guide#1`: similarity 0.636, rerank 0.0059
- `booking-limit` (direct) → `volunteering#0`: similarity 0.698, rerank 0.017
- `booking-limit` (direct) → `volunteering#1`: similarity 0.665, rerank 0.00038
- `printer-names` (direct) → `handbook#2`: similarity 0.688, rerank 0.40
- `printer-names` (direct) → `meeting-notes#0`: similarity 0.698, rerank 0.32
- `printer-names` (direct) → `meeting-notes#1`: similarity 0.674, rerank 0.064
- `printer-names` (direct) → `notice-zh#0`: similarity 0.650, rerank 0.00026
- `printer-names` (direct) → `printer-guide#1`: similarity 0.684, rerank 0.020
- `printer-names` (direct) → `tool-loans#0`: similarity 0.657, rerank 0.000057
- `printer-names` (direct) → `tool-loans#1`: similarity 0.657, rerank 0.0022
- `printer-names` (direct) → `tool-loans#2`: similarity 0.656, rerank 0.0027
- `printer-names` (direct) → `tool-loans#3`: similarity 0.659, rerank 0.00050
- `petg` (direct) → `printer-guide#0`: similarity 0.644, rerank 0.048
- `laser-repair` (direct) → `handbook#1`: similarity 0.641, rerank 0.000060
- `laser-repair` (direct) → `handbook#2`: similarity 0.658, rerank 0.000084
- `laser-repair` (direct) → `notice-zh#0`: similarity 0.647, rerank 0.000037
- `laser-repair` (direct) → `tool-loans#0`: similarity 0.646, rerank 0.000037
- `laser-repair` (direct) → `tool-loans#1`: similarity 0.673, rerank 0.0013
- `laser-repair` (direct) → `tool-loans#2`: similarity 0.668, rerank 0.00033
- `laser-repair` (direct) → `tool-loans#3`: similarity 0.666, rerank 0.00018
- `printer-budget` (direct) → `handbook#2`: similarity 0.664, rerank 0.014
- `printer-budget` (direct) → `printer-guide#0`: similarity 0.681, rerank 0.0040
- `printer-budget` (direct) → `printer-guide#1`: similarity 0.656, rerank 0.0011
- `printer-budget` (direct) → `tool-loans#0`: similarity 0.660, rerank 0.000037
- `printer-budget` (direct) → `tool-loans#1`: similarity 0.665, rerank 0.00022
- `printer-budget` (direct) → `tool-loans#2`: similarity 0.664, rerank 0.00017
- `printer-budget` (direct) → `tool-loans#3`: similarity 0.666, rerank 0.000042
- `volunteer-hours` (direct) → `handbook#0`: similarity 0.704, rerank 0.00015
- `volunteer-hours` (direct) → `handbook#1`: similarity 0.681, rerank 0.0040
- `volunteer-hours` (direct) → `handbook#2`: similarity 0.702, rerank 0.0056
- `volunteer-hours` (direct) → `meeting-notes#1`: similarity 0.688, rerank 0.025
- `volunteer-hours` (direct) → `notice-zh#0`: similarity 0.648, rerank 0.000082
- `volunteer-hours` (direct) → `volunteering#1`: similarity 0.723, rerank 0.0090
- `coordinator` (direct) → `meeting-notes#1`: similarity 0.657, rerank 0.00051
- `coordinator` (direct) → `volunteering#0`: similarity 0.695, rerank 0.0011
- `mean-deposit` (direct) → `tool-loans#1`: similarity 0.770, rerank 0.0037
- `mean-deposit` (direct) → `tool-loans#2`: similarity 0.774, rerank 0.0039
- `mean-deposit` (direct) → `tool-loans#3`: similarity 0.773, rerank 0.0021
- `saturday-close` (paraphrase) → `handbook#2`: similarity 0.644, rerank 0.0045
- `sunday` (paraphrase) → `volunteering#1`: similarity 0.630, rerank 0.0029
- `late-fee` (paraphrase) → `meeting-notes#1`: similarity 0.642, rerank 0.00042
- `teenager` (paraphrase) → `handbook#2`: similarity 0.661, rerank 0.00030
- `teenager` (paraphrase) → `volunteering#0`: similarity 0.664, rerank 0.000074
- `teenager` (paraphrase) → `volunteering#1`: similarity 0.652, rerank 0.000039
- `materials` (paraphrase) → `handbook#1`: similarity 0.646, rerank 0.000098
- `materials` (paraphrase) → `meeting-notes#0`: similarity 0.643, rerank 0.000038
- `materials` (paraphrase) → `notice-zh#0`: similarity 0.656, rerank 0.000037
- `materials` (paraphrase) → `tool-loans#0`: similarity 0.659, rerank 0.000037
- `materials` (paraphrase) → `tool-loans#1`: similarity 0.673, rerank 0.00011
- `materials` (paraphrase) → `tool-loans#2`: similarity 0.673, rerank 0.000098
- `materials` (paraphrase) → `tool-loans#3`: similarity 0.672, rerank 0.000044
- `emergency` (paraphrase) → `handbook#1`: similarity 0.703, rerank 0.0012
- `emergency` (paraphrase) → `meeting-notes#1`: similarity 0.658, rerank 0.000074
- `emergency` (paraphrase) → `notice-zh#0`: similarity 0.645, rerank 0.000037
- `emergency` (paraphrase) → `tool-loans#0`: similarity 0.645, rerank 0.000038
- `emergency` (paraphrase) → `tool-loans#1`: similarity 0.664, rerank 0.000044
- `emergency` (paraphrase) → `tool-loans#2`: similarity 0.657, rerank 0.000051
- `emergency` (paraphrase) → `tool-loans#3`: similarity 0.659, rerank 0.000075
- `emergency` (paraphrase) → `volunteering#0`: similarity 0.674, rerank 0.0010
- `long-print` (inference) → `handbook#1`: similarity 0.648, rerank 0.00041
- `long-print` (inference) → `handbook#2`: similarity 0.684, rerank 0.0014
- `long-print` (inference) → `meeting-notes#1`: similarity 0.702, rerank 0.0016
- `long-print` (inference) → `notice-zh#0`: similarity 0.653, rerank 0.0072
- `long-print` (inference) → `volunteering#0`: similarity 0.654, rerank 0.000038
- `long-print` (inference) → `volunteering#1`: similarity 0.676, rerank 0.00013
- `lathe-alone` (inference) → `handbook#2`: similarity 0.696, rerank 0.000037
- `lathe-alone` (inference) → `meeting-notes#0`: similarity 0.662, rerank 0.000037
- `lathe-alone` (inference) → `meeting-notes#1`: similarity 0.686, rerank 0.000039
- `lathe-alone` (inference) → `notice-zh#0`: similarity 0.684, rerank 0.000037
- `lathe-alone` (inference) → `printer-guide#1`: similarity 0.675, rerank 0.00011
- `lathe-alone` (inference) → `tool-loans#0`: similarity 0.670, rerank 0.000037
- `lathe-alone` (inference) → `tool-loans#1`: similarity 0.685, rerank 0.000037
- `lathe-alone` (inference) → `tool-loans#2`: similarity 0.689, rerank 0.000037
- `lathe-alone` (inference) → `tool-loans#3`: similarity 0.695, rerank 0.000037
- `lathe-alone` (inference) → `volunteering#0`: similarity 0.663, rerank 0.000037
- `wedding-ring` (inference) → `handbook#2`: similarity 0.655, rerank 0.000037
- `wedding-ring` (inference) → `tool-loans#3`: similarity 0.647, rerank 0.00014
- `new-member-laser` (inference) → `handbook#0`: similarity 0.676, rerank 0.000037
- `new-member-laser` (inference) → `handbook#2`: similarity 0.776, rerank 0.031
- `new-member-laser` (inference) → `meeting-notes#0`: similarity 0.710, rerank 0.0018
- `new-member-laser` (inference) → `meeting-notes#1`: similarity 0.691, rerank 0.000037
- `new-member-laser` (inference) → `tool-loans#0`: similarity 0.680, rerank 0.000037
- `new-member-laser` (inference) → `tool-loans#1`: similarity 0.713, rerank 0.000038
- `new-member-laser` (inference) → `tool-loans#2`: similarity 0.716, rerank 0.000038
- `new-member-laser` (inference) → `tool-loans#3`: similarity 0.712, rerank 0.000037
- `tall-vase` (inference) → `handbook#2`: similarity 0.641, rerank 0.000045
- `tall-vase` (inference) → `notice-zh#0`: similarity 0.644, rerank 0.000037
- `tall-vase` (inference) → `printer-guide#1`: similarity 0.680, rerank 0.00026
- `become-volunteer` (multi) → `meeting-notes#1`: similarity 0.577, rerank 0.0065
- `laser-rules` (multi) → `handbook#0`: similarity 0.674, rerank 0.000039
- `laser-rules` (multi) → `meeting-notes#1`: similarity 0.669, rerank 0.00013
- `laser-rules` (multi) → `printer-guide#0`: similarity 0.648, rerank 0.0026
- `laser-rules` (multi) → `printer-guide#1`: similarity 0.669, rerank 0.00041
- `laser-rules` (multi) → `tool-loans#0`: similarity 0.644, rerank 0.000037
- `laser-rules` (multi) → `tool-loans#1`: similarity 0.646, rerank 0.00039
- `damaged-loans` (multi) → `meeting-notes#0`: similarity 0.666, rerank 0.00025
- `damaged-loans` (multi) → `notice-zh#0`: similarity 0.646, rerank 0.000037
- `router-borrowers` (multi) → `handbook#2`: similarity 0.650, rerank 0.00057
- `router-borrowers` (multi) → `meeting-notes#0`: similarity 0.650, rerank 0.000037
- `router-borrowers` (multi) → `meeting-notes#1`: similarity 0.644, rerank 0.000037
- `router-borrowers` (multi) → `tool-loans#0`: similarity 0.728, rerank 0.000037
- `hi-saturday` (cross_lingual) → `printer-guide#0`: similarity 0.677, rerank 0.000037
- `hi-saturday` (cross_lingual) → `volunteering#0`: similarity 0.695, rerank 0.000097
- `hi-fee` (cross_lingual) → `handbook#2`: similarity 0.647, rerank 0.000065
- `hi-fee` (cross_lingual) → `volunteering#0`: similarity 0.648, rerank 0.000037
- `ta-laser` (cross_lingual) → `handbook#2`: similarity 0.679, rerank 0.000037
- `ta-laser` (cross_lingual) → `meeting-notes#0`: similarity 0.658, rerank 0.000037
- `ta-laser` (cross_lingual) → `tool-loans#1`: similarity 0.650, rerank 0.000037
- `ta-laser` (cross_lingual) → `tool-loans#2`: similarity 0.642, rerank 0.000037
- `zh-pvc` (cross_lingual) → `handbook#2`: similarity 0.620, rerank 0.0037
- `zh-printers` (cross_lingual) → `handbook#2`: similarity 0.650, rerank 0.0011
- `zh-printers` (cross_lingual) → `notice-zh#0`: similarity 0.719, rerank 0.014
- `zh-printers` (cross_lingual) → `printer-guide#1`: similarity 0.641, rerank 0.000082
- `es-weekday` (cross_lingual) → `meeting-notes#1`: similarity 0.712, rerank 0.000065
- `es-weekday` (cross_lingual) → `volunteering#0`: similarity 0.647, rerank 0.000037
- `cafe` (unanswerable) → `handbook#0`: similarity 0.667, rerank 0.024
- `cafe` (unanswerable) → `handbook#2`: similarity 0.660, rerank 0.000051
- `cafe` (unanswerable) → `notice-zh#0`: similarity 0.694, rerank 0.00049
- `cafe` (unanswerable) → `printer-guide#0`: similarity 0.750, rerank 0.0099
- `cafe` (unanswerable) → `volunteering#0`: similarity 0.716, rerank 0.0070
- `laser-price` (unanswerable) → `handbook#0`: similarity 0.683, rerank 0.00027
- `laser-price` (unanswerable) → `meeting-notes#1`: similarity 0.657, rerank 0.000038
- `laser-price` (unanswerable) → `notice-zh#0`: similarity 0.737, rerank 0.00012
- `laser-price` (unanswerable) → `volunteering#0`: similarity 0.712, rerank 0.0024
- `cnc-induction` (unanswerable) → `handbook#1`: similarity 0.690, rerank 0.00070
- `cnc-induction` (unanswerable) → `notice-zh#0`: similarity 0.659, rerank 0.000037
- `cnc-induction` (unanswerable) → `tool-loans#1`: similarity 0.649, rerank 0.0034
- `cnc-induction` (unanswerable) → `tool-loans#2`: similarity 0.650, rerank 0.0012
- `cnc-induction` (unanswerable) → `tool-loans#3`: similarity 0.643, rerank 0.0028

<details><summary>Each answerable question: its relevant passages, as the signals scored them</summary>

| Question | Kind | Relevant passages | Best similarity | Best rerank | Kept |
|---|---|---|---|---|---|
| `fee` | direct | `handbook#0` | 0.783 | 0.98 | 1/1 |
| `age` | direct | `handbook#0` | 0.751 | 0.51 | 1/1 |
| `weekday-hours` | direct | `handbook#1`, `notice-zh#0` | 0.696 | 0.79 | 2/2 |
| `induction-length` | direct | `handbook#1`, `notice-zh#0` | 0.717 | 0.78 | 2/2 |
| `booking-limit` | direct | `handbook#2` | 0.772 | 1.0 | 1/1 |
| `printer-names` | direct | `printer-guide#0` | 0.783 | 0.94 | 1/1 |
| `petg` | direct | `printer-guide#1` | 0.811 | 0.85 | 1/1 |
| `laser-repair` | direct | `meeting-notes#0` | 0.715 | 0.98 | 1/1 |
| `printer-budget` | direct | `meeting-notes#0` | 0.710 | 1.0 | 1/1 |
| `volunteer-hours` | direct | `volunteering#0` | 0.811 | 1.0 | 1/1 |
| `coordinator` | direct | `volunteering#1` | 0.729 | 0.89 | 1/1 |
| `mean-deposit` | direct | `tool-loans#0` | 0.785 | 0.0033 | 1/1 |
| `saturday-close` | paraphrase | `handbook#1`, `meeting-notes#1`, `notice-zh#0` | 0.740 | 0.21 | 3/3 |
| `sunday` | paraphrase | `handbook#1`, `meeting-notes#1`, `notice-zh#0` | 0.698 | 0.017 | 3/3 |
| `concession` | paraphrase | `handbook#0` | 0.669 | 0.0025 | 1/1 |
| `late-fee` | paraphrase | `handbook#0` | 0.632 | 0.0086 | 1/1 |
| `banned-plastics` | paraphrase | `handbook#1`, `meeting-notes#0`, `notice-zh#0` | 0.681 | 0.015 | 3/3 |
| `first-layer` | paraphrase | `printer-guide#1` | 0.776 | 0.56 | 1/1 |
| `late-arrival` | paraphrase | `handbook#2` | 0.635 | 0.0080 | 1/1 |
| `teenager` | paraphrase | `handbook#0` | 0.751 | 0.0025 | 1/1 |
| `materials` | paraphrase | `handbook#0` | 0.667 | 0.17 | 1/1 |
| `emergency` | paraphrase | `handbook#2` | 0.650 | 0.00057 | 1/1 |
| `long-print` | inference | `printer-guide#1` | 0.651 | 0.00020 | 1/1 |
| `lathe-alone` | inference | `handbook#1` | 0.763 | 0.0027 | 1/1 |
| `wedding-ring` | inference | `handbook#1` | 0.680 | 0.00054 | 1/1 |
| `new-member-laser` | inference | `handbook#1`, `notice-zh#0` | 0.762 | 0.27 | 2/2 |
| `tall-vase` | inference | `printer-guide#0` | 0.716 | 0.00022 | 1/1 |
| `become-volunteer` | multi | `volunteering#0`, `volunteering#1` | 0.733 | 0.28 | 2/2 |
| `laser-rules` | multi | `handbook#1`, `handbook#2`, `meeting-notes#0`, `notice-zh#0` | 0.809 | 0.82 | 4/4 |
| `damaged-loans` | multi | `tool-loans#0`, `tool-loans#1`, `tool-loans#2`, `tool-loans#3` | 0.846 | 0.053 | 4/4 |
| `router-borrowers` | multi | `tool-loans#1`, `tool-loans#2`, `tool-loans#3` | 0.747 | 0.0086 | 3/3 |
| `committee-decisions` | multi | `meeting-notes#0`, `meeting-notes#1` | 0.757 | 0.066 | 2/2 |
| `hi-saturday` | cross-lingual | `handbook#1`, `meeting-notes#1`, `notice-zh#0` | 0.717 | 0.026 | 3/3 |
| `hi-fee` | cross-lingual | `handbook#0` | 0.764 | 0.92 | 1/1 |
| `ta-laser` | cross-lingual | `handbook#1`, `notice-zh#0` | 0.713 | 0.000037 | 2/2 |
| `zh-pvc` | cross-lingual | `handbook#1`, `meeting-notes#0`, `notice-zh#0` | 0.720 | 1.0 | 3/3 |
| `zh-printers` | cross-lingual | `printer-guide#0` | 0.773 | 0.99 | 1/1 |
| `es-weekday` | cross-lingual | `handbook#1`, `notice-zh#0` | 0.722 | 0.000088 | 2/2 |

</details>

<details><summary>Similarity alone, every floor</summary>

| Floor | Precision | Recall | F1 | Kept | Let in | Lost | Questions answered | Unanswerable left quiet |
|---|---|---|---|---|---|---|---|---|
| 0.40 | 9.8% | 100.0% | 17.9% | 63 | 577 | 0 | 38/38 | 0/9 |
| 0.41 | 9.8% | 100.0% | 17.9% | 63 | 577 | 0 | 38/38 | 0/9 |
| 0.42 | 9.9% | 100.0% | 17.9% | 63 | 576 | 0 | 38/38 | 0/9 |
| 0.43 | 9.9% | 100.0% | 17.9% | 63 | 576 | 0 | 38/38 | 0/9 |
| 0.44 | 9.9% | 100.0% | 17.9% | 63 | 576 | 0 | 38/38 | 0/9 |
| 0.45 | 9.9% | 100.0% | 17.9% | 63 | 576 | 0 | 38/38 | 0/9 |
| 0.46 | 9.9% | 100.0% | 18.0% | 63 | 574 | 0 | 38/38 | 0/9 |
| 0.47 | 9.9% | 100.0% | 18.0% | 63 | 573 | 0 | 38/38 | 0/9 |
| 0.48 | 9.9% | 100.0% | 18.1% | 63 | 572 | 0 | 38/38 | 0/9 |
| 0.49 | 10.0% | 100.0% | 18.3% | 63 | 564 | 0 | 38/38 | 0/9 |
| 0.50 | 10.1% | 100.0% | 18.4% | 63 | 560 | 0 | 38/38 | 0/9 |
| 0.51 | 10.3% | 100.0% | 18.6% | 63 | 551 | 0 | 38/38 | 0/9 |
| 0.52 | 10.3% | 100.0% | 18.7% | 63 | 548 | 0 | 38/38 | 0/9 |
| 0.53 | 10.5% | 100.0% | 19.0% | 63 | 537 | 0 | 38/38 | 0/9 |
| 0.54 | 10.7% | 100.0% | 19.3% | 63 | 528 | 0 | 38/38 | 0/9 |
| 0.55 | 11.3% | 100.0% | 20.3% | 63 | 495 | 0 | 38/38 | 0/9 |
| 0.56 | 12.0% | 100.0% | 21.4% | 63 | 464 | 0 | 38/38 | 1/9 |
| 0.57 | 12.8% | 100.0% | 22.7% | 63 | 430 | 0 | 38/38 | 2/9 |
| 0.58 | 13.8% | 100.0% | 24.3% | 63 | 393 | 0 | 38/38 | 2/9 |
| 0.59 | 15.1% | 100.0% | 26.3% | 63 | 354 | 0 | 38/38 | 3/9 |
| 0.60 | 16.8% | 100.0% | 28.8% | 63 | 312 | 0 | 38/38 | 4/9 |
| 0.61 | 18.8% | 100.0% | 31.6% | 63 | 273 | 0 | 38/38 | 5/9 |
| 0.62 | 22.0% | 98.4% | 35.9% | 62 | 220 | 1 | 38/38 | 5/9 |
| 0.63 | 26.2% | 98.4% | 41.3% | 62 | 175 | 1 | 38/38 | 5/9 |
| 0.64 | 30.1% | 93.7% | 45.6% | 59 | 137 | 4 | 36/38 | 6/9 |
| 0.65 | 35.8% | 92.1% | 51.6% | 58 | 104 | 5 | 36/38 | 6/9 |
| 0.66 | 40.4% | 87.3% | 55.3% | 55 | 81 | 8 | 34/38 | 6/9 |
| 0.67 | 45.5% | 79.4% | 57.8% | 50 | 60 | 13 | 32/38 | 6/9 |
| 0.68 | 51.6% | 76.2% | 61.5% | 48 | 45 | 15 | 31/38 | 6/9 |
| 0.69 | 59.7% | 73.0% | 65.7% | 46 | 31 | 17 | 30/38 | 6/9 |
| 0.70 | 66.1% | 65.1% | 65.6% | 41 | 21 | 22 | 28/38 | 7/9 |
| 0.71 | 70.9% | 61.9% | 66.1% | 39 | 16 | 24 | 28/38 | 7/9 |
| 0.72 | 80.0% | 50.8% | 62.1% | 32 | 8 | 31 | 22/38 | 7/9 |
| 0.73 | 82.9% | 46.0% | 59.2% | 29 | 6 | 34 | 19/38 | 7/9 |
| 0.74 | 83.9% | 41.3% | 55.3% | 26 | 5 | 37 | 18/38 | 8/9 |
| 0.75 | 84.0% | 33.3% | 47.7% | 21 | 4 | 42 | 16/38 | 9/9 |
| 0.76 | 81.0% | 27.0% | 40.5% | 17 | 4 | 46 | 13/38 | 9/9 |
| 0.77 | 81.3% | 20.6% | 32.9% | 13 | 3 | 50 | 10/38 | 9/9 |
| 0.78 | 100.0% | 15.9% | 27.4% | 10 | 0 | 53 | 7/38 | 9/9 |
| 0.79 | 100.0% | 11.1% | 20.0% | 7 | 0 | 56 | 4/38 | 9/9 |
| 0.80 | 100.0% | 11.1% | 20.0% | 7 | 0 | 56 | 4/38 | 9/9 |

</details>

<details><summary>Rerank alone, every floor</summary>

| Floor | Precision | Recall | F1 | Kept | Let in | Lost | Questions answered | Unanswerable left quiet |
|---|---|---|---|---|---|---|---|---|
| 0.00005 | 24.6% | 95.2% | 39.1% | 60 | 184 | 3 | 37/38 | 3/9 |
| 0.0001 | 29.4% | 92.1% | 44.6% | 58 | 139 | 5 | 36/38 | 3/9 |
| 0.0002 | 36.3% | 92.1% | 52.0% | 58 | 102 | 5 | 36/38 | 4/9 |
| 0.0005 | 44.8% | 88.9% | 59.6% | 56 | 69 | 7 | 34/38 | 5/9 |
| 0.001 | 50.0% | 85.7% | 63.2% | 54 | 54 | 9 | 32/38 | 6/9 |
| 0.002 | 57.3% | 81.0% | 67.1% | 51 | 38 | 12 | 32/38 | 6/9 |
| 0.005 | 65.6% | 66.7% | 66.1% | 42 | 22 | 21 | 28/38 | 8/9 |
| 0.01 | 72.5% | 58.7% | 64.9% | 37 | 14 | 26 | 25/38 | 8/9 |
| 0.02 | 78.6% | 52.4% | 62.9% | 33 | 9 | 30 | 23/38 | 8/9 |
| 0.05 | 85.3% | 46.0% | 59.8% | 29 | 5 | 34 | 22/38 | 9/9 |
| 0.1 | 86.7% | 41.3% | 55.9% | 26 | 4 | 37 | 20/38 | 9/9 |
| 0.2 | 84.6% | 34.9% | 49.4% | 22 | 4 | 41 | 19/38 | 9/9 |
| 0.3 | 81.8% | 28.6% | 42.4% | 18 | 4 | 45 | 16/38 | 9/9 |
| 0.5 | 94.4% | 27.0% | 42.0% | 17 | 1 | 46 | 16/38 | 9/9 |

</details>

<details><summary>Either signal: the 25 best F1 keeping 95.0%</summary>

| Floors | Precision | Recall | F1 | Kept | Let in | Lost | Questions answered | Unanswerable left quiet |
|---|---|---|---|---|---|---|---|---|
| similarity ≥ 0.69 or rerank ≥ 0.002 | 52.2% | 95.2% | 67.4% | 60 | 55 | 3 | 35/38 | 6/9 |
| similarity ≥ 0.68 or rerank ≥ 0.002 | 48.8% | 95.2% | 64.5% | 60 | 63 | 3 | 35/38 | 6/9 |
| similarity ≥ 0.69 or rerank ≥ 0.001 | 47.2% | 95.2% | 63.2% | 60 | 67 | 3 | 35/38 | 6/9 |
| similarity ≥ 0.67 or rerank ≥ 0.002 | 44.5% | 96.8% | 61.0% | 61 | 76 | 2 | 36/38 | 6/9 |
| similarity ≥ 0.70 or rerank ≥ 0.0005 | 44.5% | 96.8% | 61.0% | 61 | 76 | 2 | 37/38 | 5/9 |
| similarity ≥ 0.68 or rerank ≥ 0.001 | 44.8% | 95.2% | 60.9% | 60 | 74 | 3 | 35/38 | 6/9 |
| similarity ≥ 0.71 or rerank ≥ 0.0005 | 44.4% | 95.2% | 60.6% | 60 | 75 | 3 | 37/38 | 5/9 |
| similarity ≥ 0.69 or rerank ≥ 0.0005 | 43.4% | 98.4% | 60.2% | 62 | 81 | 1 | 37/38 | 5/9 |
| similarity ≥ 0.67 or rerank ≥ 0.001 | 41.8% | 96.8% | 58.4% | 61 | 85 | 2 | 36/38 | 6/9 |
| similarity ≥ 0.68 or rerank ≥ 0.0005 | 41.3% | 98.4% | 58.2% | 62 | 88 | 1 | 37/38 | 5/9 |
| similarity ≥ 0.66 or rerank ≥ 0.002 | 39.4% | 96.8% | 56.0% | 61 | 94 | 2 | 36/38 | 6/9 |
| similarity ≥ 0.67 or rerank ≥ 0.0005 | 38.8% | 98.4% | 55.6% | 62 | 98 | 1 | 37/38 | 5/9 |
| similarity ≥ 0.66 or rerank ≥ 0.001 | 37.2% | 96.8% | 53.7% | 61 | 103 | 2 | 36/38 | 6/9 |
| similarity ≥ 0.65 or rerank ≥ 0.005 | 36.7% | 98.4% | 53.4% | 62 | 107 | 1 | 38/38 | 6/9 |
| similarity ≥ 0.70 or rerank ≥ 0.0002 | 36.3% | 98.4% | 53.0% | 62 | 109 | 1 | 38/38 | 4/9 |
| similarity ≥ 0.72 or rerank ≥ 0.0002 | 36.6% | 95.2% | 52.9% | 60 | 104 | 3 | 37/38 | 4/9 |
| similarity ≥ 0.69 or rerank ≥ 0.0002 | 35.8% | 100.0% | 52.7% | 63 | 113 | 0 | 38/38 | 4/9 |
| similarity ≥ 0.65 or rerank ≥ 0.01 | 36.4% | 95.2% | 52.6% | 60 | 105 | 3 | 36/38 | 6/9 |
| similarity ≥ 0.71 or rerank ≥ 0.0002 | 36.1% | 96.8% | 52.6% | 61 | 108 | 2 | 38/38 | 4/9 |
| similarity ≥ 0.65 or rerank ≥ 0.002 | 35.6% | 100.0% | 52.5% | 63 | 114 | 0 | 38/38 | 6/9 |
| similarity ≥ 0.66 or rerank ≥ 0.0005 | 35.0% | 98.4% | 51.7% | 62 | 115 | 1 | 37/38 | 5/9 |
| similarity ≥ 0.68 or rerank ≥ 0.0002 | 34.6% | 100.0% | 51.4% | 63 | 119 | 0 | 38/38 | 4/9 |
| similarity ≥ 0.65 or rerank ≥ 0.001 | 34.1% | 100.0% | 50.8% | 63 | 122 | 0 | 38/38 | 6/9 |
| similarity ≥ 0.67 or rerank ≥ 0.0002 | 33.0% | 100.0% | 49.6% | 63 | 128 | 0 | 38/38 | 4/9 |
| similarity ≥ 0.65 or rerank ≥ 0.0005 | 32.3% | 100.0% | 48.8% | 63 | 132 | 0 | 38/38 | 5/9 |

</details>

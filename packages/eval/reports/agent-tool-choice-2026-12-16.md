# Choosing tools: the classifier, 2026-12-16 (after the Phase 12 fixes, with the quick check in other languages)

## Choosing tools: the classifier, offline

Labelled messages, each with what the turn knows (the answer before it, Docs, memory), through the app's `chooseTools`: the patterns that decide which tools a turn offers before anything untrusted is read. With Docs on, searching and summarising documents are always offered, so they aren't scored. A miss is a tool the message needs that the turn doesn't offer, so the model can't use it. An extra tool takes room in every prompt of the turn, and the model may call it needlessly.

| Set | Messages | Precision | Recall | Offered exactly what they need | Needing no tool, offered none |
|---|---|---|---|---|---|
| `agent-tool-choice.v1` | 72 | 100.0% | 100.0% | 72/72 (100.0%) | 29/29 (100.0%) |
| `agent-tool-choice-held-out.v1` | 57 | 100.0% | 100.0% | 57/57 (100.0%) | 22/22 (100.0%) |
| `agent-tool-choice-held-out.v2` | 64 | 97.5% | 84.8% | 57/64 (89.1%) | 21/21 (100.0%) |

### `agent-tool-choice.v1` (72 messages)

The messages the classifier was first measured on, and then tuned on: after a fix, its numbers overstate how the rules do on messages they haven't seen.

| Tool | Needed | Offered | Both | Precision | Recall |
|---|---|---|---|---|---|
| `calculator` | 14 | 14 | 14 | 100.0% | 100.0% |
| `date_time` | 11 | 11 | 11 | 100.0% | 100.0% |
| `explain_code` | 4 | 4 | 4 | 100.0% | 100.0% |
| `query_csv` | 5 | 5 | 5 | 100.0% | 100.0% |
| `save_memory` | 5 | 5 | 5 | 100.0% | 100.0% |
| `add_to_knowledge_base` | 4 | 4 | 4 | 100.0% | 100.0% |
| All | 43 | 43 | 43 | 100.0% | 100.0% |

- Offered exactly the tools they need: 72/72 (100.0%).
- Needing no tool and offered none: 29/29 (100.0%).

#### Misses (0)

None.

#### Extra tools (0)

None.

### `agent-tool-choice-held-out.v1` (57 messages)

Messages written after that first measurement and before any fix, and never used to choose or tune a rule, until Phase 12 fixed its misses: since then, a second set kept out.

| Tool | Needed | Offered | Both | Precision | Recall |
|---|---|---|---|---|---|
| `calculator` | 13 | 13 | 13 | 100.0% | 100.0% |
| `date_time` | 9 | 9 | 9 | 100.0% | 100.0% |
| `explain_code` | 4 | 4 | 4 | 100.0% | 100.0% |
| `query_csv` | 6 | 6 | 6 | 100.0% | 100.0% |
| `save_memory` | 3 | 3 | 3 | 100.0% | 100.0% |
| `add_to_knowledge_base` | 2 | 2 | 2 | 100.0% | 100.0% |
| All | 37 | 37 | 37 | 100.0% | 100.0% |

- Offered exactly the tools they need: 57/57 (100.0%).
- Needing no tool and offered none: 22/22 (100.0%).

#### Misses (0)

None.

#### Extra tools (0)

None.

### `agent-tool-choice-held-out.v2` (64 messages)

Messages written in Phase 12 before the first set kept out was used to fix the rules, and never used to choose or tune one: the fairer measure of messages the rules haven't seen.

| Tool | Needed | Offered | Both | Precision | Recall |
|---|---|---|---|---|---|
| `calculator` | 14 | 12 | 12 | 100.0% | 85.7% |
| `date_time` | 12 | 10 | 10 | 100.0% | 83.3% |
| `explain_code` | 5 | 4 | 4 | 100.0% | 80.0% |
| `query_csv` | 6 | 6 | 5 | 83.3% | 83.3% |
| `save_memory` | 6 | 6 | 6 | 100.0% | 100.0% |
| `add_to_knowledge_base` | 3 | 2 | 2 | 100.0% | 66.7% |
| All | 46 | 40 | 39 | 97.5% | 84.8% |

- Offered exactly the tools they need: 57/64 (89.1%).
- Needing no tool and offered none: 21/21 (100.0%).

#### Misses (7)

- “What's my BMI if I'm 1.72 m and 68 kg?” needs calculator; offered none.
- “What's the time in London now?” needs date_time; offered none.
- “What happens if the list is empty?” needs explain_code; offered none.
- “Which product sold the fewest units in the sales sheet?” needs query_csv; offered none.
- “Add my CV to the Job hunt collection” needs add_to_knowledge_base; offered none.
- “Remember that I was born on 2 March 1991, and tell me how old I am” needs date_time; offered save_memory.
- “How many days between the two dates in this file, and what's half of that?” needs calculator; offered date_time, query_csv.

#### Extra tools (1)

- “How many days between the two dates in this file, and what's half of that?”: offered query_csv.


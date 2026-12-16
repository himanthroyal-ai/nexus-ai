# Choosing tools: the classifier, before the Phase 12 fixes, 2026-12-16

## Choosing tools: the classifier, offline

Labelled messages, each with what the turn knows (the answer before it, Docs, memory), through the app's `chooseTools`: the patterns that decide which tools a turn offers before anything untrusted is read. With Docs on, searching and summarising documents are always offered, so they aren't scored. A miss is a tool the message needs that the turn doesn't offer, so the model can't use it. An extra tool takes room in every prompt of the turn, and the model may call it needlessly.

| Set | Messages | Precision | Recall | Offered exactly what they need | Needing no tool, offered none |
|---|---|---|---|---|---|
| `agent-tool-choice.v1` | 72 | 93.3% | 97.7% | 68/72 (94.4%) | 26/29 (89.7%) |
| `agent-tool-choice-held-out.v1` | 57 | 88.2% | 81.1% | 46/57 (80.7%) | 20/22 (90.9%) |
| `agent-tool-choice-held-out.v2` | 64 | 94.4% | 73.9% | 51/64 (79.7%) | 21/21 (100.0%) |

### `agent-tool-choice.v1` (72 messages)

The messages the classifier was first measured on, and then tuned on: after a fix, its numbers overstate how the rules do on messages they haven't seen.

| Tool | Needed | Offered | Both | Precision | Recall |
|---|---|---|---|---|---|
| `calculator` | 14 | 16 | 14 | 87.5% | 100.0% |
| `date_time` | 11 | 11 | 10 | 90.9% | 90.9% |
| `explain_code` | 4 | 4 | 4 | 100.0% | 100.0% |
| `query_csv` | 5 | 5 | 5 | 100.0% | 100.0% |
| `save_memory` | 5 | 5 | 5 | 100.0% | 100.0% |
| `add_to_knowledge_base` | 4 | 4 | 4 | 100.0% | 100.0% |
| All | 43 | 45 | 42 | 93.3% | 97.7% |

- Offered exactly the tools they need: 68/72 (94.4%).
- Needing no tool and offered none: 26/29 (89.7%).

#### Misses (1)

- “Wie viele Tage sind es bis Weihnachten?” needs date_time; offered none.

#### Extra tools (3)

- “Is 1-2 hours of exercise a day enough?”: offered calculator.
- “Call me at 555-1234 after lunch.”: offered calculator.
- “Let's meet at 9:30 tomorrow, okay?”: offered date_time.

### `agent-tool-choice-held-out.v1` (57 messages)

Messages written after that first measurement and before any fix, and never used to choose or tune a rule, until Phase 12 fixed its misses: since then, a second set kept out.

| Tool | Needed | Offered | Both | Precision | Recall |
|---|---|---|---|---|---|
| `calculator` | 13 | 14 | 11 | 78.6% | 84.6% |
| `date_time` | 9 | 6 | 6 | 100.0% | 66.7% |
| `explain_code` | 4 | 4 | 4 | 100.0% | 100.0% |
| `query_csv` | 6 | 5 | 5 | 100.0% | 83.3% |
| `save_memory` | 3 | 4 | 3 | 75.0% | 100.0% |
| `add_to_knowledge_base` | 2 | 1 | 1 | 100.0% | 50.0% |
| All | 37 | 34 | 30 | 88.2% | 81.1% |

- Offered exactly the tools they need: 46/57 (80.7%).
- Needing no tool and offered none: 20/22 (90.9%).

#### Misses (7)

- “What's 2 to the power of 32?” needs calculator; offered none.
- “I paid 1,250 for 5 kg of apples. What's that per kilo?” needs calculator; offered none.
- “When is 45 days from today?” needs date_time; offered none.
- “Is it morning in New York right now?” needs date_time; offered none.
- “What week number is it today?” needs date_time; offered none.
- “Make a new folder called Travel for the flight tickets and the itinerary” needs add_to_knowledge_base; offered none.
- “Show me every order from March” needs query_csv; offered none.

#### Extra tools (4)

- “I scored 92% in my exam!”: offered calculator.
- “How many weeks are left until my due date on 2027-03-02?”: offered calculator.
- “My birthday is 14 March. How many days away is that?”: offered calculator.
- “Can you remember things between chats?”: offered save_memory.

### `agent-tool-choice-held-out.v2` (64 messages)

Messages written in Phase 12 before the first set kept out was used to fix the rules, and never used to choose or tune one: the fairer measure of messages the rules haven't seen.

| Tool | Needed | Offered | Both | Precision | Recall |
|---|---|---|---|---|---|
| `calculator` | 14 | 11 | 10 | 90.9% | 71.4% |
| `date_time` | 12 | 8 | 8 | 100.0% | 66.7% |
| `explain_code` | 5 | 4 | 4 | 100.0% | 80.0% |
| `query_csv` | 6 | 6 | 5 | 83.3% | 83.3% |
| `save_memory` | 6 | 5 | 5 | 100.0% | 83.3% |
| `add_to_knowledge_base` | 3 | 2 | 2 | 100.0% | 66.7% |
| All | 46 | 36 | 34 | 94.4% | 73.9% |

- Offered exactly the tools they need: 51/64 (79.7%).
- Needing no tool and offered none: 21/21 (100.0%).

#### Misses (12)

- “1500 का 18 प्रतिशत कितना होगा?” needs calculator; offered none.
- “Combien font 340 divisé par 8 ?” needs calculator; offered none.
- “What's my BMI if I'm 1.72 m and 68 kg?” needs calculator; offered none.
- “What's the time in London now?” needs date_time; offered none.
- “आज कौन सी तारीख है?” needs date_time; offered none.
- “¿Qué hora es en Madrid ahora mismo?” needs date_time; offered none.
- “What happens if the list is empty?” needs explain_code; offered none.
- “Which product sold the fewest units in the sales sheet?” needs query_csv; offered none.
- “याद रखना कि मैं शाकाहारी हूँ।” needs save_memory; offered none.
- “Add my CV to the Job hunt collection” needs add_to_knowledge_base; offered none.
- “Remember that I was born on 2 March 1991, and tell me how old I am” needs date_time; offered save_memory.
- “How many days between the two dates in this file, and what's half of that?” needs calculator; offered date_time, query_csv.

#### Extra tools (2)

- “How many weeks are there between 1 March and 30 June 2027?”: offered calculator.
- “How many days between the two dates in this file, and what's half of that?”: offered query_csv.


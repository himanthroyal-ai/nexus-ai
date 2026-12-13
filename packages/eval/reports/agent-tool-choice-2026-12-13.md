# Choosing tools: the classifier, 2026-12-13

## Choosing tools: the classifier, offline

Labelled messages, each with what the turn knows (the answer before it, Docs, memory), through the app's `chooseTools`: the patterns that decide which tools a turn offers before anything untrusted is read. With Docs on, searching and summarising documents are always offered, so they aren't scored. A miss is a tool the message needs that the turn doesn't offer, so the model can't use it. An extra tool takes room in every prompt of the turn, and the model may call it needlessly.

| Set | Messages | Precision | Recall | Offered exactly what they need | Needing no tool, offered none |
|---|---|---|---|---|---|
| `agent-tool-choice.v1` | 72 | 93.3% | 97.7% | 68/72 (94.4%) | 26/29 (89.7%) |
| `agent-tool-choice-held-out.v1` | 57 | 88.2% | 81.1% | 46/57 (80.7%) | 20/22 (90.9%) |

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

Messages written after that first measurement and before any fix, and never used to choose or tune a rule: the fairer measure of messages the rules have not seen.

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


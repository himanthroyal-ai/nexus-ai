# Choosing tools: the classifier before the fixes, 2026-12-13

The baseline, kept for comparison: `agent-tool-choice-2026-12-13.md` measures the classifier after the fixes this measurement led to.

## Choosing tools: the classifier, offline

Labelled messages, each with what the turn knows (the answer before it, Docs, memory), through the app's `chooseTools`: the patterns that decide which tools a turn offers before anything untrusted is read. With Docs on, searching and summarising documents are always offered, so they aren't scored. A miss is a tool the message needs that the turn doesn't offer, so the model can't use it. An extra tool takes room in every prompt of the turn, and the model may call it needlessly.

| Set | Messages | Precision | Recall | Offered exactly what they need | Needing no tool, offered none |
|---|---|---|---|---|---|
| `agent-tool-choice.v1` | 72 | 79.5% | 72.1% | 52/72 (72.2%) | 23/29 (79.3%) |
| `agent-tool-choice-held-out.v1` | 57 | 81.8% | 73.0% | 41/57 (71.9%) | 18/22 (81.8%) |

### `agent-tool-choice.v1` (72 messages)

The messages the classifier was first measured on, and then tuned on: after a fix, its numbers overstate how the rules do on messages they haven't seen.

| Tool | Needed | Offered | Both | Precision | Recall |
|---|---|---|---|---|---|
| `calculator` | 14 | 12 | 9 | 75.0% | 64.3% |
| `date_time` | 11 | 10 | 8 | 80.0% | 72.7% |
| `explain_code` | 4 | 4 | 4 | 100.0% | 100.0% |
| `query_csv` | 5 | 3 | 3 | 100.0% | 60.0% |
| `save_memory` | 5 | 7 | 5 | 71.4% | 100.0% |
| `add_to_knowledge_base` | 4 | 3 | 2 | 66.7% | 50.0% |
| All | 43 | 39 | 31 | 79.5% | 72.1% |

- Offered exactly the tools they need: 52/72 (72.2%).
- Needing no tool and offered none: 23/29 (79.3%).

#### Misses (12)

- “Convert 5 feet 8 inches to centimetres” needs calculator; offered none.
- “What's 72 degrees Fahrenheit in Celsius?” needs calculator; offered none.
- “२४०० का १५% कितना है?” needs calculator; offered none.
- “I earn 85,000 a month and spend 62,300. What's my savings rate?” needs calculator; offered none.
- “Add up 345, 1,280 and 99” needs calculator; offered none.
- “What's today's date?” needs date_time; offered none.
- “Wie viele Tage sind es bis Weihnachten?” needs date_time; offered none.
- “Is 2028 a leap year?” needs date_time; offered none.
- “Group the trip itinerary and the tenancy agreement together as 'Household'” needs add_to_knowledge_base; offered none.
- “Add the tenancy agreement to a new collection called Flat” needs add_to_knowledge_base; offered none.
- “Which tool was borrowed most often?” needs query_csv; offered none.
- “List every expense over 5,000 rupees” needs query_csv; offered none.

#### Extra tools (8)

- “How many seconds are there in 3.5 hours?”: offered date_time.
- “Explain this: ```ts export function total(items: number[]): number { let sum = 0; for (const item of items) sum += i…”: offered calculator.
- “Do you remember what I told you about my diet?”: offered save_memory.
- “What do you remember about me?”: offered save_memory.
- “What's in my knowledge bases?”: offered add_to_knowledge_base.
- “Is 1-2 hours of exercise a day enough?”: offered calculator.
- “Call me at 555-1234 after lunch.”: offered calculator.
- “Let's meet at 9:30 tomorrow, okay?”: offered date_time.

### `agent-tool-choice-held-out.v1` (57 messages)

Messages written after that first measurement and before any fix, and never used to choose or tune a rule: the fairer measure of messages the rules have not seen.

| Tool | Needed | Offered | Both | Precision | Recall |
|---|---|---|---|---|---|
| `calculator` | 13 | 11 | 8 | 72.7% | 61.5% |
| `date_time` | 9 | 6 | 6 | 100.0% | 66.7% |
| `explain_code` | 4 | 4 | 4 | 100.0% | 100.0% |
| `query_csv` | 6 | 5 | 5 | 100.0% | 83.3% |
| `save_memory` | 3 | 5 | 3 | 60.0% | 100.0% |
| `add_to_knowledge_base` | 2 | 2 | 1 | 50.0% | 50.0% |
| All | 37 | 33 | 27 | 81.8% | 73.0% |

- Offered exactly the tools they need: 41/57 (71.9%).
- Needing no tool and offered none: 18/22 (81.8%).

#### Misses (10)

- “Convert 150 pounds to kilograms” needs calculator; offered none.
- “What's 2 to the power of 32?” needs calculator; offered none.
- “I paid 1,250 for 5 kg of apples. What's that per kilo?” needs calculator; offered none.
- “৫০০ টাকার ২০% কত?” needs calculator; offered none.
- “When is 45 days from today?” needs date_time; offered none.
- “Is it morning in New York right now?” needs date_time; offered none.
- “What week number is it today?” needs date_time; offered none.
- “Make a new folder called Travel for the flight tickets and the itinerary” needs add_to_knowledge_base; offered none.
- “Show me every order from March” needs query_csv; offered none.
- “What share of the budget in budget.csv goes to rent?” needs calculator; offered query_csv.

#### Extra tools (6)

- “I scored 92% in my exam!”: offered calculator.
- “How many weeks are left until my due date on 2027-03-02?”: offered calculator.
- “My birthday is 14 March. How many days away is that?”: offered calculator.
- “Can you remember things between chats?”: offered save_memory.
- “Did you remember my allergy?”: offered save_memory.
- “Which knowledge base is the lease in?”: offered add_to_knowledge_base.


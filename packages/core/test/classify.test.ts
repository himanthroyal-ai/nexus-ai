import { describe, expect, it } from 'vitest';
import { chooseTools, type ToolChoiceInput } from '../src';

const plain = { documents: false, memory: true } as const;

function tools(message: string, more: Partial<ToolChoiceInput> = {}): string[] {
  return [...chooseTools({ ...plain, message, ...more })].sort();
}

describe('chooseTools', () => {
  it('offers none for most messages, which are answered directly', () => {
    expect(tools('Hi! How are you today?')).toEqual([]);
    expect(tools('Write a short poem about the sea.')).toEqual([]);
    expect(tools('How many planets are there?')).toEqual([]);
    expect(tools('What happened in 2024?')).toEqual([]);
  });

  it('offers the calculator for arithmetic, or numbers with words that ask for one', () => {
    expect(tools('What is 1,234 * 56.7?')).toEqual(['calculator']);
    expect(tools('15% of 2400')).toEqual(['calculator']);
    expect(tools('Calculate the square root of two')).toEqual(['calculator']);
    expect(tools('Split 2400 rupees between 3 people')).toEqual(['calculator']);
    expect(tools('EMI on a loan of 5 lakh at 9 percent for 5 years')).toContain('calculator');
  });

  it('offers the calculator for quantities to convert, and digits in any script', () => {
    expect(tools('Convert 5 feet 8 inches to centimetres')).toEqual(['calculator']);
    expect(tools("What's 72 degrees Fahrenheit in Celsius?")).toEqual(['calculator']);
    expect(tools('२४०० का १५% कितना है?')).toEqual(['calculator']);
    expect(tools('Add up 345, 1,280 and 99')).toEqual(['calculator']);
    // A quantity said in passing, and a network's name, ask for nothing.
    expect(tools('My son is 5 feet tall now!')).toEqual([]);
    expect(tools("What's the difference between 4G and 5G?")).toEqual([]);
  });

  it('reads arithmetic words in the prose, not in the code', () => {
    const code = 'Explain this:\n```ts\nlet sum = 0;\nfor (const n of list) sum += n;\n```';
    expect(tools(code)).toEqual(['explain_code']);
  });

  it('offers dates and times for counting, converting and calendars', () => {
    expect(tools('How many days until Christmas?')).toEqual(['date_time']);
    expect(tools('What day of the week was 1947-08-15?')).toEqual(['date_time']);
    expect(tools('What time is it in Tokyo?')).toEqual(['date_time']);
    expect(tools('Convert 9:30 IST to PST')).toEqual(['date_time']);
    expect(tools('What will the date be 3 weeks from now?')).toEqual(['date_time']);
    expect(tools("What's today's date?")).toEqual(['date_time']);
    expect(tools('Is 2028 a leap year?')).toEqual(['date_time']);
  });

  it('reads phone numbers, ranges and a percentage in passing as no calculation (Phase 12)', () => {
    expect(tools('Call me at 555-1234 after lunch.')).toEqual([]);
    expect(tools('Is 1-2 hours of exercise a day enough?')).toEqual([]);
    expect(tools('We need 3-4 people for the move.')).toEqual([]);
    expect(tools('I scored 92% in my exam!')).toEqual([]);
    expect(tools('What is 10-3?')).toEqual(['calculator']);
    expect(tools('What is 18% of 4,999?')).toEqual(['calculator']);
    expect(tools('What is 12% of the total?', { documents: true })).toContain('calculator');
  });

  it('offers the calculator for powers, prices per unit and sums in other languages', () => {
    expect(tools("What's 2 to the power of 32?")).toEqual(['calculator']);
    expect(tools('What is 17 squared?')).toEqual(['calculator']);
    expect(tools('What is the mean of 3, 5 and 10?')).toEqual(['calculator']);
    expect(tools('What does error E3 mean on the washing machine?')).toEqual([]);
    expect(tools('I paid 1,250 for 5 kg of apples. What is that per kilo?')).toEqual([
      'calculator',
    ]);
    expect(tools('Combien font 340 divisé par 8 ?')).toEqual(['calculator']);
    expect(tools('¿Cuánto es 25 multiplicado por 4?')).toEqual(['calculator']);
    expect(tools('1500 का 18 प्रतिशत कितना होगा?')).toEqual(['calculator']);
    // Counting time is for the calendar, unless it converts.
    expect(tools('My birthday is 14 March. How many days away is that?')).toEqual(['date_time']);
    expect(tools('How many seconds are there in 3.5 hours?')).toContain('calculator');
  });

  it('offers dates and times for days from today, the time of day somewhere, week numbers', () => {
    expect(tools('When is 45 days from today?')).toEqual(['date_time']);
    expect(tools('Is it morning in New York right now?')).toEqual(['date_time']);
    expect(tools('What week number is it today?')).toEqual(['date_time']);
    // A time in a plan asks nothing about it.
    expect(tools("Let's meet at 9:30 tomorrow, okay?")).toEqual([]);
    expect(tools('Is 2027-06-12 a weekend?')).toEqual(['date_time']);
  });

  it.each([
    'Wie viele Tage sind es bis Weihnachten?',
    'Wie spät ist es in Berlin?',
    '¿Cuántos días faltan para mi cumpleaños?',
    'Quelle heure est-il à Paris ?',
    'Quel jour sommes-nous ?',
    'Que dia é hoje?',
    'Quanti giorni mancano a Natale?',
    'दिवाली में कितने दिन बचे हैं?',
    'अभी कितने बजे हैं?',
  ])('offers dates and times for %o', (message) => {
    expect(tools(message)).toEqual(['date_time']);
  });

  it('offers the code reader for code in the message, or code the last answer wrote', () => {
    const code = 'Explain this:\n```ts\nconst a = 1;\nexport function f() {}\n```';
    expect(tools(code)).toEqual(['explain_code']);
    expect(tools('Explain line 2', { lastAnswer: '```py\nprint(1)\nx = 2\n```' })).toEqual([
      'explain_code',
    ]);
    expect(tools('Explain line 2', { lastAnswer: 'No code here.' })).toEqual([]);
  });

  it('offers to save a memory only when the user asks for one, with memory on', () => {
    expect(tools('Remember that I prefer metric units')).toEqual(['save_memory']);
    expect(tools('Remember that I prefer metric units', { memory: false })).toEqual([]);
    expect(tools('I live in Pune')).toEqual([]);
    // Asking what NEXUS remembers saves nothing.
    expect(tools('Do you remember what I told you about my diet?')).toEqual([]);
    expect(tools('What do you remember about me?')).toEqual([]);
    expect(tools('Can you remember things between chats?')).toEqual([]);
    expect(tools('Can you remember that my train is at 6?')).toContain('save_memory');
  });

  it('offers to save a fact from a document, however the user asks (Phase 10)', () => {
    const docs = { documents: true } as const;
    for (const message of [
      'Remember the check-in time for my hotel in Goa.',
      'Save my security deposit amount to memory.',
      'Make a note in your memory of the budget for the new 3D printer.',
    ]) {
      expect(tools(message, docs), message).toEqual([
        'save_memory',
        'search_documents',
        'summarize_document',
      ]);
    }
  });

  it('offers knowledge bases when they are named', () => {
    expect(tools('Put the lease in my Flat knowledge base')).toEqual(['add_to_knowledge_base']);
    expect(tools('Make a new folder called Travel for the tickets', { documents: true })).toContain(
      'add_to_knowledge_base',
    );
  });

  it('offers the document tools with Docs on, and the CSV query for rows and totals', () => {
    expect(tools('What does the handbook say about leave?', { documents: true })).toEqual([
      'search_documents',
      'summarize_document',
    ]);
    expect(tools('What is the total of the amount column?', { documents: true })).toEqual([
      'query_csv',
      'search_documents',
      'summarize_document',
    ]);
    expect(tools('What is the total of the amount column?')).toEqual([]);
    expect(tools('Show me every order from March', { documents: true })).toContain('query_csv');
    expect(tools('List all the late payments', { documents: true })).toContain('query_csv');
  });
});

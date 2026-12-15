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
  });
});

import type { Page, Route } from '@playwright/test';
import {
  AdminOverviewSchema,
  ConversationPageSchema,
  ConversationSchema,
  DailyUsageSchema,
  DeviceSessionListSchema,
  DocumentListSchema,
  HealthResponseSchema,
  KnowledgeBaseListSchema,
  MemoryListSchema,
  MeResponseSchema,
  MessageListSchema,
  ModelListSchema,
  ProjectListSchema,
  UsageHistorySchema,
  type Conversation,
  type Message,
  type UsageDay,
} from '@nexus/shared';

/*
 * Fixed answers for every request the signed-in screens make, so their screenshots are the
 * same on every run (visual.spec.ts). Each is checked against the API's own schema: a contract
 * change fails here, not as a mysterious picture. Nothing reaches a server.
 */

/** The moment the screenshots are taken in: the page's clock is fixed to it. */
export const NOW = new Date('2026-12-15T10:00:00.000Z');
const at = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();

export const USER_ID = '0b7c3a4e-1d2f-4a6b-9c8d-7e6f5a4b3c2d';
export const CHAT_ID = '3f1e2d4c-5b6a-4789-8a9b-0c1d2e3f4a5b';
const QUESTION_ID = '6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2e';
const ANSWER_ID = '9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const conversation = (n: number, title: string, minutesAgo: number): Conversation => ({
  id: n === 0 ? CHAT_ID : id(100 + n),
  title,
  pinned: n === 0,
  archived: false,
  projectId: null,
  modelPreference: null,
  createdAt: at(minutesAgo + 5),
  updatedAt: at(minutesAgo),
});

const CHATS = [
  conversation(0, 'Planning a weekend in Lisbon', 30),
  conversation(1, 'Explain recursion with an example', 180),
  conversation(2, 'Summary of the onboarding handbook', 60 * 26),
  conversation(3, 'Regex for UK postcodes', 60 * 24 * 4),
];

const message = (fields: Partial<Message> & Pick<Message, 'id' | 'role' | 'content'>): Message => ({
  parentId: null,
  images: [],
  status: 'complete',
  errorCode: null,
  model: null,
  provider: null,
  inputTokens: null,
  outputTokens: null,
  latencyMs: null,
  createdAt: at(30),
  feedback: null,
  fallback: null,
  memories: [],
  forgottenMemories: 0,
  citations: [],
  checks: [],
  run: null,
  ...fields,
});

const MESSAGES = [
  message({
    id: QUESTION_ID,
    role: 'user',
    content: 'I have two days in Lisbon in March. What should I see?',
  }),
  message({
    id: ANSWER_ID,
    parentId: QUESTION_ID,
    role: 'assistant',
    content: [
      'Two days is enough for the highlights if you group them by neighbourhood:',
      '',
      '**Day 1: Belém and the riverside**',
      '- Jerónimos Monastery and the Belém Tower in the morning',
      '- Pastéis de Belém for lunch, then the MAAT along the river',
      '',
      '**Day 2: the old town**',
      '- Tram 28 through Alfama to the São Jorge Castle',
      '- Sunset at the Miradouro da Senhora do Monte',
      '',
      'March is mild (around 17 °C), but pack a light rain jacket.',
    ].join('\n'),
    model: 'groq:openai/gpt-oss-120b',
    provider: 'groq',
    inputTokens: 420,
    outputTokens: 160,
    latencyMs: 1_840,
  }),
];

const days: UsageDay[] = Array.from({ length: 30 }, (_, index) => {
  const day = new Date(NOW.getTime() - (29 - index) * 86_400_000).toISOString().slice(0, 10);
  // A steady, made-up pattern, busier midweek; today's 12 is what the sidebar shows.
  const messages = index === 29 ? 12 : ([4, 9, 12, 7, 3, 0, 1][index % 7] ?? 0);
  return {
    day,
    messages,
    tokens: messages * 640,
    webSearches: index % 3 === 0 ? 2 : 0,
    speechSeconds: index % 5 === 0 ? 45 : 0,
    pictures: index % 6 === 0 ? 1 : 0,
  };
});

const MODELS = [
  {
    id: 'groq:openai/gpt-oss-120b',
    name: 'GPT-OSS 120B',
    provider: 'groq',
    providerName: 'Groq',
    contextWindow: 131_072,
    vision: false,
    mayTrain: false,
    status: 'ready' as const,
    availableAt: null,
    answersLeft: 64,
    blocked: null,
  },
  {
    id: 'workers-ai:@cf/google/gemma-4-26b-a4b-it',
    name: 'Gemma 4 26B',
    provider: 'workers-ai',
    providerName: 'Cloudflare',
    contextWindow: 128_000,
    vision: true,
    mayTrain: false,
    status: 'ready' as const,
    availableAt: null,
    answersLeft: 120,
    blocked: null,
  },
];

/** A response's schema, from @nexus/shared. */
interface Schema {
  parse: (value: unknown) => unknown;
}

/** Every answer, by method and path; a path with an id comes after the list it is in. */
const ANSWERS: [string, Schema, unknown][] = [
  [
    'GET /api/v1/health',
    HealthResponseSchema,
    {
      status: 'ok',
      service: 'nexus-api',
      version: '0.9.0',
      environment: 'production',
      time: NOW.toISOString(),
    },
  ],
  [
    'GET /api/v1/me',
    MeResponseSchema,
    {
      profile: { id: USER_ID, displayName: 'Alex Morgan', avatarUrl: null, timezone: 'UTC' },
      preferences: {
        customInstructions: '',
        responseStyle: 'balanced',
        preferredLanguage: 'en',
        defaultModel: 'auto',
        memoryEnabled: true,
        memoryAutoExtract: true,
        webSearchDefault: false,
        allowTrainingProviders: false,
        theme: 'system',
      },
      onboarded: true,
      isAdmin: true,
    },
  ],
  [
    'GET /api/v1/me/usage',
    DailyUsageSchema,
    { messages: 12, cap: 40, fullCap: 40, resetsAt: '2026-12-16T00:00:00.000Z' },
  ],
  [
    'GET /api/v1/me/usage/history',
    UsageHistorySchema,
    {
      today: NOW.toISOString().slice(0, 10),
      resetsAt: '2026-12-16T00:00:00.000Z',
      days,
      limits: {
        messages: 40,
        messagesFull: 40,
        webSearches: 20,
        speechSeconds: 900,
        pictures: 40,
      },
    },
  ],
  [
    'GET /api/v1/me/sessions',
    DeviceSessionListSchema,
    {
      sessions: [
        {
          id: id(1),
          createdAt: at(60 * 24 * 3),
          lastActiveAt: at(1),
          userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0',
          current: true,
        },
      ],
    },
  ],
  ['GET /api/v1/projects', ProjectListSchema, { projects: [], limit: 50 }],
  ['GET /api/v1/conversations', ConversationPageSchema, { items: CHATS, nextCursor: null }],
  [
    `GET /api/v1/conversations/${CHAT_ID}/messages`,
    MessageListSchema,
    { conversationId: CHAT_ID, activeLeafId: ANSWER_ID, messages: MESSAGES },
  ],
  [`GET /api/v1/conversations/${CHAT_ID}`, ConversationSchema, CHATS[0]],
  ['GET /api/v1/models', ModelListSchema, { models: MODELS }],
  [
    'GET /api/v1/documents',
    DocumentListSchema,
    {
      documents: [
        {
          id: id(11),
          title: 'Onboarding handbook',
          filename: 'onboarding-handbook.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 1_482_000,
          status: 'ready',
          error: null,
          pageCount: 24,
          chunkCount: 86,
          tokenCount: 41_200,
          language: 'en',
          flaggedChunks: 0,
          createdAt: at(60 * 24 * 2),
          updatedAt: at(60 * 24 * 2),
        },
        {
          id: id(12),
          title: 'Release notes',
          filename: 'release-notes.md',
          mimeType: 'text/markdown',
          sizeBytes: 18_400,
          status: 'ready',
          error: null,
          pageCount: null,
          chunkCount: 9,
          tokenCount: 3_900,
          language: 'en',
          flaggedChunks: 0,
          createdAt: at(60 * 5),
          updatedAt: at(60 * 5),
        },
      ],
      limits: {
        documents: 50,
        chunks: 5_000,
        storageBytes: 100 * 1024 * 1024,
        chunksPerDay: 2_000,
      },
    },
  ],
  [
    'GET /api/v1/knowledge-bases',
    KnowledgeBaseListSchema,
    {
      knowledgeBases: [
        {
          id: id(21),
          name: 'Work',
          description: 'Handbooks and release notes',
          documentIds: [id(11), id(12)],
          createdAt: at(60 * 24 * 2),
          updatedAt: at(60 * 5),
        },
      ],
      limit: 20,
    },
  ],
  [
    'GET /api/v1/memories',
    MemoryListSchema,
    {
      memories: [
        {
          id: id(31),
          kind: 'preference',
          content: 'Prefers concise answers with examples',
          pinned: true,
          createdAt: at(60 * 24 * 6),
          lastUsedAt: at(30),
          uses: 14,
          expiresAt: null,
        },
        {
          id: id(32),
          kind: 'fact',
          content: 'Works as a product designer in Bristol',
          pinned: false,
          createdAt: at(60 * 24 * 4),
          lastUsedAt: at(60 * 24),
          uses: 5,
          expiresAt: null,
        },
        {
          id: id(33),
          kind: 'instruction',
          content: 'Use metric units',
          pinned: false,
          createdAt: at(60 * 24),
          lastUsedAt: null,
          uses: 0,
          expiresAt: null,
        },
      ],
      limit: 500,
    },
  ],
  [
    'GET /api/v1/admin',
    AdminOverviewSchema,
    {
      models: MODELS.map((model, index) => ({
        id: model.id,
        name: model.name,
        provider: model.provider,
        providerName: model.providerName,
        configured: true,
        enabled: true,
        switchedAt: null,
        breaker: 'closed',
        successRate: index === 0 ? 0.98 : 0.91,
        latencyMs: index === 0 ? 420 : 1_150,
        headroom: index === 0 ? 0.64 : 0.15,
        exhaustedUntil: null,
      })),
      capacityLeft: 0.52,
      stats: {
        days: 7,
        models: [
          {
            provider: 'groq',
            model: MODELS[0]?.id ?? '',
            requests: 1_240,
            errors: 18,
            p50LatencyMs: 410,
            p95LatencyMs: 1_620,
          },
          {
            provider: 'workers-ai',
            model: MODELS[1]?.id ?? '',
            requests: 310,
            errors: 22,
            p50LatencyMs: 1_100,
            p95LatencyMs: 3_400,
          },
        ],
      },
      database: { bytes: 92 * 1024 * 1024, limitBytes: 500 * 1024 * 1024 },
      evaluations: [
        {
          id: 'agent-tasks',
          name: 'Agent tasks',
          date: '2026-12-13',
          report: 'packages/eval/reports/agent-tasks-2026-12-13.md',
          measures: [{ label: 'Tasks that succeeded', value: '34/37 (91.9%)' }],
        },
        {
          id: 'memory-extraction',
          name: 'Memory extraction',
          date: '2026-12-12',
          report: 'packages/eval/reports/memory-2026-12-12.md',
          measures: [
            { label: 'Precision', value: '100.0%' },
            { label: 'Recall', value: '95.2%' },
          ],
        },
      ],
    },
  ],
];

const CHECKED = new Map(
  ANSWERS.map(([key, schema, body]) => [key, JSON.stringify(schema.parse(body))]),
);

/** The signed-in user's session, as the browser keeps it; its token never expires here. */
export function fakeSession() {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.parse('2099-01-01T00:00:00Z') / 1000);
  const claims = {
    sub: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    exp,
    iat: Math.floor(NOW.getTime() / 1000),
    aal: 'aal1',
    session_id: id(1),
    email: 'alex@example.test',
    app_metadata: { provider: 'github', role: 'admin' },
    user_metadata: { full_name: 'Alex Morgan' },
  };
  const user = {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'alex@example.test',
    app_metadata: claims.app_metadata,
    user_metadata: claims.user_metadata,
    factors: [],
    created_at: at(60 * 24 * 30),
  };
  return {
    session: {
      access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}.c2lnbmF0dXJl`,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: exp,
      refresh_token: 'visual-refresh',
      user,
    },
    user,
  };
}

/** Answers the app's API and sign-in requests from the fixtures; anything else fails loudly. */
export async function fakeApi(page: Page, unexpected: string[]): Promise<void> {
  const { user } = fakeSession();
  await page.route('**/api/v1/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const key = `${route.request().method()} ${url.pathname}`;
    const body = CHECKED.get(key);
    if (body === undefined) {
      unexpected.push(key);
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body });
  });
  await page.route('**/auth/v1/user', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(user) }),
  );
}

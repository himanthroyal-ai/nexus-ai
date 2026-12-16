import {
  AGENT_LIMITS,
  AgentError,
  agentRules,
  AgentStateSchema,
  AppError,
  buildContext,
  ChatModelError,
  estimateTokens,
  INTERNAL_ERROR_MESSAGE,
  MAX_ROOM_TOKENS,
  modelPromptRoom,
  PROMPT_IDS,
  researchPlan,
  ResearchStateSchema,
  runAgent,
  runBaseTokens,
  runMessagesTokens,
  runResearch,
  toolSpecTokens,
  toolUseFailed,
  WebStateSchema,
  type FinishReason,
  type AgentCosts,
  type AgentEnd,
  type AgentLimit,
  type AgentModel,
  type AgentModelRequest,
  type AgentOutcome,
  type AgentState,
  type AgentStep,
  type ChatMessage,
  type ChatModel,
  type Context,
  type ContextInput,
  type ContextLimits,
  type CountedWebPort,
  type ModelInfo,
  type NumberedPassage,
  type PassageNumbers,
  type RankedMemory,
  type RequestBudget,
  type ResearchCosts,
  type ResearchOutcome,
  type ResearchPorts,
  type ResearchState,
  type RoutePlan,
  type ToolCall,
  type ToolSet,
  type WebSources,
} from '@nexus/core';
import {
  DocumentScopeSchema,
  FallbackNoticeSchema,
  type Check,
  type FallbackNotice,
  type StreamEvent,
} from '@nexus/shared';
import { z } from 'zod';
import { runEnded, type RunCheckpoint, type RunStatus, type SystemRepo } from '../db/system-repo';
import { log, serializeError } from '../log';
import type { ModelCatalog } from '../providers';
import {
  announce,
  callResult,
  cutOffBy,
  cutOffChecks,
  fallbackReason,
  pause,
  RETRY_DELAY_MS,
  retriesSameModel,
  toUserError,
  usedTokens,
  type AnswerCall,
  type CallLog,
  type CutOff,
} from './calls';
import type { EventSink } from './events';

/*
 * An agent run in a turn (ARCHITECTURE §5.3). The turn offers its tools; the loop
 * (`runAgent`) decides each step, and this module is its model and its memory: each reply comes
 * from the first model of the route that works, with the turn's prompt, the run's rules and the
 * run's messages; its text streams as it comes, and each step streams as a `step` event. A run
 * that must wait (for the user's approval, or for the next request) is saved in one round trip
 * (`agent_checkpoint`), and a later request carries it on from there.
 *
 * A research run (ARCHITECTURE §9, Research) is run the same way, by its own engine
 * (`runResearch`): the model plans its searches and writes its answer, the app does the rest.
 */

// ── Budgets (ARCHITECTURE §5.3, two budgets) ────────────────────────────────────────────────

/** Subrequests one request may make: the Workers Free plan's 50, less a margin. */
const REQUEST_SUBREQUESTS = 48;
/**
 * What a new turn makes besides its run, at most: starting it (the models' state, the message's
 * embedding, the search, saving the message, reranking: 6), naming the conversation (two calls
 * with their reservations, and the title: 5), saving the answer and reporting the calls (2), and
 * the work after it (the summary, the memories and what they cost: 13).
 */
const FRESH_SUBREQUESTS = 26;
/** The same for a run carried on: carrying it on and the models' state (2), then as above. */
const RESUMED_SUBREQUESTS = 17;
/** More tries at replies in a request: a retry, or another model when one fails. */
const MAX_EXTRA_TRIES = 2;
/** How long a request works on its run. */
const REQUEST_DEADLINE_MS = 75_000;

/** What the run's work costs a request: a model call is the call and its reservation. */
export const AGENT_COSTS: AgentCosts = { modelCall: 2, save: 1, modelCallMs: 20_000 };

/** The passages a run numbers, at most, as agent_runs keeps them. */
const MAX_PASSAGE_IDS = 500;

// ── The room for the run's messages ─────────────────────────────────────────────────────────

/** The share of a model's prompt the run's messages may take, at most. */
const ROOM_SHARE = 0.5;
/** Room for the run's messages beyond its tools' descriptions, at least. */
const MIN_RESULT_TOKENS = 1_200;

/** A run plans when it has a choice of tools. */
export function plans(tools: ToolSet): boolean {
  return tools.tools.length >= 2;
}

/**
 * The least room a run needs: its note, its tools' descriptions, and some results. The router
 * passes over a model whose prompt can't hold it beside the turn's.
 */
export function minimumRoom(tools: ToolSet): number {
  return runBaseTokens(tools, plans(tools)) + MIN_RESULT_TOKENS;
}

/**
 * The room the run's messages may take, the same in every prompt it sends: half of the smallest
 * prompt among the route's models, or the least it needs, and never so much that the turn's own
 * prompt (at its least, `minimumPrompt`) wouldn't fit beside it in each of them.
 */
export function runRoom(
  models: readonly ModelInfo[],
  least: number,
  minimumPrompt: number,
): number {
  let room = MAX_ROOM_TOKENS;
  for (const model of models) {
    const prompt = modelPromptRoom(model, 'chat');
    const share = Math.floor(prompt * ROOM_SHARE);
    room = Math.min(room, Math.max(least, Math.min(share, prompt - minimumPrompt)));
  }
  return Math.max(room, least);
}

/** The turn's prompt with the run's rules, whose fences use the run's nonce. */
export function agentInput(
  input: Omit<ContextInput, 'limits'>,
  nonce: string,
  tools: ToolSet,
): Omit<ContextInput, 'limits'> {
  const offered = tools.tools.map((tool) => tool.name);
  return { ...input, system: `${input.system}\n\n${agentRules(nonce, offered)}` };
}

// ── The turn's state, saved with the run ────────────────────────────────────────────────────

/**
 * Where a turn's run stands, saved with it (`agent_runs.state`) between requests: an agent
 * run's state, or a research run's.
 */
export const TurnStateSchema = z
  .object({
    version: z.literal(1),
    agent: AgentStateSchema.optional(),
    research: ResearchStateSchema.optional(),
    /** What the user asked for: a new message, or a new answer to one. */
    kind: z.enum(['send', 'regenerate']),
    /** The tools it was offered: the same in every request. */
    tools: z.array(z.string().max(64)).max(32),
    /** The room the run's messages may take, in every request. */
    roomTokens: z.number().int().positive(),
    /** What its model calls used, over its requests. */
    usage: z.object({
      input: z.number().int().nonnegative(),
      output: z.number().int().nonnegative(),
    }),
    /** The time its requests took: the answer's latency, waiting for the user left out. */
    elapsedMs: z.number().nonnegative(),
    /** When its first words came, counted as `elapsedMs` is. */
    firstTokenMs: z.number().nonnegative().optional(),
    /** The first model called, for fallback_from. */
    firstModel: z.string().optional(),
    /** The first switch to another model the user was told of, kept with the answer. */
    notice: FallbackNoticeSchema.optional(),
    /**
     * With Docs on: the documents it answers from, what searching them for the message came to,
     * and how many passages its prompt holds: those numbered first.
     */
    documents: z
      .object({
        scope: DocumentScopeSchema,
        outcome: z.enum(['found', 'nothing_relevant', 'no_documents', 'unavailable']),
        wordsOnly: z.boolean(),
        first: z.number().int().nonnegative(),
      })
      .optional(),
    /** With Web on: the pages it found and read, numbered with its passages. */
    web: WebStateSchema.optional(),
  })
  .refine((state) => (state.agent === undefined) !== (state.research === undefined), {
    error: 'A turn saves one run: an agent run or a research run',
  })
  .refine((state) => state.research === undefined || state.web !== undefined, {
    error: 'A research run saves its web pages',
  });
export type TurnState = z.infer<typeof TurnStateSchema>;

/** A saved state, if it is one this code can carry on. */
export function readTurnState(value: unknown): TurnState | undefined {
  const parsed = TurnStateSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

// ── A request of a run ──────────────────────────────────────────────────────────────────────

export interface AgentDeps {
  readonly models: ModelCatalog;
  readonly system: Pick<SystemRepo, 'agentCheckpoint'>;
  readonly now: () => number;
  readonly wait?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
  readonly random?: (() => number) | undefined;
}

/** What a request of a turn's run starts from. */
export interface AgentSetup {
  /** The run's id: a new one for a new turn. */
  readonly runId: string;
  readonly userId: string;
  readonly traceId: string;
  readonly tools: ToolSet;
  /** The run's numbered passages: carried on, those it numbered before. */
  readonly numbers: PassageNumbers;
  /** The turn's prompt, before it is fitted to a model, with the run's rules (`agentInput`). */
  readonly input: Omit<ContextInput, 'limits'>;
  readonly plan: RoutePlan;
  /** Why no model can answer, when none can. */
  readonly failure: unknown;
  /** The room the run's messages may take. */
  readonly roomTokens: number;
  /** A new run's nonce, which the rules in `input` use (a run carried on keeps its own). */
  readonly nonce: string;
  /** The user's chosen model can't answer: the switch they were told of, as the turn began. */
  readonly notice?: FallbackNotice | undefined;
  /** With Docs on: the documents' scope, and what searching them for the message came to. */
  readonly documents?: Omit<NonNullable<TurnState['documents']>, 'first'> | undefined;
  /** With Web on: the run's web pages, saved with it. */
  readonly webSources?: WebSources | undefined;
  /**
   * Research on: the run is a research run (`runResearch`), not the agent loop. Its tools are
   * none, its prompt holds the research rules, and its sources are `webSources`.
   */
  readonly research?: ResearchSetup | undefined;
  /** A new run: what its first checkpoint saves. */
  readonly start?:
    | {
        readonly conversationId: string;
        readonly messageId: string;
        readonly goal: string;
        readonly kind: TurnState['kind'];
      }
    | undefined;
  /** A run carried on: its state, the passages its prompt holds, and the user's decision. */
  readonly resume?:
    | {
        readonly state: TurnState;
        readonly first: readonly NumberedPassage[];
        readonly decision?: 'approve' | 'deny' | undefined;
      }
    | undefined;
}

/** What a research run searches and reads with, beside its web pages. */
export interface ResearchSetup {
  /** The web, counting what its searches and reads cost the request. */
  readonly web: CountedWebPort;
  readonly rerank?: ResearchPorts['rerank'];
  readonly costs: ResearchCosts;
}

/** How a request of a run went, for the turn to finish, or to pause. */
export interface AgentAnswer {
  /** The answer as it stands: the whole answer once the run answered. */
  readonly text: string;
  /** The answer as the user saw it stream, over all the run's requests. */
  readonly streamed: string;
  /** This request's model calls, in order. */
  readonly calls: readonly AnswerCall[];
  /** The last prompt sent, and its model's limits (for the summary). */
  readonly context: Context | undefined;
  readonly limits: ContextLimits | undefined;
  /** Why the answer failed or stopped; undefined when it completed, or the run waits. */
  readonly failure: unknown;
  readonly run: RunResult;
}

export interface RunResult {
  readonly id: string;
  readonly end: AgentEnd['status'];
  /** The run waits, saved: for the user's decision on a step, or for the next request. */
  readonly waits?: { readonly approval: AgentStep | undefined } | undefined;
  /** The passages it numbered that still exist, for its citations. */
  readonly passages: readonly NumberedPassage[];
  /** What the run's own checks found: a ceiling reached, the answer's numbers. */
  readonly checks: readonly Check[];
  /** The memories its prompt holds. */
  readonly memories: readonly RankedMemory[];
  /** What the run's model calls used, over all its requests. */
  readonly usage: { readonly input: number; readonly output: number };
  /** The time its requests took. */
  readonly elapsedMs: number;
  /** When its first words came, counted as `elapsedMs` is. */
  readonly firstTokenMs: number | undefined;
  readonly firstModel: string | undefined;
  readonly notice: FallbackNotice | undefined;
  /** What the user asked for. */
  readonly kind: TurnState['kind'];
  /** The model called save_memory: what the user asked to remember was handled. */
  readonly savedMemory: boolean;
  /** Its tools read the user's own material: the answer was written from private context. */
  readonly readPrivate: boolean;
  /** Its steps, in this request. */
  readonly steps: number;
}

/**
 * Runs a request of a turn's run: the loop, with the route's models for its replies. The run
 * is saved when it must wait, and when it ends after steps worth keeping. Never throws.
 */
export async function writeAgentAnswer(
  deps: AgentDeps,
  setup: AgentSetup,
  calls: CallLog,
  sink: EventSink,
  signal: AbortSignal,
): Promise<AgentAnswer> {
  const started = deps.now();
  const { resume, numbers, roomTokens } = setup;
  const prior = resume?.state;
  const made: AnswerCall[] = [];
  const resting = new Set<string>();
  const used = { input: 0, output: 0 };
  let announced: ModelInfo | undefined = setup.plan.models[0];
  let notice: FallbackNotice | undefined = setup.notice;
  let firstTokenAt: number | undefined;
  let extraTries = 0;
  let lastContext: Context | undefined;
  let lastLimits: ContextLimits | undefined;
  // The answer as the user has seen it, as the loop builds it.
  let shown = prior?.agent?.answer ?? prior?.research?.answer ?? '';
  // Whether the last reply the user saw, with no tool call after it, stopped short.
  let cut: CutOff | undefined;

  const budget: RequestBudget = {
    subrequests:
      REQUEST_SUBREQUESTS -
      (resume ? RESUMED_SUBREQUESTS : FRESH_SUBREQUESTS) -
      MAX_EXTRA_TRIES * AGENT_COSTS.modelCall,
    deadline: started + REQUEST_DEADLINE_MS,
  };
  const canTryAgain = (): boolean =>
    extraTries < MAX_EXTRA_TRIES && deps.now() + AGENT_COSTS.modelCallMs <= budget.deadline;

  // The passages and memories its first prompt holds stay in every prompt it sends, the
  // passages with their numbers.
  let first: readonly NumberedPassage[] | undefined = resume?.first;
  let memories: readonly RankedMemory[] | undefined = resume && setup.input.memories?.ranked;
  const reserve = (limits: ContextLimits, room: number): ContextLimits => ({
    contextTokens: limits.contextTokens,
    outputTokens: limits.outputTokens + room,
  });
  /**
   * The prompt for a model, with `room` beside it for the run's messages: the run's room, or
   * less for a call that asks for less. What the first prompt holds is chosen at the run's
   * room, so that every prompt the run sends can hold it.
   */
  const build = (limits: ContextLimits, room: number): Context => {
    const { input } = setup;
    if (first === undefined) {
      const context = buildContext({ ...input, limits: reserve(limits, roomTokens) });
      first = context.passages.map((passage) => ({ n: numbers.numberOf(passage), passage }));
      memories = context.memories;
      if (room >= roomTokens) return context;
    }
    const held = first;
    return buildContext({
      ...input,
      ...(memories && input.memories && { memories: { ...input.memories, ranked: memories } }),
      ...(input.documents && {
        documents: {
          ...input.documents,
          passages: held.map((one) => one.passage),
          numbers: held.map((one) => one.n),
        },
      }),
      limits: reserve(limits, room),
    });
  };

  /**
   * One call to one model: its text streams as it comes, its tool calls are gathered. A quiet
   * call's text is for the app (a research plan): it isn't streamed, nor part of the answer.
   */
  const callOnce = async (
    entry: ModelInfo,
    chat: ChatModel,
    context: Context,
    request: AgentModelRequest,
    callSignal: AbortSignal,
  ) => {
    const [system, ...rest] = context.messages;
    const prompt = system?.content ?? '';
    const messages: ChatMessage[] = [
      { role: 'system', content: request.note === '' ? prompt : `${prompt}\n\n${request.note}` },
      ...rest,
      ...request.messages,
    ];
    const promptTokens =
      context.promptTokens +
      estimateTokens(request.note) +
      runMessagesTokens(request.messages) +
      toolSpecTokens(request.tools);
    const startedAt = deps.now();
    const ticket = calls.start(entry, startedAt, {
      inputTokens: promptTokens,
      outputTokens: chat.info.outputTokens,
    });
    let text = '';
    const toolCalls: ToolCall[] = [];
    let reported: { input: number; output: number } | undefined;
    let finish: FinishReason | undefined;
    let error: unknown;
    let firstAt: number | undefined;
    const quiet = request.quiet === true;
    try {
      const stream = chat.stream(
        {
          messages,
          maxOutputTokens: chat.info.outputTokens,
          tools: request.tools,
          toolChoice: request.toolChoice,
        },
        callSignal,
      );
      for await (const chunk of stream) {
        if (chunk.type === 'text') {
          if (chunk.text === '') continue;
          if (!quiet && text === '' && request.separator !== '') {
            sink.send({ type: 'delta', text: request.separator });
          }
          firstAt ??= deps.now();
          text += chunk.text;
          if (!quiet) sink.send({ type: 'delta', text: chunk.text });
        } else if (chunk.type === 'tool_call') {
          toolCalls.push(chunk.call);
        } else if (chunk.type === 'usage') {
          reported = { input: chunk.inputTokens, output: chunk.outputTokens };
        } else {
          finish = chunk.reason;
        }
      }
    } catch (caught) {
      error = caught;
    }
    if (error === undefined && text.trim() === '' && toolCalls.length === 0) {
      // Nothing to show or run: the loop asks again. How it finished says why it was empty.
      log('warn', 'model_empty_reply', {
        traceId: setup.traceId,
        model: entry.id,
        finish: finish ?? null,
        inputTokens: reported?.input ?? null,
        outputTokens: reported?.output ?? null,
        ms: deps.now() - startedAt,
      });
    }
    const call: AnswerCall = {
      model: entry,
      startedAt,
      endedAt: deps.now(),
      firstTokenAt: firstAt,
      error,
    };
    made.push(call);
    const written = text + toolCalls.map((one) => one.name + one.arguments).join('');
    const spent = usedTokens(reported, promptTokens, written);
    calls.end(ticket, callResult(call), spent);
    used.input += spent.inputTokens;
    used.output += spent.outputTokens;
    if (!quiet && firstAt !== undefined) firstTokenAt ??= firstAt;
    if (!quiet && text !== '') shown += request.separator + text;
    if (!quiet && error === undefined && (text.trim() !== '' || toolCalls.length > 0)) {
      cut = toolCalls.length > 0 ? undefined : cutOffBy(finish);
    }
    return { text, toolCalls, error };
  };

  const model: AgentModel = {
    async call(request, callSignal) {
      let failure: unknown = setup.failure ?? new AppError('internal', INTERNAL_ERROR_MESSAGE);
      let tries = 0;
      // Models that replied with nothing: asked again, one tends to do it again (Workers AI's
      // gpt-oss answering without tools, twice in a row, live, 2026-12-14). The next model
      // answers instead; if none can, the loop asks again, as for a model with no other.
      const gaveNothing: string[] = [];
      for (const entry of setup.plan.models) {
        if (resting.has(entry.id)) continue;
        if (tries > 0 && !canTryAgain()) break;
        let chat: ChatModel;
        let context: Context;
        try {
          chat = deps.models.adapter(entry, 'chat');
          context = build(chat.info, Math.min(request.roomTokens ?? roomTokens, roomTokens));
        } catch (error) {
          // This model can't hold the prompt beside the run's room, or can't be called.
          failure = error;
          resting.add(entry.id);
          continue;
        }
        if (announced && entry.id !== announced.id) {
          const change = { from: announced.id, reason: fallbackReason(failure) };
          notice ??= change;
          announce(sink, setup.traceId, { to: entry, ...change, failure });
        }
        announced = entry;

        let empty: boolean;
        for (let attempt = 1; ; attempt += 1) {
          if (tries > 0) extraTries += 1;
          tries += 1;
          const reply = await callOnce(entry, chat, context, request, callSignal);
          empty =
            reply.error === undefined &&
            reply.text.trim() === '' &&
            reply.toolCalls.length === 0 &&
            !callSignal.aborted;
          if (empty) {
            if (reply.text !== '' && request.quiet !== true) {
              // Blank lines only: they go, as the words of a failed reply do.
              shown = shown.slice(0, shown.length - request.separator.length - reply.text.length);
              sink.send({ type: 'revised', content: shown });
            }
            failure = new AgentError('empty_answer', 'The model replied with nothing.');
            gaveNothing.push(entry.id);
            lastContext = context;
            lastLimits = chat.info;
            break;
          }
          if (reply.error === undefined) {
            // Those that gave nothing sit out the rest of the request, as a failed model does.
            for (const id of gaveNothing) resting.add(id);
            lastContext = context;
            lastLimits = chat.info;
            return { text: reply.text, toolCalls: reply.toolCalls };
          }
          failure = reply.error;
          // A quiet reply's words were never shown: another model may take its place.
          const shownPart = reply.text !== '' && request.quiet !== true;
          if (shownPart && !callSignal.aborted) {
            // The words of a reply that failed go: the answer is what the run has.
            shown = shown.slice(0, shown.length - request.separator.length - reply.text.length);
            sink.send({ type: 'revised', content: shown });
          }
          // Stopped, or written in part, or a reply Groq couldn't read, which the loop asks
          // for again: no other model takes it.
          if (shownPart || callSignal.aborted || toolUseFailed(failure)) throw failure;
          if (attempt > 1 || !retriesSameModel(failure) || !canTryAgain()) break;
          await (deps.wait ?? pause)(
            RETRY_DELAY_MS * (0.5 + (deps.random ?? Math.random)()),
            callSignal,
          );
        }
        // One that gave nothing may still take the loop's next try, if no other model answers.
        if (!empty) resting.add(entry.id);
      }
      // Nothing from any model: the loop asks again, or says the answer was empty.
      if (gaveNothing.length > 0) return { text: '', toolCalls: [] };
      throw failure;
    },
  };

  const onStep = (step: AgentStep) => {
    sink.send(stepEvent(setup.runId, step));
  };
  const runOnce = async (): Promise<RunOutcome> => {
    if (setup.research) {
      const { research } = setup;
      const sources = setup.webSources;
      const saved = resume?.state.research;
      if (sources === undefined) throw new Error('A research run needs its web pages');
      if (resume && saved === undefined) throw new Error('The saved run is not a research run');
      const outcome = await runResearch(
        {
          question: setup.input.message,
          roomTokens,
          ...(saved && { resume: { state: saved } }),
        },
        {
          model,
          web: research.web,
          sources,
          rerank: research.rerank,
          now: deps.now,
          nonce: setup.nonce,
          signal,
          budget,
          costs: research.costs,
          onStep,
        },
      );
      return fromResearch(outcome);
    }
    const saved = resume?.state.agent;
    if (resume && saved === undefined) throw new Error('The saved run is not an agent run');
    const outcome = await runAgent(
      {
        tools: setup.tools,
        context: checkSources(setup.input),
        roomTokens,
        planning: plans(setup.tools),
        ...(resume &&
          saved && {
            resume: {
              state: saved,
              ...(resume.decision !== undefined && { decision: resume.decision }),
            },
          }),
      },
      {
        model,
        now: deps.now,
        nonce: setup.nonce,
        signal,
        budget,
        costs: AGENT_COSTS,
        onStep,
        onAnswerReset: () => {
          shown = '';
          sink.send({ type: 'revised', content: '' });
        },
      },
    );
    return fromAgent(outcome);
  };

  let outcome: RunOutcome;
  try {
    outcome = await runOnce();
  } catch (error) {
    // The engines return their failures: this is a bug in one, or in a port.
    log('error', 'agent_crashed', {
      traceId: setup.traceId,
      runId: setup.runId,
      error: serializeError(error),
    });
    outcome = crashed(error, prior, shown);
  }

  const { end } = outcome;
  const waits = end.status === 'awaiting_approval' || end.status === 'paused';
  const elapsedMs = (prior?.elapsedMs ?? 0) + (deps.now() - started);
  const usage = {
    input: (prior?.usage.input ?? 0) + used.input,
    output: (prior?.usage.output ?? 0) + used.output,
  };
  const firstTokenMs =
    prior?.firstTokenMs ??
    (firstTokenAt === undefined ? undefined : (prior?.elapsedMs ?? 0) + firstTokenAt - started);
  const firstModel = prior?.firstModel ?? made[0]?.model.id;
  const keptNotice = prior?.notice ?? notice;
  const kind = prior?.kind ?? setup.start?.kind ?? 'send';

  // Saved when it must wait, and when it ends after steps worth keeping (or was saved before).
  let failure: unknown =
    end.status === 'failed'
      ? end.error
      : end.status === 'stopped'
        ? new ChatModelError('cancelled', 'The answer was stopped')
        : undefined;
  let waiting: RunResult['waits'];
  if (waits || outcome.steps.length > 0 || resume !== undefined) {
    const state: TurnState | undefined = waits
      ? {
          version: 1,
          ...outcome.saved,
          kind,
          tools: setup.tools.tools.map((tool) => tool.name),
          roomTokens,
          usage,
          elapsedMs,
          ...(firstTokenMs !== undefined && { firstTokenMs }),
          ...(firstModel !== undefined && { firstModel }),
          ...(keptNotice !== undefined && { notice: keptNotice }),
          ...(setup.documents && {
            documents: {
              ...setup.documents,
              first: prior?.documents?.first ?? first?.length ?? 0,
            },
          }),
          ...(setup.webSources && { web: setup.webSources.state() }),
        }
      : undefined;
    const checkpoint: RunCheckpoint = {
      status: runStatus(end),
      ...(setup.start && {
        start: {
          conversationId: setup.start.conversationId,
          messageId: setup.start.messageId,
          goal: setup.start.goal,
          traceId: setup.traceId,
          maxIterations: AGENT_LIMITS.maxIterations,
          memoryIds: (memories ?? []).map((memory) => memory.id),
        },
      }),
      plan: outcome.plan,
      iterations: outcome.iterations,
      toolCalls: outcome.toolCalls,
      passageIds: numbers.ids.slice(0, MAX_PASSAGE_IDS),
      ...(state && { state }),
      errorCode: errorCode(end, outcome.limit),
      steps: outcome.steps,
      ...(waits && { answer: outcome.answer }),
    };
    let saved: RunStatus | undefined;
    try {
      saved = await deps.system.agentCheckpoint(setup.userId, setup.runId, checkpoint);
    } catch (error) {
      log('error', 'agent_not_saved', {
        traceId: setup.traceId,
        runId: setup.runId,
        error: serializeError(error),
      });
    }
    if (waits) {
      if (saved === undefined) {
        failure = new AppError(
          'internal',
          'This task could not be saved, so it can’t carry on. Please try again.',
        );
      } else if (runEnded(saved)) {
        // Its answer was closed meanwhile: stopped, or by a newer turn.
        failure = new ChatModelError('cancelled', 'The answer was closed');
      } else {
        waiting = { approval: end.status === 'awaiting_approval' ? end.step : undefined };
      }
    }
  }

  log('info', 'agent_run', {
    traceId: setup.traceId,
    runId: setup.runId,
    mode: setup.research ? 'research' : 'agent',
    prompt: setup.research ? PROMPT_IDS.research : PROMPT_IDS.agent,
    end: end.status,
    resumed: resume !== undefined,
    tools: setup.tools.tools.map((tool) => tool.name),
    steps: outcome.steps.length,
    iterations: outcome.iterations,
    toolCalls: outcome.toolCalls,
    limit: outcome.limit,
    shortfall: outcome.shortfall,
    calls: made.length,
    roomTokens,
  });
  // A stopped answer keeps the words the user saw, as a stopped plain answer does.
  const text = end.status === 'stopped' ? shown : outcome.answer;
  const { called } = outcome;
  return {
    text,
    streamed: shown,
    calls: made,
    context: lastContext,
    limits: lastLimits,
    failure: waiting ? undefined : failure,
    run: {
      id: setup.runId,
      end: end.status,
      waits: waiting,
      passages: numbers.numbered(),
      checks: end.status === 'answered' ? [...outcome.checks, ...cutOffChecks(cut)] : [],
      memories: memories ?? [],
      usage,
      elapsedMs,
      firstTokenMs,
      firstModel,
      notice: keptNotice,
      kind,
      savedMemory: called.has('save_memory'),
      readPrivate: [...called].some((name) => PRIVATE_TOOLS.has(name)),
      steps: outcome.steps.length,
    },
  };
}

/** What the model reads before the run, for checking the answer's numbers against. */
function checkSources(input: Omit<ContextInput, 'limits'>): string[] {
  return [
    input.system,
    input.instructions ?? '',
    input.summary?.text ?? '',
    ...input.history.map((message) => message.content),
    input.message,
    ...(input.memories?.ranked.map((memory) => memory.content) ?? []),
    ...(input.documents?.passages.map((passage) => passage.content) ?? []),
  ].filter((text) => text !== '');
}

/** Tools whose results hold the user's own material: their documents, passages and lists. */
const PRIVATE_TOOLS: ReadonlySet<string> = new Set([
  'search_documents',
  'summarize_document',
  'query_csv',
  'add_to_knowledge_base',
]);

/** How a request of a run ended, whichever engine ran it. */
interface RunOutcome {
  readonly end: AgentEnd;
  /** The steps this request added or changed, in order. */
  readonly steps: readonly AgentStep[];
  /** The answer as it stands: the whole answer once answered. */
  readonly answer: string;
  /** What the run's own checks found, for the trust strip. */
  readonly checks: readonly Check[];
  /** To save while the run is unfinished. */
  readonly saved: { readonly agent: AgentState } | { readonly research: ResearchState };
  /** As `agent_runs` keeps them. */
  readonly plan: readonly string[] | null;
  readonly iterations: number;
  readonly toolCalls: number;
  /** An agent run's ceiling, when it reached one. */
  readonly limit: AgentLimit | undefined;
  /** Why a research run came short of its plan, when it did. */
  readonly shortfall: ResearchOutcome['shortfall'];
  /** The tools the model called, over all the run's requests. */
  readonly called: ReadonlySet<string>;
}

function fromAgent(outcome: AgentOutcome): RunOutcome {
  const { state } = outcome;
  return {
    end: outcome.end,
    steps: outcome.steps,
    answer: outcome.answer,
    checks: outcome.checks,
    saved: { agent: state },
    plan: state.plan,
    iterations: state.iterations,
    toolCalls: state.toolCalls,
    limit: outcome.limit,
    shortfall: undefined,
    called: new Set(
      state.messages.flatMap((message) =>
        message.role === 'assistant' ? (message.toolCalls ?? []).map((call) => call.name) : [],
      ),
    ),
  };
}

/** A research run calls no tools: the app searches and reads for it. */
function fromResearch(outcome: ResearchOutcome): RunOutcome {
  const { state } = outcome;
  return {
    end: outcome.end,
    steps: outcome.steps,
    answer: outcome.answer,
    checks: outcome.checks,
    saved: { research: state },
    plan: researchPlan(state),
    iterations: state.iterations,
    toolCalls: state.toolCalls,
    limit: undefined,
    shortfall: outcome.shortfall,
    called: new Set(),
  };
}

/** The answer so far in a saved state this code can't carry on, if it holds one. */
export function savedAnswer(state: unknown): string {
  const answer = z.object({ answer: z.string() });
  const parsed = z
    .union([z.object({ agent: answer }), z.object({ research: answer })])
    .safeParse(state);
  if (!parsed.success) return '';
  return 'agent' in parsed.data ? parsed.data.agent.answer : parsed.data.research.answer;
}

/** An outcome for an engine that threw: the run fails as it stood. */
function crashed(error: unknown, prior: TurnState | undefined, shown: string): RunOutcome {
  const end: AgentEnd = { status: 'failed', error };
  if (prior?.research) {
    return fromResearch({ end, state: prior.research, steps: [], answer: shown, checks: [] });
  }
  const state = prior?.agent ?? {
    version: 1 as const,
    nonce: 'unsaved0000000',
    messages: [],
    answer: shown,
    iterations: 0,
    toolCalls: 0,
    requests: 0,
    workedMs: 0,
    nextStep: 0,
    pending: [],
    made: [],
    plan: null,
    checkRounds: 0,
    numeric: false,
    limit: null,
  };
  return fromAgent({ end, state, steps: [], answer: shown, checks: [] });
}

/** The run's status for how a request of it ended. */
function runStatus(end: AgentEnd): RunStatus {
  switch (end.status) {
    case 'answered':
      return 'succeeded';
    case 'awaiting_approval':
    case 'paused':
      return end.status;
    case 'failed':
      return 'failed';
    case 'stopped':
      return 'cancelled';
  }
}

/** Why the run ended as it did: the ceiling it reached, a stop, or its failure's code. */
function errorCode(end: AgentEnd, limit: AgentLimit | undefined): string | undefined {
  switch (end.status) {
    case 'answered':
      return limit;
    case 'stopped':
      return 'stopped';
    case 'failed':
      return end.error instanceof AgentError ? end.error.code : toUserError(end.error).code;
    case 'awaiting_approval':
    case 'paused':
      return undefined;
  }
}

/** A step as the stream shows it. */
export function stepEvent(runId: string, step: AgentStep): StreamEvent {
  return {
    type: 'step',
    runId,
    step: step.step,
    kind: step.kind,
    ...(step.tool !== undefined && { tool: step.tool }),
    status: step.status,
    ...(step.summary !== undefined && { summary: step.summary }),
    ...(step.action !== undefined && { action: step.action }),
    ...(step.input !== undefined && { input: step.input }),
    ...(step.output !== undefined && { output: step.output }),
    ...(step.error !== undefined && { error: step.error }),
    ...(step.latencyMs !== undefined && { latencyMs: step.latencyMs }),
  };
}

/** The event that ends a request of a run that waits. */
export function waitEvent(runId: string, approval: AgentStep | undefined): StreamEvent {
  if (approval?.tool !== undefined && approval.action !== undefined) {
    return {
      type: 'approval_required',
      runId,
      step: approval.step,
      tool: approval.tool,
      action: approval.action,
      ...(approval.input !== undefined && { input: approval.input }),
    };
  }
  return { type: 'continue', runId };
}

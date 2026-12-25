'use client';

import { messageTree } from '@nexus/core';
import {
  AUTO_MODEL,
  type Citation,
  type DailyUsage,
  type FeedbackRequest,
  type MessageImage,
  type StreamEvent,
} from '@nexus/shared';
import { MessageSquareOffIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useAuth } from '@/components/auth/auth-provider';
import { useConversations } from '@/components/conversations/conversations-provider';
import { useProjects } from '@/components/projects/projects-provider';
import {
  citationTarget,
  DocumentViewer,
  type ViewerTarget,
} from '@/components/documents/document-viewer';
import { BrandMark } from '@/components/shell/brand';
import { Button } from '@/components/ui/button';
import { TraceId } from '@/components/ui/states';
import { useUsage } from '@/components/usage/usage-context';
import { ApiError } from '@/lib/api';
import {
  clearRating,
  continueRun,
  createConversation,
  fetchConversation,
  fetchMessages,
  rateAnswer,
  regenerateAnswer,
  saveActiveLeaf,
  sendMessage,
  stopAnswer,
  updateConversation,
} from '@/lib/chat/api';
import { readTurnEvents } from '@/lib/chat/events';
import { useOnline } from '@/lib/online';
import { whenText } from '@/lib/time';
import { ACCEPTED_EXTENSIONS } from '@/lib/documents/labels';
import { requestScope, type DocsChoice } from '@/lib/documents/scope';
import { rememberPicture } from '@/lib/images/file-cache';
import { isPicture, PICTURE_ACCEPT } from '@/lib/images/prepare';
import { VoiceError } from '@/lib/voice/record';
import { appendTranscript } from '@/lib/voice/text';
import { greetingName } from '@/lib/greeting';
import {
  chatReducer,
  EMPTY_CHAT,
  firstTurnState,
  shownThread,
  type ChatMessage,
  type Decision,
} from '@/lib/chat/state';
import { AssistantMessage } from './assistant-message';
import { Composer } from './composer';
import { DocsChips, DocsControls, useDocsChoice } from './docs-controls';
import { ModelPicker } from './model-picker';
import {
  MessagePictures,
  PictureChips,
  usePictureAttachments,
  type ReadyPicture,
} from './picture-attachments';
import { UserMessage } from './user-message';
import { useVoiceInput, VoiceControl } from './voice-input';
import { webRequest, WebMenu, type WebChoice } from './web-menu';
import { Welcome } from './welcome';

/** A conversation the new-chat screen created: its first message, which its own screen sends. */
interface FirstMessage {
  readonly content: string;
  /** The model chosen for it (null: the user's default). */
  readonly model: string | null;
  /** What Docs answers it from; null: Docs off. */
  readonly documents: DocsChoice | null;
  /** How the answer uses the web: not at all, searched, or researched. */
  readonly web: WebChoice;
  /** Pictures it sends. */
  readonly pictures: readonly ReadyPicture[];
  /** Whether the message box had focus: the conversation's screen gives it back. */
  readonly focused: boolean;
}

/** New conversations, handed from the new-chat screen to the conversation's own screen. */
const firstMessages = new Map<string, FirstMessage>();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Nothing waiting: the start of a screen's queue of model changes. */
const SETTLED: Promise<void> = Promise.resolve();
/** The paperclip picks documents and pictures alike. */
const ATTACH_ACCEPT = `${ACCEPTED_EXTENSIONS},${PICTURE_ACCEPT}`;
/** After a cut-off stream, the server needs a moment to save what was written. */
const REFRESH_AFTER_CUT_MS = 2_000;

/** A problem to show above the composer. */
interface Notice {
  readonly text: string;
  readonly traceId?: string | undefined;
}

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready' }
  | { readonly status: 'missing' }
  | { readonly status: 'failed'; readonly notice: Notice };

export function noticeFor(error: unknown, online = navigator.onLine): Notice {
  if (error instanceof ApiError) return { text: error.message, traceId: error.body?.traceId };
  if (!online) return { text: 'You’re offline. Try again once you’re connected.' };
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return { text: 'NEXUS took too long to respond. Try again.' };
  }
  return { text: 'Can’t reach NEXUS right now. Check your connection and try again.' };
}

const DONE_TEXT: Record<'complete' | 'cancelled' | 'error', string> = {
  complete: 'The answer is complete.',
  cancelled: 'The answer was stopped.',
  error: 'The answer failed.',
};

/** /chat (a new chat) and /chat?id=… (a conversation). */
export function ChatRoute() {
  const id = useSearchParams().get('id');
  // A fresh screen for each conversation, so nothing of one leaks into another.
  return <ChatScreen key={id ?? 'new'} conversationId={id} />;
}

function ChatScreen({ conversationId }: { readonly conversationId: string | null }) {
  const router = useRouter();
  const { state: auth } = useAuth();
  const { upsert, change, find } = useConversations();
  const { current: project, count: countChat } = useProjects();
  const { refresh: refreshUsage, usage } = useUsage();
  const online = useOnline();
  // A conversation created a moment ago by the new-chat screen: its first message to send.
  const [first] = useState(() =>
    conversationId === null ? undefined : firstMessages.get(conversationId),
  );
  const [state, dispatch] = useReducer(chatReducer, first, (handoff) =>
    handoff === undefined
      ? EMPTY_CHAT
      : firstTurnState(
          handoff.content,
          handoff.pictures.map((picture) => picture.image),
        ),
  );
  const [load, setLoad] = useState<LoadState>(() => {
    if (conversationId === null || first !== undefined) return { status: 'ready' };
    return UUID.test(conversationId) ? { status: 'loading' } : { status: 'missing' };
  });
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [title, setTitle] = useState('');
  const [draft, setDraft] = useState('');
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  // The conversation's model (null: the user's default), shown at once when changed.
  const [model, setModel] = useState<string | null>(first?.model ?? null);
  // Docs stays as chosen for the next messages, and on to the conversation a new chat creates.
  const docs = useDocsChoice(first?.documents ?? null);
  // Pictures for the next message, sent with it.
  const pictures = usePictureAttachments();
  const restorePictures = pictures.restore;
  // Speaking a message: the words heard join the draft, to be checked before sending.
  const voice = useVoiceInput({
    onStart: () => {
      setNotice(null);
    },
    onText: (text) => {
      setDraft((current) => appendTranscript(current, text));
      requestAnimationFrame(() => {
        const box = composerRef.current;
        if (!box) return;
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      });
    },
    onProblem: (error) => {
      setNotice(error instanceof VoiceError ? { text: error.message } : noticeFor(error));
    },
  });
  const userId = auth.status === 'signed_in' ? auth.user.id : null;
  const attachFiles = (files: readonly File[]) => {
    const picked = files.filter(isPicture);
    const documents = files.filter((file) => !isPicture(file));
    if (picked.length > 0) pictures.attach(picked);
    if (documents.length > 0) docs.attach(documents);
  };
  /** Pictures being sent are shown from the files at hand, not downloaded again. */
  const remember = (sent: readonly ReadyPicture[]) => {
    if (userId === null) return;
    for (const picture of sent) rememberPicture(userId, picture.image.id, picture.file);
  };
  // So does Web; until switched, it is as the user's preference says (null: not switched).
  const [webChoice, setWebChoice] = useState<WebChoice | null>(first?.web ?? null);
  const web: WebChoice =
    webChoice ??
    (auth.status === 'signed_in' && auth.me?.preferences.webSearchDefault === true
      ? 'search'
      : 'off');
  // The cited document being looked at.
  const [viewing, setViewing] = useState<ViewerTarget | null>(null);
  const openSource = useCallback((citation: Citation) => {
    setViewing(citationTarget(citation));
  }, []);

  const turnAbort = useRef<AbortController | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followAnswer = useRef(true);
  const mounted = useRef(true);
  const firstSent = useRef(false);
  // The model as the server has it, and changes still being saved, one at a time and in order.
  const savedModel = useRef<string | null>(first?.model ?? null);
  const modelSaves = useRef({ latest: 0, queue: SETTLED });

  const tree = useMemo(() => messageTree(state.messages), [state.messages]);
  const thread = useMemo(() => shownThread(tree, state), [tree, state]);
  const busy = state.turn !== null;

  const refresh = useCallback((id: string) => {
    fetchMessages(id).then(
      (list) => {
        dispatch({ type: 'loaded', list });
      },
      () => undefined,
    );
  }, []);

  /**
   * Streams one turn into the screen; `open` starts it on the server. False if refused. A task
   * that runs out of room in one request ends it with `continue`: the next request carries it
   * on at once, in the same turn.
   */
  const runTurn = useCallback(
    async (id: string, open: (signal: AbortSignal) => Promise<Response>): Promise<boolean> => {
      const controller = new AbortController();
      turnAbort.current = controller;
      let request = open;
      for (let first = true; ; first = false) {
        let response: Response;
        try {
          response = await request(controller.signal);
        } catch (error) {
          if (turnAbort.current === controller) turnAbort.current = null;
          // The refusal may be today's limit, reached here or in another tab.
          refreshUsage();
          if (first) dispatch({ type: 'turn_refused' });
          // A task's next request that failed to start leaves its answer paused on the server.
          else dispatch({ type: 'turn_ended', end: controller.signal.aborted ? 'stopped' : 'cut' });
          if (controller.signal.aborted || !first) {
            // Stopped before the server answered: it may have saved the message already.
            window.setTimeout(() => {
              if (mounted.current) refresh(id);
            }, REFRESH_AFTER_CUT_MS);
          }
          if (!controller.signal.aborted) setNotice(noticeFor(error));
          return !first;
        }

        // An object, not a `let`: the stream's callback sets it while this loop reads it.
        const next = { runId: null as string | null };
        const onEvent = (event: StreamEvent) => {
          const now = new Date().toISOString();
          if (event.type === 'meta') change(id, { updatedAt: now });
          if (event.type === 'title') {
            setTitle(event.title);
            change(id, { title: event.title });
          }
          if (event.type === 'approval_required') {
            setAnnouncement(`NEXUS is waiting for your approval: ${event.action}`);
          }
          if (event.type === 'continue') next.runId = event.runId;
          if (event.type === 'done' && event.status !== 'paused') {
            setAnnouncement(DONE_TEXT[event.status]);
          }
          dispatch({ type: 'turn_event', event, now });
        };
        const end = response.body ? await readTurnEvents(response.body, onEvent) : 'cut';
        const closedHere = controller.signal.aborted;
        const { runId } = next;
        if (end === 'done' && runId !== null && !closedHere) {
          request = (signal) => continueRun(id, runId, signal);
          continue;
        }
        if (turnAbort.current === controller) turnAbort.current = null;
        dispatch({
          type: 'turn_ended',
          end: end === 'done' ? 'done' : closedHere ? 'stopped' : 'cut',
        });
        refreshUsage();
        if (end === 'cut' && !closedHere) {
          setAnnouncement('The connection was interrupted.');
          window.setTimeout(() => {
            if (mounted.current) refresh(id);
          }, REFRESH_AFTER_CUT_MS);
        }
        return true;
      }
    },
    [refresh, change, refreshUsage],
  );

  // Load the conversation (not one this screen has just created: it is empty).
  useEffect(() => {
    if (conversationId === null || first !== undefined || !UUID.test(conversationId)) return;
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([
      fetchConversation(conversationId, { signal }),
      fetchMessages(conversationId, { signal }),
    ]).then(
      ([conversation, list]) => {
        setTitle(conversation.title);
        savedModel.current = conversation.modelPreference;
        setModel(conversation.modelPreference);
        upsert(conversation);
        dispatch({ type: 'loaded', list });
        setLoad({ status: 'ready' });
      },
      (error: unknown) => {
        if (signal.aborted) return;
        setLoad(
          error instanceof ApiError && error.status === 404
            ? { status: 'missing' }
            : { status: 'failed', notice: noticeFor(error) },
        );
      },
    );
    return () => {
      controller.abort();
    };
  }, [conversationId, first, loadAttempt, upsert]);

  // Send the first message of a conversation created by the new-chat screen, once.
  useEffect(() => {
    if (conversationId === null || first === undefined || firstSent.current) return;
    firstSent.current = true;
    firstMessages.delete(conversationId);
    // A new screen has a new message box: keyboard users keep their place, to press Esc or type on.
    if (first.focused) composerRef.current?.focus();
    const id = conversationId;
    const { content } = first;
    const documents = requestScope(first.documents);
    const message = {
      content,
      parentId: null,
      ...(documents ? { documents } : {}),
      ...webRequest(first.web),
      ...attachmentsOf(first.pictures.map((picture) => picture.image)),
    };
    void runTurn(id, (signal) => sendMessage(id, message, signal)).then((sent) => {
      // A refused first message goes back into the composer, to try again.
      if (sent || !mounted.current) return;
      setDraft((current) => (current === '' ? content : current));
      restorePictures(first.pictures);
    });
  }, [conversationId, first, runTurn, restorePictures]);

  // Leaving the screen stops the answer being written (and the server saves it as stopped).
  // The check waits a tick: development's Strict Mode unmounts and remounts once at start.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.setTimeout(() => {
        if (!mounted.current) turnAbort.current?.abort();
      }, 0);
    };
  }, []);

  // The sidebar's copy is the newest: it has renames, and titles that arrived meanwhile.
  const shownTitle = find(conversationId)?.title ?? title;
  useEffect(() => {
    document.title = shownTitle === '' ? 'Chat · NEXUS AI' : `${shownTitle} · NEXUS AI`;
  }, [shownTitle]);

  // Keep the newest text in view while the reader is at the bottom.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller && followAnswer.current) scroller.scrollTop = scroller.scrollHeight;
  }, [thread, state.turn]);

  const startConversation = async (content: string) => {
    // Taken before the box is busy, which can take focus from it.
    const focused = document.activeElement === composerRef.current;
    setCreating(true);
    // Taken now, so a picture removed while the conversation is created can't be sent.
    const sent = pictures.take();
    try {
      // In the project chosen in the sidebar, or Personal.
      const conversation = await createConversation({
        ...(model === null ? {} : { modelPreference: model }),
        ...(project ? { projectId: project } : {}),
      });
      upsert(conversation);
      countChat(conversation.projectId, 1);
      remember(sent);
      firstMessages.set(conversation.id, {
        content,
        model: conversation.modelPreference,
        documents: docs.choice,
        web,
        pictures: sent,
        focused,
      });
      router.replace(`/chat?id=${conversation.id}`);
    } catch (error) {
      setCreating(false);
      setNotice(noticeFor(error));
      pictures.restore(sent);
    }
  };

  /**
   * Sends a message: from the composer, with the pictures attached there, or an edit, with the
   * pictures its message sent (`images`).
   */
  const send = (
    content: string,
    parentId: string | null,
    fromComposer: boolean,
    images: readonly MessageImage[] = [],
  ) => {
    if (busy || creating) return;
    setNotice(null);
    setEditingId(null);
    followAnswer.current = true;
    if (conversationId === null) {
      void startConversation(content);
      return;
    }
    const id = conversationId;
    if (fromComposer) setDraft('');
    const taken = fromComposer ? pictures.take() : [];
    remember(taken);
    const sentImages = fromComposer ? taken.map((picture) => picture.image) : images;
    const documents = requestScope(docs.choice);
    dispatch({
      type: 'turn_requested',
      question: { content, parentId, images: sentImages },
      afterId: parentId,
    });
    void runTurn(id, async (signal) => {
      await modelSaves.current.queue;
      return sendMessage(
        id,
        {
          content,
          parentId,
          ...(documents ? { documents } : {}),
          ...webRequest(web),
          ...attachmentsOf(sentImages),
        },
        signal,
      );
    }).then((sent) => {
      // A refused message goes back into the composer, unless something new was typed.
      if (sent || !fromComposer) return;
      setDraft((current) => (current === '' ? content : current));
      pictures.restore(taken);
    });
  };

  const regenerate = (answer: ChatMessage) => {
    if (busy || conversationId === null || answer.parentId === null) return;
    const id = conversationId;
    const documents = requestScope(docs.choice);
    setNotice(null);
    followAnswer.current = true;
    dispatch({ type: 'turn_requested', question: null, afterId: answer.parentId });
    void runTurn(id, async (signal) => {
      await modelSaves.current.queue;
      return regenerateAnswer(id, answer.id, signal, {
        ...(documents ? { documents } : {}),
        ...webRequest(web),
      });
    });
  };

  /** Carries an answer's task on: with the user's decision, or after a pause between requests. */
  const resume = (answer: ChatMessage, decision?: Decision) => {
    const run = answer.run;
    if (busy || conversationId === null || run === null) return;
    const id = conversationId;
    setNotice(null);
    followAnswer.current = true;
    dispatch({ type: 'turn_resumed', assistantId: answer.id, decision });
    void runTurn(id, (signal) => continueRun(id, run.id, signal, decision)).then((started) => {
      // Refused: the task may have moved on meanwhile (decided in another tab). Show it as saved.
      if (!started && mounted.current) refresh(id);
    });
  };

  // The model in force: the conversation's own, else the user's default, else Auto.
  const defaultModel =
    auth.status === 'signed_in' ? (auth.me?.preferences.defaultModel ?? null) : null;
  const modelChoice = model ?? defaultModel ?? AUTO_MODEL;

  const chooseModel = (next: string) => {
    if (next === modelChoice) return;
    setModel(next);
    // A new chat keeps the choice until the conversation is created with it.
    if (conversationId === null) return;
    const id = conversationId;
    change(id, { modelPreference: next });
    // Saved in order, so the last choice wins; an answer asked for meanwhile waits for them.
    const saves = modelSaves.current;
    saves.latest += 1;
    const mine = saves.latest;
    saves.queue = saves.queue.then(() =>
      updateConversation(id, { modelPreference: next }).then(
        (conversation) => {
          savedModel.current = conversation.modelPreference;
        },
        () => {
          // Only the last choice decides what shows; it goes back to what the server has.
          if (saves.latest !== mine || !mounted.current) return;
          setModel(savedModel.current);
          change(id, { modelPreference: savedModel.current });
          setNotice({ text: 'The model couldn’t be changed. Try again.' });
        },
      ),
    );
  };

  const stop = () => {
    const id = conversationId;
    if (id === null || !state.turn || state.turn.stopping) return;
    dispatch({ type: 'stopping' });
    // The stream then ends with the answer saved as stopped. If the request fails, closing
    // the stream stops the answer too.
    stopAnswer(id).then(
      (stopped) => {
        if (!stopped) turnAbort.current?.abort();
      },
      () => {
        turnAbort.current?.abort();
      },
    );
  };

  const selectVersion = (version: ChatMessage) => {
    if (busy || conversationId === null) return;
    const leaf = tree.latestLeaf(version.id) ?? version;
    dispatch({ type: 'branch', leafId: leaf.id });
    // Remembered for next time; the screen already shows it either way.
    saveActiveLeaf(conversationId, leaf.id).catch(() => undefined);
  };

  const rate = (answer: ChatMessage, request: FeedbackRequest | null) => {
    if (conversationId === null) return;
    const previous = answer.feedback;
    dispatch({
      type: 'feedback',
      messageId: answer.id,
      feedback: request ? { rating: request.rating, reason: request.reason ?? null } : null,
    });
    const saved = request
      ? rateAnswer(conversationId, answer.id, request)
      : clearRating(conversationId, answer.id);
    saved.catch(() => {
      dispatch({ type: 'feedback', messageId: answer.id, feedback: previous });
      setNotice({ text: 'Your rating could not be saved. Try again.' });
    });
  };

  // A new message continues the visible thread, after its last answer.
  const parentForNext = [...thread].reverse().find((message) => message.role === 'assistant');
  const lastQuestion = [...thread].reverse().find((message) => message.role === 'user');
  const name = auth.status === 'signed_in' ? greetingName(auth.me?.profile.displayName) : null;

  let body: ReactNode;
  // Every view but the conversation has its own visible heading.
  let heading: string | null = null;
  if (load.status === 'loading') {
    body = <Loading />;
  } else if (load.status === 'missing') {
    body = <Missing />;
  } else if (load.status === 'failed') {
    body = (
      <Failed
        notice={load.notice}
        onRetry={() => {
          setLoad({ status: 'loading' });
          setLoadAttempt((attempt) => attempt + 1);
        }}
      />
    );
  } else if (thread.length === 0 && !state.turn) {
    body = (
      <Welcome
        name={name}
        onPick={(prompt) => {
          setDraft(prompt);
          composerRef.current?.focus();
        }}
      />
    );
  } else {
    heading = shownTitle === '' ? 'New chat' : shownTitle;
    const pending = state.turn?.assistantId === null ? state.turn : null;
    body = (
      <ol className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6">
        {thread.map((message) => (
          <li key={message.id}>
            {message.role === 'user' ? (
              <UserMessage
                message={message}
                versions={tree.siblings(message.id)}
                editing={editingId === message.id}
                busy={busy}
                onStartEdit={() => {
                  setEditingId(message.id);
                }}
                onCancelEdit={() => {
                  setEditingId(null);
                  composerRef.current?.focus();
                }}
                onSubmitEdit={(content) => {
                  send(content, message.parentId, false, message.images);
                }}
                onSelectVersion={selectVersion}
                userId={userId}
              />
            ) : (
              <AssistantMessage
                message={message}
                versions={tree.siblings(message.id)}
                streaming={state.turn?.assistantId === message.id}
                busy={busy}
                onRegenerate={() => {
                  regenerate(message);
                }}
                onSelectVersion={selectVersion}
                onRate={(request) => {
                  rate(message, request);
                }}
                onOpenSource={openSource}
                onDecide={(decision) => {
                  resume(message, decision);
                }}
                onCarryOn={() => {
                  resume(message);
                }}
                resuming={
                  state.turn?.resumed && state.turn.assistantId === message.id
                    ? (state.turn.decision ?? 'carry_on')
                    : null
                }
              />
            )}
          </li>
        ))}
        {pending?.question ? (
          <li className="flex flex-col items-end gap-1">
            <MessagePictures
              images={pending.question.images ?? []}
              userId={userId}
              className="max-w-[85%] opacity-80"
            />
            <div className="max-w-[85%] rounded-2xl border border-input bg-surface-2 px-4 py-2.5 text-[15px] leading-relaxed break-words whitespace-pre-wrap opacity-80">
              {pending.question.content}
            </div>
          </li>
        ) : null}
        {pending ? (
          <li className="flex gap-3">
            <BrandMark className="mt-0.5 size-6" />
            <p className="flex h-7 items-center gap-2 text-sm text-muted-foreground">
              <span className="thinking-dots" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              {pending.stopping ? 'Stopping…' : 'Thinking…'}
            </p>
          </li>
        ) : null}
      </ol>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div
        ref={scrollRef}
        className="relative min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          const scroller = event.currentTarget;
          followAnswer.current =
            scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
        }}
      >
        {heading === null ? null : <h1 className="sr-only">{heading}</h1>}
        {body}
      </div>
      <div className="shrink-0 px-3 pb-3 sm:px-6 sm:pb-4">
        <div className="mx-auto w-full max-w-3xl">
          {notice ? (
            <NoticeBar
              notice={notice}
              onDismiss={() => {
                setNotice(null);
              }}
            />
          ) : null}
          <Composer
            value={draft}
            onChange={setDraft}
            onSend={(content) => {
              send(content, parentForNext?.id ?? null, true);
            }}
            onStop={stop}
            busy={busy}
            stopping={state.turn?.stopping ?? false}
            waiting={creating || load.status !== 'ready' || docs.adding || pictures.adding}
            placeholder={
              pictures.ready === 0
                ? undefined
                : pictures.ready === 1
                  ? 'Ask about the picture'
                  : 'Ask about the pictures'
            }
            onFiles={creating || load.status !== 'ready' ? undefined : attachFiles}
            held={heldText({ online, usage })}
            onEditLast={
              lastQuestion
                ? () => {
                    setEditingId(lastQuestion.id);
                  }
                : undefined
            }
            textareaRef={composerRef}
            beside={<VoiceControl voice={voice} disabled={creating || load.status !== 'ready'} />}
            recording={voice.status === 'recording'}
            above={
              <>
                <PictureChips pictures={pictures} />
                <DocsChips docs={docs} />
              </>
            }
            controls={
              <>
                <DocsControls
                  docs={docs}
                  disabled={creating || load.status !== 'ready'}
                  onAttach={attachFiles}
                  accept={ATTACH_ACCEPT}
                  beside={
                    <WebMenu
                      choice={web}
                      onChange={setWebChoice}
                      disabled={creating || load.status !== 'ready'}
                    />
                  }
                />
                <ModelPicker
                  value={modelChoice}
                  onChange={chooseModel}
                  disabled={creating || load.status !== 'ready'}
                />
              </>
            }
          />
        </div>
      </div>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      <DocumentViewer
        target={viewing}
        onClose={() => {
          setViewing(null);
        }}
      />
    </div>
  );
}

/** The pictures a message sends, as its request names them. */
function attachmentsOf(images: readonly MessageImage[]): { attachments?: string[] } {
  return images.length === 0 ? {} : { attachments: images.map((image) => image.id) };
}

/**
 * Why a message can't be sent now (UI_DESIGN: the offline and quota-exhausted states): what is
 * written stays in the box. The server checks the limit itself; this only says so first.
 */
export function heldText({
  online,
  usage,
  now = new Date(),
}: {
  readonly online: boolean;
  readonly usage: DailyUsage | null;
  readonly now?: Date;
}): ReactNode {
  if (!online) return 'You’re offline. Your message waits here until you’re connected.';
  if (usage === null || usage.messages < usage.cap) return null;
  return (
    <>
      You’ve used today’s {usage.cap.toLocaleString()} messages. They start again{' '}
      {whenText(usage.resetsAt, now)}.{' '}
      <Link href="/usage" className="font-medium underline underline-offset-2">
        See your usage
      </Link>
    </>
  );
}

function NoticeBar({
  notice,
  onDismiss,
}: {
  readonly notice: Notice;
  readonly onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      className="mb-2 flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
    >
      <div className="min-w-0 flex-1">
        <p>{notice.text}</p>
        {notice.traceId === undefined ? null : <TraceId id={notice.traceId} className="mt-0.5" />}
      </div>
      <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={onDismiss}>
        <XIcon aria-hidden="true" />
      </Button>
    </div>
  );
}

function Loading() {
  return (
    <div
      className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6"
      aria-busy="true"
    >
      <p className="sr-only">Loading the conversation…</p>
      <div className="ml-auto h-10 w-2/5 animate-pulse rounded-2xl bg-surface-2" />
      <div className="space-y-2">
        <div className="h-4 w-11/12 animate-pulse rounded bg-surface-2" />
        <div className="h-4 w-4/5 animate-pulse rounded bg-surface-2" />
        <div className="h-4 w-3/5 animate-pulse rounded bg-surface-2" />
      </div>
    </div>
  );
}

function Missing() {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-4 pt-[12vh] text-center">
      <MessageSquareOffIcon className="size-8 text-subtle-foreground" aria-hidden="true" />
      <h1 className="mt-4 text-lg font-semibold">This conversation isn’t here</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        It may have been deleted, or the link is wrong.
      </p>
      <Button asChild className="mt-5">
        <Link href="/chat">Start a new chat</Link>
      </Button>
    </div>
  );
}

function Failed({ notice, onRetry }: { readonly notice: Notice; readonly onRetry: () => void }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-4 pt-[12vh] text-center">
      <div role="alert">
        <h1 className="text-lg font-semibold">The conversation didn’t load</h1>
        <p className="mt-1 text-sm text-muted-foreground">{notice.text}</p>
      </div>
      {notice.traceId === undefined ? null : <TraceId id={notice.traceId} className="mt-1" />}
      <Button className="mt-5" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

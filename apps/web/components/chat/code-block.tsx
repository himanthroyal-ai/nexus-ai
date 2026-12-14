'use client';

import { FileUpIcon, PlayIcon, SquareIcon, XIcon } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { runCode, type RunResult } from '@/lib/sandbox/client';
import {
  SANDBOX_LIMITS,
  sandboxFileName,
  sandboxLanguage,
  type OutputChunk,
  type SandboxFile,
  type SandboxLanguage,
} from '@/lib/sandbox/protocol';
import { cn } from '@/lib/utils';
import { CopyButton } from './copy-button';

/** True inside a finished answer: its Python and JavaScript code blocks can be run. */
export const RunnableContext = createContext(false);

/** Running code is opt-in: asked once on this device, then remembered. */
export const RUN_CONSENT_KEY = 'nexus.sandbox.consent';

function hasConsent(): boolean {
  try {
    return localStorage.getItem(RUN_CONSENT_KEY) === '1';
  } catch {
    return false;
  }
}

function giveConsent() {
  try {
    localStorage.setItem(RUN_CONSENT_KEY, '1');
  } catch {
    // Not remembered (storage blocked): it is asked again next time.
  }
}

const LANGUAGE_NAMES: Record<SandboxLanguage, string> = {
  python: 'Python',
  javascript: 'JavaScript',
};

type RunStatus = 'starting' | 'loading' | 'running' | 'done';

interface RunPanel {
  readonly status: RunStatus;
  readonly language: SandboxLanguage;
  readonly output: readonly OutputChunk[];
  readonly result: RunResult | null;
}

/** Joins output as it arrives, keeping a stream's text together. */
function appendOutput(
  output: readonly OutputChunk[],
  chunks: readonly OutputChunk[],
): OutputChunk[] {
  const joined = [...output];
  for (const chunk of chunks) {
    const last = joined.at(-1);
    if (last?.stream === chunk.stream) {
      joined[joined.length - 1] = { stream: chunk.stream, text: last.text + chunk.text };
    } else joined.push(chunk);
  }
  return joined;
}

const seconds = (ms: number) =>
  ms < 1_000 ? `${String(Math.max(ms, 1))} ms` : `${(ms / 1_000).toFixed(1)} s`;

function statusText(panel: RunPanel): string {
  const name = LANGUAGE_NAMES[panel.language];
  switch (panel.status) {
    case 'starting':
      return 'Starting…';
    case 'loading':
      return panel.language === 'python'
        ? 'Starting Python… The first run downloads about 13 MB.'
        : `Starting ${name}…`;
    case 'running':
      return 'Running…';
    case 'done':
      break;
  }
  const result = panel.result;
  if (!result) return '';
  const cut = result.truncated
    ? ` Output past ${SANDBOX_LIMITS.outputChars.toLocaleString('en')} characters was left out.`
    : '';
  switch (result.outcome) {
    case 'ok': {
      const quiet = panel.output.length === 0 && result.value === undefined;
      return `Ran in ${seconds(result.ms)}${quiet ? ', with no output' : ''}.${cut}`;
    }
    case 'error':
      return `Stopped with an error after ${seconds(result.ms)}.${cut}`;
    case 'timeout':
      return `Stopped: code can run for ${String(SANDBOX_LIMITS.runMs / 1_000)} seconds.${cut}`;
    case 'stopped':
      return `Stopped.${cut}`;
    case 'failed':
      return `Couldn’t run the code: ${result.error ?? 'the sandbox failed'}`;
  }
}

/** Reads the files picked for the code, within the sandbox's limits. */
async function readPicked(
  picked: readonly File[],
  already: readonly SandboxFile[],
): Promise<{ files: SandboxFile[]; problem: string | null }> {
  const files = [...already];
  let problem: string | null = null;
  for (const file of picked) {
    if (files.length >= SANDBOX_LIMITS.files) {
      problem = `Code can be given up to ${String(SANDBOX_LIMITS.files)} files.`;
      break;
    }
    if (file.size > SANDBOX_LIMITS.fileBytes) {
      problem = `${file.name} is over ${String(SANDBOX_LIMITS.fileBytes / 1024 / 1024)} MB.`;
      continue;
    }
    const name = sandboxFileName(file.name);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const at = files.findIndex((existing) => existing.name === name);
    if (at === -1) files.push({ name, bytes });
    else files[at] = { name, bytes };
  }
  return { files, problem };
}

function IconButton({
  label,
  onClick,
  disabled = false,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A code block in an answer: its language, Copy, and for Python and JavaScript in a finished
 * answer, Run, which runs it in the browser's sandbox (lib/sandbox) and shows what it printed.
 */
export function CodeBlock({
  language,
  text,
  children,
}: {
  readonly language: string | undefined;
  /** The code, read when it is copied or run. */
  readonly text: () => string;
  readonly children: ReactNode;
}) {
  const runnable = useContext(RunnableContext);
  const runAs = runnable ? sandboxLanguage(language) : undefined;
  const [panel, setPanel] = useState<RunPanel | null>(null);
  const [files, setFiles] = useState<SandboxFile[]>([]);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
    },
    [],
  );

  const run = () => {
    if (!runAs) return;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const update = (change: (current: RunPanel) => RunPanel) => {
      if (controller.current === abort)
        setPanel((current) => (current ? change(current) : current));
    };
    setPanel({ status: 'starting', language: runAs, output: [], result: null });
    void runCode(
      { language: runAs, code: text(), files },
      {
        onLoading: () => {
          update((current) => ({ ...current, status: 'loading' }));
        },
        onRunning: () => {
          update((current) => ({ ...current, status: 'running' }));
        },
        onOutput: (chunks) => {
          update((current) => ({ ...current, output: appendOutput(current.output, chunks) }));
        },
      },
      abort.signal,
    ).then((result) => {
      update((current) => ({ ...current, status: 'done', result }));
      if (controller.current === abort) controller.current = null;
    });
  };

  const busy = panel !== null && panel.status !== 'done';
  const pickFiles = async (picked: readonly File[]) => {
    const read = await readPicked(picked, files);
    setFiles(read.files);
    setFileProblem(read.problem);
  };

  return (
    <div className="code-block">
      <div className="code-block-header">
        <span>{language ?? 'code'}</span>
        <div className="flex items-center gap-0.5">
          {runAs ? (
            <>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                tabIndex={-1}
                onChange={(event) => {
                  const picked = Array.from(event.target.files ?? []);
                  event.target.value = '';
                  void pickFiles(picked);
                }}
              />
              <IconButton
                label="Give the code a file"
                disabled={busy}
                onClick={() => picker.current?.click()}
              >
                <FileUpIcon aria-hidden="true" />
              </IconButton>
              {busy ? (
                <IconButton label="Stop the code" onClick={() => controller.current?.abort()}>
                  <SquareIcon aria-hidden="true" className="fill-current" />
                </IconButton>
              ) : (
                <IconButton
                  label={`Run this ${LANGUAGE_NAMES[runAs]}`}
                  onClick={() => {
                    if (hasConsent()) run();
                    else setAsking(true);
                  }}
                >
                  <PlayIcon aria-hidden="true" />
                </IconButton>
              )}
            </>
          ) : null}
          <CopyButton text={text} label="Copy code" />
        </div>
      </div>
      {/* Focusable, so a keyboard can scroll a long line into view. */}
      <pre tabIndex={0}>{children}</pre>
      {runAs && (files.length > 0 || fileProblem !== null || panel) ? (
        <div className="code-run">
          {files.length > 0 ? (
            <ul aria-label="Files for the code" className="code-run-files">
              {files.map((file) => (
                <li key={file.name}>
                  <span>{file.name}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${file.name}`}
                    disabled={busy}
                    onClick={() => {
                      setFiles((current) => current.filter((kept) => kept.name !== file.name));
                    }}
                  >
                    <XIcon aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {fileProblem === null ? null : (
            <p role="alert" className="code-run-problem">
              {fileProblem}
            </p>
          )}
          {panel ? (
            <RunOutput
              panel={panel}
              onClear={
                busy
                  ? undefined
                  : () => {
                      setPanel(null);
                    }
              }
            />
          ) : null}
        </div>
      ) : null}
      {runAs ? (
        <RunConsent
          open={asking}
          language={runAs}
          onOpenChange={setAsking}
          onRun={() => {
            giveConsent();
            setAsking(false);
            run();
          }}
        />
      ) : null}
    </div>
  );
}

function RunOutput({
  panel,
  onClear,
}: {
  readonly panel: RunPanel;
  readonly onClear: (() => void) | undefined;
}) {
  const result = panel.result;
  const shown =
    panel.output.length > 0 ||
    result?.value !== undefined ||
    (result?.outcome === 'error' && result.error);
  return (
    <>
      <div className="code-run-status">
        <p role="status">{statusText(panel)}</p>
        {onClear ? (
          <button type="button" onClick={onClear}>
            Clear
          </button>
        ) : null}
      </div>
      {shown ? (
        <pre tabIndex={0} aria-label="Output" className="code-run-output">
          {panel.output.map((chunk, index) => (
            <span key={index} className={cn(chunk.stream === 'stderr' && 'code-run-stderr')}>
              {chunk.text}
            </span>
          ))}
          {result?.outcome === 'error' && result.error ? (
            <span className="code-run-stderr">{result.error}</span>
          ) : null}
          {result?.value === undefined ? null : (
            <span className="code-run-value">
              <span aria-hidden="true">→ </span>
              {result.value}
            </span>
          )}
        </pre>
      ) : null}
    </>
  );
}

function RunConsent({
  open,
  language,
  onOpenChange,
  onRun,
}: {
  readonly open: boolean;
  readonly language: SandboxLanguage;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRun: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogTitle>Run code in your browser?</AlertDialogTitle>
        <AlertDialogDescription>
          The code runs in a sandbox on this device, not on NEXUS’s servers. It can’t use the
          internet, your account or this page, and it stops after{' '}
          {String(SANDBOX_LIMITS.runMs / 1_000)} seconds.
          {language === 'python' ? ' Python downloads about 13 MB the first time.' : ''} Run only
          code you understand. NEXUS remembers your choice on this device.
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onRun}>Run code</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

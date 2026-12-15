'use client';

import { PERSONAL, type Project } from '@nexus/shared';
import {
  ChevronsUpDownIcon,
  FolderIcon,
  PencilIcon,
  PlusIcon,
  RotateCwIcon,
  Trash2Icon,
  UserIcon,
} from 'lucide-react';
import { useId, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { nameProblem, PROJECT_NAME_MAX_CHARS } from '@/lib/projects';
import { useProjects } from './projects-provider';

type Open = 'create' | 'rename' | 'delete' | null;

/**
 * Which chats the sidebar shows: Personal (in no project) or one project's. Its menu also
 * makes a project, and renames or deletes the chosen one.
 */
export function ProjectSwitcher() {
  const { load, projects, current, currentProject, full, select, refresh, create, rename } =
    useProjects();
  const [open, setOpen] = useState<Open>(null);
  const label = currentProject?.name ?? 'Personal';
  const Icon = currentProject ? FolderIcon : UserIcon;

  const close = (next: boolean) => {
    if (!next) setOpen(null);
  };

  return (
    <div className="mx-3 mb-2">
      {/* Not modal: a modal menu and the dialog it opens would both hold the focus. */}
      <DropdownMenu
        modal={false}
        onOpenChange={(next) => {
          // Fresh counts for the delete dialog, and projects made in another tab.
          if (next) refresh();
        }}
      >
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex h-9 w-full items-center gap-2 rounded-lg border border-input px-2.5 text-left text-[13px] font-medium transition-colors outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-ring aria-expanded:bg-sidebar-accent dark:focus-visible:ring-ring/50"
          >
            <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <span className="sr-only">Project: </span>
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <ChevronsUpDownIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-subtle-foreground"
            />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-(--radix-dropdown-menu-trigger-width) min-w-56"
        >
          <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
            Show chats in
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={current ?? PERSONAL}
            onValueChange={(value) => {
              select(value === PERSONAL ? null : value);
            }}
          >
            <DropdownMenuRadioItem value={PERSONAL}>
              <UserIcon aria-hidden="true" />
              Personal
            </DropdownMenuRadioItem>
            {projects.map((project) => (
              <DropdownMenuRadioItem key={project.id} value={project.id}>
                <FolderIcon aria-hidden="true" />
                <span className="truncate">{project.name}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {load.status === 'loading' ? (
            <DropdownMenuItem disabled>Loading projects…</DropdownMenuItem>
          ) : null}
          {load.status === 'failed' ? (
            <DropdownMenuItem
              onSelect={(event) => {
                event.preventDefault();
                refresh();
              }}
            >
              <RotateCwIcon aria-hidden="true" />
              Projects couldn’t be loaded. Try again
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          {full ? (
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              You have {projects.length} projects, the most. Delete one to make another.
            </DropdownMenuLabel>
          ) : (
            <DropdownMenuItem
              disabled={load.status !== 'ready'}
              onSelect={() => {
                setOpen('create');
              }}
            >
              <PlusIcon aria-hidden="true" />
              New project…
            </DropdownMenuItem>
          )}
          {currentProject ? (
            <>
              <DropdownMenuItem
                onSelect={() => {
                  setOpen('rename');
                }}
              >
                <PencilIcon aria-hidden="true" />
                Rename project…
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  setOpen('delete');
                }}
              >
                <Trash2Icon aria-hidden="true" />
                Delete project…
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <NameDialog
        open={open === 'create'}
        onOpenChange={close}
        title="New project"
        description="Group chats under a name. New chats go into the project you’re in."
        initial=""
        action="Create project"
        onSave={async (name) => {
          await create(name);
        }}
      />
      {currentProject ? (
        <>
          <NameDialog
            open={open === 'rename'}
            onOpenChange={close}
            title="Rename project"
            description="Its chats stay in it."
            initial={currentProject.name}
            action="Save"
            onSave={(name) => rename(currentProject, name)}
          />
          <DeleteDialog project={currentProject} open={open === 'delete'} onOpenChange={close} />
        </>
      ) : null}
    </div>
  );
}

/** A project's name, to make one or to rename one. */
function NameDialog({
  open,
  onOpenChange,
  title,
  description,
  initial,
  action,
  onSave,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly initial: string;
  readonly action: string;
  readonly onSave: (name: string) => Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {/* Inside the content, so each opening starts afresh. */}
        <NameForm
          initial={initial}
          action={action}
          onSave={onSave}
          onDone={() => {
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function NameForm({
  initial,
  action,
  onSave,
  onDone,
}: {
  readonly initial: string;
  readonly action: string;
  readonly onSave: (name: string) => Promise<void>;
  readonly onDone: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const next = name.trim();
    if (next === '') {
      setProblem('Give the project a name.');
      return;
    }
    if (next === initial) {
      onDone();
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      await onSave(next);
      onDone();
    } catch (error) {
      setProblem(nameProblem(error));
      setSaving(false);
    }
  };

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-1.5">
        <label htmlFor={`${id}-name`} className="text-[13px] font-medium">
          Name
        </label>
        <Input
          id={`${id}-name`}
          value={name}
          maxLength={PROJECT_NAME_MAX_CHARS}
          autoComplete="off"
          aria-invalid={problem === null ? undefined : true}
          aria-describedby={problem === null ? undefined : `${id}-problem`}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        {problem === null ? null : (
          <p id={`${id}-problem`} role="alert" className="text-[13px] text-destructive-text">
            {problem}
          </p>
        )}
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline" size="lg" disabled={saving}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" size="lg" disabled={saving}>
          {saving ? 'Saving…' : action}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** What deleting a project does to its chats, said before it is done. */
export function deleteText(chatCount: number): string {
  if (chatCount === 0) return 'It has no chats. Nothing else is deleted.';
  const chats = chatCount === 1 ? 'Its 1 chat goes' : `Its ${String(chatCount)} chats go`;
  return `${chats} back to Personal. No chat is deleted.`;
}

function DeleteDialog({
  project,
  open,
  onOpenChange,
}: {
  readonly project: Project;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { remove } = useProjects();
  const [deleting, setDeleting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const confirm = async () => {
    setDeleting(true);
    setProblem(null);
    try {
      await remove(project);
      onOpenChange(false);
    } catch {
      setProblem('The project could not be deleted. Try again.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (deleting) return;
        setProblem(null);
        onOpenChange(next);
      }}
    >
      <AlertDialogContent>
        <AlertDialogTitle className="break-words">Delete “{project.name}”?</AlertDialogTitle>
        <AlertDialogDescription>{deleteText(project.chatCount)}</AlertDialogDescription>
        {problem === null ? null : (
          <p role="alert" className="text-[13px] text-destructive-text">
            {problem}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={deleting}
            className={buttonVariants({ variant: 'danger', size: 'lg' })}
            onClick={(event) => {
              // Stay open until the server has deleted it.
              event.preventDefault();
              void confirm();
            }}
          >
            {deleting ? 'Deleting…' : 'Delete project'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

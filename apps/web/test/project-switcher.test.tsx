// @vitest-environment happy-dom
import type { Conversation, ConversationPage, Project } from '@nexus/shared';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationList } from '@/components/conversations/conversation-list';
import {
  ConversationsProvider,
  useConversations,
} from '@/components/conversations/conversations-provider';
import { deleteText } from '@/components/projects/project-switcher';
import { ProjectsProvider } from '@/components/projects/projects-provider';
import { ApiError } from '@/lib/api';
import type * as ChatApiModule from '@/lib/chat/api';
import type * as ProjectsModule from '@/lib/projects';

vi.mock('next/navigation', () => ({
  usePathname: () => '/chat',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const projectsApi = vi.hoisted(() => ({
  listProjects: vi.fn(),
  createProject: vi.fn(),
  renameProject: vi.fn(),
  deleteProject: vi.fn(),
}));
vi.mock('@/lib/projects', async (importOriginal) => ({
  ...(await importOriginal<typeof ProjectsModule>()),
  ...projectsApi,
}));
const chatApi = vi.hoisted(() => ({
  listConversations: vi.fn(),
  updateConversation: vi.fn(),
  deleteConversation: vi.fn(),
  searchConversations: vi.fn(),
}));
vi.mock('@/lib/chat/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ChatApiModule>()),
  ...chatApi,
}));

const GARDEN = '00000000-0000-4000-8000-0000000000a1';
const TAXES = '00000000-0000-4000-8000-0000000000a2';
const project = (id: string, name: string, chatCount = 0): Project => ({
  id,
  name,
  chatCount,
  createdAt: '2026-12-15T08:00:00.000Z',
  updatedAt: '2026-12-15T08:00:00.000Z',
});
const chat = (id: string, title: string, projectId: string | null = null): Conversation => ({
  id: `00000000-0000-4000-8000-0000000000${id}`,
  title,
  pinned: false,
  archived: false,
  projectId,
  modelPreference: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});
const page = (items: Conversation[]): ConversationPage => ({ items, nextCursor: null });

const HOLIDAY = chat('c1', 'Holiday plans');
const TOMATOES = chat('c2', 'Tomatoes', GARDEN);

/** Each project's chats, as the server would list them. */
function serve(chats: Record<string, Conversation[]>) {
  chatApi.listConversations.mockImplementation(
    (_cursor: string | null, options?: { project?: string | null }) =>
      Promise.resolve(page(chats[options?.project ?? 'personal'] ?? [])),
  );
}

function show() {
  render(
    <ProjectsProvider>
      <ConversationsProvider>
        <ConversationList />
      </ConversationsProvider>
    </ProjectsProvider>,
  );
}

const switcher = () => screen.getByRole('button', { name: /^Project: / });
const listed = () =>
  within(screen.getByRole('region', { name: 'Chats' }))
    .queryAllByRole('link')
    .map((link) => link.textContent);

async function openMenu() {
  // A menu still closing isn't the new one.
  await waitFor(() => {
    expect(screen.queryByRole('menu')).toBeNull();
  });
  fireEvent.keyDown(switcher(), { key: 'Enter' });
  return screen.findByRole('menu');
}

async function choose(name: string) {
  const menu = await openMenu();
  fireEvent.click(within(menu).getByRole('menuitemradio', { name }));
  await waitFor(() => {
    expect(switcher().textContent).toContain(name);
  });
}

/** The server's projects: what is made, renamed or deleted shows in the next list. */
let stored: Project[] = [];

beforeEach(() => {
  stored = [project(TAXES, 'Taxes'), project(GARDEN, 'Garden', 1)];
  projectsApi.listProjects.mockImplementation(() =>
    Promise.resolve({ projects: [...stored], limit: 50 }),
  );
  projectsApi.createProject.mockImplementation((name: string) => {
    const made = project('00000000-0000-4000-8000-0000000000a3', name);
    stored.push(made);
    return Promise.resolve(made);
  });
  projectsApi.renameProject.mockImplementation((id: string, name: string) => {
    stored = stored.map((item) => (item.id === id ? { ...item, name } : item));
    return Promise.resolve(stored.find((item) => item.id === id));
  });
  projectsApi.deleteProject.mockImplementation((id: string) => {
    stored = stored.filter((item) => item.id !== id);
    return Promise.resolve();
  });
  serve({ personal: [HOLIDAY], [GARDEN]: [TOMATOES], [TAXES]: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

describe('the project switcher', () => {
  it('shows Personal’s chats once the projects are known, never another list first', async () => {
    show();
    expect(switcher().textContent).toContain('Personal');
    expect(chatApi.listConversations).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(listed()).toEqual(['Holiday plans']);
    });
    expect(chatApi.listConversations).toHaveBeenCalledTimes(1);
    expect(chatApi.listConversations).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ project: null }),
    );
  });

  it('lists Personal and the projects by name, and shows a project’s chats', async () => {
    show();
    const menu = await openMenu();
    expect(
      within(menu)
        .getAllByRole('menuitemradio')
        .map((item) => item.textContent),
    ).toEqual(['Personal', 'Garden', 'Taxes']);
    expect(
      within(menu).getByRole('menuitemradio', { name: 'Personal' }).getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Garden' }));
    await waitFor(() => {
      expect(listed()).toEqual(['Tomatoes']);
    });
    expect(switcher().getAttribute('aria-expanded')).toBe('false');
    expect(localStorage.getItem('nexus-project')).toBe(GARDEN);
    await choose('Personal');
    await waitFor(() => {
      expect(listed()).toEqual(['Holiday plans']);
    });
    expect(localStorage.getItem('nexus-project')).toBeNull();
  });

  it('starts in the project chosen last time, or Personal if it has gone', async () => {
    localStorage.setItem('nexus-project', GARDEN);
    show();
    await waitFor(() => {
      expect(listed()).toEqual(['Tomatoes']);
    });
    expect(switcher().textContent).toContain('Garden');
    expect(chatApi.listConversations).toHaveBeenCalledTimes(1);
    cleanup();

    localStorage.setItem('nexus-project', '00000000-0000-4000-8000-0000000000ff');
    show();
    await waitFor(() => {
      expect(listed()).toEqual(['Holiday plans']);
    });
    expect(switcher().textContent).toContain('Personal');
  });

  it('still shows Personal’s chats when the projects can’t be loaded, and tries again', async () => {
    projectsApi.listProjects.mockRejectedValueOnce(new Error('offline'));
    show();
    await waitFor(() => {
      expect(listed()).toEqual(['Holiday plans']);
    });
    // Opening the menu loads them again.
    const menu = await openMenu();
    await waitFor(() => {
      expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(3);
    });
    expect(projectsApi.listProjects).toHaveBeenCalledTimes(2);
  });

  it('offers to try again from the menu while the projects can’t be loaded', async () => {
    projectsApi.listProjects.mockRejectedValue(new Error('offline'));
    show();
    const menu = await openMenu();
    const retry = await within(menu).findByRole('menuitem', {
      name: 'Projects couldn’t be loaded. Try again',
    });
    expect(
      within(menu).getByRole('menuitem', { name: 'New project…' }).getAttribute('aria-disabled'),
    ).toBe('true');
    fireEvent.click(retry);
    await waitFor(() => {
      expect(projectsApi.listProjects).toHaveBeenCalledTimes(3);
    });
  });

  it('makes a project and chooses it, saying why a name is refused', async () => {
    const made = project('00000000-0000-4000-8000-0000000000a3', 'Allotment');
    projectsApi.createProject.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'conflict',
        message: 'You can make up to 50 projects. Delete one to make another.',
        retryable: false,
        traceId: 't',
      } as never),
    );
    show();
    const menu = await openMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'New project…' }));
    const dialog = await screen.findByRole('dialog', { name: 'New project' });
    const name = within(dialog).getByRole('textbox', { name: 'Name' });
    expect(name.getAttribute('maxlength')).toBe('120');

    fireEvent.change(name, { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Give the project a name.');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(projectsApi.createProject).not.toHaveBeenCalled();

    fireEvent.change(name, { target: { value: ' Allotment ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
    expect(await within(dialog).findByText(/^You can make up to 50/)).toBeDefined();
    expect(within(dialog).getByRole('button', { name: 'Create project' })).toHaveProperty(
      'disabled',
      false,
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(projectsApi.createProject).toHaveBeenLastCalledWith('Allotment');
    expect(switcher().textContent).toContain('Allotment');
    await waitFor(() => {
      expect(screen.getByText('No chats yet. Start one with New chat.')).toBeDefined();
    });
    expect(chatApi.listConversations).toHaveBeenLastCalledWith(
      null,
      expect.objectContaining({ project: made.id }),
    );
    const again = await openMenu();
    expect(
      within(again)
        .getAllByRole('menuitemradio')
        .map((item) => item.textContent),
    ).toEqual(['Personal', 'Allotment', 'Garden', 'Taxes']);
  });

  it('keeps a project just made when an older list arrives after it', async () => {
    show();
    await waitFor(() => {
      expect(listed()).toEqual(['Holiday plans']);
    });
    // The list asked for when the menu opens comes back only after the project is made.
    let answer: (list: unknown) => void = () => undefined;
    projectsApi.listProjects.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const menu = await openMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'New project…' }));
    const dialog = await screen.findByRole('dialog', { name: 'New project' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Allotment' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
    await waitFor(() => {
      expect(switcher().textContent).toContain('Allotment');
    });
    answer({ projects: [project(TAXES, 'Taxes'), project(GARDEN, 'Garden', 1)], limit: 50 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(switcher().textContent).toContain('Allotment');
    // Held, so the menu shows the list as kept here: the new project in its place by name.
    projectsApi.listProjects.mockReturnValue(new Promise(() => undefined));
    const again = await openMenu();
    expect(
      within(again)
        .getAllByRole('menuitemradio')
        .map((item) => item.textContent),
    ).toEqual(['Personal', 'Allotment', 'Garden', 'Taxes']);
  });

  it('keeps the projects shown when loading them again fails', async () => {
    show();
    await waitFor(() => {
      expect(listed()).toEqual(['Holiday plans']);
    });
    projectsApi.listProjects.mockRejectedValue(new Error('offline'));
    const menu = await openMenu();
    await waitFor(() => {
      expect(projectsApi.listProjects).toHaveBeenCalledTimes(2);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(3);
    expect(within(menu).queryByRole('menuitem', { name: /couldn’t be loaded/ })).toBeNull();
  });

  it('offers no new project at the limit, and says why', async () => {
    projectsApi.listProjects.mockResolvedValue({
      projects: [project(TAXES, 'Taxes'), project(GARDEN, 'Garden')],
      limit: 2,
    });
    show();
    const menu = await openMenu();
    await within(menu).findByText('You have 2 projects, the most. Delete one to make another.');
    expect(within(menu).queryByRole('menuitem', { name: 'New project…' })).toBeNull();
  });

  it('renames only the chosen project, and only when the name changed', async () => {
    show();
    let menu = await openMenu();
    expect(within(menu).queryByRole('menuitem', { name: 'Rename project…' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: 'Delete project…' })).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Garden' }));
    await waitFor(() => {
      expect(switcher().textContent).toContain('Garden');
    });

    menu = await openMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rename project…' }));
    let dialog = await screen.findByRole('dialog', { name: 'Rename project' });
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'Garden');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(projectsApi.renameProject).not.toHaveBeenCalled();

    menu = await openMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rename project…' }));
    dialog = await screen.findByRole('dialog', { name: 'Rename project' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Allotment' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(switcher().textContent).toContain('Allotment');
    });
    expect(projectsApi.renameProject).toHaveBeenCalledWith(GARDEN, 'Allotment');
  });

  it('deletes the chosen project after saying where its chats go, then shows Personal', async () => {
    projectsApi.deleteProject.mockRejectedValueOnce(new Error('offline'));
    show();
    await choose('Garden');
    const menu = await openMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Delete project…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete “Garden”?' });
    expect(dialog.textContent).toContain('Its 1 chat goes back to Personal. No chat is deleted.');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'The project could not be deleted. Try again.',
    );
    // Behind the dialog, still chosen.
    expect(screen.getByRole('button', { name: /^Project: /, hidden: true }).textContent).toContain(
      'Garden',
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(projectsApi.deleteProject).toHaveBeenCalledWith(GARDEN);
    expect(switcher().textContent).toContain('Personal');
    expect(localStorage.getItem('nexus-project')).toBeNull();
    await waitFor(() => {
      expect(listed()).toEqual(['Holiday plans']);
    });
    const again = await openMenu();
    expect(
      within(again)
        .getAllByRole('menuitemradio')
        .map((item) => item.textContent),
    ).toEqual(['Personal', 'Taxes']);
  });

  it('counts a project already deleted elsewhere as deleted', async () => {
    projectsApi.deleteProject.mockRejectedValueOnce(new ApiError(404, null));
    show();
    await choose('Garden');
    const menu = await openMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Delete project…' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }));
    await waitFor(() => {
      expect(switcher().textContent).toContain('Personal');
    });
  });

  it.each([
    [0, 'It has no chats. Nothing else is deleted.'],
    [1, 'Its 1 chat goes back to Personal. No chat is deleted.'],
    [7, 'Its 7 chats go back to Personal. No chat is deleted.'],
  ] satisfies [number, string][])('says what deleting does with %d chats', (count, text) => {
    expect(deleteText(count)).toBe(text);
  });
});

/** Counts how often an effect that depends on `upsert` runs, as the chat screen's load does. */
function UpsertProbe({ onRun }: { readonly onRun: () => void }) {
  const { upsert } = useConversations();
  useEffect(() => {
    onRun();
  }, [upsert, onRun]);
  return null;
}

/** Shows a chat the way the chat screen does when it opens one. */
function OpenChat({ conversation }: { readonly conversation: Conversation }) {
  const { upsert } = useConversations();
  return (
    <button
      type="button"
      onClick={() => {
        upsert(conversation);
      }}
    >
      Open {conversation.title}
    </button>
  );
}

describe('the chat list with projects', () => {
  it('shows nothing of the last project while the next one’s chats load', async () => {
    show();
    await waitFor(() => {
      expect(listed()).toEqual(['Holiday plans']);
    });
    chatApi.listConversations.mockReturnValue(new Promise(() => undefined));
    await choose('Garden');
    expect(listed()).toEqual([]);
    expect(screen.getByText('Loading your chats…')).toBeDefined();
  });

  it('loads more of the chosen project’s chats only', async () => {
    chatApi.listConversations.mockImplementation(
      (cursor: string | null, options?: { project?: string | null }) =>
        Promise.resolve(
          cursor === null
            ? { items: [TOMATOES], nextCursor: 'next' }
            : page([chat('c3', 'Compost', options?.project ?? null)]),
        ),
    );
    localStorage.setItem('nexus-project', GARDEN);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    await waitFor(() => {
      expect(listed().toSorted()).toEqual(['Compost', 'Tomatoes']);
    });
    expect(chatApi.listConversations).toHaveBeenLastCalledWith(
      'next',
      expect.objectContaining({ project: GARDEN }),
    );
  });

  it('lists a chat opened from another project nowhere here', async () => {
    render(
      <ProjectsProvider>
        <ConversationsProvider>
          <OpenChat conversation={TOMATOES} />
          <OpenChat
            conversation={{ ...chat('c4', 'Fresh'), updatedAt: new Date().toISOString() }}
          />
          <ConversationList />
        </ConversationsProvider>
      </ProjectsProvider>,
    );
    await waitFor(() => {
      expect(listed()).toEqual(['Holiday plans']);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open Tomatoes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open Fresh' }));
    expect(listed()).toEqual(['Fresh', 'Holiday plans']);
  });

  it('keeps upsert the same while the projects load, so an open chat isn’t loaded again', async () => {
    const onRun = vi.fn();
    render(
      <ProjectsProvider>
        <ConversationsProvider>
          <UpsertProbe onRun={onRun} />
          <ConversationList />
        </ConversationsProvider>
      </ProjectsProvider>,
    );
    await waitFor(() => {
      expect(listed()).toEqual(['Holiday plans']);
    });
    await choose('Garden');
    await waitFor(() => {
      expect(listed()).toEqual(['Tomatoes']);
    });
    expect(onRun).toHaveBeenCalledTimes(1);
  });
});

describe('moving a chat', () => {
  async function openMove(title: string) {
    await waitFor(() => {
      expect(listed()).toContain(title);
    });
    fireEvent.keyDown(screen.getByRole('button', { name: `Options for ${title}` }), {
      key: 'Enter',
    });
    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move to project…' }));
    return screen.findByRole('dialog', { name: `Move “${title}”` });
  }

  it('moves a chat out of the list into a project, and says so', async () => {
    chatApi.updateConversation.mockResolvedValue({ ...HOLIDAY, projectId: TAXES });
    show();
    const dialog = await openMove('Holiday plans');
    // Everywhere but where it is now; the first is chosen.
    const places = within(dialog).getAllByRole('radio');
    expect(places.map((radio) => radio.closest('label')?.textContent)).toEqual(['Garden', 'Taxes']);
    expect(places[0]).toHaveProperty('checked', true);
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Taxes' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(listed()).toEqual([]);
    expect(chatApi.updateConversation).toHaveBeenCalledWith(HOLIDAY.id, { projectId: TAXES });
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('Moved “Holiday plans” to Taxes.');
    });
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Dismiss' }));
    expect(screen.getByRole('status').textContent).toBe('');

    // The counts follow: Taxes now holds one chat, as its delete dialog says, even before the
    // list is loaded again (held here).
    projectsApi.listProjects.mockReturnValue(new Promise(() => undefined));
    await choose('Taxes');
    const menu = await openMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Delete project…' }));
    expect((await screen.findByRole('alertdialog')).textContent).toContain('Its 1 chat goes');
  });

  it('moves a project’s chat back to Personal', async () => {
    chatApi.updateConversation.mockResolvedValue({ ...TOMATOES, projectId: null });
    localStorage.setItem('nexus-project', GARDEN);
    show();
    const dialog = await openMove('Tomatoes');
    expect(
      within(dialog)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent),
    ).toEqual(['Personal', 'Taxes']);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('Moved “Tomatoes” to Personal.');
    });
    expect(chatApi.updateConversation).toHaveBeenCalledWith(TOMATOES.id, { projectId: null });

    // Garden held one chat and now holds none, before the list is loaded again (held here).
    projectsApi.listProjects.mockReturnValue(new Promise(() => undefined));
    const menu = await openMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Delete project…' }));
    expect((await screen.findByRole('alertdialog')).textContent).toContain('It has no chats.');
  });

  it('puts the chat back and says so when the move is refused', async () => {
    chatApi.updateConversation.mockRejectedValue(new Error('offline'));
    show();
    const dialog = await openMove('Holiday plans');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The chat could not be moved. Try again.',
    );
    expect(listed()).toEqual(['Holiday plans']);
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('isn’t offered without a project to move to', async () => {
    projectsApi.listProjects.mockResolvedValue({ projects: [], limit: 50 });
    show();
    await waitFor(() => {
      expect(listed()).toEqual(['Holiday plans']);
    });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Options for Holiday plans' }), {
      key: 'Enter',
    });
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Move to project…' })).toBeNull();
    expect(within(menu).getByRole('menuitem', { name: 'Rename' })).toBeDefined();
  });
});

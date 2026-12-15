'use client';

import type { Project } from '@nexus/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ApiError } from '@/lib/api';
import {
  byName,
  createProject,
  deleteProject,
  listProjects,
  renameProject,
  storedProject,
  storeProject,
} from '@/lib/projects';

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly projects: readonly Project[]; readonly limit: number };

interface ProjectsContextValue {
  readonly load: Load;
  /** By name; empty until loaded. */
  readonly projects: readonly Project[];
  /**
   * The chosen project's id, or null for Personal. undefined until the projects are loaded,
   * so the chat list waits rather than showing Personal's chats first.
   */
  readonly current: string | null | undefined;
  /** The chosen project, or null for Personal. */
  readonly currentProject: Project | null;
  /** True when no more projects can be made. */
  readonly full: boolean;
  readonly select: (id: string | null) => void;
  /** Loads the list again, keeping the one shown meanwhile. */
  readonly refresh: () => void;
  /** Makes a project and chooses it. Throws for the dialog to say why. */
  readonly create: (name: string) => Promise<Project>;
  readonly rename: (project: Project, name: string) => Promise<void>;
  /** Deletes a project; its chats go back to Personal. Throws for the dialog to say why. */
  readonly remove: (project: Project) => Promise<void>;
  /** A chat came in (+1) or went out (-1) of a project. */
  readonly count: (id: string | null, change: number) => void;
}

const ProjectsContext = createContext<ProjectsContextValue | null>(null);

/**
 * The user's projects and the one chosen, shared by the sidebar's switcher, its chat list and
 * the chat screen (a new chat goes into the chosen project). The choice is remembered on this
 * device; a project that is no longer there falls back to Personal.
 */
export function ProjectsProvider({ children }: { readonly children: ReactNode }) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  // Changes made here since a load began: that load's list may not have them, so it is dropped.
  const changes = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    const changesBefore = changes.current;
    listProjects({ signal: controller.signal }).then(
      (list) => {
        const stale = changes.current !== changesBefore;
        setLoad((previous) =>
          stale && previous.status === 'ready'
            ? previous
            : { status: 'ready', projects: byName(list.projects), limit: list.limit },
        );
        setChosen((current) => {
          if (stale && current !== undefined) return current;
          const wanted = current === undefined ? storedProject() : current;
          return list.projects.some((project) => project.id === wanted) ? wanted : null;
        });
      },
      () => {
        if (controller.signal.aborted) return;
        setLoad((previous) => (previous.status === 'ready' ? previous : { status: 'failed' }));
        // Without the list, Personal's chats still show.
        setChosen((current) => (current === undefined ? null : current));
      },
    );
    return () => {
      controller.abort();
    };
  }, [attempt]);

  const projects = useMemo(() => (load.status === 'ready' ? load.projects : []), [load]);
  const currentProject = projects.find((project) => project.id === chosen) ?? null;
  // A chosen project that has gone (deleted in another tab, say) reads as Personal.
  const current = chosen === undefined ? undefined : (currentProject?.id ?? null);

  const select = useCallback((id: string | null) => {
    setChosen(id);
    storeProject(id);
  }, []);

  const refresh = useCallback(() => {
    setAttempt((count) => count + 1);
  }, []);

  const update = useCallback((change: (list: readonly Project[]) => Project[]) => {
    changes.current += 1;
    setLoad((previous) =>
      previous.status === 'ready' ? { ...previous, projects: change(previous.projects) } : previous,
    );
  }, []);

  const create = useCallback(
    async (name: string) => {
      const project = await createProject(name);
      update((list) => byName([...list, project]));
      select(project.id);
      return project;
    },
    [update, select],
  );

  const rename = useCallback(
    async (project: Project, name: string) => {
      const renamed = await renameProject(project.id, name);
      update((list) => byName(list.map((item) => (item.id === renamed.id ? renamed : item))));
    },
    [update],
  );

  const remove = useCallback(
    async (project: Project) => {
      try {
        await deleteProject(project.id);
      } catch (error) {
        // Already gone (deleted in another tab, say): the same outcome.
        if (!(error instanceof ApiError && error.status === 404)) throw error;
      }
      update((list) => list.filter((item) => item.id !== project.id));
      setChosen((current) => {
        if (current !== project.id) return current;
        storeProject(null);
        return null;
      });
    },
    [update],
  );

  const count = useCallback(
    (id: string | null, change: number) => {
      if (id === null) return;
      update((list) =>
        list.map((item) =>
          item.id === id ? { ...item, chatCount: Math.max(0, item.chatCount + change) } : item,
        ),
      );
    },
    [update],
  );

  const full = load.status === 'ready' && load.projects.length >= load.limit;

  const value = useMemo<ProjectsContextValue>(
    () => ({
      load,
      projects,
      current,
      currentProject,
      full,
      select,
      refresh,
      create,
      rename,
      remove,
      count,
    }),
    [load, projects, current, currentProject, full, select, refresh, create, rename, remove, count],
  );

  return <ProjectsContext value={value}>{children}</ProjectsContext>;
}

export function useProjects(): ProjectsContextValue {
  const value = useContext(ProjectsContext);
  if (!value) throw new Error('useProjects must be used inside ProjectsProvider');
  return value;
}

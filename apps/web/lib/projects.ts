import {
  PROJECT_NAME_MAX_CHARS,
  ProjectListSchema,
  ProjectSchema,
  type Project,
  type ProjectList,
} from '@nexus/shared';
import { z } from 'zod';
import { ApiError, apiRequest, type RequestOptions } from '@/lib/api';

export { PROJECT_NAME_MAX_CHARS };

const projectPath = (id: string) => `/api/v1/projects/${encodeURIComponent(id)}`;

/** The user's projects, by name, and the most they may make. */
export function listProjects(options?: RequestOptions): Promise<ProjectList> {
  return apiRequest('/api/v1/projects', ProjectListSchema, options);
}

export function createProject(name: string, options?: RequestOptions): Promise<Project> {
  return apiRequest('/api/v1/projects', ProjectSchema, {
    ...options,
    method: 'POST',
    body: { name },
  });
}

export function renameProject(
  id: string,
  name: string,
  options?: RequestOptions,
): Promise<Project> {
  return apiRequest(projectPath(id), ProjectSchema, {
    ...options,
    method: 'PATCH',
    body: { name },
  });
}

/** Deletes a project. Its chats stay, in Personal. */
export async function deleteProject(id: string, options?: RequestOptions): Promise<void> {
  await apiRequest(projectPath(id), z.undefined(), { ...options, method: 'DELETE' });
}

/** By name, as people read them: "garden" next to "Garden", "Project 2" before "Project 10". */
export function byName(projects: readonly Project[], locale?: string): Project[] {
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  return projects.toSorted((a, b) => collator.compare(a.name, b.name) || a.id.localeCompare(b.id));
}

/** What went wrong making or renaming a project, said for the dialog. */
export function nameProblem(error: unknown): string {
  // The server's own words for the limit, a name it refused, or a project that's gone.
  if (error instanceof ApiError && [400, 404, 409].includes(error.status) && error.body) {
    return error.body.message;
  }
  return 'That didn’t work. Check your connection and try again.';
}

// ── The chosen project, remembered on this device ──────────────────────────────────────────

const STORAGE_KEY = 'nexus-project';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The project chosen last time on this device: its id, or null for Personal. */
export function storedProject(): string | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value !== null && UUID.test(value) ? value : null;
  } catch {
    // Storage may be blocked; Personal it is.
    return null;
  }
}

export function storeProject(id: string | null): void {
  try {
    if (id === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Not remembered; the choice still holds until the page is left.
  }
}

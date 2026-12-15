// @vitest-environment happy-dom
import type { Project } from '@nexus/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from '@/lib/api';
import { ApiError } from '@/lib/api';
import {
  byName,
  createProject,
  deleteProject,
  listProjects,
  nameProblem,
  renameProject,
  storedProject,
  storeProject,
} from '@/lib/projects';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  ...api,
}));

const ID = '00000000-0000-4000-8000-0000000000a1';
const project = (name: string, id = ID): Project => ({
  id,
  name,
  chatCount: 0,
  createdAt: '2026-12-15T08:00:00.000Z',
  updatedAt: '2026-12-15T08:00:00.000Z',
});

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('the projects API', () => {
  it('lists, makes, renames and deletes projects at their addresses', async () => {
    api.apiRequest.mockResolvedValue(undefined);
    await listProjects();
    await createProject('Garden');
    await renameProject(ID, 'Allotment');
    await deleteProject(ID);
    const calls = (api.apiRequest.mock.calls as [string, unknown, unknown][]).map(
      ([path, , options]) => [path, options],
    );
    expect(calls).toEqual([
      ['/api/v1/projects', undefined],
      ['/api/v1/projects', { method: 'POST', body: { name: 'Garden' } }],
      [`/api/v1/projects/${ID}`, { method: 'PATCH', body: { name: 'Allotment' } }],
      [`/api/v1/projects/${ID}`, { method: 'DELETE' }],
    ]);
  });
});

describe('byName', () => {
  it('sorts as people read: case aside, numbers by value, then by id', () => {
    const sorted = byName([
      project('project 10', 'b'),
      project('Garden', 'c'),
      project('Project 2', 'd'),
      project('garden', 'a'),
      project('Älter', 'e'),
    ]);
    expect(sorted.map((item) => `${item.name}/${item.id}`)).toEqual([
      'Älter/e',
      'garden/a',
      'Garden/c',
      'Project 2/d',
      'project 10/b',
    ]);
  });

  it('leaves the list it was given as it was', () => {
    const list = [project('B', 'b'), project('A', 'a')];
    byName(list);
    expect(list.map((item) => item.name)).toEqual(['B', 'A']);
  });
});

describe('nameProblem', () => {
  const refused = (status: number, message: string) =>
    new ApiError(status, { code: 'x', message, retryable: false, traceId: 't' } as never);

  it.each([400, 404, 409])('says the server’s own words for a %d', (status) => {
    expect(nameProblem(refused(status, 'You can make up to 50 projects.'))).toBe(
      'You can make up to 50 projects.',
    );
  });

  it('says something general for anything else', () => {
    const general = 'That didn’t work. Check your connection and try again.';
    expect(nameProblem(refused(500, 'Internal'))).toBe(general);
    expect(nameProblem(new ApiError(409, null))).toBe(general);
    expect(nameProblem(new TypeError('Failed to fetch'))).toBe(general);
  });
});

describe('the chosen project, on this device', () => {
  it('remembers a project, and forgets it for Personal', () => {
    expect(storedProject()).toBeNull();
    storeProject(ID);
    expect(localStorage.getItem('nexus-project')).toBe(ID);
    expect(storedProject()).toBe(ID);
    storeProject(null);
    expect(localStorage.getItem('nexus-project')).toBeNull();
    expect(storedProject()).toBeNull();
  });

  it('reads anything but an id as Personal', () => {
    for (const value of ['', 'personal', 'garden', `${ID}x`, ` ${ID}`]) {
      localStorage.setItem('nexus-project', value);
      expect(storedProject()).toBeNull();
    }
  });

  it('carries on when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(storedProject()).toBeNull();
    expect(() => {
      storeProject(ID);
    }).not.toThrow();
  });
});

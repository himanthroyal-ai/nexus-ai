// @ts-check
import js from '@eslint/js';
import nextPlugin from '@next/eslint-plugin-next';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores([
    '**/node_modules/',
    '**/.next/',
    '**/out/',
    '**/dist/',
    '**/coverage/',
    '**/.wrangler/',
    'playwright-report/',
    'test-results/',
    'blob-report/',
    '**/worker-configuration.d.ts',
    '**/next-env.d.ts',
    // Generated from the local database by `pnpm db:types`; CI checks it is current.
    'apps/api/src/db/database.types.ts',
    // The code sandbox, bundled from apps/web/lib/sandbox by apps/web/scripts/sandbox-assets.ts.
    'apps/web/public/sandbox/',
    // Throwaway measurement code (Phase 1 runtime spike); deleted after the report.
    'spikes/',
  ]),

  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-import-type-side-effects': 'error',
      // Ambient declarations (e.g. extending Cloudflare.Env) need namespace syntax.
      '@typescript-eslint/no-namespace': ['error', { allowDeclarations: true }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      eqeqeq: ['error', 'always'],
    },
  },

  // Plain JavaScript (config files, small Node scripts): no type information.
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },

  // Next.js app: React hooks rules (including the React Compiler checks) and Next's rules.
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    extends: [nextPlugin.configs['core-web-vitals'], reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
    settings: { next: { rootDir: 'apps/web/' } },
  },

  // Tests may use non-null assertions on values they have just checked.
  {
    files: ['**/test/**/*.ts', 'e2e/**/*.ts'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },

  // Secret-key quarantine (SECURITY §3.4). The Supabase secret key bypasses Row Level
  // Security: only apps/api/src/db/system-db.ts may read it, and only system-repo.ts may
  // import that module. Everything else works with the user's own token.
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/**/*.ts'],
    ignores: ['apps/api/src/db/system-db.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...[
          "MemberExpression[property.name='SUPABASE_SECRET_KEY']",
          "MemberExpression[property.value='SUPABASE_SECRET_KEY']",
          "ObjectPattern > Property[key.name='SUPABASE_SECRET_KEY']",
        ].map((selector) => ({
          selector,
          message: 'Only apps/api/src/db/system-db.ts may read the Supabase secret key.',
        })),
      ],
    },
  },
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/**/*.ts'],
    ignores: ['apps/api/src/db/system-repo.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(^|/)system-db(\\.ts)?$',
              message: 'Use system-repo.ts: it is the only module allowed to use the secret key.',
            },
          ],
        },
      ],
    },
  },
);

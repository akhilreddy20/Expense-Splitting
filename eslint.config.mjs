// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import prettier from 'eslint-config-prettier';

const LAYERS =
  'Layering: routes -> services -> repositories -> db (docs/design/overall-lld.md section 2).';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/jest.config.js',
      'apps/mobile/android/**',
      'apps/mobile/build/**',
      'apps/api/src/db/postgres/migrations/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // Hard rule 7: no `any` without a comment explaining why.
      // Use: // eslint-disable-next-line @typescript-eslint/no-explicit-any -- <reason>
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-console': 'error', // use pino; scripts opt out explicitly below
      eqeqeq: ['error', 'always'],
    },
  },
  {
    // CLI scripts may print to stdout.
    files: ['apps/api/scripts/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['apps/api/src/http/routes/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['**/repositories/*', '**/db/**', 'pg'], message: LAYERS }] },
      ],
    },
  },
  {
    files: ['apps/api/src/services/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['express', '**/http/**', 'pg'], message: LAYERS }] },
      ],
    },
  },
  {
    files: ['apps/api/src/repositories/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['express', '**/http/**', '**/services/*'], message: LAYERS }] },
      ],
    },
  },
  {
    files: ['apps/mobile/{src,test}/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error' },
  },
  {
    // Tooling config that Metro, Babel and Jest load as CommonJS
    files: ['apps/mobile/*.js'],
    languageOptions: {
      globals: { module: 'writable', require: 'readonly', __dirname: 'readonly' },
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // API client, session and form logic must stay free of React Native, so they can be tested against the real server.
    files: [
      'apps/mobile/src/api/**/*.ts',
      'apps/mobile/src/session/session.ts',
      'apps/mobile/src/expenses/**/*.ts',
      'apps/mobile/src/ids.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['react', 'react-native', 'react-native-*'],
              message: 'Keep this layer plain TypeScript.',
            },
          ],
        },
      ],
    },
  },
  prettier,
);

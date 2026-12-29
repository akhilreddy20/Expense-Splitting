// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/jest.config.js',
      'apps/mobile/**', // linted with the RN preset once the app is generated (Phase 1)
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
  prettier,
);

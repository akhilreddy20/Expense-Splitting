/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json', diagnostics: true }] },
  testMatch: ['<rootDir>/src/**/*.test.ts'],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.test.ts'],
  // Phase 3 raises this to the enforced threshold for split + simplify logic.
  coverageThreshold: { global: { lines: 90, functions: 90, branches: 80, statements: 90 } },
};

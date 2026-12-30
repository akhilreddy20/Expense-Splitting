/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json', diagnostics: true }] },
  testMatch: ['<rootDir>/src/**/*.test.ts'],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.test.ts'],
  coverageThreshold: {
    global: { lines: 90, functions: 90, branches: 80, statements: 90 },
    // Money math: every line and every branch.
    './src/split/': { lines: 100, functions: 100, branches: 100, statements: 100 },
    './src/moneyText.ts': { lines: 100, functions: 100, branches: 100, statements: 100 },
  },
};

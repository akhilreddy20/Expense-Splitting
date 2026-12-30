/** @type {import('jest').Config} */
module.exports = {
  preset: '@react-native/jest-preset',
  testMatch: ['<rootDir>/test/**/*.test.{ts,tsx}'],
  // packages/shared is outside this folder: resolve it, and the packages it imports, from here.
  moduleNameMapper: { '^@splitledger/shared$': '<rootDir>/../../packages/shared/src' },
  modulePaths: ['<rootDir>/node_modules'],
  transformIgnorePatterns: [
    'node_modules/(?!(@react-native|@react-native-community|react-native|@react-navigation|react-native-[^/]+|standard-navigation)/)',
  ],
};

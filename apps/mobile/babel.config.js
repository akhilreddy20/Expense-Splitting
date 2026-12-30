module.exports = {
  presets: ['module:@react-native/babel-preset'],
  // zod 4 uses `export * as ns from`, which the React Native preset does not transform
  plugins: ['@babel/plugin-transform-export-namespace-from'],
};

const path = require('node:path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

const shared = path.resolve(__dirname, '../../packages/shared');

/**
 * The app installs on its own (it is not an npm workspace), so Metro is told where the shared package lives and that
 * the packages it needs (zod) come from this app's node_modules.
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const config = {
  watchFolders: [shared],
  resolver: {
    extraNodeModules: { '@splitledger/shared': shared },
    nodeModulesPaths: [path.resolve(__dirname, 'node_modules')],
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);

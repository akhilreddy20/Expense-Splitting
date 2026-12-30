import 'react-native-get-random-values'; // first: gives the app a secure random source (src/ids.ts)
import { AppRegistry } from 'react-native';
import { App } from './src/App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);

import './random';
import { registerRootComponent } from 'expo';
import App from './App';
import { startI18n } from './src/i18n';
import { appVariant } from './src/variant';

// Throws when this build's settings aren't this app's. Nothing is mounted before it, so nothing connects or reads storage.
appVariant();
startI18n();

registerRootComponent(App);

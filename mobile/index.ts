import './random';
import { registerRootComponent } from 'expo';
import App from './App';
import { startI18n } from './src/i18n';

startI18n();

registerRootComponent(App);

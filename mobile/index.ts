import './random';
import { registerRootComponent } from 'expo';
import { createElement } from 'react';
import App from './App';
// Only a development build has one: see metro.config.js.
import { CodeEntry } from './src/dev/entry';
import { followApp } from './src/follow';
import { startI18n } from './src/i18n';
import { openOffice } from './src/live';
import { appVariant } from './src/variant';

// Throws when this build's settings aren't this app's. Nothing is mounted before it, so nothing connects or reads storage.
const variant = appVariant();
startI18n();

const office = openOffice(variant);
const Entry = variant.tag === 'd' ? CodeEntry : undefined;
registerRootComponent(() => createElement(App, { office, tag: variant.tag, Entry }));

followApp(office);
void office.start();

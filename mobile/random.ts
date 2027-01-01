/** @noble takes its random bytes from `crypto.getRandomValues`, which React Native doesn't have. Imported first. */
import { getRandomValues } from 'expo-crypto';

const g = globalThis as { crypto?: { getRandomValues?: unknown } };
g.crypto ??= {};
g.crypto.getRandomValues ??= getRandomValues;

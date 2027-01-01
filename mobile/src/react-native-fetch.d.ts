/** React Native's own fetch. The package has no types for it. It is taken before Expo changes the global one. */
declare module 'react-native/Libraries/Network/fetch' {
  export const fetch: typeof globalThis.fetch;
}

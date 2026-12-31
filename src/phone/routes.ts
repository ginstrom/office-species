/** The app's addresses. Each page has a hash of its own, so the back button works. */
export type Route =
  | { page: 'home' | 'settings' }
  | { page: 'job' | 'agent' | 'question' | 'approval' | 'open'; id: string };

export function routeOf(hash: string): Route {
  const [page, ...rest] = hash.replace(/^#\/?/, '').split('/');
  if (page === 'settings') return { page };
  // An alert's own address. Its ID is what the office will take in `opened`.
  if (page === 'open' && rest.length === 1 && /^[A-Za-z0-9_-]{8,64}$/.test(rest[0])) return { page, id: rest[0] };
  if ((page === 'job' || page === 'agent' || page === 'question' || page === 'approval') && rest.length) {
    try {
      return { page, id: decodeURIComponent(rest.join('/')) };
    } catch { /* not an address of ours */ }
  }
  return { page: 'home' };
}

export const hrefOf = (page: 'job' | 'agent' | 'question' | 'approval', id: string): string => `#/${page}/${encodeURIComponent(id)}`;

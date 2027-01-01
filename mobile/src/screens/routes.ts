/** The office's pages. Those with an ID are about one thing. */
import type { NavigationProp } from '@react-navigation/native';

export type Pages = {
  Home: undefined;
  Job: { id: string };
  Agent: { id: string };
  /** The ID is the need's. */
  Question: { id: string };
  /** The ID is the held request's. */
  Approval: { id: string };
  Settings: undefined;
  Licenses: undefined;
  License: { id: string };
};
/** About something in the office. One can lead to another of its kind. */
type About = 'Job' | 'Agent' | 'Question' | 'Approval';
export type Navigation = NavigationProp<Pages> & { push<P extends About>(page: P, params: Pages[P]): void };
/** Goes to a page, once: a second quick press finds it on top already. */
export function openPage(navigation: Navigation, page: About, id: string): void {
  const { routes, index } = navigation.getState();
  const top = routes[index];
  if (top?.name === page && (top.params as { id?: string } | undefined)?.id === id) return;
  navigation.push(page, { id });
}
export type Target = { [P in About]: { page: P; id: string } }[About];

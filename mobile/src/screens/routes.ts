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
export type Target = { [P in About]: { page: P; id: string } }[About];

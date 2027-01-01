/** The office's pages. Each but home is about one thing, by its ID. */
import type { NavigationProp } from '@react-navigation/native';

export type Pages = {
  Home: undefined;
  Job: { id: string };
  Agent: { id: string };
  /** The ID is the need's. */
  Question: { id: string };
  /** The ID is the held request's. */
  Approval: { id: string };
};
export type Navigation = NavigationProp<Pages> & { push<P extends Exclude<keyof Pages, 'Home'>>(page: P, params: Pages[P]): void };
export type Target = { [P in Exclude<keyof Pages, 'Home'>]: { page: P; id: string } }[Exclude<keyof Pages, 'Home'>];

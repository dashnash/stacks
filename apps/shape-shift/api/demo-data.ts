import type { AppDeps } from '@stacks/api';
import type { Persona } from '@stacks/demo';

/** One persona per role (top role first, so "Sign in" in the demo shows every control). */
export const personas: Persona[] = [
  { email: 'olive@demo.stacks', name: 'Olive', role: 'OWNER', blurb: 'Owner (manages access)' },
  { email: 'max@demo.stacks', name: 'Max', role: 'MEMBER', blurb: 'Member' },
];

/** Shape Shift stores nothing of its own: the demo's rooms run in the page. */
export async function seed(_deps: AppDeps): Promise<void> {}

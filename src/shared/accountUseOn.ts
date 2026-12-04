import { z } from "zod";

/**
 * Use on (docs/subscriptions-tab.md, "Use on"): the projects an account may
 * serve. Absent is All projects, as on every account saved before the
 * setting existed; a list is Selected projects, by project id. The one rule
 * every routing path reads is `usedOn`.
 */

/** The most projects one account's Use on lists; more is refused, never cut. */
export const USE_ON_MAX = 200;

export const useOnSchema = z.array(z.string().min(1).max(128)).min(1).max(USE_ON_MAX);
export type UseOn = z.infer<typeof useOnSchema>;

/**
 * Whether an account whose Use on is `useOn` may serve work in `projectId`.
 * Work tied to no project (`null`), such as the first mate's own seat or a
 * question asked outside any task, may use only an account on All projects.
 */
export function usedOn(useOn: readonly string[] | undefined, projectId: string | null): boolean {
  if (useOn === undefined) return true;
  return projectId !== null && useOn.includes(projectId);
}

/**
 * A Use on list as saved: each project once, in the order given, and absent
 * for an empty list, which would serve nothing.
 */
export function savedUseOn(projects: readonly string[] | null): UseOn | undefined {
  if (projects === null) return undefined;
  const once = [...new Set(projects)];
  if (once.length === 0) throw new Error("Choose at least one project, or All projects.");
  return useOnSchema.parse(once);
}

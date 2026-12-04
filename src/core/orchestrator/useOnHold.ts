import { placementUseOnWait } from "@shared/placement";
import type { TaskRecord } from "../storage/taskRecords";
import type { CrewCore } from "./crewCore";

/**
 * A task with no model for it, where an account it could use on `machine`
 * leaves its project out of its Use on (docs/subscriptions-tab.md, "Use
 * on"), waits as a spent allowance does, naming the project and where to
 * allow one, and starts on no other account. `before` is the record as it
 * stood before this attempt cleared its wait, which says whether this wait
 * was already said.
 */
export function heldForUseOn(
  core: CrewCore,
  before: TaskRecord,
  machine: string | null,
  ignoreAsk: boolean,
): boolean {
  const leftOut = core.options.accounts?.leftOutFor?.(before.id, machine) ?? [];
  if (leftOut.length === 0) return false;
  const name = before.repoId ? core.options.repos.projectOf(before.repoId)?.name : undefined;
  const project = name ?? before.projectId;
  if (!project) return false;
  const wait = placementUseOnWait(project);
  core.options.tasks.placement.waitForPlacement(before.id, ignoreAsk, wait.words, wait.said);
  if (before.shape?.placement_wait?.words === wait.words)
    core.options.tasks.placement.setPlacementWait(before.id, before.shape.placement_wait);
  else core.placement.sayAutomaticWait(before, wait);
  core.facts.broadcastCrewCounts();
  return true;
}

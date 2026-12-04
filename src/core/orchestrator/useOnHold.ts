import { PLACEMENT_MODEL_WAIT, type PlacementWait, placementUseOnWait } from "@shared/placement";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { TaskRecord } from "../storage/taskRecords";
import type { CrewCore } from "./crewCore";

/**
 * The wait a task says when Use on (docs/subscriptions-tab.md, "Use on")
 * alone leaves it no account on `machine`: for `provider`, the one its model
 * runs on, or with none named, for any provider there. Undefined when an
 * allowed account exists, spent or not, so a spent allowance keeps its own
 * wait, or when the task has no project to name.
 */
export function limitWaitFor(
  core: Pick<CrewCore, "options">,
  record: Pick<TaskRecord, "id" | "repoId" | "projectId">,
  machine: string | null,
  provider?: string,
): PlacementWait | undefined {
  const blocked = core.options.accounts?.blockedFor?.(record.id, machine) ?? [];
  if (provider ? !blocked.includes(provider) : blocked.length === 0) return undefined;
  const project = projectName(core, record);
  return project ? placementUseOnWait(project) : undefined;
}

function projectName(
  core: Pick<CrewCore, "options">,
  record: Pick<TaskRecord, "repoId" | "projectId">,
): string | null {
  const name = record.repoId ? core.options.repos.projectOf(record.repoId)?.name : undefined;
  return name ?? record.projectId;
}

/**
 * A task that starts on no other account while Use on leaves it none
 * (`limitWaitFor`): it waits as a spent allowance does, naming the project
 * and where to allow one. `before` is the record as it stood before this
 * attempt cleared its wait, which says whether this wait was already said.
 */
export function heldForUseOn(
  core: CrewCore,
  before: TaskRecord,
  machine: string | null,
  ignoreAsk: boolean,
  provider?: string,
): boolean {
  const wait = limitWaitFor(core, before, machine, provider);
  if (!wait) return false;
  core.options.tasks.placement.waitForPlacement(before.id, ignoreAsk, wait.words, wait.said);
  if (before.shape?.placement_wait?.words === wait.words)
    core.options.tasks.placement.setPlacementWait(before.id, before.shape.placement_wait);
  else core.placement.sayAutomaticWait(before, wait);
  core.facts.broadcastCrewCounts();
  return true;
}

/**
 * Whether the account a task's conversation is bound to leaves its project
 * out of its Use on now: this Mac's by its id, a computer's by its key
 * (`accountKey`). A limit changed while the conversation was open takes hold
 * at its next turn and its next reopen, never only at its next start.
 */
export function boundLeftOut(
  core: Pick<CrewCore, "options" | "facts">,
  taskId: string,
  accountId: string | undefined,
): boolean {
  const machine = core.facts.machineOf(taskId);
  const bound =
    machine === LOCAL_MACHINE_ID ? accountId : core.options.machines?.accountOf(machine, taskId);
  return accountLeftOut(core, taskId, bound);
}

/**
 * Whether `accountId`, as `allowsTask` reads it - this Mac's by its id, a
 * computer's by its key - leaves the task's project out of its Use on. An
 * id a computer gave its own account names none of this Mac's, so it is
 * checked where that computer binds it (`bindHere`).
 */
export function accountLeftOut(
  core: Pick<CrewCore, "options">,
  taskId: string,
  accountId: string | undefined,
): boolean {
  return (
    accountId !== undefined && core.options.accounts?.allowsTask?.(accountId, taskId) === false
  );
}

/** The wait a reopen says when `boundLeftOut`: the Use on wait naming its project, or the model wait. */
export function boundLeftOutWait(
  core: Pick<CrewCore, "options">,
  record: Pick<TaskRecord, "repoId" | "projectId">,
): PlacementWait {
  const project = projectName(core, record);
  return project ? placementUseOnWait(project) : { kind: "model", words: PLACEMENT_MODEL_WAIT };
}

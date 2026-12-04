import { escapeHtml } from "@shared/cardBodyMarkup";
import type { CardAction } from "@shared/cards";
import { HERE } from "@shared/deviceNames";
import * as m from "@shared/i18n/messages.generated";
import { levelName, levelWord } from "@shared/levelWords";
import type { Slot } from "@shared/modelSlots";
import { catalogEntry } from "@shared/providers";
import { clockTime, formatResetText } from "@shared/quota";
import type { RouteResult } from "../routing/router";
import type { SpentAllowance } from "../routing/spentAllowance";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { CrewCore } from "./crewCore";
import type { WakeKeyedTask } from "./wakes";

/** The host operation of the card's buttons: `<device>|<level>|<model>`, an empty model for Leave them. */
export const SPENT_START_OP = "spent-start-answer";

/** Where a start ran into a spent allowance, which level found nothing, and what was spent. */
export type SpentStartFacts = {
  /** The computer the task runs on; `LOCAL_MACHINE_ID` for this Mac. */
  deviceId: string;
  /** That computer as a sentence names it: "Mac mini", "This computer". */
  who: string;
  /** That computer as the card names it, in the language the app speaks. */
  where: string;
  bucket: Slot;
  spent: SpentAllowance;
};

/**
 * A start that found no model because the allowance at its level is spent
 * where it runs (docs/routing.md, "A start a spent allowance stops"): its
 * message names what is spent, when it resets and which models signed in
 * there have room, in place of the advice to sign in, which fits only a
 * computer holding no sign-in that can take the work.
 */
export class SpentStart extends Error {
  constructor(readonly facts: SpentStartFacts) {
    super(spentStartWords(facts));
  }
}

function providerNames(providers: readonly string[]): string {
  return providers.map((provider) => catalogEntry(provider)?.name ?? provider).join(" and ");
}

/** A start's failure, served to the first mate's model as every refusal `CrewStarts.startTask` throws is. */
function spentStartWords(facts: SpentStartFacts): string {
  const { spent } = facts;
  const resets =
    spent.resetsAt === undefined ? "" : `; it ${formatResetText(spent.resetsAt, Date.now())}`;
  // i18n-exempt: served to the first mate's model
  const room =
    spent.room.length > 0
      ? `Signed in there with room: ${spent.room.map((model) => model.label).join(", ")}.`
      : "No other model signed in there has room.";
  // i18n-exempt: served to the first mate's model
  return `${facts.who}'s ${providerNames(spent.providers)} allowance for ${levelName(facts.bucket)} tasks is spent${resets}. ${room}`;
}

/** The typed failure for a start whose route a spent allowance left empty, or undefined for any other cause. */
export function spentStartError(
  routed: RouteResult,
  deviceId: string,
  who: string,
  where: string,
): SpentStart | undefined {
  if (routed.choice || !routed.spent) return undefined;
  return new SpentStart({ deviceId, who, where, bucket: routed.bucket, spent: routed.spent });
}

/**
 * Why a start on this Mac found no model: a spent allowance names itself
 * (`SpentStart`); otherwise the captain checks the accounts.
 */
export function noModelHere(routed: RouteResult): Error {
  return (
    spentStartError(routed, LOCAL_MACHINE_ID, HERE.This, m.cardSpentStartHere()) ??
    new Error(
      "No signed-in model can take this task now. Check your accounts and their allowance in Settings → Intelligence.",
    )
  );
}

/**
 * Why a start on a computer that runs work found no model among its own
 * sign-ins: a spent allowance names itself; otherwise that computer holds no
 * sign-in that can take it, and the captain signs one in there.
 */
export function noModelThere(routed: RouteResult, deviceId: string, who: string): Error {
  return (
    spentStartError(routed, deviceId, who, who) ??
    new Error(
      `${who} has no subscription of its own that can take this task now. Sign it in to one in Settings → Intelligence.`,
    )
  );
}

/** The spent allowance a failed start ran into, whether thrown as it is or carried as a `StartFailure`'s cause. */
export function spentStartOf(caught: unknown): SpentStartFacts | undefined {
  if (caught instanceof SpentStart) return caught.facts;
  const cause = caught instanceof Error ? caught.cause : undefined;
  return cause instanceof SpentStart ? cause.facts : undefined;
}

export function spentStartCardId(deviceId: string, bucket: Slot): string {
  return `card-spent-start-${deviceId}-${bucket}`;
}

/** One computer and level whose spent allowance stopped starts, until its reset. */
type Group = {
  facts: SpentStartFacts;
  tasks: string[];
  /** The captain's model for this group's work until the reset, by its Pi key. */
  model?: string;
  /** The captain chose Leave them: later starts are told one by one, as before. */
  left?: true;
  timer?: ReturnType<typeof setTimeout>;
  /** The first mate's one wake, sent once the starts that failed together have joined. */
  gather?: ReturnType<typeof setTimeout>;
};

/**
 * How long the first mate's wake waits after a group's first stopped start:
 * the queue starts its work one after another, so starts that fail together
 * arrive over a few seconds and the one wake lists them all.
 */
const GATHER_MS = 5_000;

/**
 * Starts a spent allowance stopped, grouped by computer and level
 * (docs/routing.md, "A start a spent allowance stops"): the first mate hears
 * once per group, listing its tasks, one card of the app's own asks the
 * captain, and the captain's model there holds for every later start that
 * joins the group until the allowance resets. Kept in memory: a restart
 * forgets the group and the answer, and the next stopped start asks again.
 */
export class SpentStarts {
  private readonly groups = new Map<string, Group>();

  constructor(private readonly core: CrewCore) {}

  /**
   * A start that failed. True when a spent allowance stopped it and this
   * group owns what follows - the card, the one wake, or a start on the
   * captain's model - so the caller tells nothing more about it.
   */
  failed(taskId: string, caught: unknown): boolean {
    const facts = spentStartOf(caught);
    if (!facts) return false;
    const key = `${facts.deviceId}|${facts.bucket}`;
    let group = this.groups.get(key);
    if (group && this.ended(group)) {
      this.end(key, group);
      group = undefined;
    }
    if (group?.left) return false;
    if (group?.model) {
      // A start already on the captain's model that still found nothing is told as before.
      if (this.core.options.tasks.get(taskId)?.shape?.override_model_id === group.model)
        return false;
      void this.startOn(taskId, group.model);
      return true;
    }
    if (!group) {
      const fresh: Group = { facts, tasks: [] };
      group = fresh;
      this.groups.set(key, fresh);
      this.atReset(key, fresh);
      fresh.gather = setTimeout(() => {
        fresh.gather = undefined;
        if (this.groups.get(key) === fresh && !this.core.disposed() && !fresh.model && !fresh.left)
          this.tell(fresh, false);
      }, GATHER_MS);
      fresh.gather.unref?.();
    }
    group.facts = facts;
    if (!group.tasks.includes(taskId)) group.tasks.push(taskId);
    this.core.cards.hostCards.raiseHostCard(spentStartCard(group.facts, this.titles(group)), {
      note: group.facts.spent.room.length === 0,
    });
    return true;
  }

  /**
   * The captain's answer on the card: run the group's work on `model` until
   * the reset, starting each listed task on it now, or, with no model, leave
   * them as they are.
   */
  answer(deviceId: string, bucket: Slot, model: string): void {
    const group = this.groups.get(`${deviceId}|${bucket}`);
    if (!group) return;
    if (!model) {
      group.left = true;
      return;
    }
    group.model = model;
    for (const taskId of group.tasks) void this.startOn(taskId, model);
    group.tasks = [];
  }

  private ended(group: Group): boolean {
    const resetsAt = group.facts.spent.resetsAt;
    return resetsAt !== undefined && this.core.now() >= resetsAt;
  }

  private atReset(key: string, group: Group): void {
    const resetsAt = group.facts.spent.resetsAt;
    if (resetsAt === undefined) return;
    group.timer = setTimeout(
      () => {
        if (this.groups.get(key) === group && !this.core.disposed()) this.end(key, group);
      },
      Math.max(0, resetsAt - this.core.now()),
    );
    group.timer.unref?.();
  }

  /** The allowance reset: the card goes, and tasks still waiting on an answer are told once. */
  private end(key: string, group: Group): void {
    if (group.timer) clearTimeout(group.timer);
    if (group.gather) clearTimeout(group.gather);
    this.groups.delete(key);
    this.core.cards.hostCards.withdrawHostCard(
      spentStartCardId(group.facts.deviceId, group.facts.bucket),
      m.cardSpentStartReset(),
    );
    if (!group.model && !group.left) this.tell(group, true);
  }

  /** The group's tasks still open with nothing running. */
  private waiting(group: Group): WakeKeyedTask[] {
    return group.tasks.flatMap((taskId) => {
      const record = this.core.options.tasks.get(taskId);
      return record?.status === "open" && !this.core.tasks.has(taskId)
        ? [{ id: record.id, key: record.key || record.id, title: record.title }]
        : [];
    });
  }

  private titles(group: Group): string[] {
    return this.waiting(group).map((task) => `${task.key} ${task.title}`);
  }

  private tell(group: Group, reset: boolean): void {
    const tasks = this.waiting(group);
    const first = tasks[0];
    if (!first) return;
    const { facts } = group;
    this.core.hooks().notifyOp(
      {
        facts: {
          kind: "spent-start",
          who: facts.who,
          providers: providerNames(facts.spent.providers),
          level: levelName(facts.bucket),
          ...(facts.spent.resetsAt !== undefined ? { resetsAt: facts.spent.resetsAt } : {}),
          room: facts.spent.room.map((model) => model.label),
          tasks,
          ...(reset ? { reset: true as const } : {}),
        },
        once: `spent-start:${facts.deviceId}:${facts.bucket}:${facts.spent.resetsAt ?? "unread"}:${reset ? "reset" : "stopped"}`,
      },
      "agent",
      first.id,
    );
  }

  /** One task on the captain's model: named on its record as the captain's, then started as the captain's own Start. */
  private async startOn(taskId: string, model: string): Promise<void> {
    const record = this.core.options.tasks.get(taskId);
    if (record?.status !== "open" || this.core.tasks.has(taskId)) return;
    try {
      this.core.options.tasks.updateFields(taskId, { model }, "captain");
      await this.core.starts.startQueuedNow(taskId, { audience: "captain", direct: true });
    } catch (caught) {
      console.warn("[crew] a start on the captain's model for a spent allowance failed:", caught);
    }
  }
}

/**
 * The one card for a computer and level whose spent allowance stopped
 * starts: the tasks it stopped, when it resets, and a button for each model
 * signed in there with room, whose click holds until the reset. With no
 * model that has room it is a note.
 */
export function spentStartCard(
  facts: SpentStartFacts,
  tasks: readonly string[],
): Parameters<CrewCore["cards"]["hostCards"]["raiseHostCard"]>[0] {
  const { spent } = facts;
  const provider = providerNames(spent.providers);
  const { where } = facts;
  const resets = spent.resetsAt === undefined ? undefined : clockTime(spent.resetsAt);
  const level = levelWord(facts.bucket).toLocaleLowerCase();
  const actions: CardAction[] = spent.room.slice(0, 2).map((model, at) => ({
    id: `run-${at}`,
    label: m.cardSpentStartRun({ model: model.label }),
    variant: at === 0 ? "primary" : "secondary",
    ...(at === 0 ? { default: true } : {}),
    effect: {
      kind: "host",
      op: SPENT_START_OP,
      arg: `${facts.deviceId}|${facts.bucket}|${model.model}`,
    },
  }));
  if (actions.length > 0)
    actions.push({
      id: "leave",
      label: m.cardSpentStartLeave(),
      variant: "secondary",
      declines: true,
      effect: { kind: "host", op: SPENT_START_OP, arg: `${facts.deviceId}|${facts.bucket}|` },
    });
  return {
    id: spentStartCardId(facts.deviceId, facts.bucket),
    title:
      actions.length > 0
        ? m.cardSpentStartTitle({ where })
        : m.cardSpentStartTitleNoRoom({ provider, where }),
    meta: m.cardSpentStartMeta(),
    body: [
      `<p>${escapeHtml(m.cardSpentStartBody({ provider, level, where }))}</p>`,
      `<ul>${tasks.map((task) => `<li>${escapeHtml(task)}</li>`).join("")}</ul>`,
      ...(resets ? [`<p>${escapeHtml(m.cardSpentStartResets({ time: resets }))}</p>`] : []),
      `<p>${escapeHtml(
        spent.room.length > 0
          ? m.cardSpentStartRoom({ models: spent.room.map((model) => model.label).join(", ") })
          : m.cardSpentStartNoRoom(),
      )}</p>`,
    ].join(""),
    actions,
  };
}

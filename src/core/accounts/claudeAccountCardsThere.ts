import { standingCutOff } from "@shared/accounts";
import * as m from "@shared/i18n/messages.generated";
import type { Said } from "@shared/i18n/said";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import {
  type ComputerSignIns,
  type DeviceSignIns,
  signInPlace,
  wordedPlace,
} from "@shared/signIns";
import type { AccountSelectors } from "../computers/accountChoice";
import {
  claudeOwnFolderCard,
  claudeOwnFolderCardId,
  claudeSwitchCard,
  claudeSwitchCardId,
} from "../orchestrator/hostCards";
import { TICK_PERIOD_MS, type Ticker } from "../orchestrator/ticker";
import { accountKey, parseAccountKey } from "../placed/placedAccounts";
import type { TaskRecord } from "../storage/taskRecords";
import {
  type ClaudeAccountCardsOptions,
  offerKey,
  switchOffer,
  type WaitingTask,
} from "./claudeAccountCards";
import { ClaudeRunoutMoves } from "./claudeRunoutMoves";

/** Whether a spent allowance cut a computer's own Claude account off, as it last said. */
function spentThere(
  account: Pick<ComputerSignIns["accounts"][number], "enabled" | "cutOff">,
  now: number,
): boolean {
  return account.enabled && standingCutOff(account, now)?.class === "no_headroom";
}

/**
 * The account a task on a computer that runs work moves to by itself, by
 * its key there (`accountKey`), or undefined while it stays: only off an
 * account of that computer's own a spent allowance cut off, only for a task
 * served a Claude model, and only to another of that computer's own Claude
 * accounts that the one run-out rule picks there (`AccountSelector.runOutTarget`
 * on that computer's selector): one whose Use on allows the task's project,
 * with the most room, serving its model, never this Mac or another computer.
 * The run-out moves there and the first mate's cut-off wake read this one
 * rule, as `claudeRunOutTarget` is read here.
 */
export function claudeRunOutTargetThere(deps: {
  saidSignIns: (deviceId: string) => ComputerSignIns | null | undefined;
  selectors: () => Pick<AccountSelectors, "at">;
  servedModel: (taskId: string) => { provider: string; id: string } | undefined;
  /** The project a task is in (`AccountSelector.projectOf`). */
  projectOf: (taskId: string) => string | null;
  now: () => number;
}): (taskId: string, fromKey: string) => string | undefined {
  return (taskId, fromKey) => {
    const from = parseAccountKey(fromKey);
    if (!from) return undefined;
    const signIns = deps.saidSignIns(from.deviceId);
    const now = deps.now();
    const account = signIns?.accounts.find((row) => row.id === from.accountId);
    if (!account || account.providerId !== CLAUDE_PROVIDER_ID || !spentThere(account, now))
      return undefined;
    const model = deps.servedModel(taskId);
    if (model?.provider !== CLAUDE_PROVIDER_ID) return undefined;
    const to = deps
      .selectors()
      .at(from.deviceId)
      .runOutTarget(CLAUDE_PROVIDER_ID, from.accountId, model.id, deps.projectOf(taskId));
    return to ? accountKey(from.deviceId, to) : undefined;
  };
}

/**
 * The same two cards about Claude accounts for each computer that runs
 * work, read from what it last said of its own sign-ins (docs/claude-client.md,
 * "On a computer that runs work"), each card naming the account by its key
 * there (`accountKey`) and saying where it is:
 *
 * - A Claude account there still on that computer's Terminal login
 *   (`claudeLogin` `terminal`) is asked once for the one sign-in, from a
 *   pasted code, that moves it into a folder of its own there.
 * - Started work there waiting on a spent Claude account there, with no
 *   account of that computer's own to move to by itself
 *   (`claudeRunOutTargetThere`), is offered, once, a move to one there whose
 *   Use on allows its project; only the click moves it, and never to this
 *   Mac or another computer.
 *
 * A card goes when its condition ends, the account leaves that computer's
 * list, or the computer leaves the home. A computer that has said nothing of
 * its sign-ins yet keeps what it had.
 */
export type ClaudeAccountCardsThereOptions = {
  computers: () => readonly Pick<
    DeviceSignIns,
    "deviceId" | "name" | "user" | "onThisMac" | "signIns"
  >[];
  /** Started tasks on that computer still bound to its account there that wait for its reset, each with its project. */
  waitingOn: (deviceId: string, accountId: string) => WaitingTask[];
  /**
   * The account there that would take `project`'s work if the captain moved
   * it, by the one switch-target rule on that computer's selector
   * (`AccountSelector.roomElsewhere`).
   */
  roomElsewhere: (
    deviceId: string,
    fromAccountId: string,
    project: string | null,
  ) => string | undefined;
  cards: ClaudeAccountCardsOptions["cards"];
  now: () => number;
};

export class ClaudeAccountCardsThere {
  /** Keys (`accountKey`) of the accounts asked to move into a folder of their own. */
  private readonly askedToMove = new Set<string>();
  /** Keys of the spent accounts whose waiting work was offered a move. */
  private readonly offered = new Map<string, string>();

  constructor(private readonly options: ClaudeAccountCardsThereOptions) {}

  sync(): void {
    const now = this.options.now();
    const listed = new Set<string>();
    const silent = new Set<string>();
    for (const device of this.options.computers()) {
      const signIns = device.signIns;
      if (!signIns) {
        silent.add(device.deviceId);
        continue;
      }
      const where = wordedPlace(signInPlace(device)).where;
      for (const account of signIns.accounts) {
        if (account.providerId !== CLAUDE_PROVIDER_ID) continue;
        const key = accountKey(device.deviceId, account.id);
        listed.add(key);
        const legacy =
          account.enabled && account.claudeLogin === "terminal" && account.access === undefined;
        if (legacy && !this.askedToMove.has(key)) {
          this.askedToMove.add(key);
          this.options.cards.raiseHostCard(
            claudeOwnFolderCard({ accountId: key, label: account.label, where }),
          );
        } else if (!legacy && this.askedToMove.delete(key)) {
          this.options.cards.withdrawHostCard(
            claudeOwnFolderCardId(key),
            m.cardClaudeOwnFolderMoved(),
          );
        }
        const spent = spentThere(account, now);
        const waiting = spent ? this.options.waitingOn(device.deviceId, account.id) : [];
        if (waiting.length === 0) {
          if (this.offered.delete(key))
            this.options.cards.withdrawHostCard(
              claudeSwitchCardId(key),
              m.cardClaudeSwitchNothingWaits(),
            );
          continue;
        }
        const offer = switchOffer(waiting, (project) =>
          this.options.roomElsewhere(device.deviceId, account.id, project),
        );
        if (!offer) {
          if (this.offered.delete(key))
            this.options.cards.withdrawHostCard(
              claudeSwitchCardId(key),
              m.cardClaudeSwitchNothingWaits(),
            );
          continue;
        }
        if (this.offered.get(key) === offerKey(offer)) continue;
        const to = signIns.accounts.find((row) => row.id === offer.to);
        this.offered.set(key, offerKey(offer));
        this.options.cards.raiseHostCard(
          claudeSwitchCard({
            from: { id: key, label: account.label },
            to: { id: accountKey(device.deviceId, offer.to), label: to?.label ?? offer.to },
            tasks: offer.tasks,
            where,
          }),
        );
      }
    }
    // An account a computer no longer lists, or a computer the home let go,
    // takes its cards with it.
    const gone = (key: string) =>
      !listed.has(key) && !silent.has(key.slice(key.lastIndexOf("@") + 1));
    for (const key of [...this.askedToMove].filter(gone)) {
      this.askedToMove.delete(key);
      this.options.cards.withdrawHostCard(claudeOwnFolderCardId(key), m.cardClaudeAccountRemoved());
    }
    for (const key of [...this.offered.keys()].filter(gone)) {
      this.offered.delete(key);
      this.options.cards.withdrawHostCard(claudeSwitchCardId(key), m.cardClaudeAccountRemoved());
    }
  }
}

/**
 * The run-out moves and the two cards for each computer that runs work
 * (docs/claude-client.md, "On a computer that runs work"), synced each tick
 * and when a task changes, as `startClaudeAccountCards` does for this Mac:
 * work on a spent Claude account there moves by itself between turns to
 * another account of that computer's own its project may use, and only work
 * that cannot is offered on the switch card. A failed sync is logged, never thrown.
 */
export function startClaudeAccountCardsThere(deps: {
  computers: ClaudeAccountCardsThereOptions["computers"];
  saidSignIns: (deviceId: string) => ComputerSignIns | null | undefined;
  selectors: () => Pick<AccountSelectors, "at">;
  tasks: { listActive: () => TaskRecord[] };
  /** The account key a task there is bound to (`PlacedSessions.accountOf`). */
  accountOf: (deviceId: string, taskId: string) => string | undefined;
  servedModel: (taskId: string) => { provider: string; id: string } | undefined;
  /** The project a task is in (`AccountSelector.projectOf`). */
  projectOf: (taskId: string) => string | null;
  /** `TaskMoves.switchAccount`, which takes a key there. */
  switchAccount: (
    taskId: string,
    accountKey: string,
    ranOut: { fromLabel: string },
  ) => Promise<{ ok: boolean; said: Said }>;
  couldNotMove: (taskId: string, fromLabel: string, error: unknown) => void;
  cards: ClaudeAccountCardsOptions["cards"];
  ticker: Pick<Ticker, "register" | "now">;
}): { sync: () => void; tasksChanged: () => void } {
  const now = deps.ticker.now;
  const startedOn = (key: string) => {
    const deviceId = parseAccountKey(key)?.deviceId;
    if (!deviceId) return [];
    return deps.tasks
      .listActive()
      .filter(
        (record) => record.deviceId === deviceId && deps.accountOf(deviceId, record.id) === key,
      );
  };
  const claudeAccounts = () =>
    deps
      .computers()
      .flatMap((device) =>
        (device.signIns?.accounts ?? [])
          .filter((account) => account.providerId === CLAUDE_PROVIDER_ID)
          .map((account) => ({ ...account, id: accountKey(device.deviceId, account.id) })),
      );
  const runOut = new ClaudeRunoutMoves({
    accounts: claudeAccounts,
    spent: (key) => claudeAccounts().some((row) => row.id === key && spentThere(row, now())),
    tasksOn: startedOn,
    target: claudeRunOutTargetThere({
      saidSignIns: deps.saidSignIns,
      selectors: deps.selectors,
      servedModel: deps.servedModel,
      projectOf: deps.projectOf,
      now,
    }),
    move: deps.switchAccount,
    failed: deps.couldNotMove,
  });
  const cards = new ClaudeAccountCardsThere({
    computers: deps.computers,
    waitingOn: (deviceId, accountId) => {
      const key = accountKey(deviceId, accountId);
      return startedOn(key)
        .filter((record) => !runOut.movesByItself(record.id, key))
        .map((record) => ({ id: record.id, title: record.title, project: record.projectId }));
    },
    roomElsewhere: (deviceId, fromAccountId, project) =>
      deps.selectors().at(deviceId).roomElsewhere(CLAUDE_PROVIDER_ID, fromAccountId, project),
    cards: deps.cards,
    now,
  });
  const guarded = (run: () => void) => {
    try {
      run();
    } catch (error) {
      console.warn("[claude-cards] could not sync a computer's:", error);
    }
  };
  const sync = () =>
    guarded(() => {
      runOut.sync();
      cards.sync();
    });
  deps.ticker.register("claude-account-cards-there", TICK_PERIOD_MS, sync);
  // As on this Mac: a turn ending there is when its task can move, looked
  // at once per run of task changes, after the write that told it.
  let looking = false;
  return {
    sync,
    tasksChanged: () => {
      if (looking) return;
      looking = true;
      queueMicrotask(() => {
        looking = false;
        guarded(() => runOut.sync());
      });
    },
  };
}

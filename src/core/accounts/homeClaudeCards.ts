import type { FmEvent } from "@shared/events";
import { said, saidLine } from "@shared/i18n/said";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { Router } from "../routing/router";
import type { TaskService } from "../tasks/taskService";
import { startClaudeAccountCards } from "./claudeAccountCardsHost";
import { startClaudeAccountCardsThere } from "./claudeAccountCardsThere";

type HereDeps = Parameters<typeof startClaudeAccountCards>[0];
type ThereDeps = Parameters<typeof startClaudeAccountCardsThere>[0];

/**
 * The Claude accounts' own cards (docs/claude-client.md): the one sign-in
 * an account connected before the update is asked for, the move by itself
 * of work on a Claude account that ran out to one with room its project
 * allows, and the offer to move waiting work to an allowed account; then the
 * same moves and cards for each computer that runs work, from what it last
 * said.
 */
export function startHomeClaudeCards({
  vault,
  tasks,
  accounts,
  router,
  supervisor,
  computers,
  saidSignIns,
  selectors,
  accountOf,
  projectOf,
  ticker,
  broadcastEvent,
}: {
  vault: HereDeps["vault"];
  tasks: TaskService;
  accounts: HereDeps["accounts"];
  router: Pick<Router, "servedChoice">;
  supervisor: Pick<CrewSupervisor, "moves" | "cards">;
  computers: ThereDeps["computers"];
  saidSignIns: ThereDeps["saidSignIns"];
  selectors: ThereDeps["selectors"];
  accountOf: ThereDeps["accountOf"];
  projectOf: ThereDeps["projectOf"];
  ticker: HereDeps["ticker"] & ThereDeps["ticker"];
  broadcastEvent: (event: FmEvent) => void;
}) {
  const couldNotMove = (taskId: string, from: string, error: unknown) =>
    broadcastEvent({
      type: "firstmate_note",
      ...saidLine(
        said("crewmateClaudeRunOutMoveFailed", {
          from,
          detail: error instanceof Error ? error.message : String(error),
        }),
      ),
      taskId,
    });
  const servedModel = (taskId: string) => router.servedChoice(taskId)?.model;
  const here = startClaudeAccountCards({
    vault,
    tasks,
    accounts,
    servedModel,
    switchAccount: (taskId, accountId, ranOut) =>
      supervisor.moves.switchAccount(taskId, accountId, ranOut),
    couldNotMove,
    cards: supervisor.cards.hostCards,
    ticker,
  });
  const there = startClaudeAccountCardsThere({
    computers,
    saidSignIns,
    selectors,
    tasks,
    accountOf,
    servedModel,
    projectOf,
    switchAccount: (taskId, key, ranOut) => supervisor.moves.switchAccount(taskId, key, ranOut),
    couldNotMove,
    cards: supervisor.cards.hostCards,
    ticker,
  });
  tasks.onChange(there.tasksChanged);
  tasks.onChange(here.tasksChanged);
  return { here, there };
}

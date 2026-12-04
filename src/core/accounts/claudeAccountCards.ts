import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import {
  claudeOwnFolderCard,
  claudeOwnFolderCardId,
  claudeSwitchCard,
  claudeSwitchCardId,
} from "../orchestrator/hostCards";

/**
 * The host's two cards about Claude accounts (docs/claude-client.md):
 *
 * - An account connected before each Claude account kept its own Claude
 *   Code folder still runs on the Terminal's login; one card per account
 *   asks for the one sign-in that moves it into a folder of its own, and
 *   goes once it has moved. Access set up for Claude Code has no sign-in,
 *   so it is never asked.
 * - Work on a Claude account whose allowance ran out moves by itself to
 *   another account with room whose Use on allows its project
 *   (`ClaudeRunoutMoves`); work with nowhere to go by itself waits there
 *   until the reset, and when another Claude account its project may use
 *   has allowance, one card offers to move it, and the captain's click is
 *   the move. The card names that account and only the work it may take.
 *   It goes when the account serves again or nothing waits on it.
 *
 * Each is offered once per episode in this process: a card the captain put
 * away is not raised again until its condition ends and comes back. The one
 * exception is the sign-in card: the card is the only way to that sign-in,
 * so a sign-in that leaves the account on the Terminal's login raises it
 * again (`signInEnded`).
 */
export type ClaudeAccountCardsOptions = {
  /** This Mac's own Claude accounts. */
  accounts: () => { id: string; label: string; enabled: boolean }[];
  /** The organization the account's client last named (`AccountVault.organizationSync`). */
  organization: (accountId: string) => string | undefined;
  /** Whether the account still runs on the Terminal's login (`AccountBinding` `default-login`). */
  onTerminalLogin: (accountId: string) => boolean;
  /** Whether the account runs on access set up for Claude Code rather than a sign-in. */
  onAccess: (accountId: string) => boolean;
  /** Whether a spent allowance cut the account off (`AccountVault.cutOff` `no_headroom`). */
  spent: (accountId: string) => boolean;
  /**
   * This Mac's started tasks still bound to the account that do not move by
   * themselves, each with its project.
   */
  waitingOn: (accountId: string) => { title: string; project: string | null }[];
  /**
   * The account that would take `project`'s work if the captain moved it
   * (`AccountSelector.roomElsewhere`).
   */
  roomElsewhere: (fromAccountId: string, project: string | null) => string | undefined;
  cards: {
    raiseHostCard: (card: Omit<Card, "author" | "priority" | "status" | "createdAt">) => unknown;
    withdrawHostCard: (id: string, reason: string) => void;
  };
};

export class ClaudeAccountCards {
  private readonly askedToMove = new Set<string>();
  private readonly offered = new Set<string>();

  constructor(private readonly options: ClaudeAccountCardsOptions) {}

  /** Raise or withdraw each card as the accounts stand now. */
  sync(): void {
    const accounts = this.options.accounts();
    const label = (id: string) => accounts.find((account) => account.id === id)?.label ?? id;
    for (const account of accounts) {
      const legacy = this.asksToMove(account);
      if (legacy && !this.askedToMove.has(account.id)) {
        this.askedToMove.add(account.id);
        const organization = this.options.organization(account.id);
        this.options.cards.raiseHostCard(
          claudeOwnFolderCard({
            accountId: account.id,
            label: account.label,
            ...(organization ? { organization } : {}),
          }),
        );
      } else if (!legacy && this.askedToMove.delete(account.id)) {
        this.options.cards.withdrawHostCard(
          claudeOwnFolderCardId(account.id),
          m.cardClaudeOwnFolderMoved(),
        );
      }
      this.syncSwitch(account.id, account.enabled, label);
    }
    // An account removed since takes its cards with it.
    for (const id of [...this.askedToMove]) {
      if (accounts.some((account) => account.id === id)) continue;
      this.askedToMove.delete(id);
      this.options.cards.withdrawHostCard(claudeOwnFolderCardId(id), m.cardClaudeAccountRemoved());
    }
    for (const id of [...this.offered]) {
      if (accounts.some((account) => account.id === id)) continue;
      this.offered.delete(id);
      this.options.cards.withdrawHostCard(claudeSwitchCardId(id), m.cardClaudeAccountRemoved());
    }
  }

  /**
   * A sign-in of the account ended, done or not. One that left it on the
   * Terminal's login - refused as another account, cancelled, timed out -
   * asks again: the card's click answered it, and nothing else offers that
   * sign-in. One that moved it takes its card down.
   */
  signInEnded(accountId: string): void {
    const account = this.options.accounts().find((entry) => entry.id === accountId);
    if (account && this.asksToMove(account)) this.askedToMove.delete(accountId);
    this.sync();
  }

  private asksToMove(account: { id: string; enabled: boolean }): boolean {
    return (
      account.enabled &&
      this.options.onTerminalLogin(account.id) &&
      !this.options.onAccess(account.id)
    );
  }

  private syncSwitch(from: string, enabled: boolean, label: (id: string) => string): void {
    const waiting = enabled && this.options.spent(from) ? this.options.waitingOn(from) : [];
    if (waiting.length === 0) {
      if (this.offered.delete(from))
        this.options.cards.withdrawHostCard(
          claudeSwitchCardId(from),
          m.cardClaudeSwitchNothingWaits(),
        );
      return;
    }
    if (this.offered.has(from)) return;
    const offer = switchOffer(waiting, (project) => this.options.roomElsewhere(from, project));
    if (!offer) return;
    this.offered.add(from);
    this.options.cards.raiseHostCard(
      claudeSwitchCard({
        from: { id: from, label: label(from) },
        to: { id: offer.to, label: label(offer.to) },
        tasks: offer.tasks,
      }),
    );
  }
}

/**
 * The account the switch card offers, and the work it names: each waiting
 * task's project reads its own account with room (`roomElsewhere`), and the
 * card offers the one that takes the most of the work, naming only that.
 * Ties go to the first task's account. Undefined when no project's work
 * has room anywhere.
 */
export function switchOffer(
  waiting: readonly { title: string; project: string | null }[],
  roomFor: (project: string | null) => string | undefined,
): { to: string; tasks: string[] } | undefined {
  const byAccount = new Map<string, string[]>();
  const read = new Map<string | null, string | undefined>();
  for (const task of waiting) {
    if (!read.has(task.project)) read.set(task.project, roomFor(task.project));
    const to = read.get(task.project);
    if (to !== undefined) byAccount.set(to, [...(byAccount.get(to) ?? []), task.title]);
  }
  let best: { to: string; tasks: string[] } | undefined;
  for (const [to, tasks] of byAccount)
    if (!best || tasks.length > best.tasks.length) best = { to, tasks };
  return best;
}

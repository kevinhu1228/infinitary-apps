import type { CutOff } from "@shared/authFailure";
import type { SessionBinding } from "../session/session";

/** What a conversation held here knows of this computer's own accounts (`SessionHostOptions.accounts`). */
export type OwnAccounts = {
  /** The account of this computer's own that a resolved binding is, if it is one. */
  of(binding: SessionBinding): string | undefined;
  /** Records a typed cut-off on that account, in this computer's own store. */
  noteCutOff(accountId: string, cutOff: CutOff): void;
  /** Whether that account's Use on here allows `project`, null for work tied to none. */
  allows?(accountId: string, project: string | null): Promise<boolean>;
};

/**
 * Whether `account`, one of this computer's own that a conversation holds,
 * leaves the task's project out of its Use on (docs/subscriptions-tab.md,
 * "Use on") as this computer's store says now. A home that sends no project
 * (`project` undefined) reads no limit.
 */
export async function heldAccountLeavesOut(
  accounts: OwnAccounts | undefined,
  account: string | undefined,
  project: string | null | undefined,
): Promise<boolean> {
  if (project === undefined || !account || !accounts?.allows) return false;
  return !(await accounts.allows(account, project));
}

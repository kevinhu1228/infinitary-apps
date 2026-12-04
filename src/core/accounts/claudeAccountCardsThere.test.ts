import type { AccountView } from "@shared/accounts";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import type { ComputerSignIns } from "@shared/signIns";
import { describe, expect, it } from "vitest";
import { computerSelectors } from "../../../tests/helpers/accountSelectors";
import { ClaudeAccountCardsThere } from "./claudeAccountCardsThere";

/**
 * The Claude account cards for a computer that runs work, from the
 * captain's answers on the plan for more than one Claude subscription:
 * claude-folder "always" (an account connected before the update signs in
 * once into a folder of its own, there too) and claude-midtask "stay" (a
 * spent account's work waits, and a card offers to move it now).
 */

const NOW = Date.parse("2026-12-03T12:00:00Z");
const MINI = "6f1c2a1e-5b7d-4c55-9a43-1f0e2d3c4b5a";

type Card = { id: string; title: string; body?: string; actions?: { effect?: unknown }[] };

function claude(id: string, extra: Partial<AccountView> = {}): AccountView {
  return {
    id,
    providerId: "anthropic-claude",
    kind: "subscription_oauth",
    label: `${id}@example.com`,
    enabled: true,
    connected: true,
    pinned: false,
    createdAt: 1,
    claudeLogin: "own-folder",
    ...extra,
  };
}

function world(accounts: AccountView[]) {
  const state = {
    signIns: { providers: [], accounts, quota: null } as ComputerSignIns | null,
    listed: true,
    waiting: new Map<string, { id: string; title: string; project: string | null }[]>(),
    up: new Map<string, Card>(),
    withdrawn: [] as string[],
  };
  const cards = new ClaudeAccountCardsThere({
    computers: () =>
      state.listed
        ? [{ deviceId: MINI, name: "Mac mini", onThisMac: false, signIns: state.signIns }]
        : [],
    waitingOn: (deviceId, accountId) =>
      deviceId === MINI ? (state.waiting.get(accountId) ?? []) : [],
    // Where the switch card offers the move, by the rule every computer chooses by.
    roomElsewhere: (deviceId, fromAccountId, project) =>
      computerSelectors(() => state.signIns, { now: () => NOW })
        .at(deviceId)
        .roomElsewhere(CLAUDE_PROVIDER_ID, fromAccountId, project),
    cards: {
      raiseHostCard: (card) => {
        state.up.set(card.id, card as Card);
      },
      withdrawHostCard: (id) => {
        state.up.delete(id);
        state.withdrawn.push(id);
      },
    },
    now: () => NOW,
  });
  return { state, cards };
}

describe("the card asking an older Claude account on a computer to sign in once more", () => {
  it("asks once for an account there on that computer's Terminal login, and its Sign in names it there", () => {
    const { state, cards } = world([claude("alex", { claudeLogin: "terminal" }), claude("sam")]);
    cards.sync();
    const id = `card-claude-own-folder-alex@${MINI}`;
    expect([...state.up.keys()]).toEqual([id]);
    expect(state.up.get(id)?.title).toBe("Sign in to alex@example.com on Mac mini once more");
    expect(state.up.get(id)?.actions?.[0]?.effect).toEqual({
      kind: "host",
      op: "restore-account",
      arg: `alex@${MINI}`,
    });
    state.up.clear();
    cards.sync();
    expect(state.up.size).toBe(0);
  });

  it("withdraws once the account there has its own folder, or the computer lets it go", () => {
    const { state, cards } = world([claude("alex", { claudeLogin: "terminal" })]);
    cards.sync();
    state.signIns = { providers: [], accounts: [claude("alex")], quota: null };
    cards.sync();
    expect(state.withdrawn).toEqual([`card-claude-own-folder-alex@${MINI}`]);

    const gone = world([claude("alex", { claudeLogin: "terminal" })]);
    gone.cards.sync();
    gone.state.signIns = null;
    gone.cards.sync();
    expect(gone.state.withdrawn).toEqual([]);
    gone.state.listed = false;
    gone.cards.sync();
    expect(gone.state.withdrawn).toEqual([`card-claude-own-folder-alex@${MINI}`]);
  });

  it("never asks an account set up with access for Claude Code, or one turned off", () => {
    const { state, cards } = world([
      claude("org", { claudeLogin: "terminal", access: "organization" }),
      claude("off", { claudeLogin: "terminal", enabled: false }),
    ]);
    cards.sync();
    expect(state.up.size).toBe(0);
  });
});

describe("the card offering to move work waiting on a spent Claude account there", () => {
  const spent = { class: "no_headroom" as const, since: NOW - 60_000, resetsAt: NOW + 3_600_000 };

  it("offers the work there a move to another account of that computer, and goes when nothing waits", () => {
    const { state, cards } = world([claude("max", { cutOff: spent }), claude("pro")]);
    state.waiting.set("max", [
      { id: "t-fix-the-login-page", title: "Fix the login page", project: "site" },
    ]);
    cards.sync();
    const id = `card-claude-switch-max@${MINI}`;
    const card = state.up.get(id);
    expect(card?.title).toBe("Move waiting Claude work to pro@example.com?");
    expect(card?.body).toContain("Fix the login page");
    expect(card?.body).toContain("This work runs on Mac mini");
    expect(card?.actions?.[0]?.effect).toEqual({
      kind: "host",
      op: "switch-claude-account",
      arg: `max@${MINI}:pro@${MINI}:t-fix-the-login-page`,
    });
    state.waiting.clear();
    cards.sync();
    expect(state.withdrawn).toEqual([id]);
  });

  // The captain's ask (docs/subscriptions-tab.md, "Use on"): the card never
  // offers an account there whose Use on leaves the waiting work's project out.
  it("offers nothing when the only account there with room leaves the work's project out", () => {
    const { state, cards } = world([
      claude("max", { cutOff: spent }),
      claude("seat", { useOn: ["acme"] }),
    ]);
    state.waiting.set("max", [
      { id: "t-fix-the-login-page", title: "Fix the login page", project: "site" },
    ]);
    cards.sync();
    expect(state.up.size).toBe(0);
    state.waiting.set("max", [
      { id: "t-fix-the-login-page", title: "Fix the login page", project: "acme" },
    ]);
    cards.sync();
    expect(state.up.get(`card-claude-switch-max@${MINI}`)?.title).toBe(
      "Move waiting Claude work to seat@example.com?",
    );
  });

  it("offers nothing while the account still has allowance, or nothing there has room", () => {
    const { state, cards } = world([claude("max"), claude("pro", { cutOff: spent })]);
    state.waiting.set("max", [
      { id: "t-fix-the-login-page", title: "Fix the login page", project: "site" },
    ]);
    cards.sync();
    expect(state.up.size).toBe(0);
    state.signIns = {
      providers: [],
      accounts: [claude("max", { enabled: false }), claude("pro", { cutOff: spent })],
      quota: null,
    };
    state.waiting.set("pro", [
      { id: "t-write-the-docs", title: "Write the docs", project: "site" },
    ]);
    cards.sync();
    expect(state.up.size).toBe(0);
  });
});

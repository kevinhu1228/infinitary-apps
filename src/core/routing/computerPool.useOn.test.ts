import type { AccountView } from "@shared/accounts";
import type { ComputerSignIns } from "@shared/signIns";
import { describe, expect, it } from "vitest";
import { actualComputerPool, roomThere, runOutThere, usedThere } from "./computerPool";

/**
 * The captain's ask, applied on a computer that runs work: each of its
 * accounts serves All projects or only Selected projects, by its Use on
 * (docs/subscriptions-tab.md, "Use on"), and a spent account's work waits
 * with a card offering the move (claude-midtask "stay").
 */

const NOW = Date.parse("2026-12-03T12:00:00Z");
const OPUS = { provider: "anthropic-claude", id: "claude-opus-5-5" };
const CATALOG = [{ ...OPUS, name: "Claude Opus 5.5" }];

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

/** A Claude allowance reading there, with a five-hour window at `percentRemaining`. */
function reading(accountId: string, percentRemaining: number) {
  return {
    provider: "claude",
    label: "Claude",
    accountId,
    status: "ok" as const,
    stale: false,
    windows: [
      {
        id: "five_hour",
        label: "5h",
        percentRemaining,
        resetsAtMs: NOW + 3_600_000,
        windowSeconds: 5 * 3600,
      },
    ],
  };
}

function there(accounts: AccountView[], room: Record<string, number>): ComputerSignIns {
  return {
    providers: [],
    accounts,
    quota: {
      generatedAt: new Date(NOW).toISOString(),
      fetchedAt: NOW,
      providers: Object.entries(room).map(([id, percent]) => reading(id, percent)),
    },
    served: accounts.map((account) => ({ accountId: account.id, models: [OPUS] })),
  };
}

describe("keeping a task to the accounts its project may use on a computer", () => {
  const seat = claude("seat", { useOn: ["acme"] });
  const max = claude("max");

  it("binds the limited account there for its project even when another has more room", () => {
    const signIns = there([seat, max], { seat: 20, max: 90 });
    expect(
      actualComputerPool("Mac mini", signIns, CATALOG, NOW)?.modelAccounts.get(
        "anthropic-claude/claude-opus-5-5",
      ),
    ).toBe("max");
    const acme = usedThere(there([seat], { seat: 20 }), "acme");
    expect(
      actualComputerPool("Mac mini", acme, CATALOG, NOW)?.modelAccounts.get(
        "anthropic-claude/claude-opus-5-5",
      ),
    ).toBe("seat");
  });

  it("offers no Claude model there to a project only a left-out account would serve", () => {
    const home = usedThere(there([seat], { seat: 90 }), "home");
    expect(actualComputerPool("Mac mini", home, CATALOG, NOW)?.available).toEqual([]);
  });

  it("leaves an account on All projects in, and a limited one out of work tied to no project", () => {
    const none = usedThere(there([seat, max], { seat: 30, max: 90 }), null);
    expect(none?.accounts.map((account) => account.id)).toEqual(["max"]);
  });
});

describe("where work waiting on a spent account there could move", () => {
  const spent = claude("max", {
    cutOff: { class: "no_headroom", since: NOW - 60_000, resetsAt: NOW + 3_600_000 },
  });

  it("offers only an account the work's project may use, even when a left-out one has more room", () => {
    const signIns = there([spent, claude("seat", { useOn: ["acme"] }), claude("pro")], {
      max: 0,
      seat: 95,
      pro: 40,
    });
    expect(roomThere(signIns, "max", NOW, "home")?.id).toBe("pro");
    expect(roomThere(signIns, "max", NOW, "acme")?.id).toBe("seat");
  });

  it("moves work by itself only onto an account its project may use", () => {
    const signIns = there([spent, claude("seat", { useOn: ["acme"] })], { max: 0, seat: 95 });
    expect(runOutThere(signIns, "max", OPUS, NOW, "home")).toBeUndefined();
    expect(runOutThere(signIns, "max", OPUS, NOW, "acme")?.id).toBe("seat");
  });

  it("offers nothing when no other account there serves with allowance left", () => {
    const signIns = there([spent, claude("pro"), claude("off", { enabled: false })], {
      max: 0,
      pro: 0,
      off: 90,
    });
    expect(roomThere(signIns, "max", NOW, "home")).toBeUndefined();
  });
});

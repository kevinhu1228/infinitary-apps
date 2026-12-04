import type { AccountView } from "@shared/accounts";
import type { QuotaSnapshotView } from "@shared/quota";
import type { ComputerSignIns } from "@shared/signIns";
import { describe, expect, it } from "vitest";
import { Flagship, type FlagshipVaultView } from "../orchestrator/flagship";
import type { ModelRuntime } from "../pi/types";
import { openInMemoryDatabase } from "../storage/db";
import { DecisionStore } from "../storage/decisionStore";
import { type AccountPool, AccountSelector } from "./accountRouter";
import { actualComputerPool, keepsThere, roomThere, runOutThere, usedThere } from "./computerPool";

/**
 * The captain's account Use on ask (docs/subscriptions-tab.md, "Use on"),
 * as one rule: a task never runs on an account whose Use on leaves out its
 * project, and work tied to no project - the first mate's seat when it
 * moves by itself included - runs only on an account on All projects.
 *
 * A bounded check on the real code: every combination of three accounts'
 * Use on (All projects, one of two projects, or both), their allowance
 * (spent, low, ample), the crew pin, the first mate's account, and work in
 * either project or in none, through every way an account is bound - a
 * spawn, a resume, a run-out move, the switch card's offer, a computer's
 * own pick and moves, and the first mate's seat.
 */

const ACCOUNTS = ["a", "b", "c"] as const;
const PROJECTS = ["p1", "p2"] as const;
const USE_ONS: readonly (readonly string[] | undefined)[] = [
  undefined,
  ["p1"],
  ["p2"],
  ["p1", "p2"],
];
const PERCENTS = [0, 30, 80] as const;
const WORK: readonly { task: string; project: string | null }[] = [
  { task: "task-p1", project: "p1" },
  { task: "task-p2", project: "p2" },
  { task: "task-none", project: null },
];

/** The rule itself, typed from the captain's words, never read from the code under check. */
function mayServe(useOn: readonly string[] | undefined, project: string | null): boolean {
  if (useOn === undefined) return true;
  return project !== null && useOn.includes(project);
}

type Case = {
  useOn: Record<string, readonly string[] | undefined>;
  percent: Record<string, number>;
};

/** Every combination of the three accounts' Use on and allowance: 64 x 27 cases. */
function* cases(): Generator<Case> {
  for (const u of USE_ONS)
    for (const v of USE_ONS)
      for (const w of USE_ONS)
        for (const x of PERCENTS)
          for (const y of PERCENTS)
            for (const z of PERCENTS)
              yield { useOn: { a: u, b: v, c: w }, percent: { a: x, b: y, c: z } };
}

const describeCase = (c: Case, more: string) =>
  `${ACCOUNTS.map((id) => `${id}:${c.useOn[id]?.join("+") ?? "all"}@${c.percent[id]}%`).join(" ")} ${more}`;

const codexSnapshot = (c: Case): QuotaSnapshotView => ({
  generatedAt: "2026-12-03T12:00:00Z",
  fetchedAt: Date.parse("2026-12-03T12:00:00Z"),
  providers: ACCOUNTS.map((id) => ({
    provider: "codex",
    label: "Codex",
    accountId: id,
    accountLabel: id,
    status: "ok" as const,
    stale: false,
    windows: [{ id: "weekly", label: "weekly", percentRemaining: c.percent[id] ?? 0 }],
  })),
});

function selectorPool(c: Case, pinned: string | undefined): AccountPool {
  return {
    list: () =>
      ACCOUNTS.map((id) => ({ id, providerId: "openai-codex", label: id, enabled: true })),
    pinnedAccount: () => pinned,
    connectedSync: () => true,
    withheldReason: () => undefined,
    markSelected: () => {},
    limitedToSync: (accountId) => c.useOn[accountId],
  };
}

describe("an account's Use on, across every bounded case", () => {
  it("binds a task, by spawn, resume, run-out move or the switch card, only to an account its project allows", async () => {
    const decisions = new DecisionStore(openInMemoryDatabase());
    let checked = 0;
    for (const c of cases())
      for (const pinned of [undefined, ...ACCOUNTS])
        for (const flagship of [null, "a"]) {
          const selector = new AccountSelector({
            pool: selectorPool(c, pinned),
            quota: { latest: () => codexSnapshot(c) },
            flagshipAccountId: () => flagship,
            decisions,
            projectOf: (taskId) => WORK.find((work) => work.task === taskId)?.project ?? null,
          });
          for (const { task, project } of WORK) {
            const context = describeCase(c, `pin:${pinned} firstmate:${flagship} ${task}`);
            const spawn = (await selector.pickForSpawn(task, "openai-codex")).accountId;
            if (spawn !== undefined)
              expect(mayServe(c.useOn[spawn], project), `spawn ${spawn} ${context}`).toBe(true);
            for (const from of ACCOUNTS) {
              const resumed = (await selector.reselectForResume(task, from)).accountId;
              if (resumed !== undefined)
                expect(mayServe(c.useOn[resumed], project), `resume ${resumed} ${context}`).toBe(
                  true,
                );
              const moved = selector.runOutTarget(
                "openai-codex",
                from,
                undefined,
                () => false,
                project,
              );
              if (moved !== undefined)
                expect(mayServe(c.useOn[moved], project), `run-out ${moved} ${context}`).toBe(true);
              const offered = selector.roomElsewhere("openai-codex", from, project);
              if (offered !== undefined)
                expect(mayServe(c.useOn[offered], project), `card ${offered} ${context}`).toBe(
                  true,
                );
            }
            checked += 1;
          }
        }
    expect(checked).toBe(64 * 27 * 4 * 2 * 3);
  }, 300_000);

  it("keeps a task on a computer that runs work to the accounts there its project allows", () => {
    const NOW = Date.parse("2026-12-03T12:00:00Z");
    const OPUS = { provider: "anthropic-claude", id: "claude-opus-5-5" };
    const claude = (id: string, useOn: readonly string[] | undefined): AccountView => ({
      id,
      providerId: "anthropic-claude",
      kind: "subscription_oauth",
      label: id,
      enabled: true,
      connected: true,
      pinned: false,
      createdAt: 1,
      claudeLogin: "own-folder",
      ...(useOn ? { useOn: [...useOn] } : {}),
    });
    let checked = 0;
    for (const c of cases()) {
      const signIns: ComputerSignIns = {
        providers: [],
        accounts: ACCOUNTS.map((id) => claude(id, c.useOn[id])),
        quota: {
          generatedAt: new Date(NOW).toISOString(),
          fetchedAt: NOW,
          providers: ACCOUNTS.map((id) => ({
            provider: "claude",
            label: "Claude",
            accountId: id,
            status: "ok" as const,
            stale: false,
            windows: [
              {
                id: "five_hour",
                label: "5h",
                percentRemaining: c.percent[id] ?? 0,
                resetsAtMs: NOW + 3_600_000,
                windowSeconds: 5 * 3600,
              },
            ],
          })),
        },
        served: ACCOUNTS.map((accountId) => ({ accountId, models: [OPUS] })),
      };
      for (const { project } of WORK) {
        const context = describeCase(c, `project:${project}`);
        const picked = actualComputerPool(
          "Mac mini",
          usedThere(signIns, project),
          [{ ...OPUS, name: "Claude Opus 5.5" }],
          NOW,
        )?.modelAccounts.get(`${OPUS.provider}/${OPUS.id}`);
        if (picked !== undefined)
          expect(mayServe(c.useOn[picked], project), `pick ${picked} ${context}`).toBe(true);
        for (const from of ACCOUNTS) {
          const moved = runOutThere(signIns, from, OPUS, NOW, project)?.id;
          if (moved !== undefined)
            expect(mayServe(c.useOn[moved], project), `run-out ${moved} ${context}`).toBe(true);
          const offered = roomThere(signIns, from, NOW, project)?.id;
          if (offered !== undefined)
            expect(mayServe(c.useOn[offered], project), `card ${offered} ${context}`).toBe(true);
          if (keepsThere(signIns, from, OPUS, project))
            expect(mayServe(c.useOn[from], project), `kept ${from} ${context}`).toBe(true);
        }
        checked += 1;
      }
    }
    expect(checked).toBe(64 * 27 * 3);
  });

  it("never seats the first mate by itself on an account limited to some projects, and keeps the captain's pick", () => {
    let checked = 0;
    for (const c of cases())
      for (const picked of [null, ...ACCOUNTS]) {
        let saved: string | null = picked;
        const accounts = ACCOUNTS.map((id) => ({
          id,
          providerId: "openai-codex",
          label: id,
          enabled: true,
        }));
        const vault: FlagshipVaultView = {
          list: () => accounts,
          get: (accountId) => accounts.find((account) => account.id === accountId),
          connectedSync: () => true,
          servesSync: () => true,
          withheldReason: () => undefined,
          withheldDetail: () => undefined,
          limitedToSync: (accountId) => c.useOn[accountId],
          // A spent allowance stands on an account read at 0%, as `AccountVault.noteReading` holds it.
          cutOff: (accountId) =>
            c.percent[accountId] === 0 ? { class: "no_headroom" as const } : undefined,
          tryAgain: () => false,
          runtimeFor: async () => ({}) as ModelRuntime,
          binding: () => ({ via: "pi-runtime" }),
        };
        const seat = new Flagship({
          vault,
          settings: {
            getFirstmateAccount: () => saved,
            setFirstmateAccount: (accountId) => {
              saved = accountId;
            },
          },
          quota: { latest: () => codexSnapshot(c) },
          baseRuntime: {} as ModelRuntime,
        });
        const context = describeCase(c, `pick:${picked}`);
        const derived = seat.deriveForProvider("openai-codex");
        if (derived !== undefined)
          expect(c.useOn[derived], `derived ${derived} ${context}`).toBeUndefined();
        for (const from of ACCOUNTS) {
          const sibling = seat.sibling(from)?.id;
          if (sibling !== undefined)
            expect(c.useOn[sibling], `sibling ${sibling} ${context}`).toBeUndefined();
        }
        const bound = seat.resolveAccountId("openai-codex");
        if (picked !== null) expect(bound, `the captain's pick ${context}`).toBe(picked);
        else if (bound !== undefined)
          expect(c.useOn[bound], `bound by itself ${bound} ${context}`).toBeUndefined();
        checked += 1;
      }
    expect(checked).toBe(64 * 27 * 4);
  });
});

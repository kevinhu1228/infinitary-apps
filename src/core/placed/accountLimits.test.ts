import { describe, expect, it } from "vitest";
import { accountLimits } from "./accountLimits";
import { accountKey } from "./placedAccounts";

/**
 * The captain's account Use on ask (docs/subscriptions-tab.md, "Use on"),
 * read where a start decides whether to say its Use on wait: only when Use
 * on alone leaves a provider no account, never while an allowed account of
 * that provider exists, spent or not.
 */

const CLAUDE = "anthropic-claude";
const CODEX = "openai-codex";

describe("which providers Use on alone leaves a project no account", () => {
  it("names a provider only while every account of it that is on leaves the project out, here or on a computer", () => {
    const home = [
      { id: "acct_work", providerId: CLAUDE, enabled: true, useOn: ["proj-acme"] },
      { id: "acct_personal", providerId: CLAUDE, enabled: true, useOn: ["proj-blog"] },
      { id: "acct_codex", providerId: CODEX, enabled: true },
    ];
    const mini = [{ id: "acct_seat", providerId: CLAUDE, enabled: true, useOn: ["proj-acme"] }];
    const limits = accountLimits({
      home: () => home,
      there: (deviceId) => (deviceId === "mini" ? mini : undefined),
    });
    expect(limits.blocked(null, "proj-web")).toEqual([CLAUDE]);
    expect(limits.blocked(null, "proj-acme")).toEqual([]);
    // Work tied to no project: only an account on All projects serves it.
    expect(limits.blocked(null, null)).toEqual([CLAUDE]);
    expect(limits.blocked("mini", "proj-blog")).toEqual([CLAUDE]);
    expect(limits.blocked("mini", "proj-acme")).toEqual([]);
    // A computer that has not said its accounts yet blocks nothing.
    expect(limits.blocked("studio", "proj-web")).toEqual([]);
    expect(limits.allows(accountKey("mini", "acct_seat"), "proj-blog")).toBe(false);
    expect(limits.allows("acct_personal", "proj-blog")).toBe(true);
  });

  it("names no provider while an allowed account of it is on, nor one with no account on", () => {
    const home = [
      { id: "acct_work", providerId: CLAUDE, enabled: false, useOn: ["proj-acme"] },
      { id: "acct_spent", providerId: CLAUDE, enabled: true },
    ];
    const limits = accountLimits({ home: () => home, there: () => undefined });
    expect(limits.blocked(null, "proj-web")).toEqual([]);
    home[1] = { id: "acct_spent", providerId: CLAUDE, enabled: false };
    expect(limits.blocked(null, "proj-web")).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { accountLimits } from "./accountLimits";
import { accountKey } from "./placedAccounts";

/**
 * The captain's account Use on ask (docs/subscriptions-tab.md, "Use on"),
 * read where a start decides whether to say its Use on wait: a provider is
 * blocked only when Use on alone leaves it no account, and allowed while an
 * account of it that is on takes the project, spent or not.
 */

const CLAUDE = "anthropic-claude";
const CODEX = "openai-codex";

describe("which providers Use on leaves a project, and which it blocks", () => {
  it("blocks a provider only while every account of it that is on leaves the project out, here or on a computer", () => {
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
    expect(limits.providers(null, "proj-web")).toEqual({ blocked: [CLAUDE], allowed: [CODEX] });
    expect(limits.providers(null, "proj-acme")).toEqual({ blocked: [], allowed: [CLAUDE, CODEX] });
    // Work tied to no project: only an account on All projects serves it.
    expect(limits.providers(null, null)).toEqual({ blocked: [CLAUDE], allowed: [CODEX] });
    expect(limits.providers("mini", "proj-blog")).toEqual({ blocked: [CLAUDE], allowed: [] });
    expect(limits.providers("mini", "proj-acme")).toEqual({ blocked: [], allowed: [CLAUDE] });
    // A computer that has not said its accounts yet blocks nothing.
    expect(limits.providers("studio", "proj-web")).toEqual({ blocked: [], allowed: [] });
    expect(limits.allows(accountKey("mini", "acct_seat"), "proj-blog")).toBe(false);
    expect(limits.allows("acct_personal", "proj-blog")).toBe(true);
  });

  it("blocks no provider while an allowed account of it is on, nor one with no account on", () => {
    const home = [
      { id: "acct_work", providerId: CLAUDE, enabled: false, useOn: ["proj-acme"] },
      { id: "acct_spent", providerId: CLAUDE, enabled: true },
    ];
    const limits = accountLimits({ home: () => home, there: () => undefined });
    expect(limits.providers(null, "proj-web")).toEqual({ blocked: [], allowed: [CLAUDE] });
    home[1] = { id: "acct_spent", providerId: CLAUDE, enabled: false };
    expect(limits.providers(null, "proj-web")).toEqual({ blocked: [], allowed: [] });
  });
});

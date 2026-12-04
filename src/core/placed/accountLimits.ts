import { usedOn } from "@shared/accountUseOn";
import { parseAccountKey } from "./placedAccounts";

/** An account as its Use on is read wherever it is: its provider, whether it is on, its Use on. */
type UseOnRow = { id: string; providerId: string; enabled: boolean; useOn?: readonly string[] };

/** Providers by what Use on leaves a project (`accountLimits.providers`). */
export type ProviderLimits = { blocked: string[]; allowed: string[] };

/**
 * Use on (docs/subscriptions-tab.md, "Use on") read on this Mac's accounts or
 * a computer's own, from what that computer last said: the one place that
 * tells the two apart, so the rule that reads it asks the same question of
 * every computer.
 */
export function accountLimits(options: {
  /** This Mac's accounts. */
  home: () => readonly UseOnRow[];
  /** A computer's own accounts, as it last said them; undefined before it said any. */
  there: (deviceId: string) => readonly UseOnRow[] | undefined;
}) {
  const rowsOn = (machine: string | null) =>
    machine === null ? options.home() : (options.there(machine) ?? []);
  return {
    /**
     * Whether the account allows `project`: one of this Mac's by its id, or a
     * computer's by its key (`accountKey`). An account that computer no
     * longer lists allows nothing.
     */
    allows(account: string, project: string | null): boolean {
      const key = parseAccountKey(account);
      const row = rowsOn(key?.deviceId ?? null).find(
        (entry) => entry.id === (key?.accountId ?? account),
      );
      return row === undefined ? key === undefined : usedOn(row.useOn, project);
    },
    /**
     * The providers on `machine` (null for this Mac) by what Use on leaves
     * `project`: `blocked`, each with an account that is on and every such
     * account leaving the project out; `allowed`, each with an account that
     * is on and allows it, spent or not. A provider with no account on is in
     * neither.
     */
    providers(machine: string | null, project: string | null): ProviderLimits {
      const on = rowsOn(machine).filter((row) => row.enabled);
      const allowed = new Set(
        on.filter((row) => usedOn(row.useOn, project)).map((row) => row.providerId),
      );
      const blocked = new Set(on.map((row) => row.providerId).filter((id) => !allowed.has(id)));
      return { blocked: [...blocked], allowed: [...allowed] };
    },
  };
}

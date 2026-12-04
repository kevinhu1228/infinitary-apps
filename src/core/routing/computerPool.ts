import { type AccountView, standingCutOff } from "@shared/accounts";
import { usedOn } from "@shared/accountUseOn";
import { isCustomApiProvider } from "@shared/customApi";
import type { ReasoningCapabilities } from "@shared/modelSlots";
import { servedModelKey } from "@shared/quota";
import { type ComputerSignIns, type DeviceSignIns, signInPlace } from "@shared/signIns";
import { type QuotaCatalogModel, quotaEntryForPiProvider } from "../quota/auth";
import { buildModelsCatalog, effectiveFromProvider } from "../quota/catalog";
import type { RoutingPool } from "./router";

/**
 * What a computer that runs work can serve a task, from what it last said
 * of its own sign-ins (docs/helper.md, "Its own sign-ins"): the routing pool
 * a task that runs there is routed among, and the account there that serves
 * each provider and each model. Nothing of this Mac's sign-ins enters it.
 * This file only shapes the pool; which account serves is the one rule
 * every computer's accounts are chosen by (`PoolChoice`, docs/quota.md
 * "Which account serves").
 */
export type ComputerPool = RoutingPool & {
  /** The account there a pick takes for each provider, by provider id. */
  accounts: ReadonlyMap<string, string>;
  /**
   * The account there a pick takes for each model it lists, by
   * provider/id. A model no account there serves now has none, so its
   * provider's account ranks it. Absent for a computer too old to list
   * what it serves.
   */
  modelAccounts?: ReadonlyMap<string, string>;
  /**
   * Every account there that serves each model, by provider/id: each one
   * that lists it. Absent for a computer too old to list what it serves.
   */
  servedBy?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * The same pool with each model's account chosen again, passing over the
   * accounts `passing` names for a model (one that already failed to open
   * it), so a preview and its binding name the same account.
   */
  passingOver?: (passing: (key: string, account: string) => boolean) => ComputerPool;
  /** Whether an account there serves the model now, as a pick reads it (`AccountSelector.servesNow`). */
  servesNow?: (account: string | undefined, model: { provider: string; id: string }) => boolean;
};

/**
 * A computer's pool as the crew reads it (`CrewMachines.served`): it can
 * always choose again past a failed open and say whether an account serves
 * now, so a reroute there is never judged against a pool that cannot.
 */
export type ServedPool = ComputerPool & Required<Pick<ComputerPool, "passingOver" | "servesNow">>;

/**
 * How a computer's pool binds its accounts, from the one account rule
 * (`choiceThere`): whether an account serves at all, so its provider's
 * models are offered, and the account a pick takes for a provider or for
 * one model there.
 */
export function servingNow(
  pool: ComputerPool,
  nowMs: number,
  passing: (key: string, account: string) => boolean,
): ComputerPool {
  const { servedBy, modelAccounts } = pool;
  if (!servedBy || !modelAccounts) return pool;
  const ranked = new Map<string, string>();
  for (const [key, accounts] of servedBy) {
    const slash = key.indexOf("/");
    const model = { provider: key.slice(0, slash), id: key.slice(slash + 1) };
    const pinned = modelAccounts.get(key);
    const account = [...(pinned !== undefined ? [pinned] : []), ...accounts].find(
      (each) => !passing(key, each) && servesOnComputer(pool, each, model, nowMs),
    );
    if (account !== undefined) ranked.set(key, account);
  }
  return { ...pool, modelAccounts: ranked };
}

/**
 * The accounts a computer listed, in the order a task there takes them, as
 * this Mac ranks its own (docs/quota.md; docs/claude-client.md, "Moving work
 * between Claude accounts"): the pin first, then the allowance band and the
 * spend priority of that computer's own reading. The first mate never runs
 * there, so no account is kept for it, and a computer says nothing of when
 * it last picked each account, so equal ranks keep the order it listed.
 */
function rankedThere(
  accounts: readonly AccountView[],
  readings: ComputerSignIns["quota"] | undefined,
  nowMs: number,
): AccountView[] {
  const facts = new Map(
    accounts.map((account) => {
      const quotaId = quotaEntryForPiProvider(account.providerId)?.quotaId;
      const reading = readings?.providers.find(
        (row) => row.accountId === account.id && row.provider === quotaId,
      );
      return [account.id, effectiveFromProvider(reading, nowMs)] as const;
    }),
  );
  return [...accounts].sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      compareBandRank(facts.get(a.id) ?? {}, facts.get(b.id) ?? {}),
  );
}

/**
 * Whether an account a computer listed can serve a task there: enabled,
 * signed in, needing no new sign-in, and withheld by nothing there (no
 * Claude Code, one too old, or a typed cut-off standing on it - a lost
 * sign-in, a refusal, or a spent allowance until its reset). A cut-off is
 * skipped as this Mac skips its own (docs/quota.md, "The cut-off on the
 * account"), so a task goes to another sign-in there, or waits for this one.
 */
function servesThere(account: AccountView, nowMs: number): boolean {
  return !withheldThere(account) && standingCutOff(account, nowMs) === undefined;
}

/**
 * Whether a conversation that ran on `accountId` there resumes on it again
 * on `model` (docs/claude-client.md, "Moving work between Claude accounts";
 * docs/helper.md, "Its own sign-ins"): as a resume here keeps a healthy
 * account, one still listed for the model's provider, enabled, signed in,
 * withheld by nothing but a cut-off, still listing the model and whose Use
 * on still allows the task's `project` is kept, so
 * a resume never changes account by itself; a spent allowance's tasks move
 * only through the run-out move (`claudeRunOutTargetThere`). The
 * computer's own list is read, not the pool's, which leaves out an account
 * a cut-off withholds; an account that lists no models (a computer on
 * protocol 2.6.0 through 8.1.0) serves its provider's catalog
 * (`catalogWhereUnlisted`).
 */
export function keepsThere(
  signIns: ComputerSignIns | null | undefined,
  accountId: string,
  model: { provider: string; id: string },
  project: string | null,
): boolean {
  const account = signIns?.accounts.find((row) => row.id === accountId);
  if (!account || account.providerId !== model.provider || withheldThere(account)) return false;
  if (!usedOn(account.useOn, project)) return false;
  if (!signIns?.served) return true;
  const listed = signIns.served.find((row) => row.accountId === accountId)?.models;
  return (
    listed !== undefined &&
    (listed.length === 0 ||
      listed.some((each) => each.provider === model.provider && each.id === model.id))
  );
}

/**
 * The account there that work on `fromId` moves to by itself once that one
 * ran out, as this Mac's `AccountSelector.runOutTarget` picks among its own
 * (docs/claude-client.md, "On a computer that runs work"): another account
 * of that computer's own that serves now, keeps `model` for the work's
 * `project` (`keepsThere`) and has allowance left in that computer's
 * reading; ranked by room alone (`compareRunOutRoom`), never by the pin or
 * spend priority. The switch card reads `roomThere` instead.
 */
export function runOutThere(
  signIns: ComputerSignIns | null | undefined,
  fromId: string,
  model: { provider: string; id: string },
  nowMs: number,
  project: string | null,
): AccountView | undefined {
  const from = signIns?.accounts.find((row) => row.id === fromId);
  if (!signIns || !from) return undefined;
  const quotaId = quotaEntryForPiProvider(from.providerId)?.quotaId;
  const open = signIns.accounts.flatMap((account) => {
    if (account.id === fromId || account.providerId !== from.providerId) return [];
    if (!servesThere(account, nowMs) || !keepsThere(signIns, account.id, model, project)) return [];
    const reading = signIns.quota?.providers.find(
      (row) => row.accountId === account.id && row.provider === quotaId,
    );
    const effective = effectiveFromProvider(reading, nowMs, model.id);
    return allowanceSpent(effective) ? [] : [{ account, ...effective }];
  });
  return open.sort(compareRunOutRoom)[0]?.account;
}

/**
 * Where `project`'s work waiting on a spent account on a computer could go
 * there now (docs/claude-client.md, "Moving work between Claude accounts"):
 * another account there of the same provider whose Use on allows the
 * project, that serves and has allowance left, ranked as a task there takes
 * them (`rankedThere`).
 */
export function roomThere(
  signIns: ComputerSignIns | null | undefined,
  fromId: string,
  nowMs: number,
  project: string | null,
): AccountView | undefined {
  const from = signIns?.accounts.find((row) => row.id === fromId);
  if (!signIns || !from) return undefined;
  const quotaId = quotaEntryForPiProvider(from.providerId)?.quotaId;
  const open = signIns.accounts.filter((account) => {
    if (account.id === fromId || account.providerId !== from.providerId) return false;
    if (!usedOn(account.useOn, project) || !servesThere(account, nowMs)) return false;
    const reading = signIns.quota?.providers.find(
      (row) => row.accountId === account.id && row.provider === quotaId,
    );
    return !allowanceSpent(effectiveFromProvider(reading, nowMs));
  });
  return rankedThere(open, signIns.quota, nowMs)[0];
}

/**
 * A computer's sign-ins as `project`'s work there reads them (Use on,
 * `usedOn`): an account whose Use on leaves the project out is left out,
 * with what it serves. When that leaves no account of a provider there, the
 * task routes as on a computer with none of that provider.
 */
export function usedThere(
  signIns: ComputerSignIns | null,
  project: string | null,
): ComputerSignIns | null {
  if (!signIns) return signIns;
  const out = new Set(
    signIns.accounts
      .filter((account) => !usedOn(account.useOn, project))
      .map((account) => account.id),
  );
  if (out.size === 0) return signIns;
  return {
    ...signIns,
    accounts: signIns.accounts.filter((account) => !out.has(account.id)),
    ...(signIns.served ? { served: signIns.served.filter((row) => !out.has(row.accountId)) } : {}),
  };
}

/** Whether an account a computer listed serves nothing for a reason other than a cut-off. */
function withheldThere(account: AccountView): boolean {
  return !(
    account.enabled &&
    account.connected &&
    account.needsReauth !== true &&
    account.detail === undefined
  );
}

/**
 * The account a cut-off alone keeps from serving a task there, when nothing
 * else there serves: a task for that computer waits for it, as a task on a
 * cut-off account here does, rather than failing to start. Undefined when
 * something there serves, or nothing would serve even without a cut-off.
 */
export function heldThere(
  signIns: ComputerSignIns | null | undefined,
  nowMs: number,
): AccountView | undefined {
  const accounts = signIns?.accounts ?? [];
  if (accounts.some((account) => servesThere(account, nowMs))) return undefined;
  return accounts.find(
    (account) => !withheldThere(account) && standingCutOff(account, nowMs) !== undefined,
  );
}

/**
 * The pool, built from the computer's word and this Mac's provider-wide
 * catalog (`models`, which needs no sign-in to list): every catalog model
 * of a provider the computer holds an account that serves, with that
 * computer's own reading of the allowance, so a spent subscription there is
 * skipped and one with allowance to spare there is spent first. A computer
 * that has said nothing serves nothing.
 */
/**
 * Models a computer serves that this Mac's board should list, tagged with
 * that computer: its checked custom models, and models of a provider this
 * Mac's catalog does not list. Slot keys stay provider/id, so a custom id
 * minted there never collides with one minted here.
 */
export function computerBoardModels(
  devices: readonly DeviceSignIns[],
  catalogProviders: ReadonlySet<string>,
): {
  accountId: string;
  accountLabel: string;
  providerId: string;
  place: string;
  models: {
    provider: string;
    id: string;
    name?: string;
    reasoningCapabilities?: ReasoningCapabilities;
  }[];
}[] {
  const rows: {
    accountId: string;
    accountLabel: string;
    providerId: string;
    place: string;
    models: {
      provider: string;
      id: string;
      name?: string;
      reasoningCapabilities?: ReasoningCapabilities;
    }[];
  }[] = [];
  for (const device of devices) {
    const signIns = device.signIns;
    if (!signIns) continue;
    const place = signInPlace(device).who;
    for (const view of signIns.custom ?? []) {
      const account = signIns.accounts.find((row) => row.id === view.accountId);
      if (!account || !view.enabled || !isCustomApiProvider(account.providerId)) continue;
      const models = view.models
        .filter((model) => model.checked)
        .map((model) => ({
          provider: account.providerId,
          id: model.id,
          reasoningCapabilities: signIns.served
            ?.find((row) => row.accountId === account.id)
            ?.models.find((row) => row.provider === account.providerId && row.id === model.id)
            ?.reasoningCapabilities,
        }));
      if (models.length === 0) continue;
      rows.push({
        accountId: `${device.deviceId}:${account.id}`,
        accountLabel: view.label,
        providerId: account.providerId,
        place,
        models,
      });
    }
    for (const served of signIns.served ?? []) {
      const account = signIns.accounts.find((row) => row.id === served.accountId);
      if (!account || isCustomApiProvider(account.providerId)) continue;
      const models = served.models
        .filter((model) => !catalogProviders.has(model.provider))
        .map((model) => {
          const { speeds, speedsUntil, ...rest } = model;
          return {
            ...rest,
            ...(speeds && speedsUntil !== undefined && speedsUntil > Date.now() ? { speeds } : {}),
          };
        });
      if (models.length === 0) continue;
      rows.push({
        accountId: `${device.deviceId}:${account.id}`,
        accountLabel: account.label,
        providerId: account.providerId,
        place,
        models,
      });
    }
  }
  return rows;
}

export function computerPool(
  who: string,
  signIns: ComputerSignIns | null | undefined,
  models: readonly QuotaCatalogModel[],
  nowMs: number,
  choice: PoolChoice,
): ComputerPool {
  const accounts = new Map<string, string>();
  const serving = signIns?.accounts.filter((account) => choice.serves(account)) ?? [];
  // A provider whose serving accounts a pick passes over (all spent, say)
  // still ranks by one of them, the pin first, so routing reads its spent
  // allowance and holds the work rather than losing the provider.
  const fallback = [...serving].sort((a, b) => Number(b.pinned) - Number(a.pinned));
  for (const account of fallback)
    if (!accounts.has(account.providerId))
      accounts.set(account.providerId, choice.account(account.providerId) ?? account.id);
  const catalogProviders = new Set(models.map((model) => model.provider));
  const extra: QuotaCatalogModel[] = [];
  const seen = new Set(
    models
      .filter((model) => accounts.has(model.provider))
      .map((model) => `${model.provider}/${model.id}`),
  );
  const add = (provider: string, id: string, name = id) => {
    const key = `${provider}/${id}`;
    if (seen.has(key) || !accounts.has(provider)) return;
    seen.add(key);
    extra.push({ provider, id, name });
  };
  // Checked custom models are this computer's own. The home catalog lists none.
  for (const view of signIns?.custom ?? []) {
    const account = signIns?.accounts.find((row) => row.id === view.accountId);
    if (!account || !choice.serves(account) || !view.enabled) continue;
    if (!isCustomApiProvider(account.providerId)) continue;
    for (const model of view.models) if (model.checked) add(account.providerId, model.id);
  }
  // A provider this Mac's catalog lacks (OpenRouter) takes the computer's own list.
  for (const row of signIns?.served ?? []) {
    const account = signIns?.accounts.find((entry) => entry.id === row.accountId);
    if (!account || !choice.serves(account)) continue;
    for (const model of row.models) {
      if (catalogProviders.has(model.provider) || isCustomApiProvider(model.provider)) continue;
      add(model.provider, model.id, model.name ?? model.id);
    }
  }
  const offered = [...models.filter((model) => accounts.has(model.provider)), ...extra];
  const quota = signIns?.quota;
  const catalog = buildModelsCatalog(
    offered,
    quota?.providers ?? [],
    quota?.generatedAt ?? new Date(nowMs).toISOString(),
    nowMs,
  ).models;
  const providers = [...accounts.keys()];
  const count = `${offered.length} ${offered.length === 1 ? "model" : "models"}`;
  return {
    available: offered.map((model) => ({ provider: model.provider, id: model.id })),
    catalog,
    readings: quota?.providers,
    accounts,
    place: who,
    note: `${who}'s own sign-ins (${providers.length > 0 ? providers.join(", ") : "none"}): ${count}`,
    unowned: extra
      .filter((model) => !isCustomApiProvider(model.provider))
      .map(({ provider, id }) => ({ provider, id })),
  };
}

/**
 * What a computer says each account serves, with this Mac's catalog for the
 * provider of an account that lists no models: one on protocol 2.6.0
 * through 8.1.0 lists none for its Claude account, so a task set to run
 * there takes that provider's catalog for it, as it did before it routed
 * among the computer's own lists. Automatic placement never fills one in.
 */
export function catalogWhereUnlisted(
  signIns: ComputerSignIns | null,
  models: readonly QuotaCatalogModel[],
): ComputerSignIns | null {
  if (!signIns?.served?.some((row) => row.models.length === 0)) return signIns;
  return {
    ...signIns,
    served: signIns.served.map((row) => {
      if (row.models.length > 0) return row;
      const providerId = signIns.accounts.find(
        (account) => account.id === row.accountId,
      )?.providerId;
      return { ...row, models: models.filter((model) => model.provider === providerId) };
    }),
  };
}

/** Automatic placement never expands a sign-in into the home's provider catalog. */
export function actualComputerPool(
  who: string,
  signIns: ComputerSignIns | null,
  models: readonly QuotaCatalogModel[],
  nowMs: number,
  choice: PoolChoice,
):
  | (ComputerPool & {
      modelAccounts: ReadonlyMap<string, string>;
      servedBy: ReadonlyMap<string, ReadonlySet<string>>;
    })
  | null {
  if (!signIns?.served) return null;
  const serving = new Set(
    signIns.accounts.filter((account) => choice.serves(account)).map((account) => account.id),
  );
  const actual = new Map(
    signIns.served
      .filter((row) => serving.has(row.accountId))
      .flatMap((row) =>
        row.models.map((model) => [`${model.provider}/${model.id}`, model] as const),
      ),
  );
  const described = models.filter((model) => actual.has(`${model.provider}/${model.id}`));
  const servedBy = new Map<string, Set<string>>();
  for (const row of signIns.served)
    if (serving.has(row.accountId))
      for (const model of row.models) {
        const key = `${model.provider}/${model.id}`;
        servedBy.set(key, (servedBy.get(key) ?? new Set()).add(row.accountId));
      }
  const modelAccounts = new Map<string, string>();
  for (const key of servedBy.keys()) {
    const slash = key.indexOf("/");
    const account = choice.account(key.slice(0, slash), key.slice(slash + 1));
    if (account !== undefined) modelAccounts.set(key, account);
  }
  // computerPool's catalog expansion is safe with exactly this computer's identities.
  const pool = computerPool(who, signIns, described, nowMs, choice);
  return {
    ...pool,
    modelAccounts,
    servedBy,
    available: pool.available.filter((model) => actual.has(`${model.provider}/${model.id}`)),
    // The catalog names a provider by its allowance id (claude, codex, grok), as routing reads it.
    catalog: pool.catalog.filter((model) => actual.has(servedModelKey(model))),
  };
}

/**
 * The real routing stack the crew harness's model-move tests share: real
 * ModelSlots and Router over stand-in sign-ins, so taking a model off its
 * levels is the same `setSlotMembership` call the Models board makes
 * (docs/routing.md, "A model that left every level").
 */
import type { QuotaService } from "@core/quota/quotaService";
import { ModelSlots } from "@core/routing/modelSlots";
import { Router } from "@core/routing/router";
import type { openInMemoryDatabase } from "@core/storage/db";
import { DecisionStore } from "@core/storage/decisionStore";
import { SettingsStore } from "@core/storage/settingsStore";
import { offeringKey, SLOTS } from "@shared/modelSlots";
import { expect } from "vitest";
import { type fakeCrewmate, intentOf, type setup, tick } from "./crewHarness";

type Harness = ReturnType<typeof setup>;

export const sol = { provider: "openai-codex", id: "gpt-6.1-sol" };
export const terra = { provider: "openai-codex", id: "gpt-6.1-terra" };
export const luna = { provider: "openai-codex", id: "gpt-6.1-luna" };

export type Ref = { provider: string; id: string };

function signIns(models: Ref[]) {
  const providers = [...new Set(models.map((model) => model.provider))];
  return providers.map((providerId) => ({
    accountId:
      providerId === "anthropic-claude"
        ? "acct-claude"
        : providerId === "openai-codex"
          ? "acct-codex"
          : "acct-custom",
    accountLabel: "personal",
    providerId,
    models: models.filter((model) => model.provider === providerId),
  }));
}

/**
 * The real routing stack over sign-ins serving `models` (Sol and Terra on
 * one Codex sign-in unless given), seeded from the starter map. The Models
 * board offers `offered` - these and any a computer that runs work serves.
 */
export function realRouting(models: Ref[] = [sol, terra], offered: Ref[] = models) {
  let slots: ModelSlots | undefined;
  const make = (db: ReturnType<typeof openInMemoryDatabase>) => {
    const settings = new SettingsStore(db);
    slots = new ModelSlots({
      settings,
      accounts: () => signIns(offered),
      quotaModels: () => undefined,
    });
    // First activation: the starter map places Sol at high and Terra at medium.
    slots.reconcile();
    return new Router({
      decisions: new DecisionStore(db),
      settings,
      quota: {
        latestModels: () => ({
          generatedAt: "now",
          models: models.map((model) => ({
            provider:
              model.provider === "anthropic-claude"
                ? "claude"
                : model.provider === "openai-codex"
                  ? "codex"
                  : model.provider,
            id: model.id,
            label: model.id,
            effectivePercentRemaining: 80,
          })),
        }),
        latest: () => undefined,
      } as unknown as QuotaService,
      availableModels: () => models,
      slots,
    });
  };
  const board = () => {
    if (!slots) throw new Error("routing not built yet");
    return slots;
  };
  /** Settings → Intelligence → Models: `model` leaves every level. */
  const takeOffEveryLevel = (model: Ref) => {
    for (const slot of SLOTS) board().setSlotMembership(offeringKey(model), slot, false);
    expect(board().slotsOf(model)).toEqual([]);
  };
  /** Settings → Intelligence → Models: `model` takes high. */
  const placeHigh = (model: Ref) => board().setSlotMembership(offeringKey(model), "high", true);
  const takeSolOffEveryLevel = (to: Ref = terra) => {
    takeOffEveryLevel(sol);
    placeHigh(to);
  };
  return { make, takeSolOffEveryLevel, takeOffEveryLevel, placeHigh };
}

/** The timeline lines saying the task waits because no other model can take it. */
export function waitNotes(h: Harness, taskId: string): string[] {
  return h.tasks
    .timeline(taskId)
    .filter((entry) => entry.kind === "note" && entry.data && "modelWait" in entry.data)
    .map((entry) => entry.text);
}

/** Starts a task on Sol through the harness, ends its turn, and quits, for a relaunch to reopen. */
export async function startedOnSol(h: Harness, crewmate: ReturnType<typeof fakeCrewmate>) {
  const { taskId } = await h.supervisor.intake.commission({
    title: "Read the project",
    intent: intentOf("read the project and report"),
  });
  await tick();
  expect(h.specs[0]?.model).toEqual(sol);
  crewmate.finishPrompt();
  await tick();
  await h.supervisor.disposeAll();
  return taskId;
}

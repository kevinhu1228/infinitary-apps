import * as m from "@shared/i18n/messages.generated";
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { UseOnPanel } from "../../src/renderer/src/accounts/UseOnPanel";

// docs/keyboard.md, "A new feature": the account Use on checklist works from
// the keyboard alone. It opens with focus on its first choice, Selected
// projects and a project are picked by keys, Save sends that list, and
// Escape closes it unsaved with focus back on what opened it.

const PROJECTS = [
  { id: "proj-acme", name: "acme-api" },
  { id: "proj-web", name: "website" },
];

function Harness({ saves }: { saves: (string[] | null)[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" data-opener="" onClick={() => setOpen(true)}>
        Open
      </button>
      {open && (
        <UseOnPanel
          account="you@acme.example"
          useOn={undefined}
          offer={{
            projects: PROJECTS,
            onSave: async (projects) => {
              saves.push(projects);
            },
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

test("the Use on checklist takes focus, picks and saves by keys, and Escape gives focus back unsaved", async () => {
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  const saves: (string[] | null)[] = [];
  const opener = () => mount.querySelector<HTMLElement>("[data-opener]");
  const radio = (label: string) =>
    [...mount.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(
      (input) => input.parentElement?.textContent === label,
    );
  try {
    flushSync(() => root.render(<Harness saves={saves} />));

    // Escape closes it unsaved and focus returns to the opener.
    opener()?.focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => document.activeElement === radio(m.settingsSubscriptionsUseOnAll()))
      .toBe(true);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => mount.querySelector("[data-use-on]")).toBeNull();
    expect(document.activeElement).toBe(opener());
    expect(saves).toEqual([]);

    // Arrow to Selected projects, tick the first project, Save.
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => document.activeElement === radio(m.settingsSubscriptionsUseOnAll()))
      .toBe(true);
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => radio(m.settingsSubscriptionsUseOnSelected())?.checked).toBe(true);
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement?.parentElement?.textContent).toBe("acme-api");
    await userEvent.keyboard(" ");
    await userEvent.keyboard("{Tab}{Tab}");
    expect(document.activeElement?.textContent).toContain(m.settingsSubscriptionsUseOnSave());
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => saves).toEqual([["proj-acme"]]);
    await expect.poll(() => mount.querySelector("[data-use-on]")).toBeNull();
    expect(document.activeElement).toBe(opener());
  } finally {
    root.unmount();
    mount.remove();
  }
});

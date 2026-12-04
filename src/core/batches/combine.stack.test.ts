import { describe, expect, it, vi } from "vitest";
import { AT, change, host, PARSER, run } from "../../../tests/helpers/combineHost";
import { combine } from "./combine";

vi.mock("../utilityQos", async (original) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(original),
);
vi.setConfig({ testTimeout: 40_000 });

// Intent: the approved host-apply plan keeps only the child's work, credit and order across a pure parent replay.
describe("an approved child on an earlier parent", () => {
  it("composes every clean or changed parent with zero or one intervening member, with or without a child clash", async () => {
    const at = host();
    const main = run(at.work, "rev-parse", "origin/main");
    const retired = change(at, {
      taskId: "retired",
      title: "feat: add a legacy report",
      files: { "src/legacy.ts": "export const legacy = true;\n" },
      approvedAt: 1,
    });
    const original = change(at, { ...PARSER, from: retired.head });
    const csv = { "src/csv.ts": "export const csv = true;\n" };
    const own = change(at, {
      taskId: "csv",
      title: "feat: export CSV",
      author: "Grace Crew",
      from: original.head,
      approvedAt: 3000,
      files: csv,
    });
    const child = {
      ...own,
      base: original.branch,
      after: original.taskId,
      admission: { approval: "csv-click", base: original.head },
    };
    const third = change(at, {
      taskId: "download",
      title: "feat: download CSV",
      approvedAt: 4000,
      from: child.head,
      files: { "src/download.ts": "export const download = true;\n" },
    });
    const above = { ...third, base: child.branch, after: child.taskId };
    for (const clean of [false, true]) {
      const parent = change(
        at,
        clean
          ? PARSER
          : { ...PARSER, files: { "src/parser.ts": "export const parse = Date.parse;\n" } },
      );
      for (const between of [false, true])
        for (const clash of [false, true]) {
          const mid = change(at, {
            taskId: "report",
            title: "feat: export the report",
            approvedAt: 2000,
            files: clash
              ? { "src/csv.ts": "export const csv = false;\n" }
              : { "src/json.ts": "export const json = true;\n" },
          });
          const members = [parent, ...(between ? [mid] : [])];
          const combined = await combine({
            repoDir: at.home,
            defaultBranch: "main",
            at: AT,
            changes: [...members, child, above],
            stackReplay: () => ({
              original: { head: original.head, base: retired.head },
              steps: [{ head: parent.head, base: main }],
            }),
          });
          const accepted = clean && !(between && clash);
          expect(combined.members.map((m) => m.head)).toEqual(
            [...members, ...(accepted ? [child, above] : [])].map((c) => c.head),
          );
          const names = [
            "src/parser.ts",
            "src/report.ts",
            ...(between ? [clash ? "src/csv.ts" : "src/json.ts"] : []),
            ...(accepted ? ["src/csv.ts", "src/download.ts"] : []),
          ].sort();
          expect(run(at.home, "ls-tree", "-r", "--name-only", combined.head).split("\n")).toEqual(
            names,
          );
          if (clean && !between && !clash) {
            // A blob id and an unrelated commit are real objects but neither is the parent's admitted base.
            const unavailable = run(at.home, "rev-parse", `${child.head}:src/csv.ts`);
            for (const wrong of [unavailable, child.head]) {
              const refused = await combine({
                repoDir: at.home,
                defaultBranch: "main",
                at: AT,
                changes: [parent, child],
                stackReplay: () => ({
                  original: { head: original.head, base: wrong },
                  steps: [{ head: parent.head, base: main }],
                }),
              });
              expect(refused.members.map((c) => c.head)).toEqual([parent.head]);
            }
          }
          if (accepted) {
            const commit = combined.members.find((m) => m.head === child.head)?.commit ?? "";
            expect(run(at.home, "show", "--format=%an", "--name-only", commit)).toBe(
              "Grace Crew\n\nsrc/csv.ts",
            );
            expect(run(at.home, "show", `${commit}:src/csv.ts`)).toBe(csv["src/csv.ts"].trim());
            expect(run(at.home, "rev-parse", `${commit}^`)).toBe(
              combined.members[members.length - 1]?.commit,
            );
          } else {
            expect(combined.waiting?.map((c) => c.head)).toEqual([above.head]);
            expect(combined.leftOut.map((l) => l.ahead)).toEqual([clean ? mid.taskId : undefined]);
          }
          expect(run(at.bare, "rev-parse", child.branch)).toBe(own.head);
        }
    }
  });
});

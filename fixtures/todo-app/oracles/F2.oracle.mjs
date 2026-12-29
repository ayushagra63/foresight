// F2 "sort by priority then due date" (query-variant, p = 0.70).
import { assert, create, ids, patch } from "./lib.mjs";

export const prelude = {
  now: "2027-01-10T12:00:00Z",
  run: async (api) => {
    const t = async (title, priority, dueDate) => (await create(api, dueDate ? { title, priority, dueDate } : { title, priority })).id;
    const c = {
      p1: await t("low, no due", "low"),
      p2: await t("high, due late", "high", "2027-01-20T10:00Z"),
      p3: await t("medium, due early", "medium", "2027-01-12T10:00Z"),
      p4: await t("high, due mid", "high", "2027-01-15T10:00+02:00"), // 08:00Z
      p5: await t("medium, no due", "medium"),
      p6: await t("low, due soon", "low", "2027-01-11T00:00Z"),
      p7: await t("high, no due", "high"),
      p8: await t("medium, same due as p3", "medium", "2027-01-12T05:00-05:00"), // 10:00Z, ties p3
      p9: await t("high, done", "high", "2027-01-13T00:00Z"),
    };
    await patch(api, c.p9, { done: true });
    return c;
  },
};

export const check = {
  now: "2027-01-11T12:00:00Z",
  run: async (api, c) => {
    const byPriorityThenDue = [c.p9, c.p4, c.p2, c.p7, c.p3, c.p8, c.p5, c.p6, c.p1];
    assert.deepEqual(await ids(api, "sort=priority,due"), byPriorityThenDue,
      "sort=priority,due: high, medium, low; then due ascending; no due date last in its group; ties by id");
    assert.deepEqual(await ids(api, "done=false&sort=priority,due"), byPriorityThenDue.filter((i) => i !== c.p9), "combines with done=false");
    assert.deepEqual(await ids(api, "sort=priority"), [c.p2, c.p4, c.p7, c.p9, c.p3, c.p5, c.p8, c.p1, c.p6], "sort=priority alone: ties by id");
    const q = (await create(api, { title: "high, due first", priority: "high", dueDate: "2027-01-12T00:00Z" })).id;
    assert.deepEqual((await ids(api, "sort=priority,due")).slice(0, 2), [q, c.p9], "a todo created after the change sorts in");
    assert.deepEqual(await ids(api, "sort=due"), [c.p6, q, c.p3, c.p8, c.p9, c.p4, c.p2, c.p1, c.p5, c.p7], "sort=due is unchanged");
  },
};

// F5 "repeating todos" (extend-entity, p = 0.40).
// The next occurrence's due instant is observed through sort=due, between marker todos
// one minute either side, so the oracle never parses a design's dueDate format.
import { assert, create, get, list, patch, status } from "./lib.mjs";

export const prelude = {
  now: "2027-01-10T00:00:00Z",
  run: async (api) => {
    const m = async (title, dueDate) => (await create(api, { title, dueDate })).id;
    return {
      a1: await m("marker 08:59 on the 11th", "2027-01-11T08:59Z"),
      a2: await m("marker 09:01 on the 11th", "2027-01-11T09:01Z"),
      b1: await m("marker 16:59 on Feb 28", "2027-02-28T16:59Z"),
      b2: await m("marker 17:01 on Feb 28", "2027-02-28T17:01Z"),
      c1: await m("marker 06:59 on the 18th", "2027-01-18T06:59Z"),
      c2: await m("marker 07:01 on the 18th", "2027-01-18T07:01Z"),
      plain: (await create(api, { title: "plain, not repeating", dueDate: "2027-01-10T10:00Z" })).id,
    };
  },
};

export const check = {
  now: "2027-01-10T12:00:00Z",
  run: async (api, c) => {
    const daily = await create(api, { title: "water plants", dueDate: "2027-01-10T09:00Z", repeat: "daily" });
    assert.equal(daily.repeat, "daily", "the todo returns its repeat rule");
    const monthly = await create(api, { title: "pay card", dueDate: "2027-01-31T17:00Z", repeat: "monthly", priority: "high", tags: ["bills"] });
    const weekly = await create(api, { title: "team sync", dueDate: "2027-01-11T08:00+01:00", repeat: "weekly" }); // 07:00Z
    assert.equal((await get(api, c.plain)).repeat, null, "an existing todo does not repeat");

    status(await api.post("/todos", { title: "x", dueDate: "2027-01-10T09:00Z", repeat: "hourly" }), 400, "an unknown repeat rule");
    status(await api.post("/todos", { title: "x", repeat: "daily" }), 400, "repeat needs a due date");

    const before = (await list(api, "")).length;
    for (const t of [daily, monthly, weekly]) await patch(api, t.id, { done: true });
    await patch(api, c.plain, { done: true });
    const all = await list(api, "");
    assert.equal(all.length, before + 3, "completing each repeating todo creates exactly one next occurrence");

    const order = (await list(api, "done=false&sort=due")).map((t) => t.id);
    const next = (title) => {
      const found = all.filter((t) => t.title === title && t.done === false);
      assert.equal(found.length, 1, `one open "${title}"`);
      return found[0];
    };
    const between = (id, lo, hi, what) => {
      const i = order.indexOf(id);
      assert.ok(i > 0 && order[i - 1] === lo && order[i + 1] === hi, `${what}: expected between ${lo} and ${hi} in sort=due, got ${JSON.stringify(order)}`);
    };
    const d = next("water plants"), mo = next("pay card"), w = next("team sync");
    between(d.id, c.a1, c.a2, "daily: due one day later, same time");
    between(w.id, c.c1, c.c2, "weekly: due 7 days later, same time");
    between(mo.id, c.b1, c.b2, "monthly from Jan 31: Feb 28, same time (clamped to the month's end)");
    assert.equal(d.repeat, "daily");
    assert.equal(mo.repeat, "monthly");
    assert.equal(mo.priority, "high", "the next occurrence keeps the priority");
    assert.deepEqual(mo.tags, ["bills"], "the next occurrence keeps the tags");

    await patch(api, daily.id, { done: true });
    assert.equal((await list(api, "")).length, before + 3, "completing an already done todo creates nothing");
    await patch(api, d.id, { repeat: null });
    await patch(api, d.id, { done: true });
    assert.equal((await list(api, "")).length, before + 3, "repeat: null stops the series");
  },
};

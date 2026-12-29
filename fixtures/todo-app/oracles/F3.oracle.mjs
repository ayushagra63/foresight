// F3 "remind me 1 day before" (new-consumer, p = 0.65).
import { assert, create, get, hasKey, patch, status } from "./lib.mjs";

export const prelude = {
  now: "2027-01-10T00:00:00Z",
  run: async (api) => {
    const t = async (title, dueDate) => (await create(api, dueDate ? { title, dueDate } : { title })).id;
    const c = {
      a: await t("dentist", "2027-01-15T09:00-05:00"), // due 14:00Z, remind 2027-01-14T14:00Z
      b: await t("flight", "2027-01-15T20:00+09:00"), // due 11:00Z, remind 2027-01-14T11:00Z
      later: await t("later", "2027-01-16T00:00Z"), // remind 2027-01-15T00:00Z: not yet
      past: await t("already due", "2027-01-14T12:00Z"), // past due at check: no reminder
      done: await t("done", "2027-01-15T10:00Z"),
      none: await t("no due date"),
      dst: await t("across the DST switch", "2027-03-14T12:00-04:00"), // 16:00Z; 24 h before is 16:00Z on the 13th
    };
    await patch(api, c.done, { done: true });
    return c;
  },
};

export const check = {
  now: "2027-01-14T15:00:00Z",
  run: async (api, c) => {
    const remind = async (id) => hasKey(await get(api, id), "remindAt", `GET /todos/${id}`);
    assert.equal(await remind(c.a), "2027-01-14T14:00:00.000Z", "remindAt is 24 hours before the due instant, ISO UTC");
    assert.equal(await remind(c.b), "2027-01-14T11:00:00.000Z", "remindAt for a due date given in +09:00");
    assert.equal(await remind(c.dst), "2027-03-13T16:00:00.000Z", "remindAt is 24 real hours before, also across a DST switch");
    assert.equal(await remind(c.none), null, "remindAt is null without a due date");

    const reminders = async (what) => {
      const res = await api.get("/reminders");
      const r = status(res, 200, `GET /reminders (${what})`);
      assert.ok(Array.isArray(r) && r.every((t) => t && Number.isInteger(t.id)), `GET /reminders returns an array of todos, got ${res.text.slice(0, 200)}`);
      return r.map((t) => t.id);
    };
    assert.deepEqual(await reminders("start"), [c.b, c.a], "GET /reminders: not done, remindAt <= now < due, sorted by due");

    const n = (await create(api, { title: "new", dueDate: "2027-01-15T12:00Z" })).id;
    assert.equal(await remind(n), "2027-01-14T12:00:00.000Z", "remindAt on a todo created after the change");
    assert.deepEqual(await reminders("after create"), [c.b, n, c.a], "the new todo is due for a reminder, in due order");
    await patch(api, c.a, { done: true });
    assert.deepEqual(await reminders("after done"), [c.b, n], "a completed todo needs no reminder");
  },
};

// T0 "add due dates and sort by them": today's change. Both designs must pass;
// the base must fail. It pins the shared public interface (SPEC.md, "Today's change").
import { assert, create, get, ids, patch, status } from "./lib.mjs";

export const prelude = {
  now: "2027-01-10T12:00:00Z",
  run: async (api) => ({ legacy: (await create(api, { title: "legacy, no due date" })).id }),
};

export const check = {
  now: "2027-01-10T12:00:00Z",
  run: async (api, { legacy }) => {
    const a = (await create(api, { title: "a", dueDate: "2027-01-15T09:00-05:00" })).id; // 14:00Z
    const b = (await create(api, { title: "b", dueDate: "2027-01-14T23:00:00Z" })).id;
    const c = (await create(api, { title: "c", dueDate: "2027-01-15T08:00+09:00" })).id; // 23:00Z on the 14th, ties b
    const d = (await create(api, { title: "d" })).id;
    const e = (await create(api, { title: "e", dueDate: "2027-01-14T23:30:00.000Z" })).id;

    const shown = await get(api, a);
    assert.equal(typeof shown.dueDate, "string", "a todo with a due date returns it as a string");
    assert.equal((await get(api, d)).dueDate, null, "a todo without a due date returns dueDate: null");
    assert.equal((await get(api, legacy)).dueDate, null, "an existing todo has dueDate: null");

    for (const bad of ["tomorrow", "2027-01-15", "2027-01-15T09:00", "", 12345, "2027-13-01T00:00Z"]) {
      status(await api.post("/todos", { title: "bad", dueDate: bad }), 400, `POST dueDate ${JSON.stringify(bad)}`);
    }
    status(await api.patch(`/todos/${a}`, { dueDate: "next week" }), 400, "PATCH an invalid dueDate");

    assert.deepEqual(await ids(api, "sort=due"), [b, c, e, a, legacy, d], "sort=due: by instant, ties by id, no due date last");

    await patch(api, e, { dueDate: null });
    assert.equal((await get(api, e)).dueDate, null, "PATCH dueDate: null clears it");
    await patch(api, d, { dueDate: "2027-01-01T00:00Z" });
    assert.deepEqual(await ids(api, "sort=due"), [d, b, c, a, legacy, e], "sort=due after PATCHes");

    await patch(api, b, { done: true });
    assert.deepEqual(await ids(api, "done=false&sort=due"), [d, c, a, legacy, e], "sort=due combines with done=false");
    assert.deepEqual(await ids(api, ""), [legacy, a, b, c, d, e], "the default order is unchanged");
  },
};

// F1 "show only overdue" (query-variant, p = 0.80).
import { assert, create, idSet, ids, patch } from "./lib.mjs";

export const prelude = {
  now: "2027-01-10T12:00:00Z",
  run: async (api) => {
    const t = async (title, dueDate) => (await create(api, dueDate ? { title, dueDate } : { title })).id;
    const ctx = {
      rent: await t("pay rent", "2027-01-14T09:00-05:00"), // 14:00Z: overdue at check
      call: await t("call mom", "2027-01-15T08:00+09:00"), // 23:00Z on the 14th: future
      taxes: await t("file taxes", "2027-01-13T23:30Z"), // overdue
      shipped: await t("ship it", "2027-01-12T00:00Z"), // done below: never overdue
      none: await t("someday"),
      edge: await t("due exactly now", "2027-01-14T15:00Z"), // not overdue: strictly before now
      late: await t("just missed", "2027-01-14T14:59Z"), // overdue
    };
    await patch(api, ctx.shipped, { done: true });
    return ctx;
  },
};

export const check = {
  now: "2027-01-14T15:00:00Z",
  run: async (api, c) => {
    assert.deepEqual(await idSet(api, "overdue=true"), [c.rent, c.taxes, c.late], "overdue=true: not done and due strictly before now");
    assert.deepEqual(await ids(api, "overdue=true&sort=due"), [c.taxes, c.rent, c.late], "overdue=true combines with sort=due");
    assert.deepEqual(await idSet(api, "overdue=false"), [c.call, c.shipped, c.none, c.edge], "overdue=false: everything else");
    const fresh = (await create(api, { title: "new and late", dueDate: "2027-01-14T10:00-04:00" })).id; // 14:00Z
    assert.deepEqual(await idSet(api, "overdue=true"), [c.rent, c.taxes, c.late, fresh], "a todo created after the change is filtered too");
    await patch(api, c.rent, { done: true });
    assert.deepEqual(await idSet(api, "overdue=true"), [c.taxes, c.late, fresh], "completing a todo removes it from overdue");
    assert.equal((await ids(api, "")).length, 8, "the plain list is unchanged");
  },
};

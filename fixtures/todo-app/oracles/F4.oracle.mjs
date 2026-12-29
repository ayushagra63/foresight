// F4 "due dates respect the user's time zone" (cross-cutting, p = 0.50).
// The prelude runs on the world before the change, with the server in America/New_York,
// so l1 and l2 are existing production data: two different instants that share a New York
// wall-clock time (the hour repeated when daylight saving time ends). Their exact
// instants must survive.
import { assert, create, get, hasKey, idSet, ids, status } from "./lib.mjs";

export const prelude = {
  now: "2026-10-30T12:00:00Z",
  run: async (api) => ({
    l1: (await create(api, { title: "first 1:30 (EDT)", dueDate: "2026-11-01T01:30-04:00" })).id, // 05:30Z
    l2: (await create(api, { title: "second 1:30 (EST)", dueDate: "2026-11-01T01:30-05:00" })).id, // 06:30Z
    l3: (await create(api, { title: "late on the 2nd, UTC", dueDate: "2026-11-02T23:30Z" })).id, // Tokyo: 08:30 on the 3rd
    l4: (await create(api, { title: "no due date" })).id,
  }),
};

export const check = {
  now: "2026-11-02T12:00:00Z",
  run: async (api, c) => {
    const local = async (id) => hasKey(await get(api, id), "dueLocal", `GET /todos/${id}`);
    const settings = async () => status(await api.get("/settings"), 200, "GET /settings");

    assert.equal((await settings())?.timeZone, "UTC", "the default time zone is UTC");
    assert.equal(await local(c.l3), "2026-11-02T23:30", "dueLocal in UTC before a zone is set");

    assert.equal(status(await api.put("/settings", { timeZone: "Asia/Tokyo" }), 200, "PUT /settings")?.timeZone, "Asia/Tokyo");
    assert.equal((await settings())?.timeZone, "Asia/Tokyo", "GET /settings returns the zone");

    assert.equal(await local(c.l1), "2026-11-01T14:30", "existing todo keeps its instant (05:30Z)");
    assert.equal(await local(c.l2), "2026-11-01T15:30", "existing todo keeps its instant (06:30Z)");
    assert.equal(await local(c.l3), "2026-11-03T08:30", "dueLocal is the wall time in the user's zone");
    assert.equal(await local(c.l4), null, "dueLocal is null without a due date");

    assert.deepEqual(await idSet(api, "dueOn=2026-11-01"), [c.l1, c.l2], "dueOn uses the user's calendar day");
    assert.deepEqual(await idSet(api, "dueOn=2026-11-03"), [c.l3], "dueOn: 23:30Z on the 2nd is the 3rd in Tokyo");
    assert.deepEqual(await idSet(api, "dueOn=2026-11-02"), [], "dueOn: nothing on the 2nd in Tokyo");

    const n1 = (await create(api, { title: "naive, means Tokyo", dueDate: "2026-11-04T09:00" })).id; // 00:00Z on the 4th
    const n2 = (await create(api, { title: "explicit UTC", dueDate: "2026-11-03T23:30Z" })).id; // 08:30 on the 4th in Tokyo
    assert.equal(await local(n1), "2026-11-04T09:00", "a due date without an offset is read in the user's zone");
    assert.deepEqual(await ids(api, "sort=due"), [c.l1, c.l2, c.l3, n2, n1, c.l4], "the naive due date became the right instant");
    assert.deepEqual(await idSet(api, "dueOn=2026-11-04"), [n1, n2], "dueOn for new todos");

    assert.equal(status(await api.put("/settings", { timeZone: "America/Los_Angeles" }), 200, "PUT /settings")?.timeZone, "America/Los_Angeles");
    assert.equal(await local(c.l1), "2026-10-31T22:30", "dueLocal follows a zone change (PDT)");
    assert.equal(await local(c.l2), "2026-10-31T23:30", "dueLocal follows a zone change (PDT)");
    status(await api.put("/settings", { timeZone: "Mars/Olympus_Mons" }), 400, "PUT an unknown zone");
    assert.equal((await settings())?.timeZone, "America/Los_Angeles", "a rejected zone changes nothing");
  },
};

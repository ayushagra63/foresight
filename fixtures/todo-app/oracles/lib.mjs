// Helpers shared by the oracles. Hashed in docs/acceptance.sha256.
// Every helper asserts the shape it relies on, so a missing feature is an
// AssertionError (exit 1, red for the right reason) and never a TypeError.

import assert from "node:assert/strict";

export { assert };

export function status(res, want, what) {
  assert.equal(res.status, want, `${what}: expected HTTP ${want}, got ${res.status} ${res.text.slice(0, 300)}`);
  return res.body;
}

export function todo(res, what) {
  const b = status(res, res.status === 201 ? 201 : 200, what);
  assert.ok(b && typeof b === "object" && !Array.isArray(b) && Number.isInteger(b.id), `${what}: expected a todo object, got ${res.text.slice(0, 300)}`);
  return b;
}

export async function create(api, body, what = `create ${JSON.stringify(body)}`) {
  const res = await api.post("/todos", body);
  status(res, 201, what);
  return todo(res, what);
}

export async function list(api, query, what = `GET /todos?${query}`) {
  const res = await api.get(`/todos${query ? `?${query}` : ""}`);
  const b = status(res, 200, what);
  assert.ok(Array.isArray(b), `${what}: expected an array, got ${res.text.slice(0, 300)}`);
  for (const t of b) assert.ok(t && Number.isInteger(t.id), `${what}: item without an integer id`);
  return b;
}

export async function ids(api, query, what) {
  return (await list(api, query, what)).map((t) => t.id);
}

/** ids in id order, for set comparisons */
export async function idSet(api, query, what) {
  return (await ids(api, query, what)).sort((a, b) => a - b);
}

export async function get(api, id, what = `GET /todos/${id}`) {
  return todo(await api.get(`/todos/${id}`), what);
}

export async function patch(api, id, body, what = `PATCH /todos/${id} ${JSON.stringify(body)}`) {
  return todo(await api.patch(`/todos/${id}`, body), what);
}

export function hasKey(obj, key, what) {
  assert.ok(Object.prototype.hasOwnProperty.call(obj, key), `${what}: response has no "${key}" field: ${JSON.stringify(obj).slice(0, 300)}`);
  return obj[key];
}

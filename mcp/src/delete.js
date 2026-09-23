import { createTasksModel } from "../../client/core/tasks-model.js";
import { createTrainingModel } from "../../client/core/gym-model.js";
import { createWishlistModel } from "../../client/core/wishlist-model.js";
import { deleteAddress, deleteMessage, findAddressById, getMessage } from "../../src/db/tempmail.js";
import { createMcpStore } from "./records.js";

const TTL_SECONDS = 10 * 60;
const TYPES = new Set([
  "task", "project", "reminder", "event", "wishlist_item",
  "gym_exercise", "bodyweight_exercise", "tempmail_address", "tempmail_message",
]);

function key(id) { return `samuelos-mcp:delete:${id}`; }

async function snapshot(env, type, id) {
  if (!TYPES.has(type)) throw new Error("That app does not offer connector deletion.");
  if (type === "tempmail_address") {
    const row = await findAddressById(env.DB, id);
    if (!row) throw new Error("That Temp Mail address does not exist.");
    const { results: messages } = await env.DB.prepare("SELECT id, created_at FROM tm_messages WHERE address_id = ? ORDER BY id").bind(id).all();
    return {
      label: row.label || row.localPart,
      version: JSON.stringify([row.expiresAt, row.label, row.description, messages.map((message) => [message.id, message.created_at])]),
      messageCount: messages.length,
    };
  }
  if (type === "tempmail_message") {
    const row = await getMessage(env.DB, id);
    if (!row) throw new Error("That Temp Mail message does not exist.");
    return { label: row.subject || "(no subject)", version: `${row.createdAt}:${row.subject}`, messageCount: 1 };
  }
  const store = createMcpStore(env.DB);
  const row = await store.get(id);
  if (!row || row.type !== type) throw new Error("That item does not exist in this app.");
  const children = type === "task" ? (await store.list("task")).filter((task) => task.body.parentId === id) : [];
  const label = row.body.title || row.body.name || "(untitled)";
  return {
    label,
    version: JSON.stringify([row.updated_at, children.map((child) => [child.id, child.updated_at]).sort(([a], [b]) => a.localeCompare(b))]),
    childCount: children.length,
  };
}

export async function prepareDelete(env, type, id) {
  const item = await snapshot(env, type, id);
  const confirmationId = crypto.randomUUID();
  const expiresAt = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  await env.OAUTH_KV.put(key(confirmationId), JSON.stringify({ type, id, item, expiresAt }), { expirationTtl: TTL_SECONDS });
  return {
    confirmationId, expiresAt,
    preview: { type, id, label: item.label, childCount: item.childCount || 0, messageCount: item.messageCount || 0 },
    warning: "Nothing was deleted. Show this exact preview and get explicit approval before calling samuelos_confirm_delete.",
  };
}

export async function confirmDelete(env, confirmationId, approved, authorize = () => {}) {
  if (approved !== true) throw new Error("Deletion was not approved.");
  const pending = await env.OAUTH_KV.get(key(confirmationId), "json");
  if (!pending || pending.expiresAt < Math.floor(Date.now() / 1000)) throw new Error("This delete confirmation expired. Prepare it again.");
  authorize(pending.type);
  const current = await snapshot(env, pending.type, pending.id);
  if (current.version !== pending.item.version) throw new Error("This item changed after the preview. Prepare deletion again.");
  await env.OAUTH_KV.delete(key(confirmationId));
  const { type, id } = pending;
  if (type === "tempmail_address") await deleteAddress(env.DB, id);
  else if (type === "tempmail_message") await deleteMessage(env.DB, id);
  else {
    const store = createMcpStore(env.DB);
    if (type === "task") await createTasksModel(store).remove(id);
    else if (type === "project") await createTasksModel(store).removeProject(id);
    else if (type === "wishlist_item") await createWishlistModel(store).remove(id);
    else if (type === "gym_exercise" || type === "bodyweight_exercise") {
      await createTrainingModel(store, type === "gym_exercise" ? "gym" : "bodyweight").remove(id);
    } else await store.remove(id);
  }
  return { type, id, deleted: true };
}

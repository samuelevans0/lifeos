// The To-do card's one list, its drag placement and row labels
// (client/core/todo-groups.js).
import { describe, it, expect } from "vitest";
import { todoList, recurringList, placeTodo, whenLabel } from "../../client/core/todo-groups.js";

const TODAY = "2026-11-25"; // a Wednesday

const r = (id, due, extra = {}) => ({ id, title: id, due, ...extra });
const t = (id, extra = {}) => ({ id, title: id, ...extra });
const ids = (items) => items.map((x) => x.id);

describe("todoList", () => {
  it("puts due and overdue recurring tasks first by date, then to-dos", () => {
    const list = todoList([t("a"), t("b")], [
      r("later", "2026-12-03"),
      r("tomorrow", "2026-11-26"),
      r("today", TODAY),
      r("overdue", "2026-11-20"),
    ], TODAY);
    expect(ids(list)).toEqual(["overdue", "today", "a", "b"]);
    expect(list.map((x) => x.kind)).toEqual(["reminder", "reminder", "task", "task"]);
  });

  it("starts recurring tasks on top, then dragged rows of both kinds, then new to-dos", () => {
    const list = todoList(
      [t("a", { todoOrder: 0.5 }), t("new")],
      [r("rem", TODAY, { todoOrder: 1 }), r("undragged", TODAY), r("rem0", TODAY, { todoOrder: 0 })],
      TODAY,
    );
    expect(ids(list)).toEqual(["undragged", "rem0", "a", "rem", "new"]);
  });

  it("lets any row be dragged to any place in the mixed list and stay there", () => {
    const all = ["r1", "r2", "a", "b"];
    for (const moved of all) {
      for (let at = 0; at < all.length; at += 1) {
        const todos = [t("a"), t("b")];
        const reminders = [r("r1", "2026-11-20"), r("r2", TODAY)];
        const wanted = all.filter((id) => id !== moved);
        wanted.splice(at, 0, moved);
        const items = todoList(todos, reminders, TODAY);
        for (const { id, todoOrder } of placeTodo(items, moved, wanted[at - 1] ?? null, wanted[at + 1] ?? null)) {
          [...todos, ...reminders].find((x) => x.id === id).todoOrder = todoOrder;
        }
        expect(ids(todoList(todos, reminders, TODAY))).toEqual(wanted);
      }
    }
  });

  it("drops ticked and undated recurring tasks", () => {
    const list = todoList([], [r("done", TODAY, { completedAt: 1 }), { id: "nodate", title: "x" }], TODAY);
    expect(list).toEqual([]);
  });
});

describe("recurringList", () => {
  it("lists every active recurring task by date", () => {
    const list = recurringList([
      r("later", "2026-12-03"),
      r("done", TODAY, { completedAt: 1 }),
      r("overdue", "2026-11-20"),
      r("today", TODAY),
    ], TODAY);
    expect(ids(list)).toEqual(["overdue", "today", "later"]);
  });
});

describe("placeTodo", () => {
  const item = (id, todoOrder) => ({ id, record: todoOrder === undefined ? { id } : { id, todoOrder } });

  it("writes one row, halfway between its neighbours, once the list is ordered", () => {
    const items = [item("a", 0), item("b", 1), item("c", 2)];
    expect(placeTodo(items, "c", "a", "b")).toEqual([{ id: "c", todoOrder: 0.5 }]);
    expect(placeTodo(items, "a", "c", null)).toEqual([{ id: "a", todoOrder: 3 }]);
    expect(placeTodo(items, "c", null, "a")).toEqual([{ id: "c", todoOrder: -1 }]);
  });

  it("numbers the whole list on the first drag", () => {
    const items = [item("a"), item("b"), item("c")];
    expect(placeTodo(items, "c", "a", "b")).toEqual([
      { id: "a", todoOrder: 0 },
      { id: "b", todoOrder: 1 },
      { id: "c", todoOrder: 0.5 },
    ]);
  });

  it("leaves recurring tasks above the drop on their default place", () => {
    const items = [{ id: "rem", kind: "reminder", record: {} }, item("a", 0), item("b", 1)];
    expect(placeTodo(items, "b", "rem", "a")).toEqual([{ id: "b", todoOrder: -1 }]);
  });

  it("renumbers when two neighbours have no room left between them", () => {
    const items = [item("a", 0), item("b", 1e-12), item("c", 5)];
    const writes = placeTodo(items, "c", "a", "b");
    expect(writes.at(-1)).toEqual({ id: "c", todoOrder: 0.5 });
    expect(writes).toContainEqual({ id: "b", todoOrder: 1 });
  });
});

describe("whenLabel", () => {
  it("shows the time for today and nothing for an untimed one", () => {
    expect(whenLabel(r("a", TODAY, { at: "09:30" }), TODAY)).toBe("09:30");
    expect(whenLabel(r("a", TODAY), TODAY)).toBe("");
  });

  it("shows nothing on an overdue one", () => {
    expect(whenLabel(r("a", "2026-11-20", { at: "09:30" }), TODAY)).toBe("");
  });

  it("names tomorrow and the weekday within a week", () => {
    expect(whenLabel(r("a", "2026-11-26", { at: "08:00" }), TODAY)).toBe("Tmrw 08:00");
    expect(whenLabel(r("a", "2026-11-28"), TODAY)).toBe("Sat");
  });

  it("falls back to the date further out", () => {
    expect(whenLabel(r("a", "2026-12-10"), TODAY)).toBe("12-10");
  });
});

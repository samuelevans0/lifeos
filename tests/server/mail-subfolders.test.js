import { it, expect } from "vitest";
import { SELF } from "cloudflare:test";
import { getAuthCookie } from "./test-helpers.js";
import { providerFolders } from "../../src/lib/connected-mail.js";

it("links Personal folders by ID and keeps children when a parent is removed", async () => {
  const origin = "https://os.test";
  const cookie = await getAuthCookie(SELF, origin);
  const send = (path = "", method = "GET", body) => SELF.fetch(origin + "/api/mail/folders" + path, {
    method, headers: { cookie, origin, "content-type":"application/json" }, body: JSON.stringify(body),
  });
  const create = async (name, parentId) => (await send("", "POST", {name, parentId})).json();
  const parent = await create("Work", "inbox");
  const child = await create("Bills", parent.id);
  expect(parent.parentId).toBe("inbox");
  expect(child.parentId).toBe(parent.id);
  expect((await send("", "POST", {name:"Gone",parentId:"missing"})).status).toBe(409);
  await send("/" + parent.id, "PATCH", {name:"Jobs"});
  const read = async () => (await (await send()).json()).folders.find(f => f.id === child.id);
  expect((await read()).parentId).toBe(parent.id);
  expect((await send("/" + parent.id, "DELETE")).status).toBe(200);
  expect(await read()).toMatchObject({name:"Bills",parentId:null});
});

it("offers paged Outlook descendants for browsing and move validation", async () => {
  const fetchImpl = async url => Response.json(url.includes("childFolders")
    ? {value:[{id:"b",displayName:"Bills / Paid"}]}
    : url.includes("page=2") ? {value:[{id:"a",displayName:"Office",childFolderCount:1}]}
    : {value:[], "@odata.nextLink":"https://graph.microsoft.com/v1.0/me/mailFolders?page=2"});
  for (const browse of [true,false]) {
    const rows = await providerFolders({provider:"outlook"}, "test", fetchImpl, browse, true);
    expect(rows[1]).toEqual({id:"b",name:"Office / Bills / Paid",label:"Bills / Paid",parentId:"a"});
  }
  expect((await providerFolders({provider:"outlook"}, "test", fetchImpl)).map(f => f.id)).toContain("b");
});

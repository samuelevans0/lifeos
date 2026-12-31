// PLAYWRIGHT_DIR=<quality directory> node scripts/verify-subfolders.mjs [screenshot directory]
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const { chromium } = createRequire(`${process.env.PLAYWRIGHT_DIR || process.cwd()}/x.js`)("playwright");
const entry = `
import { mountMail } from "./client/ui/mail.js";
import { mountSettings } from "./client/ui/settings.js";
const folders = [{ id:"inbox", name:"Inbox", isSystem:true }, {id:"work",name:"Work",parentId:"inbox"}, {id:"b",name:"Bills",parentId:"work"}];
const accounts = [{id:"g",provider:"gmail",email:"g@example.test"},{id:"o",provider:"outlook",email:"o@example.test"}];
window.calls = [];
const fetchImpl = async (path, init={}) => {
  calls.push(path);
  if (path === "/api/mail/accounts/o/action") window.moved = JSON.parse(init.body);
  if (path === "/api/mail/accounts/o/inbox?folder=provider%3Ac")
    return Response.json({threads:[{id:"message",sender:"Alex",subject:"Paid",lastMessageAt:100}]});
  if (path === "/api/mail/folders" && init.method === "POST") folders.push({id:"new",...JSON.parse(init.body)});
  if (path.startsWith("/api/mail/accounts/g/folders")) return Response.json({folders:[{id:"l",name:"Travel/Bookings/Flights"}]});
  if (path.startsWith("/api/mail/accounts/o/folders")) return Response.json({folders:[
    {id:"a",label:"Inbox",name:"Inbox"}, {id:"c",parentId:"a",label:"Receipts",name:"Inbox / Receipts"}]});
  return Response.json({folders, accounts, addresses:path.includes("tempmail")?[]:[{email:"me@example.test"}], threads:[]});
};
const unmount = mountMail(document.body,{fetchImpl});
window.settings = () => { unmount(); mountSettings(document.body,{scope:"mail",fetchImpl}); };`;
const {outputFiles} = await build({stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,write:false});
const browser = await chromium.launch();
try {
  for (const width of [320,390,1240]) {
    const phone = width < 500;
    const page = await browser.newPage({viewport:{width,height:844},hasTouch:phone,isMobile:phone});
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    page.setDefaultTimeout(3500);
    await page.route("http://localhost/", route => route.fulfill({contentType:"text/html",
      body:'<meta name=viewport content="width=device-width"><style>'+readFileSync("public/app.css","utf8")+'</style><body></body>'}));
    await page.goto("http://localhost/");
    await page.addScriptTag({content:outputFiles[0].text});
    const press = locator => phone ? locator.tap() : locator.click();
    const button = name => page.getByRole("button",{name,exact:typeof name === "string"});
    const open = async () => { if (phone) await press(button("Open folders")); };
    await open();
    const header = page.locator(".ml-temp-heading");
    assert.equal(await header.innerText().then(t => t.trim().toLowerCase()),"temporary addresses");
    assert.doesNotMatch(await page.locator(".ml-sidebar").innerText(), /no addresses yet/i);
    await press(button("New address"));
    await page.locator(".tm-dialog").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.tagName),"H2");
    await press(button("Cancel"));
    await press(button(/^Personal folders/));
    await press(button("Inbox subfolders"));
    await press(button("Work subfolders"));
    if (process.argv[2]) await page.screenshot({path:process.argv[2]+"/tree-"+width+".png"});
    assert.equal(await page.locator(".ml-sidebar").evaluate(el=>el.scrollWidth <= el.clientWidth),true);
    await press(button("Bills"));
    assert.ok(await page.evaluate(()=>calls.includes("/api/mail/threads?folder_id=b")));
    await open();
    await press(button(/^Personal folders/));
    await press(button(/^Gmail folders/));
    await press(button("Travel subfolders"));
    await press(button("Bookings subfolders"));
    await press(button("Flights"));
    assert.ok(await page.evaluate(()=>calls.includes("/api/mail/accounts/g/inbox?folder=provider%3Al")));
    await open();
    await press(button(/^Outlook folders/));
    await press(button("Inbox subfolders"));
    await press(button("Receipts"));
    assert.ok(await page.evaluate(()=>calls.includes("/api/mail/accounts/o/inbox?folder=provider%3Ac")));
    await press(button("Select Alex"));
    await press(button("Move to folder"));
    await press(button("Inbox / Receipts"));
    assert.deepEqual(await page.evaluate(()=>window.moved),{threadId:"message",action:"move",folderId:"c"});
    await page.evaluate(()=>settings());
    await press(page.locator("summary").filter({ hasText: /^Mail$/ }));
    await page.getByLabel("Parent folder").selectOption("work");
    await page.getByLabel("New folder name").fill("Paid");
    await press(button("Create folder"));
    await page.locator(".settings-row-name").filter({hasText:"Inbox / Work / Paid"}).waitFor();
    assert.deepEqual(errors,[]);
    console.log(width, "passed");
    await page.close();
  }
} finally {await browser.close();}

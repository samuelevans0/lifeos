// Run with PLAYWRIGHT_DIR pointing to the quality tool directory.
import { build } from "esbuild";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const { chromium } = createRequire(`${process.env.PLAYWRIGHT_DIR || process.cwd()}/x.js`)("playwright");
const bundle = await build({ entryPoints: ["client/ui/mail.js"], globalName: "mail", bundle: true, write: false });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(3500);
  const writes = [];
  let paused = false, release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("http://localhost/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path === "/") return route.fulfill({ contentType:"text/html", body:
      '<meta name="viewport" content="width=device-width"><style>' + readFileSync("public/app.css","utf8") + '</style><body></body>' });
    if (req.method() !== "GET") {
      writes.push([path, req.method(), req.postDataJSON()]);
      return route.fulfill({ json: {} });
    }
    if (paused) await gate;
    const data = {
      "/api/mail/accounts": { accounts: [{id:"g",provider:"gmail",email:"g@example.test"}] },
      "/api/mail/addresses": { addresses: [{email:"p@example.test"}] },
      "/api/tempmail/addresses": {addresses:[]},
      "/api/mail/folders": { folders: [{id:"archive",name:"Archive"}] },
      "/api/mail/accounts/g/folders": { folders: [{id:"x",name:"Receipts"}] },
    };
    if (path === "/api/mail/threads" && writes.some(([,method]) => method === "PATCH"))
      return route.fulfill({json:{threads:[{id:"fresh",sender:"Morgan",subject:"New arrival",lastMessageAt:200}]}});
    const subject = path.endsWith("/inbox") ? "Connected" : req.url().includes("archive") ? "Archived" : "Personal mail";
    return route.fulfill({ json: data[path] || {threads:[{id:"t",sender:"Alex",subject, lastMessageAt:100}]} });
  });
  const start = async () => {
    await page.goto("http://localhost/#/finances");
    await page.evaluate(() => history.pushState(null,"","#/mail"));
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.evaluate(() => mail.mountMail(document.body));
  };
  const nav = () => page.getByRole("button",{name:"Open folders"}).tap();
  const toggle = name => page.locator(".ml-account-toggle[aria-label^='"+name+"']");
  const copy = name => page.locator(".ml-connected-copy",{hasText:name});
  const cdp = await page.context().newCDPSession(page);
  async function swipe(name, distance) {
    const box = await copy(name).boundingBox();
    for (let i=0;i<=8;i++) await cdp.send("Input.dispatchTouchEvent", {type:i?"touchMove":"touchStart",
      touchPoints:[{x:box.x+box.width-10-distance*i/8,y:box.y+box.height/2}]});
    await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    await page.waitForTimeout(250);
    assert.equal(new URL(page.url()).hash,"#/mail");
  }
  await start();
  await copy("Connected").waitFor();
  await swipe("Connected",40);
  assert.deepEqual(writes,[]);
  await swipe("Connected",230);
  assert.deepEqual(writes,[["/api/mail/accounts/g/action","POST",{threadId:"t",action:"trash"}]]);
  assert.equal(await copy("Connected").count(),0);
  await copy("Personal mail").waitFor();
  await nav();
  await toggle("Gmail").tap();
  await page.getByText("Receipts",{exact:true}).waitFor();
  await toggle("Personal").tap();
  await page.getByText("Archive",{exact:true}).tap();
  await page.getByText("Archived",{exact:true}).waitFor();
  paused = true;
  await start();
  await copy("Personal mail").waitFor();
  await nav();
  await toggle("Gmail").tap();
  await page.getByText("Receipts",{exact:true}).waitFor();
  await toggle("Personal").tap();
  await page.getByText("Archive",{exact:true}).tap();
  await page.getByText("Archived",{exact:true}).waitFor();
  await nav();
  await page.locator(".ml-account-row",{hasText:"p@example.test"}).tap();
  await copy("Personal mail").waitFor();
  await swipe("Personal mail",230);
  assert.deepEqual(writes[1],["/api/mail/threads/t","PATCH",{folderId:"trash"}]);
  release();
  await copy("New arrival").waitFor();
  assert.equal(await copy("Personal mail").count(),0);
  assert.equal(writes.length,2);
  console.log("Reopen with network paused, short swipe and both trash routes passed");
} finally { await browser.close(); }

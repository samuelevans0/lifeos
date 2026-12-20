import { HttpError, json, readJson } from "../lib/http.js";
import { requireSession } from "../lib/session.js";
import { randomUrlToken, sha256Url } from "../lib/mail-oauth.js";

const routes = new Set(["kdf","setup","login","logout","sessions","sessions/revoke","sessions/revoke-all","password","sync","prices","coins"].map(x => "/api/" + x));
const valid = id => typeof id === "string" && /^[a-z][a-z0-9_-]{2,29}$/.test(id);
const requireThat = (ok, code = 400) => { if (!ok) throw new HttpError(code, "Request refused"); };
const output = value => json(value, 200, { "Cache-Control": "no-store" });

async function member(request, env, id, path) {
  requireThat(routes.has(path), 403);
  const url = new URL(request.url);
  url.pathname = path;
  const inner = new Request(url, request);
  const cookie = "life_" + id;
  const token = (request.headers.get("cookie") || "").split(/;\s*/).find(s => s.startsWith(cookie + "="));
  inner.headers.delete("cookie");
  inner.headers.delete("x-life-account");
  inner.headers.delete("x-life-claim");
  if (token) inner.headers.set("cookie", "sos_session=" + token.slice(cookie.length + 1));
  const vault = env.LIFE.get(env.LIFE.idFromName(id));
  const response = await vault.fetch(inner);
  const out = new Response(response.body, response);
  const session = out.headers.get("set-cookie");
  if (session) out.headers.set("set-cookie", session.replace(/^sos_session=/, cookie + "="));
  out.headers.set("Cache-Control", "no-store");
  return out;
}

export async function life(request, env, path) {
  const db = env.DB;
  const post = request.method === "POST";
  const owner = env.OWNER_ACCOUNT || "samuel";
  const ownerName = env.OWNER_NAME || "Samuel";
  const id = request.headers.get("x-life-account") ?? owner;
  requireThat(valid(id));
  if (path === "/api/life/request" && post) {
    const { account, name, claim } = await readJson(request, 512);
    requireThat(valid(account) && typeof name === "string" && name.trim() && name.length <= 40 && typeof claim === "string" && /^[\w-]{43}$/.test(claim));
    await db.prepare("DELETE FROM life_accounts WHERE approved=0 AND created<?").bind(Date.now()-604800000).run();
    const row = await db.prepare("INSERT OR IGNORE INTO life_accounts(id,name,claim,created) SELECT ?,?,?,? WHERE (SELECT count(*) FROM life_accounts WHERE approved=0)<50 RETURNING id")
      .bind(account,name.trim(),await sha256Url(claim),Date.now()).first();
    requireThat(row,409);
    return output(true);
  }
  if (path === "/api/life/status" && post) {
    const { account, claim } = await readJson(request, 512);
    requireThat(valid(account) && typeof claim === "string" && /^[\w-]{43}$/.test(claim));
    const row = await db.prepare("SELECT approved FROM life_accounts WHERE id=? AND claim=?")
      .bind(account, await sha256Url(claim)).first();
    return output(row ? (row.approved ? "approved" : "pending") : "closed");
  }
  if (id === owner) {
    const existing = await db.prepare("SELECT id FROM life_accounts WHERE id=?").bind(owner).first();
    if (!existing) {
      // A fresh database seeds "samuel"; replace that default once when the
      // deployment configures its own owner account.
      if (owner !== "samuel") await db.prepare("DELETE FROM life_accounts WHERE id='samuel' AND created=0").run();
      await db.prepare("INSERT OR IGNORE INTO life_accounts(id,name,approved,created) VALUES (?,?,1,0)").bind(owner, ownerName).run();
    }
  }
  const user = await db.prepare("SELECT * FROM life_accounts WHERE id=? AND approved=1").bind(id).first();
  requireThat(user,401);
  if (id !== owner) {
    if (path === "/api/setup") {
      const claim = request.headers.get("x-life-claim");
      requireThat(user.claim && claim && await sha256Url(claim) === user.claim,403);
      const result = await member(request,env,id,path);
      if (result.ok) await db.prepare("UPDATE life_accounts SET claim=NULL WHERE id=?").bind(id).run();
      return result;
    }
    if (!path.startsWith("/api/life/")) return member(request,env,id,path);
    const probe = new Request(request.url, { headers: request.headers });
    const session = await member(probe,env,id,"/api/sessions");
    requireThat(session.ok,401);
  } else await requireSession(request,env);
  const input = post ? await readJson(request,32768) : {};
  if (path === "/api/life/requests") {
    requireThat(id === owner,403);
    if (post) {
      requireThat(valid(input.account) && typeof input.approve === "boolean" && Number.isInteger(input.created));
      await db.prepare((input.approve ? "UPDATE life_accounts SET approved=1" : "DELETE FROM life_accounts") + " WHERE id=? AND created=? AND approved=0")
        .bind(input.account,input.created).run();
    }
    return output((await db.prepare("SELECT id,name,created FROM life_accounts WHERE approved=0 ORDER BY created").all()).results);
  }
  requireThat(path === "/api/life/friends",404);
  if (post) {
    if (input.action === "invite") {
      requireThat(typeof input.enabled === "boolean");
      await db.prepare("UPDATE life_accounts SET enabled=?,invite=COALESCE(invite,?) WHERE id=?").bind(+input.enabled,randomUrlToken(),id).run();
    } else if (input.action === "join") {
      requireThat(typeof input.code === "string" && /^[\w-]{43}$/.test(input.code));
      const row = await db.prepare("INSERT INTO life_friends(a,b) SELECT min(id,?),max(id,?) FROM life_accounts WHERE enabled=1 AND approved=1 AND invite=? AND id<>? ON CONFLICT(a,b) DO UPDATE SET a=excluded.a RETURNING a")
        .bind(id,id,input.code,id).first();
      requireThat(row,404);
    } else if (input.action === "leave") {
      requireThat(valid(input.friend));
      await db.prepare("DELETE FROM life_friends WHERE a=? AND b=?").bind(...[id,input.friend].sort()).run();
    } else if (input.action === "progress") {
      const {day,done,total,streak,habits} = input.summary || {};
      const count = n => Number.isInteger(n) && n>=0 && n<=100000;
      requireThat(/^\d{4}-\d\d-\d\d$/.test(day) && [done,total,streak].every(count) && done<=total && Array.isArray(habits) && habits.length<=200);
      const progress = JSON.stringify({day,done,total,streak,habits:habits.map(item=>{
        requireThat(item && typeof item === "object");
        const {name,done,streak,frozen}=item;
        requireThat(typeof name==="string" && name.length<=200 && typeof done==="boolean" && count(streak));
        return {name,done,streak,frozen:!!frozen};
      })});
      await db.prepare("UPDATE life_accounts SET progress=? WHERE id=? AND progress IS NOT ?").bind(progress,id,progress).run();
      return output(true);
    } else throw new HttpError(400,"Unknown action");
  }
  const profile = await db.prepare("SELECT name,enabled,CASE WHEN enabled THEN invite END code FROM life_accounts WHERE id=?").bind(id).first();
  const {results} = await db.prepare("SELECT u.id,u.name,u.progress FROM life_friends f JOIN life_accounts u ON u.id=CASE WHEN f.a=? THEN f.b ELSE f.a END WHERE (f.a=? OR f.b=?) AND u.approved=1 ORDER BY u.name").bind(id,id,id).all();
  return output({...profile,friends:results.map(({id,name,progress})=>({id,name,summary:JSON.parse(progress)}))});
}

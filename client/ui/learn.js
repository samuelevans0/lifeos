import { PATHS } from "../core/learn-courses.js";
import {
  COURSES, achievements, createLearnModel, doneCount, earnedAt, isDone, isOpen,
  lessonAfter, nextUp, parseLearnRoute,
} from "../core/learn-model.js";
import { lineIcon } from "./line-icon.js";
import { mountNotes } from "./learn-notes.js";

function el(tag, cls, ...children) {
  const node = document.createElement(tag);
  node.className = cls;
  node.append(...children);
  return node;
}
const label = (...parts) => el("small", "ln-meta", ...parts);
const heading = (text) => el("h2", "", text);
const route = (course, lesson) => course.id + (lesson ? "/" + lesson.id : "");
function link(to, cls, ...children) {
  const a = el("a", cls, ...children);
  a.href = "#/learn/" + to;
  return a;
}
function external(url, text, cls = "ln-out") {
  const a = el("a", cls, text, lineIcon("sent"));
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}
function action(text, fn, cls = "ln-action") {
  const b = el("button", cls, text);
  b.type = "button";
  b.onclick = fn;
  return b;
}

function stop(to, state, title, icon, current) {
  const marker = el("span", "ln-marker", icon);
  const row = to ? link(to, "", marker, title) : el("div", "", marker, title);
  row.className = "ln-stop " + state;
  if (!to) row.setAttribute("aria-disabled", "true");
  if (current) row.setAttribute("aria-current", "step");
  if (state.includes("complete")) row.setAttribute("aria-label", title + ", completed");
  return row;
}

function trail(body, footer, path, progress) {
  const next = nextUp(path, progress);
  for (const [index, course] of path.courses.entries()) {
    const open = isOpen(course, progress);
    const count = doneCount(course, progress);
    const stops = el("div", "ln-stops");
    const section = el("section", "ln-unit",
      heading((index + 1) + ". " + course.title),
      label(course.provider, " · ", course.cost, course.hours ? " · ~" + course.hours + " h" : "",
        course.due ? " · Due " + course.due : "", " · ", count + "/" + course.lessons.length),
      el("p", "ln-reward", course.get), stops);
    section.dataset.course = course.id;
    body.append(section);
    if (course.steps.length) {
      stops.append(stop(course.id, open ? "complete" : "setup", open ? "Step 0 · Setup" : "Step 0 · " +
        course.steps.find(s => !s.optional && !progress.courses.get(course.id)?.steps?.[s.id]).text,
        open ? lineIcon("check") : "0", next?.course === course && !open));
    }
    for (const lesson of course.lessons) {
      const done = isDone(course, lesson, progress);
      const project = lesson.kind === "project";
      const row = stop(open && route(course, lesson),
        (!open ? "locked" : done ? "complete" : "available") + (project ? " project" : ""),
        (lesson.group ? lesson.group + " · " : "") + lesson.title,
        lineIcon(!open ? "lock" : done ? "check" : project ? "star" : "play", 21),
        next?.lesson === lesson);
      row.dataset.lesson = lesson.id;
      stops.append(row);
    }
  }
  if (!next) return footer.append(link("trophies", "ln-action", "Path complete · Trophy room"));
  const { course, lesson } = next;
  footer.append(el("div", "ln-summary", el("strong", "", lesson?.title || "Step 0"), label(course.title)),
    link(route(course, lesson), "ln-action", progress.done.size ? "Continue" : "Start"));
}

function setup(body, footer, course, progress, change) {
  body.append(heading(course.title), label(course.provider + " · " + course.get));
  for (const step of course.steps) {
    const box = el("input", "check");
    box.type = "checkbox";
    box.checked = !!progress.courses.get(course.id)?.steps?.[step.id];
    box.onchange = () => change(m => m.setStep(course.id, step.id, box.checked));
    const row = el("div", "ln-step", el("label", "", box, step.text + (step.optional ? " (optional)" : "")));
    if (step.url) row.append(external(step.url, "Open"));
    body.append(row);
  }
  if (isOpen(course, progress)) {
    const lesson = course.lessons.find(l => !isDone(course, l, progress)) || course.lessons[0];
    footer.append(link(route(course, lesson), "ln-action", lesson.title));
  } else footer.append(label("Complete the required steps to unlock this course."));
}

function trophies(body, progress, change) {
  body.append(heading("Certificates and badges"));
  for (const c of COURSES.filter(c => c.reward !== "skill")) {
    const earned = earnedAt(c, progress);
    const url = progress.courses.get(c.id)?.url || "";
    const detail = el("details", "ln-proof", el("summary", "",
      lineIcon(earned ? "trophy" : "learn"), c.get, label(earned ? "Earned" : "Add")));
    const input = el("input", "settings-input");
    input.type = "url";
    input.placeholder = "https://…";
    input.value = url;
    input.setAttribute("aria-label", c.title + " credential link (optional)");
    input.oninput = () => input.setCustomValidity("");
    if (earned && /^https:\/\//i.test(url)) detail.append(external(url, "View credential"));
    detail.append(input, action(earned ? "Save link" : "Mark earned", () => {
      if (input.value && !/^https:\/\//i.test(input.value)) input.setCustomValidity("Use an HTTPS link.");
      if (input.reportValidity()) change(m => m.setEarned(c.id, true, input.value));
    }));
    if (earned) detail.append(action("Undo earned", () => change(m => m.setEarned(c.id, false), false), "ln-out"));
    body.append(detail);
  }
  body.append(heading("Achievements"));
  for (const a of achievements(progress)) {
    body.append(el("div", "ln-award " + (a.got ? "earned" : ""),
      lineIcon(a.got ? a.icon : "lock", 22), el("div", "", a.title, label(a.text))));
  }
}

function lessonActions(footer, { path, course, lesson }, progress, change) {
  const done = isDone(course, lesson, progress);
  const next = lessonAfter(path, course, lesson);
  footer.replaceChildren(action(done ? "Undo completion" : "Mark lesson done",
    () => change(m => m.setDone(course.id, lesson.id, !done)), done ? "ln-out" : "ln-action"));
  if (done) {
    const dest = next && (isOpen(next.course, progress) ? route(next.course, next.lesson || next.course.lessons[0]) : next.course.id);
    footer.append(link(dest || "trophies", "ln-action", next ? "Next lesson" : "Trophy room"));
  }
}

function study(body, { course, lesson }, progress) {
  body.classList.add("ln-study");
  const media = el("section", "ln-media", heading(lesson.title));
  if (lesson.video) {
    const frame = el("iframe", "ln-video");
    frame.title = lesson.title;
    frame.allowFullscreen = true;
    frame.allow = "encrypted-media; picture-in-picture; fullscreen";
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    const params = new URLSearchParams({ playsinline: 1, start: lesson.start || 0 });
    if (lesson.end) params.set("end", lesson.end);
    frame.src = "https://www.youtube-nocookie.com/embed/" + lesson.video + "?" + params;
    media.append(frame);
  }
  media.append(external(lesson.url || course.url, lesson.video ? "Open on YouTube" : "Open lesson",
    lesson.video ? "ln-out" : "ln-action"));
  const chapters = el("details", "ln-chapters", el("summary", "",
    "Lessons · " + (course.lessons.indexOf(lesson) + 1) + " of " + course.lessons.length));
  for (const l of course.lessons) {
    const a = link(route(course, l), "ln-chapter", l.title);
    if (l === lesson) a.setAttribute("aria-current", "page");
    if (isDone(course, l, progress)) a.prepend(lineIcon("check"));
    chapters.append(a);
  }
  const notes = el("section", "ln-editor");
  media.append(chapters);
  body.append(media, notes);
  return notes;
}

export function mountLearn(storePromise) {
  const model = storePromise.then(store => createLearnModel(store));
  const panel = el("main", "learn-panel");
  const notice = el("div", "ln-notice");
  notice.setAttribute("role", "status");
  document.body.append(panel);
  let generation = 0, editor, active, progress, timer, saving = false;
  let flush = Promise.resolve();
  function tell(text) {
    notice.textContent = text;
    clearTimeout(timer);
    timer = setTimeout(() => { notice.textContent = ""; }, 4500);
  }
  function dispose() {
    generation++;
    if (editor) flush = Promise.resolve(editor.destroy());
    editor = active = null;
  }
  function error() {
    panel.replaceChildren(label("Learn couldn’t load."), action("Try again", navigate));
  }
  async function change(write) {
    if (saving) return;
    const id = generation;
    const before = achievements(progress);
    saving = true;
    panel.inert = true;
    try {
      await write(await model);
      if (generation !== id) return;
      await refresh();
      const award = achievements(progress).find((a,i) => a.got && !before[i].got);
      if (award) tell("Unlocked · " + award.title);
    } catch {
      await refresh();
      tell("Couldn’t save. Try again.");
    } finally { saving = panel.inert = false; }
  }
  async function refresh() {
    const id = generation;
    try {
      const latest = await (await model).progress();
      if (id !== generation || !active) return;
      progress = latest;
      if (active.view === "lesson" && isOpen(active.course, progress)) {
        lessonActions(panel.querySelector("footer"), active, progress, change);
        await editor?.refresh();
      } else {
        const top = panel.querySelector(".ln-body").scrollTop;
        await navigate(top);
      }
    } catch { tell("Couldn’t refresh Learn."); }
  }
  async function navigate(scroll) {
    dispose();
    const id = generation;
    try {
      await flush;
      const m = await model;
      const data = await m.progress();
      if (id !== generation) return;
      progress = data;
      const screen = parseLearnRoute(location.hash, localStorage.getItem("learn.path"));
      if (screen.view === "lesson" && !isOpen(screen.course, data)) screen.view = "start";
      const { path, view, course, lesson } = screen;
      if (path) localStorage.setItem("learn.path", path.id);
      const header = el("header", "ln-header");
      const body = el("div", "ln-body");
      const footer = el("footer", "ln-footer");
      if (view === "trail") {
        header.append(el("h1", "", "Learn"), link("trophies", "ln-out", lineIcon("trophy", 20), "Trophy room"));
        const nav = el("nav", "ln-paths");
        for (const p of PATHS) {
          const tab = link(p.id, "", p.title);
          if (p === path) tab.setAttribute("aria-current", "page");
          nav.append(tab);
        }
        header.append(nav);
        trail(body, footer, path, data);
      } else {
        const back = link(path?.id || "", "app-link", lineIcon("back", 22));
        back.setAttribute("aria-label", "Back to trail");
        header.append(back, el("h1", "", view === "trophies" ? "Trophy room" :
          view === "start" ? "Step 0" : course.title));
        if (view === "trophies") trophies(body, data, change);
        if (view === "start") setup(body, footer, course, data, change);
      }
      panel.dataset.view = view;
      panel.replaceChildren(header, body, notice, footer);
      if (view === "lesson") {
        lessonActions(footer, screen, data, change);
        const notes = await mountNotes(study(body, screen, data), m, course, lesson);
        if (id !== generation) { notes.destroy(); return; }
        editor = notes;
      }
      active = screen;
      if (typeof scroll === "number") body.scrollTop = scroll;
      else if (view === "trail") body.querySelector('[aria-current="step"]')?.scrollIntoView({block:"center"});
    } catch { if (id === generation) error(); }
  }
  return { navigate, refresh, destroy() { dispose(); clearTimeout(timer); panel.remove(); } };
}

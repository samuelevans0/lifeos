#!/usr/bin/env python3
"""One-off: turn a `wrangler d1 execute --json` dump of note/note_folder
records into a ZIP of Markdown files laid out by folder, for an Obsidian vault.
Usage: export-notes.py notes.json out.zip"""
import json, os, re, sys, zipfile
from datetime import datetime, timezone

rows = json.load(open(sys.argv[1], encoding="utf-8"))[0]["results"]
live = [r for r in rows if not r["deleted"]]
body = lambda r: json.loads(r["body"]) if isinstance(r["body"], str) else r["body"]
folders = {r["id"]: body(r) for r in live if r["type"] == "note_folder" and not body(r).get("archived")}
safe = lambda s: re.sub(r'[\\/:*?"<>|#^\[\]]', "-", s).strip(" .") or "Untitled"

def folder_path(fid, seen=()):
    f = folders.get(fid)
    if not f or fid in seen:
        return []
    return folder_path(f.get("parentId"), seen + (fid,)) + [safe(f["name"])]

used, count = set(), 0
with zipfile.ZipFile(sys.argv[2], "w", zipfile.ZIP_DEFLATED) as z:
    for r in sorted(live, key=lambda r: r["updated_at"]):
        if r["type"] != "note":
            continue
        n = body(r)
        text = n.get("text", "")
        title = n.get("title") or (text.strip().splitlines() or ["Untitled"])[0].lstrip("# ")[:80]
        base = "/".join(folder_path(n.get("folderId")) + [safe(title)])
        name, i = base, 2
        while name.lower() in used:
            name, i = f"{base} {i}", i + 1
        used.add(name.lower())
        info = zipfile.ZipInfo(f"SamuelOS notes/{name}.md")
        t = datetime.fromtimestamp(r["updated_at"] / 1000, timezone.utc) if r["updated_at"] > 1e11 else datetime.now(timezone.utc)
        info.date_time = t.timetuple()[:6]
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, text)
        count += 1
print(f"{count} notes, {len(folders)} folders -> {sys.argv[2]}")

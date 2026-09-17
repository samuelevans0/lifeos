// Obsidian's durable interchange format is Markdown. This importer accepts
// selected .md files or the Markdown files inside a normal ZIP export, then
// hands each one to the existing Notes model. It never reads a phone folder
// directly and never changes the original files.

// A phone vault includes attachments, plug-in data and .obsidian settings as
// well as notes. Count only the actual note files against the import limit;
// otherwise a perfectly ordinary vault with a photo library can look as if it
// is missing notes before import even begins.
const MAX_NOTES = 2500;
const MAX_ZIP_ENTRIES = 10000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

export class NotesImportError extends Error {}

function isMarkdown(name) {
  return /\.(?:md|markdown)$/i.test(name || "");
}

function titleFromName(name) {
  const part = String(name).replace(/\\/g, "/").split("/").pop() || "Untitled";
  return part.replace(/\.(?:md|markdown)$/i, "").trim() || "Untitled";
}

function folderPartsFromName(name) {
  const parts = String(name || "").replace(/\\/g, "/").split("/").filter(Boolean);
  parts.pop();
  // Zip exports sometimes carry a harmless leading current-directory marker.
  return parts.filter((part) => part !== "." && part !== "..");
}

function decode(bytes) {
  return new TextDecoder().decode(bytes).replace(/^\uFEFF/, "");
}

function readU16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === "undefined") {
    throw new NotesImportError("This browser cannot unpack ZIP files. Choose the Markdown files instead.");
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function markdownFromZip(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length > MAX_TOTAL_BYTES) throw new NotesImportError("That ZIP is too large. Choose a smaller vault or individual Markdown files.");
  let end = -1;
  for (let offset = Math.max(0, bytes.length - 65557); offset <= bytes.length - 22; offset += 1) {
    if (readU32(bytes, offset) === 0x06054b50) end = offset;
  }
  if (end < 0) throw new NotesImportError("That file is not a readable ZIP archive.");
  const count = readU16(bytes, end + 10);
  const centralOffset = readU32(bytes, end + 16);
  if (count > MAX_ZIP_ENTRIES) throw new NotesImportError("That ZIP has too many entries. Export a smaller vault or remove attachments, then try again.");

  const sources = [];
  let offset = centralOffset;
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    if (readU32(bytes, offset) !== 0x02014b50) throw new NotesImportError("That ZIP archive is damaged.");
    const flags = readU16(bytes, offset + 8);
    const method = readU16(bytes, offset + 10);
    const compressedSize = readU32(bytes, offset + 20);
    const uncompressedSize = readU32(bytes, offset + 24);
    const nameLength = readU16(bytes, offset + 28);
    const extraLength = readU16(bytes, offset + 30);
    const commentLength = readU16(bytes, offset + 32);
    const localOffset = readU32(bytes, offset + 42);
    const name = decode(bytes.slice(offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;
    if (!isMarkdown(name)) continue;
    if (sources.length >= MAX_NOTES) throw new NotesImportError("Import up to 2,500 notes at once.");
    if (flags & 1) throw new NotesImportError("Password-protected ZIP files cannot be imported.");
    if (method !== 0 && method !== 8) throw new NotesImportError("This ZIP uses a compression type SamuelOS cannot read. Choose the Markdown files instead.");
    if (uncompressedSize > MAX_FILE_BYTES || total + uncompressedSize > MAX_TOTAL_BYTES) {
      throw new NotesImportError("One or more notes are too large to import safely.");
    }
    if (readU32(bytes, localOffset) !== 0x04034b50) throw new NotesImportError("That ZIP archive is damaged.");
    const localNameLength = readU16(bytes, localOffset + 26);
    const localExtraLength = readU16(bytes, localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = bytes.slice(start, start + compressedSize);
    const uncompressed = method === 0 ? compressed : await inflateRaw(compressed);
    if (uncompressed.length !== uncompressedSize) throw new NotesImportError("That ZIP archive is damaged.");
    total += uncompressed.length;
    sources.push({ name, text: decode(uncompressed) });
  }
  return sources;
}

export async function readNoteSources(files) {
  const selected = Array.from(files || []);
  if (!selected.length) throw new NotesImportError("Choose at least one Markdown file or ZIP archive.");
  if (selected.length > MAX_NOTES) throw new NotesImportError("Import up to 2,500 notes at once.");
  const sources = [];
  let total = 0;
  for (const file of selected) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (/\.zip$/i.test(file.name)) {
      sources.push(...await markdownFromZip(bytes));
      continue;
    }
    if (!isMarkdown(file.name)) continue;
    if (bytes.length > MAX_FILE_BYTES || total + bytes.length > MAX_TOTAL_BYTES) {
      throw new NotesImportError("One or more notes are too large to import safely.");
    }
    total += bytes.length;
    sources.push({ name: file.name, text: decode(bytes) });
  }
  if (!sources.length) throw new NotesImportError("No Markdown notes were found in those files.");
  if (sources.length > MAX_NOTES) throw new NotesImportError("Import up to 2,500 notes at once.");
  return sources;
}

export async function importNoteSources(model, sources) {
  const existing = await model.list();
  const used = new Set(existing.map((note) => note.title));
  let imported = 0;
  let alreadyThere = 0;
  for (const source of sources) {
    const base = titleFromName(source.name);
    const folderId = typeof model.ensureFolderPath === "function"
      ? await model.ensureFolderPath(folderPartsFromName(source.name))
      : null;

    // A phone import may need a second pass after an older version hit its
    // archive limit. Match the original title/body/folder before naming a new
    // note so that retrying the same vault fills the gap without cloning the
    // notes that already made it in.
    const matching = existing.find((note) => note.text === source.text
      && (note.folderId || null) === folderId
      && (note.title === base || note.title.startsWith(`${base} (`)));
    if (matching) {
      alreadyThere += 1;
      continue;
    }

    let title = base;
    let suffix = 2;
    while (used.has(title)) title = `${base} (${suffix++})`;
    used.add(title);
    const note = folderId ? { title, text: source.text, folderId } : { title, text: source.text };
    await model.add(note);
    existing.push(note);
    imported += 1;
  }
  return { imported, alreadyThere };
}

// Bundles omarchy/sos.js into one file the laptop can run with plain Node:
// node omarchy/build.mjs  ->  omarchy/dist/sos.mjs
import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [path.join(here, "sos.js")],
  outfile: path.join(here, "dist/sos.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  banner: { js: "#!/usr/bin/env node" },
  plugins: [{
    name: "file-idb",
    setup(b) {
      // client/core/store.js imports ./idb.js (IndexedDB); point it at the file store.
      b.onResolve({ filter: /\/idb\.js$/ }, () => ({ path: path.join(here, "file-idb.js") }));
    },
  }],
});

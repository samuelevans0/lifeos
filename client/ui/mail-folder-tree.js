// Gmail exposes label paths. A missing intermediate label is a group only,
// never a mailbox or a move destination.
function gmailNodes(rows) {
  const labels = new Map(rows.map(row => [row.name, row]));
  const nodes = new Map();
  for (const row of rows) {
    let path = "", parentId = null;
    for (const label of row.name.split("/")) {
      path = path ? path + "/" + label : label;
      const folder = labels.get(path);
      if (!nodes.has(path)) nodes.set(path, {
        ...folder, id: folder?.id ?? "group:" + path, name: path, label,
        parentId, group: !folder,
      });
      parentId = nodes.get(path).id;
    }
  }
  return [...nodes.values()];
}

export function folderTree(rows, provider) {
  const folders = provider === "gmail" ? gmailNodes(rows) : rows;
  const nodes = new Map(folders.map(folder => [folder.id, {
    ...folder, label: folder.label ?? folder.name, children: [],
  }]));
  const roots = [];
  for (const node of nodes.values()) {
    const parent = nodes.get(node.parentId);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

// Full paths distinguish identically named destinations in Move and Settings.
export function folderPaths(rows) {
  const paths = [];
  function visit(nodes, prefix) {
    for (const node of nodes) {
      const path = prefix + node.label;
      paths.push({ ...node, path });
      visit(node.children, path + " / ");
    }
  }
  visit(folderTree(rows), "");
  return paths;
}

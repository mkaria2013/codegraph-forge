'use strict';
/** Test helper: the members of a grouped answer as one flat list, with layer, className and filePath added. */
const flat = (page) => (page.layers || []).flatMap((l) => l.classes.flatMap((c) => c.members.map((m) => ({ layer: l.layer, className: c.className, filePath: c.filePath, ...m }))));
module.exports = { flat };

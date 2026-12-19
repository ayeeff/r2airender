// Applies the R2-native overlay operations to an upstream iso3d_batch.mjs
// source string. The patch ops live in scripts/patches/r2-native.patch.json and
// are generated against the upstream file; each op must match exactly once.
export function applyR2Patch(source, ops) {
  let out = String(source || "").replace(/\r\n/g, "\n");
  const applied = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!op || typeof op.old !== "string" || typeof op.new !== "string" || !op.old) {
      throw new Error("invalid patch op at index " + i);
    }
    const first = out.indexOf(op.old);
    if (first < 0) {
      const anchor = op.old.split("\n").find((l) => l.trim().length > 0) || "";
      throw new Error("op " + i + " anchor not found: " + JSON.stringify(anchor.slice(0, 120)));
    }
    if (out.indexOf(op.old, first + 1) >= 0) {
      const anchor = op.old.split("\n").find((l) => l.trim().length > 0) || "";
      throw new Error("op " + i + " anchor not unique: " + JSON.stringify(anchor.slice(0, 120)));
    }
    out = out.slice(0, first) + op.new + out.slice(first + op.old.length);
    applied.push(i);
  }
  return { source: out, applied };
}

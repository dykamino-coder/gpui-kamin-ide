// Declared cross-application test links: the ones that are allowed by design.
//
// A test pair is one of three kinds:
// - "code link": a test imports another application's source to reuse its logic.
//   These are debt: they stay in the ratchet baseline and may only shrink.
// - "integration": by design, e.g. an acceptance test that runs real server modules
//   in-process, or a helper that uses the workspace's fixtures.
// - "artifact": a test that loads another application's built output (dist/) or
//   its package.json.
// Integration and artifact links are allowed only as entries of an explicit list,
// each with a reason. An undeclared artifact link fails; anything else undeclared
// is a code link.

export const DECLARED = "scripts/ci/bridge-app-imports.declared.json";
export const DECLARED_KINDS = ["integration", "artifact"];
const MIN_REASON = 12;

/** Another application's build output or package manifest. */
export const isArtifact = (file) => /(^|\/)dist(\/|$)/.test(file) || /(^|\/)package\.json$/.test(file);

const key = (entry) => `${entry.consumer}\0${entry.imported}`;

export function parseDeclared(text) {
  const data = JSON.parse(text);
  if (data.version !== 1 || !Array.isArray(data.links)) throw new Error("Unsupported declared-links format");
  const seen = new Set();
  return data.links.map((entry) => {
    const { kind, consumer, imported, reason } = entry ?? {};
    const shape = DECLARED_KINDS.includes(kind) && typeof consumer === "string" && typeof imported === "string"
      && typeof reason === "string" && reason.trim().length >= MIN_REASON;
    if (!shape || seen.has(key(entry))) {
      throw new Error(`Invalid or repeated declared link (kind, consumer, imported and a reason are required): ${JSON.stringify(entry)}`);
    }
    if ((kind === "artifact") !== isArtifact(imported)) {
      throw new Error(`Declared ${kind} does not match its target (an artifact is dist/ or package.json): ${JSON.stringify(entry)}`);
    }
    seen.add(key(entry));
    return { kind, consumer, imported, reason };
  });
}

/** Splits the pairs of the tree into code links (the ratchet's), declared
 *  integration and artifact links, and the problems of the declared list. */
export function splitDeclared(pairs, declared) {
  const listed = new Map(declared.map((entry) => [key(entry), entry]));
  const links = [];
  const integration = [];
  const artifacts = [];
  const problems = [];
  for (const pair of pairs) {
    const entry = listed.get(key(pair));
    listed.delete(key(pair));
    if (entry && pair.kind !== "test") {
      problems.push(`DECLARED ${entry.kind} is a ${pair.kind} pair; only tests may be declared: ${pair.consumer} -> ${pair.imported}`);
      links.push(pair);
    } else if (entry) {
      (entry.kind === "artifact" ? artifacts : integration).push(pair);
    } else if (pair.kind === "test" && isArtifact(pair.imported)) {
      problems.push(`UNDECLARED artifact: ${pair.consumer} -> ${pair.imported} (add it to ${DECLARED} with a reason)`);
    } else {
      links.push(pair);
    }
  }
  for (const entry of listed.values()) problems.push(`STALE declared ${entry.kind}: ${entry.consumer} -> ${entry.imported}`);
  return { links, integration, artifacts, problems };
}

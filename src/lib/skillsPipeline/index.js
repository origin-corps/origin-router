// Skills pipeline — imports a skills catalog into this app's skills storage,
// with duplicate-merging.
//
// SOURCE (the contract): GitHub by default (origin-corps/code,
// payloads/skills) — each skill is ONE directory containing a SKILL.md whose
// YAML-ish frontmatter (--- name: ... description: ... ---) is the entire
// contract. The OLD local folder (C:\Users\thaku\…\code-fusion\payloads\skills)
// remains available as an explicit `skillsSource.kind: "local"` opt-in for
// development, but it is no longer the default: a path that exists on one
// machine left every other install with an empty catalog. payloads/CONFLICT.md
// documents the merge policy this module implements:
//   - A pre-existing entry wins; the incoming same-name skill is skipped.
//   - Same-name duplicates within the source itself: the first one
//     (deterministic dirName order) wins, the rest are skipped.
//
// GITHUB INSTALLS write each skill's SKILL.md (the manifest this app's prompt
// block reads). Reference siblings stay in the repo; downloading all ~6,000
// of them (67 MB) on every install is not worth a minutes-long route.
//
// HOUSE RULES (repo conventions):
//   - Plain JS ESM, heavy comments, no TypeScript, no YAML dependency (the
//     frontmatter is parsed by hand — skills are DATA, and the two keys we need
//     do not justify a parser dependency).
//   - Fail-open: a malformed skill dir is recorded and skipped, never thrown
//     out of the whole run. One bad skill must not block 950 good ones.
//   - Skills are DATA — markdown + frontmatter only. NOTHING here executes,
//     evaluates or imports any skill content. We hash bytes and copy bytes.
//   - No shell, no child processes: all I/O goes through node:fs and the
//     allow-listed GitHub fetches in githubSource.js.
//   - Parameterized SQL where SQL exists (none here — see settingsRepo for the
//     settings row this module persists its lastRun into; it is parameterized).

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  cpSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, sep, basename } from "node:path";

// ─── Paths ───────────────────────────────────────────────────────────────────

// Where installed skills live in THIS app. The existing skills system is the
// agent-skills directory convention (one dir per skill, each with a SKILL.md —
// the same shape src/shared/constants/skills.js publishes and the repo's own
// .agents/skills/<name>/SKILL.md uses), rooted at the runtime data dir so the
// install follows DATA_DIR like every other piece of app state and never
// writes into the source tree at runtime.
//
// This is also the fallback for an unconfigured LOCAL source: "Local" now means
// what is on this machine, not a developer checkout path that only ever existed
// on the owner's box. A catalog elsewhere is still available by setting
// `skillsPipeline.sourceDir`.
export async function defaultDestDir() {
  const { DATA_DIR } = await import("@/lib/dataDir.js");
  return join(DATA_DIR, "skills");
}

// Resolve the configured source dir: settings key skillsPipeline.sourceDir,
// else the installed-skills directory. Fail-open — any settings problem falls
// back to the default rather than breaking the pipeline.
export async function resolveSourceDir() {
  try {
    const { getSettings } = await import("@/lib/db/repos/settingsRepo.js");
    const settings = await getSettings();
    const configured = settings?.skillsPipeline?.sourceDir;
    if (typeof configured === "string" && configured.trim()) return configured.trim();
  } catch {
    // settings unavailable (tests, first boot) — the default is still valid.
  }
  return defaultDestDir();
}

// ─── Frontmatter parsing ─────────────────────────────────────────────────────

// Strip one layer of matching quotes (single or double) plus surrounding
// whitespace. Frontmatter values in the wild arrive as `name: foo`,
// `name: "foo"` and `name: 'foo'` — all mean the same plain string.
function unquote(value) {
  const v = String(value ?? "").trim();
  if (v.length >= 2) {
    const first = v[0];
    const last = v[v.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return v.slice(1, -1).trim();
    }
  }
  return v;
}

/**
 * Parse a SKILL.md into { name, description, body }.
 *
 * YAML-ish, by hand, no YAML dependency: the contract only needs the two
 * top-level scalar keys `name` and `description` from the leading `---` block.
 * Rules:
 *   - The frontmatter is the first `---` line through the next lone `---` line.
 *     No leading `---` at all → no frontmatter (fail-open: body is the whole
 *     text, name/description come back empty and callers fall back).
 *   - Only UNINDENTED `key: value` lines start a key — nested blocks (e.g. the
 *     `metadata:` maps several catalogs carry) are ignored, and an indented
 *     `name:` can never hijack the top-level one.
 *   - A value may be a YAML block scalar (`|`, `>`, `>-`, `|-`, `|+`, `>+`) or
 *     plain text continued on indented lines. Real catalogs write long
 *     descriptions that way: `canvas` and `graphify` both fold with `>-`.
 *     Reading only the marker line turned an entire description into the
 *     literal `">-"`, which is what the skills prompt then showed the model —
 *     and what the skills cards rendered. Folded (`>`) joins with spaces,
 *     literal (`|`) keeps the line breaks.
 *   - Values are unquoted (see unquote) and NOT otherwise interpreted.
 *   - Everything after the closing `---` is the body, verbatim.
 *
 * @param {string} text raw SKILL.md contents
 */
export function parseSkillMd(text) {
  const raw = String(text ?? "");
  const lines = raw.split(/\r?\n/);
  // Frontmatter must start on the very first line to be frontmatter.
  if (!lines.length || lines[0].trim() !== "---") {
    return { name: "", description: "", body: raw };
  }
  let name = "";
  let description = "";
  let close = -1; // index of the closing `---` line
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "---") {
      close = i;
      break;
    }
    // Top-level keys only: `key: value` with no leading whitespace. Once a
    // value for a key is seen, later repeats do not overwrite (first wins,
    // matching how the catalogs use them).
    const match = /^(name|description):\s*(.*)$/i.exec(line);
    if (!match) continue;

    const key = match[1].toLowerCase();
    const inline = match[2].trim();
    const blockMarker = /^[|>][-+]?$/.test(inline) ? inline : null;

    // Continuation lines: indented, non-empty lines up to the next top-level
    // key or the closing `---`. Only consumed when they actually exist.
    const continued = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const next = lines[j];
      if (next.trim() === "---") break;
      if (!next.trim()) {
        continued.push("");
        continue;
      }
      if (!/^\s/.test(next)) break;
      continued.push(next.trim());
    }
    const hasContinuation = continued.some((chunk) => chunk !== "");

    let value;
    if (blockMarker) {
      value = blockMarker.startsWith(">")
        ? continued.filter(Boolean).join(" ")   // folded scalars read as prose
        : continued.join("\n").trim();          // literal keeps its breaks
    } else {
      value = [unquote(inline), ...continued].filter(Boolean).join(" ").trim();
    }

    if (key === "name") {
      if (!name) name = value;
    } else if (!description) {
      description = value;
    }

    // Skip past the lines just consumed so they are not re-read as keys.
    if (blockMarker || hasContinuation) i = j - 1;
  }
  if (close === -1) {
    // Unterminated frontmatter block — treat as no frontmatter (fail-open).
    return { name: "", description: "", body: raw };
  }
  const body = lines.slice(close + 1).join("\n");
  return { name, description, body };
}

// SHA-256 hex of a buffer — used to fingerprint SKILL.md files so the report
// can show whether two same-name skills are actually the same bytes.
function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

// ─── Scanning ────────────────────────────────────────────────────────────────

/**
 * Scan a skills catalog directory.
 *
 * One entry per DIRECT child directory that contains a SKILL.md. Dot-directories
 * (like payloads/skills/.system — the harness's own marker + system skills, per
 * that dir's README.md) are never treated as importable content; the same rule
 * naturally excludes loose files such as the ADDED-SKILLS.md ledger and the
 * flat `<name>-SKILL.md` scratch copies that sit next to the real dirs.
 *
 * The frontmatter `name` is used when present; when it is missing or empty the
 * directory name stands in (payloads README: renaming dirs does not require
 * editing SKILL.md, so both spellings are legitimate identities).
 *
 * Ordering is deterministic: sorted by dirName. This is what makes the
 * merge policy's "first wins" reproducible run over run (CONFLICT.md:
 * internal duplicates resolve to the first entry in directory order).
 *
 * @param {string} dir catalog directory to scan
 * @returns {Array<{dirName:string,name:string,description:string,path:string,sha256:string}>}
 */
export function scanSourceDir(dir) {
  const root = resolve(String(dir || ""));
  if (!existsSync(root)) return [];
  let dirents;
  try {
    dirents = readdirSync(root, { withFileTypes: true });
  } catch {
    return []; // unreadable dir → nothing discovered (fail-open, no throw)
  }
  const entries = [];
  for (const dirent of dirents) {
    // Directories only, and never dot-dirs (`.system`, `.extract-tmp`, …).
    if (!dirent.isDirectory() || dirent.name.startsWith(".")) continue;
    const dirPath = join(root, dirent.name);
    const skillMdPath = join(dirPath, "SKILL.md");
    if (!existsSync(skillMdPath)) continue; // not a skill dir — not importable
    // A skill dir we cannot read is still a dir with a SKILL.md: keep the
    // entry with fallback identity so the report can name it (fail-open).
    let name = dirent.name;
    let description = "";
    let hash = "";
    try {
      const buf = readFileSync(skillMdPath);
      hash = sha256Hex(buf);
      const parsed = parseSkillMd(buf.toString("utf8"));
      if (parsed.name) name = parsed.name;
      description = parsed.description || "";
    } catch {
      // Leave fallbacks; hash stays empty. Never abort the scan for one dir.
    }
    entries.push({
      dirName: dirent.name,
      name,
      description,
      path: dirPath,
      sha256: hash,
    });
  }
  entries.sort((a, b) => (a.dirName < b.dirName ? -1 : a.dirName > b.dirName ? 1 : 0));
  return entries;
}

// ─── Merging (the CONFLICT.md policy) ────────────────────────────────────────

/**
 * Merge incoming skills against what is already installed.
 *
 * Policy (payloads/CONFLICT.md, verbatim intent):
 *   1. A pre-existing entry wins. Any incoming skill whose frontmatter name
 *      already exists — case-insensitively — in `existing` is SKIPPED, never
 *      overwritten, never renamed. The conflict record carries BOTH sides'
 *      names plus the existing side's source path.
 *   2. Same-name duplicates inside `incoming` itself: the first one wins and
 *      the rest are skipped. "First" is the scan order (dirName-sorted, see
 *      scanSourceDir), so this is deterministic — the alphabetical-first
 *      directory wins, exactly like the category-path rule in CONFLICT.md.
 *
 * @param {Array} incoming scanSourceDir() output for the source catalog
 * @param {Array} existing scanSourceDir() output for the install destination
 * @returns {{toInstall:Array,toSkip:Array,conflicts:Array}}
 *   toInstall/toSkip carry the scan entries; conflicts carry
 *   { reason, incomingName, incomingDirName, incomingPath, existingName, existingPath }.
 */
export function mergeSkills(incoming, existing) {
  const inc = Array.isArray(incoming) ? incoming : [];
  const exi = Array.isArray(existing) ? existing : [];

  // Case-insensitive indexes of what is already installed. Names come from
  // frontmatter (or dirName fallback), but 24 skills in the payloads catalog
  // use a Title Case frontmatter name ("Active Directory Attacks") over a
  // kebab-case dir ("active-directory-attacks"). Matching on both keeps a
  // re-install from reporting the same skill as new forever.
  const existingByName = new Map();
  const existingByDir = new Map();
  for (const entry of exi) {
    if (!entry) continue;
    if (typeof entry.name === "string" && entry.name && !existingByName.has(entry.name.toLowerCase())) {
      existingByName.set(entry.name.toLowerCase(), entry);
    }
    if (typeof entry.dirName === "string" && entry.dirName && !existingByDir.has(entry.dirName.toLowerCase())) {
      existingByDir.set(entry.dirName.toLowerCase(), entry);
    }
  }

  const toInstall = [];
  const toSkip = [];
  const conflicts = [];
  // First-seen index of incoming names (case-insensitive) for rule 2.
  const seenIncoming = new Map();

  for (const entry of inc) {
    if (!entry || typeof entry.name !== "string" || !entry.name) continue;
    const key = entry.name.toLowerCase();

    // Rule 1 — pre-existing wins. Match by display name first, then by the
    // destination directory: a frontmatter rename must not create a duplicate.
    const incumbent =
      existingByName.get(key) ||
      (entry.dirName ? existingByDir.get(String(entry.dirName).toLowerCase()) : undefined);
    if (incumbent) {
      toSkip.push(entry);
      conflicts.push({
        reason: "existing-wins",
        incomingName: entry.name,
        incomingDirName: entry.dirName,
        incomingPath: entry.path,
        existingName: incumbent.name,
        existingPath: incumbent.path || "",
      });
      continue;
    }

    // Rule 2 — internal duplicates: first (dirName order) wins.
    const kept = seenIncoming.get(key);
    if (kept) {
      toSkip.push(entry);
      conflicts.push({
        reason: "internal-duplicate",
        incomingName: entry.name,
        incomingDirName: entry.dirName,
        incomingPath: entry.path,
        existingName: kept.name,
        existingPath: kept.path || "",
      });
      continue;
    }

    seenIncoming.set(key, entry);
    toInstall.push(entry);
  }

  return { toInstall, toSkip, conflicts };
}

// ─── Installing ──────────────────────────────────────────────────────────────

// A skill's frontmatter `name` doubles as its destination directory name
// (destDir/<name>/). Names come from catalog frontmatter — untrusted DATA —
// so they must be a single safe path segment before they can touch the
// filesystem: letters/digits/dot/dash/underscore, no separators, no "..".
// Everything the real catalogs use (kebab-case ids) passes; anything else is
// refused and recorded rather than crashing the run.
function isSafeDestSegment(name) {
  return typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && name !== "..";
}

/**
 * Install skills by copying each source dir into <destDir>/<name>/.
 *
 * - The WHOLE dir tree is copied byte-exact (SKILL.md plus any siblings the
 *   dir carries — references/, scripts/, examples/, …). node:fs cpSync does
 *   the recursive copy; no shell, no archiver, no transformation. Skill
 *   content is never read, executed or evaluated — only hashed and copied.
 * - An existing destination dir is NEVER overwritten: the skill is skipped
 *   and recorded (the CONFLICT.md "pre-existing wins" rule, enforced again at
 *   copy time — two scanners can race, the filesystem check is the last word).
 *
 * @param {Array} list scan entries (from mergeSkills().toInstall)
 * @param {{destDir:string}} opts install destination
 * @returns {{installed:Array,skipped:Array,errors:Array}}
 */
export function installSkills(list, opts = {}) {
  const destDir = resolve(String(opts.destDir || ""));
  const items = Array.isArray(list) ? list : [];
  const installed = [];
  const skipped = [];
  const errors = [];
  if (!destDir || destDir === sep) {
    return { installed, skipped, errors: [{ name: "", error: "no destination configured" }] };
  }

  for (const entry of items) {
    try {
      if (!entry || !entry.path) {
        errors.push({ name: entry?.name || "", error: "scan entry without a source path" });
        continue;
      }
      // Frontmatter name names the dest dir; dirName is the fallback (the two
      // are the same for everything in the payloads catalog).
      const baseName = isSafeDestSegment(entry.name) ? entry.name : null;
      const fallback = isSafeDestSegment(entry.dirName) ? entry.dirName : null;
      const dest = join(destDir, baseName || fallback || "");
      if (!dest || !resolve(dest).startsWith(resolve(destDir) + sep)) {
        errors.push({ name: entry.name, error: `unsafe destination name: "${entry.name}"` });
        continue;
      }
      // Refuse to overwrite: whatever is already at <name>/ stays.
      if (existsSync(dest)) {
        skipped.push({ name: entry.name, dirName: entry.dirName, reason: "dest-exists", dest });
        continue;
      }
      mkdirSync(destDir, { recursive: true });
      // Byte-exact recursive dir copy. Errors here are per-skill: record and
      // move on — one broken skill dir never blocks the rest (fail-open).
      cpSync(entry.path, dest, { recursive: true });
      installed.push({ name: entry.name, dirName: entry.dirName, dest });
    } catch (err) {
      errors.push({ name: entry?.name || "", error: err?.message || String(err) });
    }
  }
  return { installed, skipped, errors };
}

// ─── Installing from GitHub ──────────────────────────────────────────────────

// Small concurrency limiter for the raw downloads. GitHub's raw host is a CDN,
// but a 952-file install still must not open 952 sockets at once.
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Install the GitHub catalog's SKILL.md files into destDir/<dirName>/.
 *
 * The local installer copies a whole folder tree; a GitHub install fetches the
 * one file this app actually consumes (the manifest the prompt block reads).
 * Every skill is independent: a 404/timeout is recorded and the rest of the
 * catalog still lands (fail-open). Existing directories are never touched.
 *
 * @param {Array} list scan entries from runScan().toInstall (repo-relative path)
 * @param {{destDir:string, source:object}} opts destination + effective source
 * @returns {{installed:Array,skipped:Array,errors:Array}}
 */
export async function installGithubSkills(list, opts = {}) {
  const rawDest = String(opts.destDir || "").trim();
  const items = Array.isArray(list) ? list : [];
  const installed = [];
  const skipped = [];
  const errors = [];
  // Validate BEFORE resolve(): resolve("") is the process cwd, and an install
  // into the cwd is never what an empty destination meant.
  if (!rawDest) {
    return { installed, skipped, errors: [{ name: "", error: "no destination configured" }] };
  }
  const destDir = resolve(rawDest);
  const { fetchGithubSkillText } = await import("./githubSource.js");
  const outcomes = await mapLimit(items, 8, async (entry) => {
    try {
      if (!entry || !entry.path) {
        return { error: { name: entry?.name || "", error: "scan entry without a source path" } };
      }
      const baseName = isSafeDestSegment(entry.dirName)
        ? entry.dirName
        : isSafeDestSegment(entry.name)
          ? entry.name
          : null;
      if (!baseName) {
        return { error: { name: entry.name, error: `unsafe destination name: "${entry.name}"` } };
      }
      const dest = join(destDir, baseName);
      if (!dest || !resolve(dest).startsWith(resolve(destDir) + sep)) {
        return { error: { name: entry.name, error: `unsafe destination name: "${entry.name}"` } };
      }
      // Existing wins — the filesystem check is the last word, exactly like
      // the local installer (two scans can race).
      if (existsSync(dest)) {
        return { skipped: { name: entry.name, dirName: entry.dirName, reason: "dest-exists", dest } };
      }
      const text = await fetchGithubSkillText({ source: opts.source }, entry.path, entry.sha);
      mkdirSync(dest, { recursive: true });
      writeFileSync(join(dest, "SKILL.md"), text, "utf8");
      return { installed: { name: entry.name, dirName: entry.dirName, dest } };
    } catch (err) {
      return { error: { name: entry?.name || "", error: err?.message || String(err) } };
    }
  });
  for (const outcome of outcomes) {
    if (outcome.installed) installed.push(outcome.installed);
    else if (outcome.skipped) skipped.push(outcome.skipped);
    else if (outcome.error) errors.push(outcome.error);
  }
  return { installed, skipped, errors };
}

// ─── Run-level glue (what the API route calls) ───────────────────────────────
//
// runScan / runInstall resolve the source (settings kind, GitHub by default;
// an explicit sourceDir opts into the local folder) and the dest dir
// (DATA_DIR/skills), then run the pure functions above. Both accept explicit
// overrides ({ sourceDir, source, destDir }) so tests can run hermetically
// without touching settings or the real data dir.

async function resolveDestDir(override) {
  if (override && String(override).trim()) return resolve(String(override).trim());
  return defaultDestDir();
}

function githubLabel(cfg) {
  return `${cfg.owner}/${cfg.repo}@${cfg.branch} · ${cfg.path}/`;
}

// Which source a run should use. Explicit opts.source (tests) or opts.sourceDir
// (local power use) wins; otherwise settings skillsSource.kind decides, with
// GitHub as the product default.
async function resolvePipelineSource(opts = {}) {
  if (opts.source && typeof opts.source === "object") {
    const { normalizeSkillsSource } = await import("./githubSource.js");
    return { kind: "github", github: normalizeSkillsSource(opts.source) };
  }
  if (opts.sourceDir && String(opts.sourceDir).trim()) {
    return { kind: "local", sourceDir: resolve(String(opts.sourceDir).trim()) };
  }
  let settings = null;
  try {
    const { getSettings } = await import("@/lib/db/repos/settingsRepo.js");
    settings = await getSettings();
  } catch {
    // settings unavailable (first boot, tests) — the product defaults still work
  }
  const kind = settings?.skillsSource?.kind === "local" ? "local" : "github";
  if (kind === "local") {
    const configured = settings?.skillsPipeline?.sourceDir;
    const sourceDir = typeof configured === "string" && configured.trim() ? configured.trim() : await defaultDestDir();
    return { kind: "local", sourceDir: resolve(sourceDir) };
  }
  const { normalizeSkillsSource } = await import("./githubSource.js");
  return { kind: "github", github: normalizeSkillsSource(settings?.skillsSource?.github) };
}

// Validate the source dir BEFORE anything else touches the pipeline: it must
// exist and be a directory. Anything else is an Error the route turns into a
// 400 with the path in the message.
function assertSourceDir(sourceDir) {
  const src = resolve(String(sourceDir || ""));
  let stat = null;
  try {
    stat = statSync(src);
  } catch {
    /* missing → handled below */
  }
  if (!stat || !stat.isDirectory()) {
    throw new Error(`skills source dir not found: ${src}`);
  }
  return src;
}

/**
 * Scan + merge WITHOUT writing anything. Returns the full merge report.
 * Safe to call repeatedly — it only reads the source (and the GitHub tree,
 * cached for 10 min) and the destination.
 */
export async function runScan(opts = {}) {
  const source = await resolvePipelineSource(opts);
  const destDir = await resolveDestDir(opts.destDir);
  // Existing installs are scanned with the same scanner as the local source,
  // so both sides of the merge speak the same entry shape.
  const existing = scanSourceDir(destDir);

  let incoming = [];
  let notes = [];
  let sourceConfig = null;
  let sourceDir = null;
  if (source.kind === "github") {
    const { listGithubSkills } = await import("./githubSource.js");
    const list = await listGithubSkills({ source: source.github });
    sourceConfig = list.sourceConfig;
    notes = list.notes;
    incoming = list.skills;
  } else {
    sourceDir = assertSourceDir(source.sourceDir);
    incoming = scanSourceDir(sourceDir);
  }

  const { toInstall, toSkip, conflicts } = mergeSkills(incoming, existing);
  return {
    source: source.kind === "local" ? sourceDir : githubLabel(sourceConfig || source.github),
    sourceKind: source.kind,
    sourceConfig,
    sourceDir,
    destDir,
    sourceExists: true,
    notes,
    discovered: incoming.length,
    existing: existing.length,
    toInstallCount: toInstall.length,
    toSkipCount: toSkip.length,
    toInstall, // full entries — the UI previews what WOULD land
    toSkip,
    conflicts,
  };
}

// Persist lastRun (and the scan snapshot it came from) into settings under the
// skillsPipeline key. Shallow top-level merge in updateSettings means we must
// carry the rest of the skillsPipeline object ourselves.
async function persistRunState(patch) {
  try {
    const { getSettings, updateSettings } = await import("@/lib/db/repos/settingsRepo.js");
    const settings = await getSettings();
    const current = settings?.skillsPipeline || {};
    await updateSettings({ skillsPipeline: { ...current, ...patch } });
  } catch {
    // Settings persistence is best-effort: the install already happened on
    // disk, and a failed bookkeeping write must not fail the run (fail-open).
  }
}

/**
 * Full run: scan → merge → copy. Writes ONLY into destDir; never overwrites.
 * Persists { lastRun, lastReport } into settings for the GET surface.
 */
export async function runInstall(opts = {}) {
  const report = await runScan(opts);
  const result =
    report.sourceKind === "github"
      ? await installGithubSkills(report.toInstall, { destDir: report.destDir, source: report.sourceConfig })
      : installSkills(report.toInstall, { destDir: report.destDir });
  const at = new Date().toISOString();
  const lastRun = {
    at,
    action: "install",
    source: report.source,
    destDir: report.destDir,
    discovered: report.discovered,
    installed: result.installed.length,
    skipped: result.skipped.length + report.toSkipCount,
    errors: result.errors.length,
  };
  await persistRunState({
    lastRun,
    // Small snapshot for the dashboard: counts plus the conflict ledger.
    lastReport: {
      at,
      source: report.source,
      discovered: report.discovered,
      conflicts: report.conflicts,
      skipped: report.toSkip.map((s) => ({ name: s.name, dirName: s.dirName })),
    },
  });
  return { ...report, install: result, lastRun };
}

/**
 * Install exactly one skill by (case-insensitive) name. Reuses the same
 * scan → merge machinery so the single skill still obeys every CONFLICT.md
 * rule — an existing entry or a name already claimed inside the source means
 * a skip, not an overwrite.
 */
export async function installOne(rawName, opts = {}) {
  const wanted = String(rawName || "").trim().toLowerCase();
  if (!wanted) throw new Error("install-one requires a skill name");
  const report = await runScan(opts);
  const match = report.toInstall.find((s) => s.name.toLowerCase() === wanted);
  const at = new Date().toISOString();
  if (!match) {
    const known = report.toSkip.find((s) => s.name.toLowerCase() === wanted);
    const lastRun = {
      at,
      action: "install-one",
      source: report.source,
      destDir: report.destDir,
      installed: 0,
      skipped: 1,
      errors: 0,
      reason: known ? "conflict" : "not-found",
    };
    await persistRunState({ lastRun });
    return { ...report, install: { installed: [], skipped: [known || { name: rawName, reason: "not-found" }], errors: [] }, lastRun };
  }
  const result =
    report.sourceKind === "github"
      ? await installGithubSkills([match], { destDir: report.destDir, source: report.sourceConfig })
      : installSkills([match], { destDir: report.destDir });
  const lastRun = {
    at,
    action: "install-one",
    source: report.source,
    destDir: report.destDir,
    installed: result.installed.length,
    skipped: result.skipped.length,
    errors: result.errors.length,
  };
  await persistRunState({ lastRun });
  return { ...report, install: result, lastRun };
}

/**
 * Status for GET: configured source, destination, what is installed now, and
 * the last persisted run. The live scan is included when it works; a bad
 * source dir degrades to an error note instead of a 500 (fail-open) — the
 * page stays usable and can still fix the source via settings.
 */
export async function pipelineStatus(opts = {}) {
  const source = await resolvePipelineSource(opts);
  const destDir = await resolveDestDir(opts.destDir);

  let installedEntries = [];
  try {
    installedEntries = scanSourceDir(destDir);
  } catch {
    // dest unreadable → treated as empty
  }

  let lastRun = null;
  let lastReport = null;
  try {
    const { getSettings } = await import("@/lib/db/repos/settingsRepo.js");
    const settings = await getSettings();
    lastRun = settings?.skillsPipeline?.lastRun || null;
    lastReport = settings?.skillsPipeline?.lastReport || null;
  } catch { /* settings unavailable — still report the filesystem truth */ }

  let incoming = [];
  let notes = [];
  let sourceConfig = null;
  let sourceDir = null;
  let discovered = 0;
  let merged = { toSkip: [], conflicts: [] };
  let scanError = "";
  try {
    if (source.kind === "github") {
      const { listGithubSkills } = await import("./githubSource.js");
      const list = await listGithubSkills({ source: source.github });
      sourceConfig = list.sourceConfig;
      notes = list.notes;
      incoming = list.skills;
    } else {
      sourceDir = assertSourceDir(source.sourceDir);
      incoming = scanSourceDir(sourceDir);
    }
    discovered = incoming.length;
    merged = mergeSkills(incoming, installedEntries);
  } catch (err) {
    scanError = err?.message || String(err);
  }

  return {
    source: source.kind === "local" ? sourceDir || source.sourceDir : githubLabel(sourceConfig || source.github),
    sourceKind: source.kind,
    sourceConfig,
    sourceExists: !scanError,
    destDir,
    discovered,
    installed: installedEntries.length,
    installedNames: installedEntries.map((s) => s.name),
    // The prompt block reads this list: name + the frontmatter description it
    // was installed with. Kept beside installedNames (strings) so old callers
    // keep working.
    skills: installedEntries.map((s) => ({
      name: s.name,
      dirName: s.dirName,
      description: s.description || "",
    })),
    skipped: merged.toSkip.length,
    conflicts: merged.conflicts,
    notes,
    scanError,
    lastRun,
    lastReport,
  };
}

// Token launch radar, entrypoint (Node 22, standard library only).
//
// Inputs and outputs:
//   reads  the sealed DefiLlama snapshot (default /input/snapshot.json, or --input <file|dir>)
//   writes /output/board.json  - the ranked pre-token board the gate grades
//          /output/data.js     - the same board as a script the dashboard loads
//          /output/dashboard/  - this repository's static page, copied across
//          /output/screenshots/ - the three hand-in images, copied across
//          /output/dossier.json - the judge-facing summary, built last
//
// Scoring lives in lib/model.ts; the dossier builder is the vendored
// make.fun library in vendor/makefun-board.ts. Outside the grader's
// container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));

// Scorer caps from reference/gate.json: the text cap shapes dossier bytes,
// the screenshot caps refuse a hand-in that breaks them.
const DOSSIER_TEXT_CAP = 65_536;
const SHOT_CAPS = { max: 4, max_bytes: 524_288 };
const SHOT_NAME_OK = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** Value of `--flag value` or `--flag=value`, else the fallback. */
function flagValue(flag: string, fallback: string): string {
  const spaced = process.argv.indexOf(`--${flag}`);
  if (spaced >= 0 && spaced + 1 < process.argv.length) return process.argv[spaced + 1]!;
  const joined = process.argv.find((a) => a.startsWith(`--${flag}=`));
  return joined === undefined ? fallback : joined.slice(flag.length + 3);
}

function fail(code: number, message: string): never {
  process.stderr.write(message);
  process.exit(code);
}

/** Copy the regular, non-hidden files of one folder into another; returns the names copied. */
function mirrorFolder(fromDir: string, toDir: string): string[] {
  if (!existsSync(fromDir)) return [];
  mkdirSync(toDir, { recursive: true });
  const names: string[] = [];
  for (const name of readdirSync(fromDir)) {
    if (name.startsWith('.')) continue;
    const source = join(fromDir, name);
    if (!statSync(source).isFile()) continue;
    copyFileSync(source, join(toDir, name));
    names.push(name);
  }
  return names;
}

const inputArg = flagValue('input', '/input');
const snapshotPath = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(snapshotPath)) {
  fail(2, `token radar: no snapshot at ${snapshotPath}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
}
const outputDir = flagValue('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const refusal = boardIssue(board, snapshot);
if (refusal !== null) {
  fail(1, `token radar: the model wrote a board the gate refuses: ${refusal}\n`);
}

mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outputDir, 'data.js'), dataScript(radar));

mirrorFolder(join(repoRoot, 'dashboard'), join(outputDir, 'dashboard'));
const shots = mirrorFolder(join(repoRoot, 'screenshots'), join(outputDir, 'screenshots'));
if (shots.length < 3) {
  fail(1, `token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`);
}
for (const name of shots) {
  if (!SHOT_NAME_OK.test(name)) {
    fail(1, `token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
  }
}

// Dossier last: the scorer rebuilds it from /output and compares bytes.
writeFileSync(
  join(outputDir, 'dossier.json'),
  buildDossier(outputDir, { text_max_bytes: DOSSIER_TEXT_CAP, screenshots: SHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }),
);

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside)\n` +
    `token radar: wrote ${join(outputDir, 'board.json')}, ${join(outputDir, 'data.js')}, ${join(outputDir, 'dashboard')} (3 files), ${join(outputDir, 'screenshots')} (${shots.length} images) and ${join(outputDir, 'dossier.json')}\n`,
);

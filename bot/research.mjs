// Research export driver (GitHub Actions `research-export.yml`, every 6 h, plus manual dispatch; spec 2026-12-21 §2).
// Reads the live state (GET only) and writes the Ruby research files (core/research.mjs) to their own branch of the private
// data repo. Record only. Logs print counts and the commit sha only: this repo's Actions logs are public.
// Local mode: STATE_IN=state.json RESEARCH_OUT=dir (no token, no network).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { store } from '../core/github.mjs';
import { buildExport, exportResearch, stateRows } from '../core/research.mjs';

// Same export into a local directory; only files whose content changed are written. → { files: changed, total }
export async function exportLocal(state, dir, { now = Date.now() } = {}) {
  const read = p => readFile(join(dir, p), 'utf8').catch(() => null);
  const files = await buildExport(state, read, { now });
  let n = 0;
  for (const [p, content] of files) {
    if (await read(p) === content) continue;
    await mkdir(dirname(join(dir, p)), { recursive: true });
    await writeFile(join(dir, p), content);
    n++;
  }
  return { files: n, total: files.size };
}

const counts = state => Object.entries(stateRows(state).rows).map(([f, r]) => `${f.replace('.json', '')} ${r.length}`).join(', ');

const usage = m => Object.assign(new Error(m), { usage: true });

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const env = process.env;
  try {
    if (env.STATE_IN) {
      if (!env.RESEARCH_OUT) throw usage('Set RESEARCH_OUT (a directory) with STATE_IN.');
      const state = JSON.parse(await readFile(env.STATE_IN, 'utf8'));
      const r = await exportLocal(state, env.RESEARCH_OUT);
      console.log(`research (local): rows ${counts(state)}; ${r.files} of ${r.total} files written`);
    } else {
      if (!env.DATA_TOKEN) throw usage('Set DATA_TOKEN (fine-grained token, Contents read/write on the data repo only).');
      const repo = env.DATA_REPO || 'fredyu1996/aster-desk-data', live = env.DATA_BRANCH || 'stocks-state', branch = env.RESEARCH_BRANCH || 'ruby-research';
      const reload = () => store({ token: env.DATA_TOKEN, repo, branch: live }).read();
      const { state, ref } = await reload();
      if (!state) throw usage('no state on the data branch');
      const r = await exportResearch(state, { token: env.DATA_TOKEN, repo, branch, liveBranch: live, sourceRef: ref, reload });
      console.log(`research: rows ${counts(state)}; ${r.files} files changed; ${r.files ? `commit ${r.sha}` : 'no commit'}`);
    }
  } catch (e) {
    // Public Actions logs: never print error text, it can quote the private state (Node's JSON.parse quotes its input).
    const http = /HTTP (\d+)$/.exec(e?.message ?? '')?.[1];
    console.error(e?.usage ? `research: ${e.message}` : `research: failed (${e?.name ?? 'Error'}${http ? `, HTTP ${http}` : ''})`);
    process.exitCode = 1;
  }
}

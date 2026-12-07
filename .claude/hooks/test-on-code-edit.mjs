// PostToolUse(Edit|Write): run `npm test` after a code file changes; on failure exit 2
// so the failing output is fed straight back to Claude instead of surfacing in a later review.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw || '{}');
const file = input.tool_input?.file_path || input.tool_response?.filePath || '';
const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const rel = path.relative(root, path.resolve(file));

const isCode = /\.(mjs|cjs|js|json)$/i.test(file);
const inRepo = file && !rel.startsWith('..') && !path.isAbsolute(rel);
const ignored = /(^|[\\/])(node_modules|\.claude)[\\/]|package-lock\.json$/i.test(rel);
if (!isCode || !inRepo || ignored) process.exit(0);

const run = spawnSync('npm test', { cwd: root, shell: true, encoding: 'utf8' });
if (run.status === 0) process.exit(0);

const out = `${run.stdout || ''}${run.stderr || ''}`.split('\n');
console.error(`npm test FAILED after editing ${rel} (exit ${run.status}). Last lines:\n` + out.slice(-40).join('\n'));
process.exit(2);

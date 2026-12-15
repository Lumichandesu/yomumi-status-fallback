import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const workflows = new URL('.github/workflows/', root);

test('each Pages retry selects only the artifact uploaded in that attempt', async () => {
  const paths = (await readdir(workflows)).filter(name => name.endsWith('.yml')).map(name => new URL(name, workflows));
  if ((await readdir(root)).includes('fallback-workflow.yml')) paths.push(new URL('fallback-workflow.yml', root));
  let pairs = 0;
  for (const path of paths) {
    const steps = (await readFile(path, 'utf8')).split(/^      - /m);
    const upload = steps.findIndex(s => s.includes('uses: actions/upload-pages-artifact@'));
    if (upload < 0) continue;
    const deploy = steps.findIndex(s => s.includes('uses: actions/deploy-pages@'));
    assert.ok(deploy > upload, path.pathname);
    const name = steps[upload].match(/^          name: (.+)$/m)?.[1];
    const selected = steps[deploy].match(/^          artifact_name: (.+)$/m)?.[1];
    assert.ok(name, path.pathname);
    assert.equal(name, selected);
    assert.match(name, /\$\{\{\s*github\.run_attempt\s*\}\}/);
    const artifacts = [];
    for (const attempt of [1, 2, 3]) {
      const current = name.replace(/\$\{\{\s*github\.run_attempt\s*\}\}/, String(attempt));
      artifacts.push(current);
      assert.deepEqual(artifacts.filter(value => value === current), [current]);
    }
    const wait = steps.slice(upload + 1, deploy).join('\n');
    assert.ok(wait.includes('steps.upload.outputs.artifact_id'));
    assert.ok(wait.includes(name.replace(/\$\{\{\s*github\.run_attempt\s*\}\}/, '$GITHUB_RUN_ATTEMPT')));
    pairs++;
  }
  assert.ok(pairs > 0);
});

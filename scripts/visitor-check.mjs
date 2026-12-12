import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { visitorObservation } from '../public/visitor-model.mjs';
import { inspectBrowser } from './browser.mjs';

export async function observeBrowser(chromium, executablePath) {
  // A new profile has no Yomumi session, owner credentials, proxy, or special request headers.
  const browser = await chromium.launch({executablePath, headless: false, chromiumSandbox:true, timeout: 20_000});
  try {
    return await inspectBrowser(browser);
  } finally { await browser.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.GITHUB_ACTIONS !== 'true' || !process.env.GITHUB_OUTPUT || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw new Error('External checks require a GitHub-hosted runner');
  const {chromium}=await import('playwright-core');
  let result='unverified';
  try {result = await observeBrowser(chromium,'/usr/bin/google-chrome');} catch { /* Keep an inconclusive observation if the browser cannot run. */ }
  const value=JSON.stringify(visitorObservation('github_hosted',result,new Date().toISOString()));
  await appendFile(process.env.GITHUB_OUTPUT,'observation='+value+'\n');
  console.log(value); // Fixed schema only. Do not publish remote HTML, headers or runner addresses.
}

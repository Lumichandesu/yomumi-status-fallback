import { accessResult, expectedPage, HOME_TITLE, HOLDING_TITLE } from '../public/visitor-model.mjs';

const root = 'https://yomumi.moe/';
const landing = root + 'coming-soon/';

const permitted = url => url === root || url === landing;

export function classifyLanding({ url, redirects, status, mime, confirmed, suspected, pageTitle, headingVisible, headingText }, now) {
  const restriction = accessResult(status, confirmed, suspected);
  if (restriction) return restriction;
  if (!status || status === 404 || status >= 500) return 'unavailable';
  if (status !== 200 || !permitted(url) || redirects[0] !== root || redirects.at(-1) !== url || redirects.length > 2 ||
      (redirects.length === 2 && url !== landing) ||
      redirects.some(target => !permitted(target)) || mime?.split(';')[0].trim().toLowerCase() !== 'text/html') return 'unexpected_page';
  if (expectedPage(now) === 'homepage') {
    return url === root && pageTitle === HOME_TITLE && headingVisible && headingText?.trim()
      ? 'homepage' : 'unexpected_page';
  }
  return pageTitle === HOLDING_TITLE && headingVisible && /\bComing\s+Soon\b/i.test(headingText) ? 'coming_soon' : 'unexpected_page';
}

// Runs in Chrome. A headline under the loading screen does not count as seen.
export function unobscuredHeadline(homepage) {
  const heading = document.querySelector(homepage
    ? '[data-yomumi-public-home="true"] #home-spotlight h1[data-spotlight-title]'
    : 'main[data-yomumi-coming-soon] h1#launch-heading');
  const logo = homepage && heading?.querySelector('img[data-spotlight-logo]');
  const useLogo = logo && !logo.hidden && logo.complete && logo.naturalWidth > 0;
  const word = useLogo ? logo : heading?.querySelector(homepage ? '[data-spotlight-title-text]' : '[data-coming-soon-word]');
  if (!word || (!useLogo && !word.textContent.trim()) || !word.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return false;
  const box = word.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return false;
  const centerX = box.left + box.width / 2, centerY = box.top + box.height / 2;
  if (centerX < 0 || centerX >= innerWidth || centerY < 0 || centerY >= innerHeight) return false;
  if (!heading.contains(document.elementFromPoint(centerX,centerY))) return false;
  if (homepage) return (useLogo ? heading.textContent : heading.innerText).trim() || false;
  // The title follows the visitor's language and the headline cycles through
  // translations. Check the actual visible word, never the screen-reader copy.
  const text = word.textContent.trim();
  if (text === 'Coming Soon') return text;
  try {
    const translations = JSON.parse(word.dataset.comingSoonLocales);
    if (translations.some(([lang, copy]) => lang === word.lang && copy === text)) return 'Coming Soon';
  } catch { /* A broken translation list cannot verify a localized word. */ }
  return false;
}

export async function inspectBrowser(browser, { now = Date.now, navigationMs = 25000, renderMs = 12000 } = {}) {
  const context = await browser.newContext({ serviceWorkers:'block', locale:'en-US', viewport:{width:1280,height:800}, acceptDownloads:false });
  const page = await context.newPage();
  let rejectedNavigation = false;
  await page.route('**/*', async route => {
    const request = route.request();
    if (request.isNavigationRequest() && request.frame() === page.mainFrame() && !permitted(request.url())) {
      rejectedNavigation = true;
      return route.abort();
    }
    if (!['GET','HEAD','OPTIONS'].includes(request.method())) return route.abort();
    return route.continue();
  });
  const response = await page.goto(root,{waitUntil:'domcontentloaded',timeout:navigationMs}).catch(()=>null);
  if (rejectedNavigation) return 'unexpected_page';
  if (!response) return 'unavailable';
  const redirects=[];
  for (let request=response.request();request;request=request.redirectedFrom()) redirects.unshift(request.url());
  const headers=response.headers();
  const restriction = accessResult(response.status(), headers['cf-mitigated'] === 'challenge');
  if (restriction) return restriction;
  const displayedTitle = await page.title();
  const homepage = expectedPage(now()) === 'homepage';
  // The English Open Graph title stays fixed when the page localizes itself.
  const pageTitle = !homepage && displayedTitle.startsWith('Yomumi - ')
    ? await page.evaluate(() => document.querySelector('meta[property="og:title"]')?.content)
    : displayedTitle;
  const suspected = /just a moment|attention required/i.test(displayedTitle);
  const state={url:page.url(), redirects, status:response.status(), mime:headers['content-type'], suspected, pageTitle, headingVisible:false, headingText:''};
  if (response.status() === 200 && !suspected && pageTitle === (homepage ? HOME_TITLE : HOLDING_TITLE)) {
    const sample = await page.waitForFunction(unobscuredHeadline,homepage,{timeout:renderMs}).catch(()=>null);
    if (sample) {
      state.headingText = await sample.jsonValue();
      state.headingVisible = true;
      await sample.dispose();
    }
  }
  const finalTitle = await page.title();
  if (rejectedNavigation || page.url() !== state.url ||
      (finalTitle !== displayedTitle && (homepage || !finalTitle.startsWith('Yomumi - ')))) return 'unexpected_page';
  return classifyLanding(state, now());
}

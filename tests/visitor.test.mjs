import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { mountVisitorChecks } from '../public/visitor-client.mjs';
import { classifyLanding as classify, unobscuredHeadline } from '../scripts/browser.mjs';
const classifyLanding = page => classify(page, 0);

test('the brand is a native link to Yomumi even without scripts', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const find = id => html.match(new RegExp('<a [^>]*id="' + id + '"[^>]*>'))?.[0] ?? '';
  assert.ok(find('nav-brand').includes('href="https://yomumi.moe/"'));
  assert.ok(find('nav-brand').includes('aria-label="Yomumi home"'));
  assert.ok(find('nav-status').includes('href="#status"'));
  assert.ok(find('nav-incidents').includes('href="#incidents"'));
});
import { BETA_AT, HOME_TITLE, validVisitor, visitorObservation, visitorView } from '../public/visitor-model.mjs';

const root='https://yomumi.moe/', destination=root+'coming-soon/';
const ok={url:destination,redirects:[root,destination],status:200,mime:'text/html; charset=utf-8',pageTitle:'Yomumi - Coming Soon | Every Story Begins with a Dream',headingVisible:true,headingText:'Yomumi: Coming Soon'};
test('the public browser must reach and render the official landing from the root',()=>{
  assert.equal(classifyLanding(ok),'coming_soon');
  assert.equal(classifyLanding({...ok, url:root, redirects:[root]}),'coming_soon');
  for (const bad of [{url:'https://example.org/'},{redirects:[destination]}, {redirects:[root,'https://example.org/',destination]}, {headingVisible:false},{mime:'application/json'},{headingText:'Sign in'},{pageTitle:'Other page'}]) {
    assert.equal(classifyLanding({...ok,...bad}),'unexpected_page');
  }
  assert.equal(classifyLanding({...ok,status:403}),'forbidden');
  assert.equal(classifyLanding({...ok,status:401}),'auth_required');
  assert.equal(classifyLanding({...ok,status:429}),'rate_limited');
  assert.equal(classifyLanding({...ok,status:403,confirmed:true}),'cf_challenge');
  assert.equal(classifyLanding({...ok,status:200,suspected:true}),'possible_challenge');
  assert.equal(classifyLanding({...ok,status:503,suspected:true}),'unavailable');
  assert.equal(classifyLanding({...ok,status:200,confirmed:true}),'cf_challenge');
  assert.equal(classifyLanding({...ok,status:503}),'unavailable');
});
test('external results cannot be substituted between networks or kept green after expiry',()=>{
  const now=Date.UTC(2026,10,21,1);
  const value=visitorObservation('github_hosted','coming_soon',new Date(now).toISOString());
  assert.equal(visitorView(value,'github_hosted',now).state,'operational');
  assert.equal(visitorView(value,'cloudflare_public_http',now).state,'unknown');
  assert.equal(visitorView(value,'github_hosted',now+91*60_000).label,'Observation expired');
  assert.equal(validVisitor({...value,status:'unknown'},'github_hosted',now),false);
  assert.equal(validVisitor({...value,token:'extra'},'github_hosted',now),false);
  assert.equal(validVisitor({...value,checkedAt:'2026-02-31T00:00:00.000Z'},'github_hosted',now),false);
  assert.equal(validVisitor({...value,checkedAt:new Date(now+60_001).toISOString()},'github_hosted',now),false);
});
test('the browser waits until the visible word is on screen and unobstructed',()=>{
  function frame({hit=true,visible=true,left=12,wordText='Coming Soon'}={}) {
    const word={textContent:wordText,checkVisibility:()=>visible,getBoundingClientRect:()=>({left,top:10,width:120,height:50})};
    const heading={innerText:'Yomumi: Coming Soon',querySelector:()=>word,contains:target=>target===word};
    const document={querySelector:()=>heading,elementFromPoint:()=>hit?word:{id:'loading-overlay'}};
    return vm.runInNewContext('('+unobscuredHeadline.toString()+')()', {document, innerWidth:640, innerHeight:480});
  }
  assert.equal(frame(),'Coming Soon');
  for(const state of [{hit:false},{visible:false},{left:1000},{wordText:''}]) assert.equal(frame(state),false);
});

test('a visible homepage must arrive directly at the apex, and only from launch', () => {
  const live = {...ok, url:root, redirects:[root], pageTitle:HOME_TITLE, headingText:'Featured series'};
  assert.equal(classify(live, BETA_AT-1),'unexpected_page');
  assert.equal(classify(live, BETA_AT),'homepage');
  assert.equal(classify(ok, BETA_AT),'unexpected_page');
  for (const bad of [{url:destination, redirects:[root,destination]}, {redirects:[root,root]},
    {headingVisible:false}, {headingText:' '}, {pageTitle:'Sign in'}, {mime:'text/plain'}]) {
    assert.equal(classify({...live,...bad}, BETA_AT),'unexpected_page');
  }
  assert.equal(classify({...live, status:503},BETA_AT),'unavailable');
  assert.equal(classify({...live, confirmed:true},BETA_AT),'cf_challenge');
});

test('the public panel requires phase-specific observations from each independent network', () => {
  const at = delta => new Date(BETA_AT+delta).toISOString();
  for (const source of ['cloudflare_browser','github_hosted','cloudflare_public_http']) {
    const before = visitorObservation(source,'coming_soon',at(-1));
    const after = visitorObservation(source,'homepage',at(0));
    assert.equal(visitorView(before,source,BETA_AT).state,'unknown');
    assert.equal(visitorView({...before,checkedAt:at(0)},source,BETA_AT).state,'degraded');
    assert.equal(visitorView(after,source,BETA_AT).label,'Homepage verified');
    assert.equal(visitorView(after,source,BETA_AT+90*60000+1).state,'unknown');
    assert.equal(visitorView(after,source,BETA_AT-1).state,'degraded');
    assert.equal(validVisitor({...after,result:['homepage']},source,BETA_AT),false);
    for (const other of ['cloudflare_browser','github_hosted','cloudflare_public_http']) {
      if (other !== source) assert.equal(visitorView(after,other,BETA_AT).state,'unknown');
    }
  }
});

test('the translated word must be visible and belong to the page translation list', () => {
  const word={lang:'ja',textContent:'近日公開',dataset:{comingSoonLocales:JSON.stringify([['ja','近日公開','ltr']])},
    checkVisibility:()=>true,getBoundingClientRect:()=>({left:1,top:1,width:100,height:40})};
  const heading={innerText:'Coming Soon',querySelector:()=>word,contains:target=>target===word};
  const document={querySelector:()=>heading,elementFromPoint:()=>word};
  const frame=()=>vm.runInNewContext('('+unobscuredHeadline.toString()+')()', {document,innerWidth:640,innerHeight:480});
  assert.equal(frame(),'Coming Soon');
  word.textContent='Sign in';
  assert.equal(frame(),false);
});

test('challenge evidence stays distinct from denied, limited, heuristic and legacy measurements',()=>{
  for (const [result,label] of Object.entries({
    challenge:'Access restricted', cf_challenge:'Cloudflare challenge', possible_challenge:'Possible challenge',
    forbidden:'Access denied (403)', auth_required:'Sign-in required (401)', rate_limited:'Rate limited (429)',
  })) {
    const sample = visitorObservation('cloudflare_browser',result,new Date(BETA_AT).toISOString());
    assert.equal(Object.keys(sample).length,5);
    assert.deepEqual(visitorView(sample,'cloudflare_browser',BETA_AT),{state:'unknown',label,time:sample.checkedAt});
    assert.equal(validVisitor({...sample,status:'operational'},'cloudflare_browser',BETA_AT),false);
  }
});

const rawUrl='https://raw.githubusercontent.com/Lumichandesu/yomumi-status/main/public/visitor.json';
function mountFixture(fallback=false) {
  const verdict={},time={removeAttribute(){}},calls=[];
  const row={querySelector:selector=>selector==='time'?time:verdict};
  const doc={getElementById:id=>id==='visitor-checks'||id==='visitor-github_hosted'?row:null};
  const win={setTimeout,clearTimeout,fetch:(url,options)=>{
    if (![rawUrl,'./visitor.json'].includes(url)) return Promise.resolve(new Response(null,{status:503}));
    return new Promise(resolve=>calls.push({url,options,respond:(sample,status=200)=>{
      resolve(new Response(typeof sample==='string'?sample:JSON.stringify(sample),{status}));
    }}));
  }};
  return {app:mountVisitorChecks(win,doc,fallback),calls,verdict,time};
}
const ghSample=(result,age=0)=>visitorObservation('github_hosted',result,new Date(Date.now()-age).toISOString());

test('primary shows newest measured GitHub Chrome result in either delivery order',async()=>{
  for(const rawFirst of [true,false]) {
    const {app,calls,verdict,time}=mountFixture();
    const done=app.refresh();
    const old=ghSample('forbidden',30_000),recent=ghSample('rate_limited',2_000);
    assert.deepEqual(calls.map(c=>c.url),['./visitor.json',rawUrl]);
    for (const {options} of calls) {
      assert.equal(options.credentials,'omit');
      assert.equal(options.redirect,'error');
    }
    calls[Number(rawFirst)].respond(recent);
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(time.dateTime,recent.checkedAt);
    calls[Number(!rawFirst)].respond(old);
    await done;
    assert.equal(time.dateTime,recent.checkedAt);
    assert.equal(verdict.textContent,'Rate limited (429)');
    app.destroy();
  }
});

test('primary fails over to raw text, rejects malformed updates, and never rolls back',async()=>{
  const {app,calls,verdict,time}=mountFixture();
  const measured=ghSample('forbidden',5000);
  let done=app.refresh();
  calls[0].respond('not available',503);
  calls[1].respond(measured);
  await done;
  assert.equal(verdict.textContent,'Access denied (403)');
  for(const invalid of ['{', ' '.repeat(513)+JSON.stringify(ghSample('rate_limited')),
        ghSample('rate_limited',-120_000), {...ghSample('rate_limited'),vantage:'cloudflare_browser'},
        {...ghSample('rate_limited'),detail:'discard'},ghSample('rate_limited',20_000)]) {
    done=app.refresh();
    calls.at(-1).respond(invalid);
    calls.at(-2).respond(ghSample('unverified',60_000));
    await done;
    assert.equal(time.dateTime,measured.checkedAt);
    assert.equal(verdict.textContent,'Access denied (403)');
  }
  app.destroy();
});

test('fallback uses only raw for Chrome and retains the 90-minute expiry',async()=>{
  const {app,calls,verdict}=mountFixture(true);
  const done=app.refresh();
  assert.deepEqual(calls.map(c=>c.url),[rawUrl]);
  calls[0].respond(ghSample('forbidden',91*60000));
  await done;
  assert.equal(verdict.textContent,'Observation expired');
  app.destroy();
});

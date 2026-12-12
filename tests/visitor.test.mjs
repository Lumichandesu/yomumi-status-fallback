import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { classifyLanding as classify, unobscuredHeadline } from '../scripts/browser.mjs';
const classifyLanding = page => classify(page, 0);
import { BETA_AT, HOME_TITLE, validVisitor, visitorObservation, visitorView } from '../public/visitor-model.mjs';

const root='https://yomumi.moe/', destination=root+'coming-soon/';
const ok={url:destination,redirects:[root,destination],status:200,mime:'text/html; charset=utf-8',pageTitle:'Yomumi - Coming Soon | Every Story Begins with a Dream',headingVisible:true,headingText:'Yomumi: Coming Soon'};
test('the public browser must reach and render the official landing from the root',()=>{
  assert.equal(classifyLanding(ok),'coming_soon');
  assert.equal(classifyLanding({...ok, url:root, redirects:[root]}),'coming_soon');
  for (const bad of [{url:'https://example.org/'},{redirects:[destination]}, {redirects:[root,'https://example.org/',destination]}, {headingVisible:false},{mime:'application/json'},{headingText:'Sign in'},{pageTitle:'Other page'}]) {
    assert.equal(classifyLanding({...ok,...bad}),'unexpected_page');
  }
  assert.equal(classifyLanding({...ok,status:403}),'challenge');
  assert.equal(classifyLanding({...ok,status:200,challenge:true}),'challenge');
  assert.equal(classifyLanding({...ok,status:503}),'unavailable');
});
test('external results cannot be substituted between networks or kept green after expiry',()=>{
  const now=Date.UTC(2026,10,21,1);
  const value=visitorObservation('github_hosted','coming_soon',new Date(now).toISOString());
  assert.equal(visitorView(value,'github_hosted',now).state,'operational');
  assert.equal(visitorView(value,'cloudflare_public_http',now).state,'unknown');
  assert.equal(visitorView(value,'github_hosted',now+46*60_000).label,'Observation expired');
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
  assert.equal(classify({...live, challenge:true},BETA_AT),'challenge');
});

test('the public panel requires phase-specific observations from each independent network', () => {
  const at = delta => new Date(BETA_AT+delta).toISOString();
  for (const source of ['cloudflare_browser','github_hosted','cloudflare_public_http']) {
    const before = visitorObservation(source,'coming_soon',at(-1));
    const after = visitorObservation(source,'homepage',at(0));
    assert.equal(visitorView(before,source,BETA_AT).state,'unknown');
    assert.equal(visitorView({...before,checkedAt:at(0)},source,BETA_AT).state,'degraded');
    assert.equal(visitorView(after,source,BETA_AT).label,'Homepage verified');
    assert.equal(visitorView(after,source,BETA_AT+45*60000+1).state,'unknown');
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

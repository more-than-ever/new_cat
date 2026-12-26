const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const page=(name,ext='wxss')=>fs.readFileSync(path.resolve(__dirname,'../../pages',name,name+'.'+ext),'utf8');

test('home and creation banners keep their aspect ratio at large type and on narrow displays',()=>{
  for(const [route,selector] of [['index','homeDuo'],['room','createHeroImg']]){
    assert.match(page(route,'wxml'),new RegExp('<image class="'+selector+'"[^>]*mode="widthFix"'));
    const rules=[...page(route).matchAll(new RegExp('\\.'+selector+'\\s*\\{([^}]*)\\}','g'))];
    assert.ok(rules.some(m=>/width:100%/.test(m[1])));
    for(const m of rules)assert.doesNotMatch(m[1],/max-height|height:\s*\d|scale[XY]\(/);
  }
});

test('room keeps a scrollable list, a separate footer and a single-column option for large type',()=>{
  const css=page('room'),wxml=page('room','wxml');
  assert.match(wxml,/scroll-y class="rosterScroll [^"]*longRoster[^"]*"[^>]*bindscroll="rememberRosterScroll"/);
  const ready=wxml.slice(wxml.indexOf('class="readyContent"'));
  const footer=ready.indexOf('<view class="sdvStickyBar roomFooterBar">');
  assert.match(ready,/<scroll-view class="roomBodyScroll"[^>]*scroll-y/);
  assert.ok(footer>ready.lastIndexOf('</scroll-view>') && ready.lastIndexOf('</scroll-view>')>0,'footer outside the lobby scroll area');
  assert.match(css,/\.rosterScroll\{[^}]*height:auto;max-height:\d+px/);
  assert.match(css,/\.fontLarge \.rosterGrid\{grid-template-columns:1fr/);
  assert.match(css,/\.roomFooterBar\{[^}]*env\(safe-area-inset-bottom\)/);
  assert.match(css,/\.rosterGrid \.playerCard\{[^}]*border-image:none/);
  assert.match(css,/\.roomScreen\.sdvNight \.roomFooterBar \.stickyHint\{color:/);
});

// Exercise only our new controller methods, with a simulated WebUI bridge.
// No Chromium build, live profile or remote JavaScript is used.
import assert from 'node:assert/strict';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const patch=readFileSync(new URL('../chromium/startup.patch',import.meta.url),'utf8');
const additions=patch.split('\n').filter(line=>line.startsWith('+')&&!line.startsWith('+++'))
    .map(line=>line.slice(1)).join('\n');
const first=additions.indexOf('  protected proxyLocked_()');
const last=additions.indexOf("    void this.updateDesktopProxy_('read');",first);
assert(first>=0 && last>first);
const methods=additions.slice(first,last);
let endpoint='',locked=false,fail=false;
const requests=[];
async function sendWithPromise(name,action,expected,next) {
  assert.equal(name,'desktopHttpsProxy');
  requests.push(action);
  if(fail) throw Error('disconnected');
  if(locked) return {status:'locked',endpoint:''};
  if(action!=='read' && expected!==endpoint) return {status:'changed',endpoint};
  if(action==='save') {
    if(!next.startsWith('https://')) return {status:'invalid',endpoint};
    endpoint=next;
  }
  if(action==='reset') endpoint='';
  return {status:'ok',endpoint};
}
const Controller=runInNewContext(stripTypeScriptTypes('(class {\n'+methods+'\n})'),
    {sendWithPromise,loadTimeData:{getString:key=>key}},{timeout:1000});
function create() {
  return Object.assign(new Controller(),{proxyDraft_:'',proxyGeneration_:0,proxyBusy_:false});
}
const one=create(),two=create();
assert(one.proxyLocked_());
await Promise.all([one.updateDesktopProxy_('read'),two.updateDesktopProxy_('read')]);
assert.equal(one.proxyStatus_(),'desktopProxyOff');
one.onProxyInput_({target:{value:'http://invalid'}});
await one.updateDesktopProxy_('save');
assert.equal(one.proxyStatus_(),'desktopProxyInvalid');
assert.equal(endpoint,'');
const valid='https://proxy.example:443';
one.onProxyInput_({target:{value:valid}});
const pending=one.updateDesktopProxy_('save');
assert(one.proxyLocked_());
const count=requests.length;
await one.updateDesktopProxy_('save');
assert.equal(requests.length,count);
await pending;
assert.equal(one.proxyStatus_(),'desktopProxyOn');
two.proxyDraft_='https://stale.example:443';
await two.updateDesktopProxy_('save');
assert(two.proxyLocked_());
assert.equal(two.proxyStatus_(),'desktopProxyChanged');
assert.equal(endpoint,valid);
await one.updateDesktopProxy_('reset');
assert.equal(one.proxyDraft_,'');
assert.equal(endpoint,'');
locked=true;
await one.updateDesktopProxy_('read');
assert(one.proxyLocked_());
assert.equal(one.proxyStatus_(),'desktopProxyLocked');
fail=true;
await one.updateDesktopProxy_('read');
assert(one.proxyLocked_() && !one.proxyBusy_);
console.log('Settings controller state tests passed with a simulated WebUI bridge');

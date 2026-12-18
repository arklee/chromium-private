// Loopback-only Chromium integration test. Requires Node 22.4+ and OpenSSL.
import {execFileSync, spawn} from 'node:child_process';
import {mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash, createPublicKey, randomUUID} from 'node:crypto';
import {createServer} from 'node:https';
import {createSecureServer} from 'node:http2';
import {connect,createServer as tcpServer} from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {settingsPage} from './settings.mjs';

const browser = process.argv[2];
const patched = process.argv.includes('--patched');
assert(browser, 'Specify a Chromium executable');
const root = mkdtempSync(join(tmpdir(),'chromium-proxy-'));
const host = '127.0.0.1';
const openssl = (...args) => execFileSync('openssl',args,{cwd:root,stdio:'pipe'});
function certificate(name) {
  openssl('req','-x509','-newkey','rsa:2048','-nodes','-keyout',name+'.key',
    '-out',name+'.crt','-days','1','-subj','/CN='+name,
    '-addext','subjectAltName='+ (name===host?'IP:':'DNS:')+name);
  const key=readFileSync(join(root,name+'.key'));
  const pin=createHash('sha256').update(createPublicKey(key).export({type:'spki',format:'der'})).digest('base64');
  return {key,cert:readFileSync(join(root,name+'.crt')),pin};
}
async function listen(server) {
  server.listen(0,host);
  await once(server,'listening');
  return server.address().port;
}
async function checkRejectedStartup() {
  // CHROME_RESULT_CODE_UNSUPPORTED_PARAM at the pinned revision.
  for (const [name, endpoint, extra] of [
    ['missing', undefined, []],
    ['malformed', 'https://proxy.test:443,direct://', []],
    ['conflict', 'https://proxy.test:443', ['--no-proxy-server']],
  ]) {
    const env={...process.env};
    delete env.CHROMIUM_HTTPS_PROXY;
    if(endpoint) env.CHROMIUM_HTTPS_PROXY=endpoint;
    const child=spawn(browser,['--headless','--no-first-run','--disable-background-networking',
      '--user-data-dir='+join(root,name),'--require-https-proxy',...extra,'about:blank'],
      {env,stdio:'ignore',timeout:15000});
    const [code]=await once(child,'exit');
    assert.equal(code,13,'Unexpected exit code for '+name);
    console.log('Rejected '+name+' proxy settings');
  }
}

async function runBrowser(profile,args,url,auth,endpoint,settings) {
  // A restarted profile may still contain the previous debugging port.
  rmSync(join(profile,'DevToolsActivePort'),{force:true});
  const env={...process.env,NO_PROXY:'localhost,127.0.0.1'};
  delete env.CHROMIUM_HTTPS_PROXY;
  if(endpoint) env.CHROMIUM_HTTPS_PROXY=endpoint;
  const child=spawn(browser,['--headless','--no-first-run','--no-default-browser-check',
    '--disable-background-networking','--disable-component-update','--disable-extensions',
    '--disable-sync','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+profile,
    ...args,'about:blank'],{stdio:'ignore',env});
  const exit=once(child,'exit');
  let socket;
  try {
    let port;
    for(let i=0;i<150 && child.exitCode===null;i++) {
      try {port=Number(readFileSync(join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]);} catch {}
      if(port) break;
      await delay(100);
    }
    assert(port,'Chromium failed to start');
    const tabs=await (await fetch('http://'+host+':'+port+'/json/list',{signal:AbortSignal.timeout(5000)})).json();
    socket=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
    await once(socket,'open',{signal:AbortSignal.timeout(5000)});
    let id=0;
    function call(method,params={}) {
      const serial=++id;
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Timeout '+method)),15000);
        function receive({data}) {
          const msg=JSON.parse(data);
          if(msg.id!==serial) return;
          clearTimeout(timer);
          socket.removeEventListener('message',receive);
          if(msg.error) reject(Error(msg.error.message)); else resolve(msg.result);
        }
        socket.addEventListener('message',receive);
        socket.send(JSON.stringify({id:serial,method,params}));
      });
    }
    let authError;
    if(auth) {
      socket.addEventListener('message',({data})=>{
        const {method,params}=JSON.parse(data);
        if(method==='Fetch.requestPaused') {
          call('Fetch.continueRequest',{requestId:params.requestId}).catch(e=>{authError=e;});
        } else if(method==='Fetch.authRequired') {
          const {requestId,authChallenge:c}=params;
          const allowed=c.source==='Proxy' && c.realm==='local' && c.origin===auth.origin;
          const authChallengeResponse=allowed
            ? {response:'ProvideCredentials',username:'test',password:auth.password}
            : {response:'CancelAuth'};
          call('Fetch.continueWithAuth',{requestId,authChallengeResponse}).catch(e=>{authError=e;});
        }
      });
      await call('Fetch.enable',{handleAuthRequests:true,patterns:[{resourceType:'Document'}]});
    }
    if(settings) await settingsPage(call,settings.action,settings.endpoint);
    const result=url ? await call('Page.navigate',{url}) : {};
    let rendered=false;
    if(url && !result.errorText) {
      for(let i=0;i<50;i++) {
        const r=await call('Runtime.evaluate',{expression:'document.title === "loopback-ok"'});
        if(r.result.value===true){rendered=true;break;}
        await delay(100);
      }
    }
    if(authError) throw authError;
    socket.send(JSON.stringify({id:++id,method:'Browser.close'}));
    const watchdog=setTimeout(()=>child.kill(),10000);
    try {assert.equal((await exit)[0],0,'Chromium did not exit normally');} finally {clearTimeout(watchdog);}
    return {rendered,error:result.errorText};
  } finally {
    socket?.close();
    if(child.exitCode===null && child.signalCode===null) {child.kill(); await exit;}
  }
}
async function scenario(mode,outer,inner) {
  const profile=join(root,mode);
  mkdirSync(profile);
  const hits=[],tunnels=[];
  let attempts=0, accepted=0, forwarded=0;
  const password=randomUUID();
  const expected='Basic '+Buffer.from('test:'+password).toString('base64');
  let challenges=0, authenticated=0, resets=0, leaked=false;
  const streams=new Map();
  const origin=createServer(inner,(req,res)=>{
    hits.push([req.url,req.socket.getProtocol()]);
    leaked ||= Boolean(req.headers.authorization || req.headers['proxy-authorization']);
    if(mode==='reset'){
      // Interrupt only after the origin has received the HTTPS request.
      const stream=streams.get(req.socket.remotePort);
      if(stream) {resets++;stream.close(8);}
      else res.end('<title>loopback-ok</title>');
      return;
    }
    res.setHeader('Content-Type','text/html');
    res.end('<title>loopback-ok</title>');
  });
  origin.on('connection',()=>accepted++);
  const port=await listen(origin);
  const authority='origin.test:'+port;
  const proxy=mode==='drop'?tcpServer(s=>s.destroy()):createSecureServer(outer);
  proxy.on('connection',()=>attempts++);
  proxy.on('stream',(s,h)=>{
    s.on('error',()=>{});
    if(h[':method']!=='CONNECT'||h[':authority']!==authority){
      s.respond({':status':403});s.end();return;
    }
    tunnels.push([s.session.socket.alpnProtocol,s.session.socket.getProtocol()]);
    if(mode==='auth'||(mode==='auth-ok' && h['proxy-authorization']!==expected)){
      challenges++;
      s.respond({':status':407,'proxy-authenticate':'Basic realm="local"'});s.end();return;
    }
    if(mode==='auth-ok') authenticated++;
    const peer=connect(port,host,()=>{
      forwarded++;
      if(s.destroyed) return peer.destroy();
      streams.set(peer.localPort,s);
      s.respond({':status':200});
      peer.pipe(s).pipe(peer);
    });
    peer.on('error',()=>s.destroy());
    s.on('close',()=>peer.destroy());
  });
  const p=await listen(proxy);
  try {
    const pins=[...(mode==='proxy-cert'?[]:[outer.pin]),...(mode==='site-cert'?[]:[inner.pin])];
    const args=['--host-resolver-rules=MAP origin.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--ignore-certificate-errors-spki-list='+pins.join(','),
      mode==='control'?'--no-proxy-server':patched?'--require-https-proxy':'--proxy-server=https://'+host+':'+p];
    const endpoint='https://'+host+':'+p;
    if(mode==='profile') {
      args.pop();
      // Exercise the same Chromium preference dictionary on a stock browser.
      const directory=join(profile,'Default');
      mkdirSync(directory);
      const file=join(directory,'Preferences');
      writeFileSync(file,JSON.stringify({proxy:{
        mode:'fixed_servers',server:endpoint,desktop_https_proxy:true,
      }}));
      for(let i=0;i<2;i++) {
        const before=forwarded;
        const saved=await runBrowser(profile,args,'https://'+authority+'/');
        assert(saved.rendered && forwarded>before && accepted===forwarded && !leaked);
        assert.equal(JSON.parse(readFileSync(file,'utf8')).proxy.desktop_https_proxy,true);
      }
      assert.deepEqual(tunnels[0],['h2','TLSv1.3']);
      console.log('Profile HTTPS proxy routed both launches without a proxy switch');
      return;
    }
    if(mode==='settings') {
      args.pop(); // Neither a proxy switch nor the strict startup flag.
      await runBrowser(profile,args,null,null,null,{action:'save',endpoint});
      const pref=()=>JSON.parse(readFileSync(join(profile,'Default','Preferences'),'utf8')).proxy;
      assert.equal(pref().server,endpoint);
      assert.equal(pref().desktop_https_proxy,true);
      const saved=await runBrowser(profile,args,'https://'+authority+'/');
      assert(saved.rendered && forwarded>0 && accepted===forwarded && !leaked);
      assert.deepEqual(tunnels[0],['h2','TLSv1.3']);
      await runBrowser(profile,[...args,'--require-https-proxy'],null,null,endpoint,
                       {action:'locked',endpoint});
      await runBrowser(profile,args,null,null,null,{action:'reset',endpoint});
      assert.equal(pref()?.desktop_https_proxy,undefined);
      console.log('Settings save, restart, HTTPS tunnel, strict lock and reset passed');
      return;
    }
    const result=await runBrowser(profile,args,'https://'+authority+'/',
      mode==='auth-ok'?{origin:'https://'+host+':'+p,password}:null,
      patched && mode!=='control'?'https://'+host+':'+p:undefined);
    console.log(JSON.stringify({mode,...result,tunnels,hits,attempts,accepted,forwarded,challenges,authenticated,resets}));
    const success=['control','ok','auth-ok'].includes(mode);
    assert.equal(result.rendered,success);
    assert.equal(hits.length>0,success || mode==='reset');
    assert(!leaked,'Unexpected credentials at origin');
    if(mode==='auth-ok') assert(challenges>0 && authenticated>0);
    if(mode==='reset') {
      assert(resets>0 && resets===hits.length);
      assert.match(result.error,/CONNECTION|EMPTY_RESPONSE|HTTP2|TUNNEL|NETWORK/);
    }
    if(success) assert.deepEqual(hits[0],['/','TLSv1.3']);
    if(mode==='control') assert(accepted>0 && forwarded===0);
    else {
      assert(attempts>0);
      assert.equal(accepted,forwarded,'Unexpected direct TCP connection');
    }
    if(['ok','site-cert','auth','auth-ok','reset'].includes(mode)) assert.deepEqual(tunnels[0],['h2','TLSv1.3']);
    else assert.equal(tunnels.length,0);
    if(mode==='site-cert') assert.match(result.error,/CERT_/);
    if(mode==='proxy-cert') assert.match(result.error,/PROXY_CERTIFICATE_INVALID|CERT_/);
    if(mode==='drop') assert.match(result.error,/PROXY|CONNECTION|TUNNEL|SSL/);
    if(mode==='auth') assert.match(result.error,/AUTH|PROXY|TUNNEL|ABORTED/);
  } finally {origin.close();proxy.close();}
}
try {
  if(patched) await checkRejectedStartup();
  const outer=certificate(host),inner=certificate('origin.test');
  for(const mode of ['control','ok','proxy-cert','site-cert','drop','auth','auth-ok','reset']) await scenario(mode,outer,inner);
  await scenario('profile',outer,inner);
  if(patched) await scenario('settings',outer,inner);
} finally {rmSync(root,{recursive:true,force:true,maxRetries:5});}

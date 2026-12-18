// Loopback-only Chromium integration test. Requires Node 22.4+ and OpenSSL.
import {execFileSync, spawn} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash, createPublicKey} from 'node:crypto';
import {createServer} from 'node:https';
import {createSecureServer} from 'node:http2';
import {connect,createServer as tcpServer} from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';

const browser = process.argv[2];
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
async function runBrowser(profile,args,url) {
  const child=spawn(browser,['--headless','--no-first-run','--no-default-browser-check',
    '--disable-background-networking','--disable-component-update','--disable-extensions',
    '--disable-sync','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+profile,
    ...args,'about:blank'],{stdio:'ignore',env:{...process.env,NO_PROXY:'localhost,127.0.0.1'}});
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
    const result=await call('Page.navigate',{url});
    let rendered=false;
    if(!result.errorText) {
      for(let i=0;i<50;i++) {
        const r=await call('Runtime.evaluate',{expression:'document.title === "loopback-ok"'});
        if(r.result.value===true){rendered=true;break;}
        await delay(100);
      }
    }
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
  const origin=createServer(inner,(req,res)=>{
    hits.push([req.url,req.socket.getProtocol()]);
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
    if(mode==='auth'){
      s.respond({':status':407,'proxy-authenticate':'Basic realm="local"'});s.end();return;
    }
    const peer=connect(port,host,()=>{
      forwarded++;
      if(s.destroyed) return peer.destroy();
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
      mode==='control'?'--no-proxy-server':'--proxy-server=https://'+host+':'+p];
    const result=await runBrowser(profile,args,'https://'+authority+'/');
    console.log(JSON.stringify({mode,...result,tunnels,hits,attempts,accepted,forwarded}));
    const success=['control','ok'].includes(mode);
    assert.equal(result.rendered,success);
    assert.equal(hits.length>0,success);
    if(success) assert.deepEqual(hits[0],['/','TLSv1.3']);
    if(mode==='control') assert(accepted>0 && forwarded===0);
    else {
      assert(attempts>0);
      assert.equal(accepted,forwarded,'Unexpected direct TCP connection');
    }
    if(['ok','site-cert','auth'].includes(mode)) assert.deepEqual(tunnels[0],['h2','TLSv1.3']);
    else assert.equal(tunnels.length,0);
    if(mode==='site-cert') assert.match(result.error,/CERT_/);
    if(mode==='proxy-cert') assert.match(result.error,/PROXY_CERTIFICATE_INVALID|CERT_/);
    if(mode==='drop') assert.match(result.error,/PROXY|CONNECTION|TUNNEL|SSL/);
    if(mode==='auth') assert.match(result.error,/AUTH|PROXY|TUNNEL|ABORTED/);
  } finally {origin.close();proxy.close();}
}
try {
  const outer=certificate(host),inner=certificate('origin.test');
  for(const mode of ['control','ok','proxy-cert','site-cert','drop','auth']) await scenario(mode,outer,inner);
} finally {rmSync(root,{recursive:true,force:true,maxRetries:5});}

// Loopback-only Chromium integration test. Requires Node 22.4+ and OpenSSL.
import {execFileSync, spawn} from 'node:child_process';
import {mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative,isAbsolute} from 'node:path';
import {createHash, createPublicKey, randomUUID} from 'node:crypto';
import {createServer,get} from 'node:https';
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

// Capture the actual packaged launcher's browser arguments. Replay them with
// headless test controls so the production launcher needs no debug switches.
async function launchedProfile(base, endpoint) {
  const env={...process.env};
  for(const key of Object.keys(env)) {
    if(['APPDATA','HOME','XDG_CONFIG_HOME'].includes(key.toUpperCase())) delete env[key];
  }
  Object.assign(env,{HOME:base,APPDATA:base,XDG_CONFIG_HOME:base});
  let initial;
  for(const saved of [false,true]) {
    const file=join(base,saved?'saved.json':'first.json');
    env.DESKTOP_TEST_CAPTURE=file;
    execFileSync(process.env.TEST_LAUNCHER,[
      '-browser',process.env.TEST_CAPTURE,...(saved?['-saved']:['-endpoint',endpoint])
    ],{env,timeout:15000,stdio:'pipe'});
    let args;
    for(let i=0;i<200;i++) {
      try {args=JSON.parse(readFileSync(file,'utf8'));break;} catch {await delay(25);}
    }
    assert(args,'Launcher did not start browser probe');
    assert.equal(args.length,6);
    assert.equal(args[3],'--proxy-server='+endpoint);
    assert(args[2].startsWith('--user-data-dir='));
    if(saved) assert.deepEqual(args,initial);
    initial=args;
  }
  const profile=initial[2].slice('--user-data-dir='.length);
  const rel=relative(base,profile);
  assert(rel && !rel.startsWith('..') && !isAbsolute(rel));
  return {profile,args:initial};
}

async function runBrowser(profile,args,url,auth,endpoint,settings,launcherArgs) {
  // A restarted profile may still contain the previous debugging port.
  rmSync(join(profile,'DevToolsActivePort'),{force:true});
  const env={...process.env,NO_PROXY:'localhost,127.0.0.1'};
  delete env.CHROMIUM_HTTPS_PROXY;
  if(endpoint) env.CHROMIUM_HTTPS_PROXY=endpoint;
  const diagnostics=process.env.TEST_BROWSER_DIAGNOSTICS==='1';
  const child=spawn(browser,['--headless',
    ...(diagnostics?['--enable-logging=stderr']:[]),
    '--disable-background-networking','--disable-component-update','--disable-extensions',
    '--disable-sync','--disable-gpu','--remote-debugging-port=0',...args,
    ...(launcherArgs??['--no-first-run','--no-default-browser-check','--user-data-dir='+profile,'about:blank'])],{stdio:diagnostics?['ignore','ignore','inherit']:'ignore',env});
  const exit=once(child,'exit');
  let socket;
  try {
    let port;
    for(let i=0;i<150 && child.exitCode===null;i++) {
      try {port=Number(readFileSync(join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]);} catch {}
      if(port) break;
      await delay(100);
    }
    assert(port,'No DevTools port, Chromium exit='+child.exitCode+' signal='+child.signalCode);
    // DevTools can publish its port before the first page is ready.
    const ready=AbortSignal.timeout(15000);
    let target, lastError;
    while (!ready.aborted && child.exitCode===null) {
      try {
        const response=await fetch('http://'+host+':'+port+'/json/list',{
          signal:ready,headers:{connection:'close'}});
        assert(response.ok, 'DevTools HTTP '+response.status);
        target=(await response.json()).find(t=>t.type==='page')?.webSocketDebuggerUrl;
        if(target) break;
      } catch(error) {
        if(!ready.aborted && !['ECONNRESET','ECONNREFUSED','UND_ERR_SOCKET'].includes(error.cause?.code)) throw error;
        lastError=error;
      }
      await delay(200);
    }
    if(!target) throw new Error('DevTools page unavailable, browser exit='+child.exitCode,{cause:lastError});
    socket=new WebSocket(target);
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
          const allowed=c.source==='Proxy' && c.realm===(auth.realm??'local') && c.origin===auth.origin;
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
    res.setHeader('Cache-Control','no-store');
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
      if(s.destroyed || s.closed) return peer.destroy();
      streams.set(peer.localPort,s);
      s.respond({':status':200});
      peer.pipe(s).pipe(peer);
    });
    peer.on('error',()=>s.destroy());
    // A cancelled speculative stream can close before the local TCP connect callback.
    // Let that callback count the accepted socket and close it without sending data.
    s.on('close',()=>{if(!peer.connecting) peer.destroy();});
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
        const saved=await runBrowser(profile,args,'https://'+authority+'/?nonce='+randomUUID());
        assert(saved.rendered && forwarded>before && accepted===forwarded && !leaked,JSON.stringify({saved,accepted,forwarded,before,leaked}));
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
      const saved=await runBrowser(profile,args,'https://'+authority+'/?nonce='+randomUUID());
      assert(saved.rendered && forwarded>0 && accepted===forwarded && !leaked);
      assert.deepEqual(tunnels[0],['h2','TLSv1.3']);
      await runBrowser(profile,[...args,'--require-https-proxy'],null,null,endpoint,
                       {action:'locked',endpoint});
      await runBrowser(profile,args,null,null,null,{action:'reset',endpoint});
      assert.equal(pref()?.desktop_https_proxy,undefined);
      console.log('Settings save, restart, HTTPS tunnel, strict lock and reset passed');
      return;
    }
    let captured;
    if(mode==='auth-ok' && process.env.TEST_LAUNCHER) {
      args.pop();
      captured=await launchedProfile(profile,endpoint);
    }
    const result=await runBrowser(captured?.profile??profile,args,'https://'+authority+'/',
      mode==='auth-ok'?{origin:'https://'+host+':'+p,password}:null,
      patched && mode!=='control'?'https://'+host+':'+p:undefined,undefined,captured?.args);
    console.log(JSON.stringify({mode,...result,tunnels,hits,attempts,accepted,forwarded,challenges,authenticated,resets}));
    const success=['control','ok','auth-ok'].includes(mode);
    assert.equal(result.rendered,success);
    assert.equal(hits.length>0,success || mode==='reset');
    assert(!leaked,'Unexpected credentials at origin');
    if(mode==='auth-ok') assert(challenges>0 && authenticated>0);
    if(captured) console.log('Packaged launcher: saved profile and authenticated browser replay passed');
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
async function gatewayTest(outer,inner) {
  const gateway=process.env.TEST_GATEWAY;
  const accounts=join(root,'accounts');
  const password=execFileSync(gateway,['account',accounts,'add','test'],{encoding:'utf8'}).trim();
  const endpointFile=join(root,'caddy.json');
  const mode='gateway';
  const profile=join(root,mode);
  mkdirSync(profile);
  let hits=0;
  const origin=createServer(inner,(req,res)=>{
    assert(!req.headers.authorization && !req.headers['proxy-authorization']);
    hits++;
    res.setHeader('Content-Type','text/html');
    res.setHeader('Cache-Control','no-store');
    res.end('<title>loopback-ok</title>');
  });
  const originPort=await listen(origin);
  const portFinder=tcpServer();
  const port=await listen(portFinder);
  await new Promise(resolve=>portFinder.close(resolve));
  const endpoint='https://'+host+':'+port;
  const {createServer:httpServer}=await import('node:http');
  const {fileURLToPath}=await import('node:url');
  const backend=httpServer((req,res)=>{
    assert(!req.headers['proxy-authorization']);
    assert.equal(req.headers['x-forwarded-proto'],'https');
    res.end('backend '+req.url);
  });
  const backendPort=await listen(backend);
  const generator=fileURLToPath(new URL('../server/deploy/sites.py',import.meta.url));
  const config=JSON.parse(execFileSync('python3',[generator,'--print','web.test','app.test='+backendPort]));
  config.apps.tls.certificates={load_files:[{certificate:join(root,host+'.crt'),key:join(root,host+'.key')}]};
  const server=config.apps.http.servers.gateway;
  server.listen=[host+':'+port];
  server.automatic_https={disable:true};
  const [site,app,proxyRoute]=server.routes;
  assert.equal(app.match[0].host[0],'app.test');
  site.match[0].host=[host];
  const webRoot=join(root,'site');
  mkdirSync(webRoot);
  const homepage=readFileSync(new URL('../server/deploy/index.html',import.meta.url),'utf8');
  writeFileSync(join(webRoot,'index.html'),homepage);
  site.handle.find(h=>h.handler==='file_server').root=webRoot;
  const handler=proxyRoute.handle[0];
  handler.accounts=accounts;
  handler.stats=join(root,'traffic.json');
  const env={...process.env,TEST_PROXY_ROOT:root,HOME:root,XDG_DATA_HOME:root,XDG_CONFIG_HOME:root};
  const args=['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--ignore-certificate-errors-spki-list='+outer.pin+','+inner.pin,
    '--proxy-server='+endpoint];
  try {
    // Check the release module rejects private destinations on a real TLS connection.
    writeFileSync(endpointFile,JSON.stringify(config));
    execFileSync(gateway,['validate','--config',endpointFile],{env,stdio:'pipe'});
    const prod=spawn(gateway,['run','--config',endpointFile],{env,stdio:['ignore','ignore','inherit']});
    const prodExit=once(prod,'exit');
    try {
      for(let i=0;i<100;i++) {
        const c=connect(port,host);
        try {await once(c,'connect');c.destroy();break;} catch {await delay(50);}
      }
      const page=await new Promise((resolve,reject)=>{
        get(endpoint+'/',{ca:outer.cert,agent:false},resolve).on('error',reject);
      });
      assert.equal(page.statusCode,200);
      assert(!page.headers['proxy-authenticate']);
      let body='';
      page.setEncoding('utf8');
      for await (const chunk of page) body+=chunk;
      assert.equal(body,homepage);
      const {connect:h2}=await import('node:http2');
      const session=h2(endpoint,{ca:outer.cert});
      try {
        for(const [path,status] of [['/',200],['/accounts/test.json',404],['/traffic.json',404],['/gateway.json',404]]) {
          const stream=session.request({':path':path});
          const [response]=await once(stream,'response',{signal:AbortSignal.timeout(5000)});
          assert.equal(response[':status'],status);
          assert(!response['proxy-authenticate']);
          stream.close();
        }
        const reverse=session.request({':authority':'app.test',':path':'/health?q=1',
          'proxy-authorization':'Basic dGVzdDp0ZXN0'});
        const [web]=await once(reverse,'response',{signal:AbortSignal.timeout(5000)});
        assert.equal(web[':status'],200);
        let content='';
        for await(const chunk of reverse) content+=chunk;
        assert.equal(content,'backend /health?q=1');
        console.log('Reverse proxy path, query and proxy credential isolation passed');
        const forward=session.request({':authority':'origin.test',':path':'/'});
        const [challenge]=await once(forward,'response',{signal:AbortSignal.timeout(5000)});
        assert.equal(challenge[':status'],407);
        forward.close();
        console.log('Caddy website HTTP/1.1 + HTTP/2, private file isolation and proxy challenge passed');
        for(const [secret,status] of [['',407],['wrong',407],[password,403]]) {
          const headers={':method':'CONNECT',':authority':'127.0.0.1:443'};
          if(secret) headers['proxy-authorization']='Basic '+Buffer.from('test:'+secret).toString('base64');
          const stream=session.request(headers);
          const [response]=await once(stream,'response',{signal:AbortSignal.timeout(5000)});
          assert.equal(response[':status'],status);
          stream.close();
        }
      } finally {session.destroy();}
    } finally {prod.kill();await prodExit;}
    // A test-only dialer permits exactly origin.test:443 and nothing else.
    // Replace the primary static site with a reverse proxy on the same host.
    const shared=JSON.parse(execFileSync('python3',[generator,'--print','web.test','web.test='+backendPort]));
    const [primary]=shared.apps.http.servers.gateway.routes;
    primary.match[0].host=[host];
    server.routes=[primary,proxyRoute];
    handler.handler='loopback_fixture';
    handler.origin=String(originPort);
    writeFileSync(endpointFile,JSON.stringify(config));
    const child=spawn(process.env.TEST_FIXTURE,['-test.run=^TestBrowserFixture$'],{env,stdio:['pipe','pipe','inherit']});
    const exit=once(child,'exit');
    try {
      const [data]=await once(child.stdout,'data',{signal:AbortSignal.timeout(10000)});
      assert.match(data.toString(),/FIXTURE_READY/);
      const siteResponse=await new Promise((resolve,reject)=>{
        get(endpoint+'/shared',{ca:outer.cert,agent:false},resolve).on('error',reject);
      });
      assert.equal(siteResponse.statusCode,200);
      let sharedBody='';
      for await(const chunk of siteResponse) sharedBody+=chunk;
      assert.equal(sharedBody,'backend /shared');
      const captured=process.env.TEST_LAUNCHER?await launchedProfile(profile,endpoint):null;
      if(captured) args.pop();
      const result=await runBrowser(captured?.profile??profile,args,'https://origin.test/',
        {origin:endpoint,password,realm:'Desktop HTTPS proxy'},undefined,undefined,captured?.args);
      assert(result.rendered && hits>0,JSON.stringify(result));
      console.log('Gateway authentication, private-address denial and Chromium tunnel passed');
    } finally {
      child.stdin.end();
      const watchdog=setTimeout(()=>child.kill(),10000);
      try {assert.equal((await exit)[0],0);} finally {clearTimeout(watchdog);}
    }
  } finally {origin.close();backend.close();}
}

try {
  if(patched) await checkRejectedStartup();
  const outer=certificate(host),inner=certificate('origin.test');
  if(process.env.TEST_GATEWAY) await gatewayTest(outer,inner);
  for(const mode of ['control','ok','proxy-cert','site-cert','drop','auth','auth-ok','reset']) await scenario(mode,outer,inner);
  await scenario('profile',outer,inner);
  if(patched) await scenario('settings',outer,inner);
} finally {rmSync(root,{recursive:true,force:true,maxRetries:5});}

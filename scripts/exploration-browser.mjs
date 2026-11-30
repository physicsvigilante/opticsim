// Real-Chrome usability/physics regression. Authored development proposals,
// NOT external model inference or evidence of teacher/student effectiveness.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseQualifiedBundle} from '../src/qualification.js';
import {parseExplorationNotebook} from '../src/exploration-notebook.js';
const root=fileURLToPath(new URL('../',import.meta.url)),out=resolve(root,'test-artifacts/browser-exploration');
const pause=ms=>new Promise(ok=>setTimeout(ok,ms));
async function until(fn,accept,label){let last,error;const end=Date.now()+25000;
 while(Date.now()<end){try{last=await fn();if(accept(last))return last;}catch(e){error=e.message;}await pause(120);}
 throw Error(label+' timed out: '+JSON.stringify(last)+' '+(error||''));}
function chrome(){for(const bin of [process.env.OPTICSIM_CHROME,'google-chrome','google-chrome-stable','chromium','chromium-browser'].filter(Boolean)){
 const p=spawnSync(bin,['--version'],{encoding:'utf8',timeout:3000});if(!p.error&&p.status===0)return {bin,version:p.stdout.trim()};}throw Error('Chrome unavailable; no browser evidence claimed');}
async function port(){const s=createServer();await new Promise((ok,no)=>s.once('error',no).listen(0,'127.0.0.1',ok));const p=s.address().port;await new Promise(ok=>s.close(ok));return p;}
async function connect(url){const ws=new WebSocket(url),pending=new Map(),listeners=[];let n=0;
 await new Promise((ok,no)=>{ws.addEventListener('open',ok,{once:true});ws.addEventListener('error',no,{once:true});});
 ws.addEventListener('message',e=>{const r=JSON.parse(e.data);if(r.method)listeners.forEach(f=>f(r));const cb=pending.get(r.id);if(cb){pending.delete(r.id);cb(r);}});
 return {close:()=>ws.close(),on:fn=>listeners.push(fn),send:(method,params={})=>new Promise((ok,no)=>{const id=++n,t=setTimeout(()=>{pending.delete(id);no(Error(method+' timeout'));},25000);pending.set(id,r=>{clearTimeout(t);r.error?no(Error(JSON.stringify(r.error))):ok(r.result);});ws.send(JSON.stringify({id,method,params}));})};}
await mkdir(out,{recursive:false});
const report={format:'opticsim-browser-exploration-v1',status:'running',checks:[],screenshots:[],requests:[],errors:[],externalModelCalls:0,teacherParticipants:0,studentParticipants:0};
let server,browser,cdp,profile;
try{
 const {bin,version}=chrome();report.browser=version;
 const p=await port(),origin='http://127.0.0.1:'+p;profile=await mkdtemp(join(out,'profile-'));
 server=spawn(process.execPath,['scripts/serve.mjs'],{cwd:root,env:{...process.env,PORT:String(p)},stdio:'ignore'});
 browser=spawn(bin,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1440,1100','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
 await until(async()=>(await fetch(origin)).status,x=>x===200,'server');
 const debug=await until(async()=>Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]),x=>x>0,'Chrome port');
 const pages=await until(async()=>await(await fetch('http://127.0.0.1:'+debug+'/json/list')).json(),x=>x.some(p=>p.type==='page'),'page');
 cdp=await connect(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
 cdp.on(e=>{if(e.method==='Network.requestWillBeSent'&&e.params.request.url.startsWith('http'))report.requests.push(e.params.request.url);if(e.method==='Runtime.exceptionThrown')report.errors.push(e.params.exceptionDetails.text);});
 for(const m of ['Page.enable','Runtime.enable','Network.enable'])await cdp.send(m);
 const js=async expression=>{const r=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;};
 const click=id=>js(`document.getElementById(${JSON.stringify(id)}).click()`);
 const set=(id,value)=>js(`(()=>{const e=document.getElementById(${JSON.stringify(id)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 const state=()=>js(`(()=>{const e=id=>document.getElementById(id);return {native:e('status').dataset.state,revision:e('revision').textContent,error:e('error').textContent,workError:e('explore-error').textContent,workStatus:e('explore-status').textContent,preview:e('explore-changes').textContent,applyDisabled:e('explore-apply').disabled,scenarios:e('exploration-panel').dataset.scenarios,
  notebookEntries:e('explore-notebook-scenarios')?.options.length||0,
  notebookStatus:e('explore-notebook-status')?.textContent||'',
  notebookExportDisabled:e('explore-notebook-export')?.disabled,
  results:JSON.parse(e('observable-results').dataset.results||'null'),comparison:JSON.parse(e('explore-comparison').dataset.report||'null')};})()`);
 const completed=()=>until(state,s=>['completed','completed-with-warnings'].includes(s.native)&&!s.error,'complete actual run');
 const check=(name,detail=null)=>report.checks.push({name,passed:true,detail});
 async function start(){await completed();await js("document.getElementById('exploration-panel').open=true");await click('explore-start');await until(state,s=>s.scenarios==='1'&&s.workStatus.startsWith('Baseline preserved'),'baseline captured');}
 async function context(label,task){const dir=join(out,label);await mkdir(dir);await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:dir});await set('explore-question',task);await click('explore-context');await until(state,s=>s.workStatus.startsWith('Context downloaded'),'context download');return until(async()=>{const n=(await readdir(dir)).find(n=>n==='opticsim-exploration-context.json');return n?JSON.parse(await readFile(join(dir,n),'utf8')):null;},Boolean,'context file');}
 const packet=(ctx,extra)=>({format:'opticsim-exploration-proposal-v1',expectedIntegritySha256:ctx.baseline.integritySha256,intent:ctx.question,...extra});
 async function inspect(proposal){await set('explore-proposal',JSON.stringify(proposal));await click('explore-preview');await until(state,s=>s.workStatus.startsWith('Validated')&&!s.applyDisabled,'preview accepted');}
 async function apply(){await click('explore-apply');await until(state,s=>s.workStatus.startsWith('Hypothetical applied')&&['completed','completed-with-warnings'].includes(s.native),'applied and completed');}
 async function capture(label,count){await set('explore-name',label);await click('explore-capture');await until(state,s=>s.scenarios===String(count),'saved scenario '+label);}
 async function restore(index){await js(`document.getElementById('explore-scenarios').value=${JSON.stringify(String(index))}`);await click('explore-restore');await until(state,s=>s.workStatus.startsWith('Loaded ')&&['completed','completed-with-warnings'].includes(s.native),'restored with native rerun');}
 async function shot(name){await js("document.getElementById('exploration-panel').scrollIntoView({block:'start'})");const dims=await cdp.send('Page.getLayoutMetrics'),d=dims.cssContentSize||dims.contentSize;const r=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:d.width,height:d.height,scale:1}});await writeFile(join(out,name+'.png'),Buffer.from(r.data,'base64'));report.screenshots.push(name+'.png');}
 async function selectExample(name){await js(`(()=>{const e=document.getElementById('examples');e.value=${JSON.stringify(name)};e.dispatchEvent(new Event('change'));})()`);await completed();await start();}
 await cdp.send('Page.navigate',{url:origin+'/?scene=single-lens-detector'});await start();
 const ctx=await context('lens-context','Set only lens-1 focalLength to 150 mm; inspect the new native rays.');
 assert.equal(ctx.baseline.qualification.origin.preparationStatus,'unknown');assert.equal(ctx.baseline.qualification.interpretation,null);
 check('Raw example is immediately usable but its source provenance remains unknown');
 // Optional smaller context is a separate download; original full button and
 // response-hash/native proposal validation remain unchanged.
 const focusedDir=join(out,'lens-focused-context');await mkdir(focusedDir);
 await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:focusedDir});
 await click('explore-focused-context');
 await until(state,s=>s.workStatus.startsWith('Focused context downloaded'),'focused context download');
 const focused=await until(async()=>{
  try{return JSON.parse(await readFile(join(focusedDir,'opticsim-exploration-focused-context.json'),'utf8'));}
  catch{return null;}
 },Boolean,'focused context file');
 assert.equal(focused.contextProfile,'focused-existing-components-v1');
 assert.deepEqual(focused.baseline,ctx.baseline);
 assert.equal(focused.responseContract.expectedIntegritySha256,ctx.responseContract.expectedIntegritySha256);
 assert.ok(!Object.hasOwn(focused,'qualifiedStructure'));
 assert.deepEqual(Object.keys(focused.authoring.componentTypes).sort(),['point-source','ideal-lens','ray-detector'].sort());
 assert.ok(JSON.stringify(focused).length<JSON.stringify(ctx).length*.8);
 check('Focused LLM context downloads with exact source/hash and removes unrelated component families without changing full context',
  {fullBytes:Buffer.byteLength(JSON.stringify(ctx)),focusedBytes:Buffer.byteLength(JSON.stringify(focused))});
 const originalRevision=(await state()).revision;
 const change=packet(ctx,{action:'revise',patch:{changes:[{id:'lens-1',section:'parameters',key:'focalLength',value:150,unit:'mm'}]}});
 await inspect(change);assert.equal((await state()).revision,originalRevision);
 assert.equal(await js("document.getElementById('lens-1-focalLength').value"),'100');
 check('Preview shows exact stable-ID physical edits without running or altering the scene');
 await apply();assert.equal(await js("document.getElementById('lens-1-focalLength').value"),'150');await capture('Longer focal length',2);
 // Notebook exports only qualified input, NOT stored native results; import is
 // non-destructive and each selected imported scene retraces through the app.
 const notebookDir=join(out,'notebook-original');await mkdir(notebookDir);
 await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:notebookDir});
 assert.equal((await state()).notebookExportDisabled,false);
 await click('explore-notebook-export');
 const notebookFile=join(notebookDir,'opticsim-exploration-notebook.json');
 const notebook=await until(async()=>{
  try{return await parseExplorationNotebook(await readFile(notebookFile,'utf8'));}catch{return null;}
 },Boolean,'portable notebook export');
 assert.equal(notebook.entries.length,2);
 assert.equal(notebook.entries[0].label,'Baseline');
 assert.equal(notebook.entries[1].label,'Longer focal length');
 assert.ok(notebook.entries.every(e=>!('execution'in e)&&!('results'in e)&&!('native'in e)));
 assert.equal(notebook.baselineIntegritySha256,ctx.baseline.integritySha256);
 check('One portable notebook contains original full qualified baseline and hypothesis, never cached native results');
 const docRoot=await cdp.send('DOM.getDocument',{depth:-1});
 const notebookInput=await cdp.send('DOM.querySelector',{nodeId:docRoot.root.nodeId,selector:'#explore-notebook-file'});
 assert.ok(notebookInput.nodeId);
 await cdp.send('DOM.setFileInputFiles',{nodeId:notebookInput.nodeId,files:[notebookFile]});
 await until(state,x=>x.notebookEntries===2&&x.notebookStatus.startsWith('Imported '),'portable notebook import');
 assert.equal((await state()).scenarios,'2','Import must not destroy current saved native scenario list');
 check('Notebook import preserves current completed saved scenarios and marks imported entries as unexecuted');
 // A damaged label is refused by the outer SHA; it must not replace the last
 // valid imported notebook or overwrite the active scene and comparison.
 const modified=structuredClone(notebook);modified.entries[1].label='Tampered teacher label';
 const badFile=join(notebookDir,'tampered-notebook.json');
 await writeFile(badFile,JSON.stringify(modified),{flag:'wx'});
 await cdp.send('DOM.setFileInputFiles',{nodeId:notebookInput.nodeId,files:[badFile]});
 await until(state,x=>x.workError.includes('notebook integrity mismatch'),'notebook bad hash refusal');
 assert.equal((await state()).notebookEntries,2);
 assert.equal(await js("document.getElementById('lens-1-focalLength').value"),'150');
 check('Notebook checksum tampering refuses import without changing active/saved scenes');
 await js("document.getElementById('explore-notebook-scenarios').value='1'");
 await click('explore-notebook-load');
 await until(state,x=>x.notebookStatus.startsWith('Loaded Longer focal length')&&
  ['completed','completed-with-warnings'].includes(x.native),'imported scenario retraces natively');
 assert.equal(await js("document.getElementById('lens-1-focalLength').value"),'150');
 assert.equal((await state()).scenarios,'2');
 check('Imported hypothesis runs a fresh native simulation without importing prior native evidence');
 await click('explore-compare');const compared=await until(state,s=>!!s.comparison,'saved comparison');
 assert.ok(compared.comparison.evidenceChecks.baseline.accepted&&compared.comparison.evidenceChecks.scenario.accepted);
 assert.equal(compared.comparison.entries.find(r=>r.kind==='detector-crossings').delta,0);
 check('Apply runs actual native optics and keeps original/saved scenario count separate',compared.comparison);
 await set('explore-proposal',JSON.stringify(change));await click('explore-preview');await until(state,s=>s.workError.includes('Stale proposal'),'stale proposal');
 assert.equal(await js("document.getElementById('lens-1-focalLength').value"),'150');assert.equal((await state()).applyDisabled,true);
 check('Reusing an obsolete context cannot silently edit the newer qualified scenario');
 await restore(0);assert.equal(await js("document.getElementById('lens-1-focalLength').value"),'100');check('Original baseline is restored and retraced, not overwritten');
 const baseAgain=await context('baseline-again','Set the focal length to 0 mm.');
 const invalid=packet(baseAgain,{action:'revise',patch:{changes:[{id:'lens-1',section:'parameters',key:'focalLength',value:0}]}});
 const before=(await state()).revision;await set('explore-proposal',JSON.stringify(invalid));await click('explore-preview');await until(state,s=>s.workError.length>0,'invalid preview');
 assert.equal((await state()).revision,before);assert.equal((await state()).native,'completed');check('Invalid proposal is rejected without destroying the usable current simulation');
 await js("(()=>{const e=document.getElementById('sampling');e.value='sparse';e.dispatchEvent(new Event('change'));})()");await completed();await capture('Numerical sampling only',3);await click('explore-compare');
 const sampled=await until(state,s=>s.comparison?.scenarioLabel==='Numerical sampling only','sampling comparison');
 assert.ok(sampled.comparison.entries.every(x=>x.comparison==='not-comparable'&&x.delta===null));check('Changed sampling produces no claimed physical-count delta');
 await shot('lens-scenarios');
 await restore(0);
 const addCtx=await context('detector-context','Add Probe at (80,0) mm, vertical tangent 90 degrees and length 160 mm. Inspect its sampled crossings.');
 await inspect(packet(addCtx,{action:'structure',patch:{format:'opticsim-component-revision-v1',operations:[{op:'add',lengthUnit:'mm',component:{id:'Probe',type:'ray-detector',parameters:{x:80,y:0,orientationDeg:90,length:160}}}]},additionalObservables:[{id:'probe',kind:'detector-crossings',componentId:'Probe'}]}));
 await apply();assert.equal(await js("document.getElementById('Probe-x').value"),'80');await capture('Second detector',4);
 await click('explore-compare');const added=await until(state,s=>s.comparison?.scenarioLabel==='Second detector','new detector comparison');
 assert.equal(added.comparison.entries.find(r=>r.id==='probe').comparison,'not-comparable');check('Structural change rebuilds controls, preserves old detector and does not invent a baseline reading for the new one');
 const exportDir=join(out,'exported');await mkdir(exportDir);await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:exportDir});await click('explore-export');
 const exported=await until(async()=>{try{return await parseQualifiedBundle(await readFile(join(exportDir,'exploration-scene.qualified.json'),'utf8'));}catch{return null;}},Boolean,'qualified export');
 assert.equal(exported.scene.physics.components.length,4);assert.deepEqual(exported.qualification.origin,ctx.baseline.qualification.origin);
 const dom=await cdp.send('DOM.getDocument',{depth:-1}),input=await cdp.send('DOM.querySelector',{nodeId:dom.root.nodeId,selector:'#load'});
 await cdp.send('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[join(exportDir,'exploration-scene.qualified.json')]});await completed();
 assert.equal(await js("document.getElementById('Probe-x').value"),'80');check('Saved hypothetical exports and reopens through existing qualified import and native renderer');
 await selectExample('general-two-source-lens');
 const multi=await context('multi-context','Move only S2 up by 25 mm. Preserve S1 and every other field.');
 const s2=multi.baseline.scene.physics.components.find(x=>x.id==='S2'),s1=multi.baseline.scene.physics.components.find(x=>x.id==='S1');
 await inspect(packet(multi,{action:'revise',patch:{changes:[{id:'S2',section:'parameters',key:'y',value:s2.parameters.y+25,unit:'mm'}]}}));await apply();
 assert.equal(Number(await js("document.getElementById('S2-y').value")),s2.parameters.y+25);assert.equal(Number(await js("document.getElementById('S1-y').value")),s1.parameters.y);
 await capture('S2 shifted only',2);check('Same workflow handles an explicit source identity in a multiple-source system');
 // A v10 baseline can be explicitly extended without replacing its source or
 // reauthoring untouched optics. Preparation and approval remain separate.
 await selectExample('finite-dielectric-composition');
 const setup=await context('upgrade-apparatus','Set M1 tangent to 45 degrees and length to 16 mm; set D1 to (-20,20) mm with length 20 mm.');
 await inspect(packet(setup,{action:'revise',patch:{changes:[
  {id:'M1',section:'parameters',key:'orientationDeg',value:45},
  {id:'M1',section:'parameters',key:'length',value:16,unit:'mm'},
  {id:'D1',section:'parameters',key:'x',value:-20,unit:'mm'},
  {id:'D1',section:'parameters',key:'y',value:20,unit:'mm'},
  {id:'D1',section:'parameters',key:'length',value:20,unit:'mm'}]}}));
 await apply();await start();
 const upgrade=await context('upgrade-context','Explicitly upgrade this v10 composition to v11 and add M2 at (60,20) mm, tangent 135 degrees, length 16 mm. Add its reflection count.');
 assert.equal(upgrade.baseline.scene.schemaVersion,10);
 const extension={format:'opticsim-component-revision-v1',upgradeToSchemaVersion:11,operations:[
  {op:'add',lengthUnit:'mm',component:{id:'M2',type:'plane-mirror',parameters:{x:60,y:20,orientationDeg:135,length:16}}}]};
 const upgradedProposal=packet(upgrade,{action:'structure',patch:extension,
  additionalObservables:[{id:'second-mirror',kind:'mirror-reflections',componentId:'M2'}]});
 const implicit=structuredClone(upgradedProposal);delete implicit.patch.upgradeToSchemaVersion;
 const upgradeRevision=(await state()).revision;
 await set('explore-proposal',JSON.stringify(implicit));await click('explore-preview');
 await until(state,s=>s.workError.includes('one external plane mirror'),'implicit upgrade rejection');
 assert.equal((await state()).revision,upgradeRevision);assert.equal((await state()).applyDisabled,true);
 check('A second mirror cannot silently widen the historical v10 contract');
 await inspect(upgradedProposal);const preview=await state();
 assert.equal(preview.revision,upgradeRevision);assert.match(preview.preview,/scene\.schemaVersion: 10 → 11/);
 assert.match(preview.preview,/scene\.adapterVersion: 10 → 11/);assert.match(preview.preview,/M2\.add component/);
 assert.equal(await js("!!document.getElementById('M2-x')"),false);
 check('Exact contract and component changes are shown before approval or native execution');await shot('composition-upgrade-preview');
 await apply();let upgradedState=await state();assert.equal(upgradedState.results.find(r=>r.id==='second-mirror').value,1);
 assert.equal(upgradedState.results.find(r=>r.kind==='interface-interactions').value,4);
 assert.equal(await js("document.getElementById('M1-orientationDeg').value"),'45');
 await capture('Second mirror after explicit upgrade',2);
 const upgradeDir=join(out,'upgraded-export');await mkdir(upgradeDir);await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:upgradeDir});await click('explore-export');
 const upgradeFile=join(upgradeDir,'exploration-scene.qualified.json');
 const child=await until(async()=>{try{return await parseQualifiedBundle(await readFile(upgradeFile,'utf8'));}catch{return null;}},Boolean,'upgraded package');
 assert.equal(child.scene.schemaVersion,11);assert.deepEqual(child.qualification.origin,upgrade.baseline.qualification.origin);
 assert.deepEqual(child.scene.physics.components.slice(0,-1),upgrade.baseline.scene.physics.components);
 assert.deepEqual(child.qualification.edits.slice(0,-1),upgrade.baseline.qualification.edits);
 assert.ok(child.qualification.edits.at(-1).changes.some(c=>c.path==='$.schemaVersion'&&c.before===10&&c.after===11));
 check('Explicit upgrade retraces two mirrors and exports intact original provenance and version history');
 await restore(0);assert.equal(await js("!!document.getElementById('M2-x')"),false);
 const upgradeDom=await cdp.send('DOM.getDocument',{depth:-1}),upgradeInput=await cdp.send('DOM.querySelector',{nodeId:upgradeDom.root.nodeId,selector:'#load'});
 await cdp.send('DOM.setFileInputFiles',{nodeId:upgradeInput.nodeId,files:[upgradeFile]});
 await until(state,s=>s.native==='completed'&&s.results?.find(r=>r.id==='second-mirror')?.value===1,'upgraded reopen retraces');
 await set('explore-proposal',JSON.stringify(upgradedProposal));await click('explore-preview');
 await until(state,s=>s.workError.includes('Stale proposal'),'upgrade replay rejected');assert.equal((await state()).applyDisabled,true);
 check('The old v10 baseline remains restorable; upgraded reopen retraces and cannot reuse the old approval');
 await selectExample('circular-dielectric');
 const glass=await context('glass-context','Set only G1 insideIndex to 1.3 without changing its approximation.');
 await inspect(packet(glass,{action:'revise',patch:{changes:[{id:'G1',section:'parameters',key:'insideIndex',value:1.3}]}}));await apply();await capture('Index hypothesis',2);await click('explore-compare');
 const qualified=await until(state,s=>s.comparison?.scenarioLabel==='Index hypothesis','qualified dielectric comparison');
 assert.ok(qualified.results.some(x=>x.status==='qualified'));
 assert.ok(qualified.comparison.entries.every(x=>x.comparison==='not-comparable'));
 check('Circular dielectric works through the same UI and approximation qualifications prevent unqualified deltas');
 // Gate 1 PR 2 (F6 + F7a): v40 beam-splitter starter auto-selects explore-1 beam-splitter-interactions
 // without renumbering, downloads compact v40 full & focused contexts, and compares transmissionRatio edit.
 await selectExample('v40-beam-splitter-bench');
 const v40Ctx=await context('v40-splitter-context','Change only BS1 transmissionRatio to 0.7 and compare beam-splitter interactions.');
 assert.equal(v40Ctx.baseline.scene.schemaVersion,40);
 assert.deepEqual(v40Ctx.baseline.observables.map(o=>[o.id,o.kind,o.componentId]),[
  ['explore-0','source-emissions','S1'],
  ['explore-1','beam-splitter-interactions','BS1'],
  ['explore-2','mirror-reflections','M1'],
  ['explore-3','detector-crossings','D1'],
  ['explore-4','detector-crossings','D2']
 ]);
 assert.equal(Object.hasOwn(v40Ctx.authoring,'composition'),false);
 assert.equal(Object.hasOwn(v40Ctx.qualifiedStructure,'upgrade'),false);
 assert.doesNotMatch(v40Ctx.responseContract.patch,/upgradeToSchemaVersion/);
 assert.ok(Buffer.byteLength(JSON.stringify(v40Ctx))<40000);
 const v40FocusedDir=join(out,'v40-splitter-focused-context');await mkdir(v40FocusedDir);
 await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:v40FocusedDir});
 await click('explore-focused-context');
 await until(state,s=>s.workStatus.startsWith('Focused context downloaded'),'v40 focused context download');
 const v40Focused=await until(async()=>{
  try{return JSON.parse(await readFile(join(v40FocusedDir,'opticsim-exploration-focused-context.json'),'utf8'));}
  catch{return null;}
 },Boolean,'v40 focused context file');
 assert.equal(v40Focused.contextProfile,'focused-existing-components-v1');
 assert.equal(v40Focused.responseContract.expectedIntegritySha256,v40Ctx.responseContract.expectedIntegritySha256);
 assert.ok(Object.hasOwn(v40Focused.observables.kinds,'beam-splitter-interactions'));
 assert.equal(Object.hasOwn(v40Focused.observables.kinds,'ideal-image'),false);
 await inspect(packet(v40Ctx,{action:'revise',patch:{changes:[{id:'BS1',section:'parameters',key:'transmissionRatio',value:0.7}]}}));
 await apply();assert.equal(await js("document.getElementById('BS1-transmissionRatio').value"),'0.7');
 await capture('Higher transmission ratio',2);await click('explore-compare');
 const v40Cmp=await until(state,s=>s.comparison?.scenarioLabel==='Higher transmission ratio','v40 splitter comparison');
 const bsCmp=v40Cmp.comparison.entries.find(r=>r.id==='explore-1'&&r.kind==='beam-splitter-interactions');
 assert.equal(bsCmp.comparison,'sampled-native-comparison');
 assert.ok(Number.isInteger(bsCmp.baselineValue)&&bsCmp.baselineValue>0);
 assert.equal(bsCmp.delta,0);
 check('v40 beam-splitter starter auto-selects explore-1 beam-splitter-interactions, downloads compact v40 full & focused contexts, and compares transmissionRatio edit cleanly',{v40FullBytes:Buffer.byteLength(JSON.stringify(v40Ctx)),v40FocusedBytes:Buffer.byteLength(JSON.stringify(v40Focused)),bsInteractions:bsCmp.baselineValue});
 await cdp.send('Emulation.setDeviceMetricsOverride',{width:600,height:900,deviceScaleFactor:1,mobile:false});await completed();
 const narrow=await js("(()=>{const r=document.getElementById('exploration-panel').getBoundingClientRect(),p=document.getElementById('explore-proposal').getBoundingClientRect();return {width:innerWidth,right:r.right,left:r.left,proposalRight:p.right};})()");
 assert.ok(narrow.left>=0&&narrow.right<=narrow.width+1&&narrow.proposalRight<=narrow.width+1);check('Proposal editor and scenario panel fit narrow screens',narrow);await shot('dielectric-narrow');
 assert.deepEqual(report.errors,[]);assert.ok(report.requests.every(url=>url.startsWith(origin+'/')));check('No external provider or telemetry requests; no browser exceptions');
 report.status='checks-passed';
}catch(e){report.status='checks-failed';report.failure={message:e.message,stack:e.stack};process.exitCode=1;}
finally{cdp?.close();browser?.kill();server?.kill();await pause(300);if(profile)await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:150});await writeFile(join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({status:report.status,checks:report.checks.length,failure:report.failure?.message}));}

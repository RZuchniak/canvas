import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const server=process.env.CANVAS_TEST_SERVER || 'http://127.0.0.1:3000';
const database=process.env.CANVAS_TEST_DATABASE || 'canvas';
const base=`${server}/v1/database/${database}`;
async function user(name) {
 const r=await fetch(`${server}/v1/identity`,{method:'POST'});assert.equal(r.status,200);const u=await r.json();
 await call(u,'set_profile',[name]);return u;
}
async function call(u,name,args,success=true) {
 const r=await fetch(`${base}/call/${name}`,{method:'POST',headers:{Authorization:`Bearer ${u.token}`,'Content-Type':'application/json'},body:JSON.stringify(args)});
 const body=await r.text(); if(success)assert.ok(r.ok,`${name}: ${r.status} ${body}`);else assert.ok(!r.ok,`${name} should have been denied`);return body;
}
async function query(u,sql) {
 const r=await fetch(`${base}/sql`,{method:'POST',headers:{Authorization:`Bearer ${u.token}`},body:sql});
 const body=await r.text();assert.ok(r.ok,`SQL: ${r.status} ${body}`);return JSON.parse(body)[0].rows;
}
const op=()=>[randomUUID(),Date.now()];
const patch=(id,revision,text,deleted=false)=>({id,json:JSON.stringify({id,type:'text',text,isDeleted:deleted}),expected_revision:revision,deleted});
const [owner,editor,guest,outsider]=await Promise.all(['Owner','Editor','Guest','Outsider'].map(user));
const board=randomUUID();
await call(owner,'create_board',[board,'Integration test']);
assert.equal((await query(outsider,`SELECT * FROM my_boards WHERE id='${board}'`)).length,0);
await call(outsider,'apply_scene',[board,...op(),[patch('secret',0,'no')]],false);
await call(owner,'grant_member',[board,['0x'+editor.identity],'editor']);
const first=op();await call(owner,'apply_scene',[board,...first,[patch('a',0,'first')]]);
await call(owner,'apply_scene',[board,...first,[patch('a',0,'first')]]);
assert.deepEqual(await query(editor,`SELECT revision FROM board_elements WHERE board_id='${board}' AND element_id='a'`),[[1]]);
await call(owner,'apply_scene',[board,...op(),[patch('b',0,'must roll back'),patch('a',0,'stale')]],false);
assert.equal((await query(owner,`SELECT * FROM board_elements WHERE board_id='${board}'`)).length,1);
await Promise.all([call(owner,'apply_scene',[board,...op(),[patch('b',0,'parallel owner')]]),call(editor,'apply_scene',[board,...op(),[patch('c',0,'parallel editor')]])]);
await call(editor,'apply_scene',[board,...op(),[patch('a',1,'editor wins')]]);
await call(owner,'undo',[board,...op()]); // Undo our b, never the editor's a.
assert.ok((await query(owner,`SELECT json FROM board_elements WHERE board_id='${board}' AND element_id='a'`))[0][0].includes('editor wins'));
await call(owner,'undo',[board,...op()],false); // a has since changed.
await call(owner,'redo',[board,...op()]);
const token=randomUUID()+randomUUID();const invite=randomUUID();
await call(owner,'create_invite',[board,invite,token,'commenter',1]);await call(guest,'redeem_invite',[token]);
await call(guest,'apply_scene',[board,...op(),[patch('x',0,'no')]],false);
await call(guest,'add_comment',[board,randomUUID(),'Looks good',0,0,'a']);
await call(owner,'set_private_writing',[board,true]);await call(editor,'save_draft',[board,'Hidden until reveal']);
assert.equal((await query(owner,`SELECT * FROM my_drafts WHERE board_id='${board}'`)).length,0);
assert.equal((await query(editor,`SELECT * FROM my_drafts WHERE board_id='${board}'`)).length,1);
await call(owner,'reveal_drafts',[board]);
await call(owner,'start_voting',[board,1]);await call(guest,'cast_vote',[board,'a',randomUUID()]);await call(guest,'cast_vote',[board,'a',randomUUID()],false);
assert.deepEqual(await query(owner,`SELECT * FROM board_votes WHERE board_id='${board}'`),[]);
assert.equal((await query(guest,`SELECT * FROM board_votes WHERE board_id='${board}'`)).length,1);
assert.deepEqual(await query(guest,`SELECT * FROM board_vote_results WHERE board_id='${board}'`),[]);
await call(owner,'end_voting',[board]);
assert.deepEqual(await query(guest,`SELECT * FROM board_votes WHERE board_id='${board}'`),[]);
assert.deepEqual(await query(owner,`SELECT element_id,count FROM board_vote_results WHERE board_id='${board}'`),[['a',1]]);
assert.deepEqual(await query(outsider,`SELECT * FROM board_vote_results WHERE board_id='${board}'`),[]);
const snap=randomUUID();await call(owner,'save_snapshot',[board,snap,'Before edit']);
await call(editor,'apply_scene',[board,...op(),[patch('a',2,'later')]]);await call(owner,'restore_snapshot',[snap,...op()]);
assert.ok((await query(owner,`SELECT json FROM board_elements WHERE board_id='${board}' AND element_id='a'`))[0][0].includes('editor wins'));
await call(owner,'revoke_invite',[invite]);assert.equal((await query(guest,`SELECT * FROM my_boards WHERE id='${board}'`)).length,0);
await call(owner,'revoke_member',[board,['0x'+editor.identity]]);assert.equal((await query(editor,`SELECT * FROM board_elements WHERE board_id='${board}'`)).length,0);
await call(editor,'apply_scene',[board,...op(),[patch('a',3,'revoked')]],false);
await call(owner,'archive_board',[board,true]);
console.log('PASS: private boards, roles, idempotency, atomic rollback, parallel edits, conflict-safe undo/redo, invitations, comments, private writing, voting, checkpoints, and revocation.');

// Additional regression coverage uses separate boards so history remains predictable.
async function fresh(title='Regression') {
 const id=randomUUID();await call(owner,'create_board',[id,title]);
 await call(owner,'grant_member',[id,['0x'+editor.identity],'editor']);return id;
}
async function element(b,id) {
 const rows=await query(owner,`SELECT json,revision,deleted FROM board_elements WHERE board_id='${b}' AND element_id='${id}'`);
 return rows.length?{json:JSON.parse(rows[0][0]),revision:rows[0][1],deleted:rows[0][2]}:null;
}
const historyBoard=await fresh('Multi-step history');
for(const p of [patch('x',0,'x1'),patch('y',0,'y1'),patch('x',1,'x2'),patch('y',1,'y2')])await call(owner,'apply_scene',[historyBoard,...op(),[p]]);
for(let i=0;i<4;i++)await call(owner,'undo',[historyBoard,...op()]);
assert.ok((await element(historyBoard,'x')).deleted);assert.ok((await element(historyBoard,'y')).deleted);
for(let i=0;i<4;i++)await call(owner,'redo',[historyBoard,...op()]);
assert.equal((await element(historyBoard,'x')).json.text,'x2');assert.equal((await element(historyBoard,'y')).json.text,'y2');
await call(owner,'undo',[historyBoard,...op()]);
await call(owner,'apply_scene',[historyBoard,...op(),[patch('branch',0,'new branch')]]);
await call(owner,'redo',[historyBoard,...op()],false);
const tombstone=await element(historyBoard,'branch');
await call(owner,'apply_scene',[historyBoard,...op(),[patch('branch',tombstone.revision,'deleted',true)]]);
await call(editor,'apply_scene',[historyBoard,...op(),[patch('branch',0,'stale resurrection')]],false);
assert.ok((await element(historyBoard,'branch')).deleted);
await call(owner,'apply_scene',[historyBoard,randomUUID(),Date.now()-86_400_001,[patch('old',0,'expired')]],false);
await call(owner,'apply_scene',[historyBoard,randomUUID(),Date.now()+120_000,[patch('future',0,'future')]],false);

const graph=await fresh('Graph integrity');
const scenePatch=(id,revision,value,deleted=false)=>({id,json:JSON.stringify({id,...value}),expected_revision:revision,deleted});
await call(owner,'apply_scene',[graph,...op(),[
 scenePatch('shape',0,{type:'rectangle',boundElements:[{id:'arrow',type:'arrow'}]}),
 scenePatch('arrow',0,{type:'arrow',startBinding:{elementId:'shape'},endBinding:null}),
]]);
const anchored=randomUUID();await call(editor,'add_comment',[graph,anchored,'Anchored',5,6,'shape']);
await call(editor,'acquire_lease',[graph,'arrow']);
await call(owner,'apply_scene',[graph,...op(),[scenePatch('shape',1,{type:'rectangle'},true)]],false);
assert.equal((await element(graph,'shape')).deleted,false);
assert.equal((await element(graph,'arrow')).json.startBinding.elementId,'shape');
await call(editor,'release_lease',[graph,'arrow']);
await call(owner,'apply_scene',[graph,...op(),[scenePatch('shape',1,{type:'rectangle'},true)]]);
assert.equal((await element(graph,'arrow')).json.startBinding,null);
assert.deepEqual(await query(owner,`SELECT element_id FROM board_comments WHERE id='${anchored}'`),[['']]);
await call(owner,'undo',[graph,...op()]);assert.equal((await element(graph,'arrow')).json.startBinding.elementId,'shape');
await call(editor,'apply_scene',[graph,...op(),[scenePatch('bad',0,{type:'rectangle',boundElements:[{id:'cross-board',type:'arrow'}]})]],false);
await call(editor,'apply_scene',[graph,...op(),[scenePatch('bad',0,{type:'arrow',startBinding:{elementId:'cross-board'}})]],false);
const dependency=await fresh('Undo dependency');
await call(owner,'apply_scene',[dependency,...op(),[scenePatch('shape',0,{type:'rectangle'})]]);
await call(editor,'apply_scene',[dependency,...op(),[scenePatch('later-arrow',0,{type:'arrow',startBinding:{elementId:'shape'}})]]);
await call(owner,'undo',[dependency,...op()],false);
assert.ok(!(await element(dependency,'shape')).deleted);

const leases=await fresh('Lease enforcement');
await call(owner,'apply_scene',[leases,...op(),[patch('e',0,'one')]]);
await call(owner,'acquire_lease',[leases,'e']);
await call(editor,'release_lease',[leases,'e']);
await call(editor,'apply_scene',[leases,...op(),[patch('e',1,'blocked')]],false);
await call(owner,'release_lease',[leases,'e']);
await call(editor,'acquire_lease',[leases,'e']);
const checkpoint=randomUUID();await call(owner,'save_snapshot',[leases,checkpoint,'Lease checkpoint']);
const checkpointsBefore=(await query(owner,`SELECT * FROM board_snapshots WHERE board_id='${leases}'`)).length;
await call(owner,'restore_snapshot',[checkpoint,...op()],false);
assert.equal((await query(owner,`SELECT * FROM board_snapshots WHERE board_id='${leases}'`)).length,checkpointsBefore);
await call(owner,'revoke_member',[leases,['0x'+editor.identity]]);
await call(owner,'apply_scene',[leases,...op(),[patch('e',1,'after revoke')]]);
await call(owner,'restore_snapshot',[checkpoint,...op()]);assert.equal((await element(leases,'e')).json.text,'one');

const draftsBoard=await fresh('Draft revocation');
await call(owner,'set_private_writing',[draftsBoard,true]);await call(editor,'save_draft',[draftsBoard,'Never publish after revocation']);
await call(owner,'revoke_member',[draftsBoard,['0x'+editor.identity]]);await call(owner,'reveal_drafts',[draftsBoard]);
assert.equal((await query(owner,`SELECT * FROM board_elements WHERE board_id='${draftsBoard}'`)).length,0);
await call(editor,'reveal_drafts',[draftsBoard],false);
await call(editor,'restore_snapshot',[checkpoint,...op()],false);

const imported=await fresh('Atomic import');
const invalid=[{id:'new',type:'rectangle'},{id:'invalid',type:'arrow',startBinding:{elementId:'missing'}}];
await call(owner,'import_scene',[imported,...op(),JSON.stringify(invalid)],false);
assert.equal((await query(owner,`SELECT * FROM board_elements WHERE board_id='${imported}'`)).length,0);
const importCommand=op();const importedScene=[{id:'frame',type:'frame'}, {id:'shape',type:'rectangle',frameId:'frame',boundElements:[{id:'arrow',type:'arrow'}]}, {id:'arrow',type:'arrow',startBinding:{elementId:'shape'},frameId:'frame'}];
await call(owner,'import_scene',[imported,...importCommand,JSON.stringify(importedScene)]);
await call(owner,'import_scene',[imported,...importCommand,JSON.stringify(importedScene)]);
assert.equal((await query(editor,`SELECT * FROM board_elements WHERE board_id='${imported}'`)).length,3);
await call(owner,'import_scene',[imported,...op(),JSON.stringify(importedScene)],false);
await call(owner,'apply_scene',[imported,...op(),[scenePatch('image',0,{type:'image',fileId:'unregistered'})]],false);
for(const table of ['board','element','draft','invitation','history']){
 const r=await fetch(`${base}/sql`,{method:'POST',headers:{Authorization:`Bearer ${outsider.token}`},body:`SELECT * FROM ${table}`});assert.ok(!r.ok,`private ${table} table must reject direct SQL`);
}
await call(outsider,'configure_auth',['localhost','spacetimedb'],false);
await call(outsider,'tick',[[1],{Interval:{micros:1000}}],false);

// Direct reducer copies must not create cross-board image references. The app uses asset-aware duplication.
const imageSource=await fresh('Image copy guard');
const imageAsset=randomUUID();
await call(owner,'begin_asset_upload',[imageSource,imageAsset,'image/png',1,'a'.repeat(64)]);
await call(owner,'register_asset',[imageSource,imageAsset,'image/png',1,'a'.repeat(64)]);
await call(owner,'apply_scene',[imageSource,...op(),[scenePatch('image',0,{type:'image',fileId:imageAsset})]]);
const invalidCopy=randomUUID();
await call(owner,'duplicate_board',[imageSource,invalidCopy],false);
assert.equal((await query(owner,`SELECT * FROM my_boards WHERE id='${invalidCopy}'`)).length,0);
const longTitle=await fresh('é'.repeat(100));
await call(owner,'apply_scene',[longTitle,...op(),[patch('copied',0,'Copied text')]]);
const textCopy=randomUUID();
await call(owner,'duplicate_board',[longTitle,textCopy]);
const copiedTitle=(await query(owner,`SELECT title FROM my_boards WHERE id='${textCopy}'`))[0][0];
assert.ok(Buffer.byteLength(copiedTitle)<=200);
assert.ok(copiedTitle.endsWith(' (copy)'));
assert.equal((await element(textCopy,'copied')).json.text,'Copied text');
await call(owner,'archive_board',[imageSource,true]);
await call(owner,'archive_board',[longTitle,true]);
await call(owner,'archive_board',[textCopy,true]);

// Leases belong to an editor session, including separate tabs of the same identity.
const sessionBoard=await fresh('Editor session leases');
await call(owner,'apply_scene',[sessionBoard,...op(),[patch('a',0,'A'),patch('b',0,'B')]]);
const ownSession=randomUUID(), otherTab=randomUUID(), editorSession=randomUUID();
await call(owner,'acquire_edit_leases',[sessionBoard,ownSession,['a']]);
await call(editor,'acquire_edit_leases',[sessionBoard,editorSession,['b','a']],false);
assert.equal((await query(owner,`SELECT * FROM board_edit_leases WHERE board_id='${sessionBoard}'`)).length,1,'failed multi-object acquisition must roll back');
await call(owner,'apply_scene',[sessionBoard,...op(),[patch('a',1,'Legacy bypass')]],false);
await call(owner,'apply_scene_session',[sessionBoard,otherTab,...op(),[patch('a',1,'Other tab bypass')]],false);
await call(editor,'acquire_lease',[sessionBoard,'a'],false);
await call(owner,'release_edit_leases',[sessionBoard,otherTab,['a']]);
assert.equal((await query(owner,`SELECT * FROM board_edit_leases WHERE board_id='${sessionBoard}'`)).length,1);
const leasedOp=op();await call(owner,'apply_scene_session',[sessionBoard,ownSession,...leasedOp,[patch('a',1,'Session edit')]]);
await call(owner,'apply_scene_session',[sessionBoard,ownSession,...leasedOp,[patch('a',1,'Session edit')]]);
assert.equal((await element(sessionBoard,'a')).revision,2);
await call(owner,'undo',[sessionBoard,...op()],false);
await call(owner,'release_edit_leases',[sessionBoard,ownSession,['a']]);
await call(owner,'undo',[sessionBoard,...op()]);
assert.equal((await element(sessionBoard,'a')).json.text,'A');
await call(editor,'acquire_edit_leases',[sessionBoard,editorSession,['a','b']]);
await call(owner,'grant_member',[sessionBoard,['0x'+editor.identity],'commenter']);
assert.equal((await query(owner,`SELECT * FROM board_edit_leases WHERE board_id='${sessionBoard}'`)).length,0,'role downgrade releases editing state');
await call(editor,'acquire_edit_leases',[sessionBoard,editorSession,['a']],false);
await call(owner,'acquire_edit_leases',[sessionBoard,ownSession,['missing']],false);
assert.equal((await query(outsider,`SELECT * FROM board_edit_leases WHERE board_id='${sessionBoard}'`)).length,0);
await call(owner,'acquire_edit_leases',[sessionBoard,ownSession,['a']]);
const expiry=(await query(owner,`SELECT expires_at FROM board_edit_leases WHERE board_id='${sessionBoard}'`))[0][0];
let remaining=1;
for(let i=0;i<100 && remaining;i++){
 await new Promise(resolve=>setTimeout(resolve,200));remaining=(await query(owner,`SELECT * FROM board_edit_leases WHERE board_id='${sessionBoard}'`)).length;
}
assert.equal(remaining,0,'unrenewed edit leases must expire without client cleanup');
assert.ok(Date.now()>=expiry);
await call(owner,'grant_member',[sessionBoard,['0x'+editor.identity],'editor']);
await call(editor,'acquire_edit_leases',[sessionBoard,editorSession,['a']]);
await call(owner,'revoke_member',[sessionBoard,['0x'+editor.identity]]);
assert.equal((await query(owner,`SELECT * FROM board_edit_leases WHERE board_id='${sessionBoard}'`)).length,0);
await call(editor,'apply_scene_session',[sessionBoard,editorSession,...op(),[patch('a',3,'Revoked')]],false);
await call(owner,'archive_board',[sessionBoard,true]);
console.log('PASS: atomic session leases, same-identity tab isolation, legacy bypass denial, renewal ownership, safe undo, role downgrade/revocation, expiry and reacquisition.');

// Threaded comments use a separate private table so existing comments migrate unchanged.
const threads=await fresh('Thread authorization and retries');
await call(owner,'grant_member',[threads,['0x'+guest.identity],'commenter']);
const reader=await user('Thread reader');
await call(owner,'grant_member',[threads,['0x'+reader.identity],'viewer']);
const rootThread=randomUUID(), replyId=randomUUID();
await call(owner,'add_comment',[threads,rootThread,'Decide together',0,0,'']);
await call(guest,'reply_to_comment',[rootThread,replyId,'First reply']);
const replyRevision=await query(owner,`SELECT revision FROM my_boards WHERE id='${threads}'`);
await call(guest,'reply_to_comment',[rootThread,replyId,'First reply']);
assert.deepEqual(await query(owner,`SELECT revision FROM my_boards WHERE id='${threads}'`),replyRevision);
assert.deepEqual(await query(reader,`SELECT body FROM board_comment_replies WHERE board_id='${threads}'`),[['First reply']]);
await call(reader,'reply_to_comment',[rootThread,randomUUID(),'Viewer cannot reply'],false);
await call(outsider,'reply_to_comment',[rootThread,randomUUID(),'Guessed thread'],false);
await call(editor,'reply_to_comment',[rootThread,replyId,'First reply'],false);
await call(guest,'reply_to_comment',[rootThread,replyId,'Different contents'],false);
await call(guest,'reply_to_comment',[randomUUID(),randomUUID(),'Missing parent'],false);
await call(guest,'reply_to_comment',[rootThread,randomUUID(),'  '],false);
await call(guest,'reply_to_comment',[rootThread,randomUUID(),'é'.repeat(4001)],false);
await call(owner,'resolve_comment',[rootThread,true]);
await call(guest,'reply_to_comment',[rootThread,randomUUID(),'Resolved thread'],false);
await call(guest,'reply_to_comment',[rootThread,replyId,'First reply']);
await call(owner,'resolve_comment',[rootThread,false]);
await Promise.all([call(owner,'reply_to_comment',[rootThread,randomUUID(),'Owner response']),call(editor,'reply_to_comment',[rootThread,randomUUID(),'Editor response'])]);
assert.equal((await query(owner,`SELECT * FROM board_comment_replies WHERE board_id='${threads}'`)).length,3);
assert.equal((await query(outsider,`SELECT * FROM board_comment_replies WHERE board_id='${threads}'`)).length,0);
const otherThread=randomUUID();await call(outsider,'create_board',[otherThread,'Unrelated private thread']);
const otherRoot=randomUUID();await call(outsider,'add_comment',[otherThread,otherRoot,'Unrelated',0,0,'']);
await call(guest,'reply_to_comment',[otherRoot,randomUUID(),'Cross-board reply'],false);
await call(owner,'revoke_member',[threads,['0x'+guest.identity]]);
assert.equal((await query(guest,`SELECT * FROM board_comment_replies WHERE board_id='${threads}'`)).length,0);
await call(guest,'reply_to_comment',[rootThread,replyId,'First reply'],false);
const boundedThread=randomUUID();await call(owner,'add_comment',[threads,boundedThread,'Bounded discussion',0,0,'']);
for(let i=0;i<200;i++)await call(owner,'reply_to_comment',[boundedThread,randomUUID(),`Reply ${i}`]);
await call(owner,'reply_to_comment',[boundedThread,randomUUID(),'Over limit'],false);
assert.equal((await query(owner,`SELECT * FROM board_comment_replies WHERE thread_id='${boundedThread}'`)).length,200);
for(const table of ['comment_reply','clock','edit_lease']){
 const r=await fetch(`${base}/sql`,{method:'POST',headers:{Authorization:`Bearer ${outsider.token}`},body:`SELECT * FROM ${table}`});assert.ok(!r.ok,`private ${table} table must reject direct SQL`);
}
const clockStart=(await query(owner,'SELECT now FROM server_clock'))[0][0];
assert.ok(Math.abs(clockStart-Date.now())<3000,'clock view should sample server time');
let clockEnd=clockStart;
for(let i=0;i<30 && clockEnd===clockStart;i++){
 await new Promise(resolve=>setTimeout(resolve,100));clockEnd=(await query(owner,'SELECT now FROM server_clock'))[0][0];
}
assert.ok(clockEnd>clockStart,'scheduled clock must advance without workshop writes');
await call(owner,'archive_board',[threads,true]);
await call(owner,'reply_to_comment',[rootThread,randomUUID(),'Archived'],false);
await call(outsider,'archive_board',[otherThread,true]);
console.log('PASS: threaded replies, role and cross-board privacy, exact retry deduplication, resolution/reopening, concurrency, resource limits, revocation, and advancing server clock.');

// Optional modest loopback probe. This measures HTTP commit + another identity's SQL visibility,
// not browser rendering, WebSocket fan-out, or ten-client production capacity.
if(process.env.CANVAS_BENCHMARK==='1'){
 const b=await fresh('Loopback probe 500 objects');const scene=Array.from({length:500},(_,i)=>({id:`n${i}`,type:'text',text:`Note ${i}`,x:i%20*120,y:Math.floor(i/20)*80}));
 const start=performance.now();await call(owner,'import_scene',[b,...op(),JSON.stringify(scene)]);const importMs=performance.now()-start;
 const samples=[];for(let i=0;i<30;i++){
  const start=performance.now();await call(owner,'apply_scene',[b,...op(),[patch(`n${i}`,1,`Changed ${i}`)]]);
  const rows=await query(editor,`SELECT revision FROM board_elements WHERE board_id='${b}' AND element_id='n${i}'`);assert.deepEqual(rows,[[2]]);samples.push(performance.now()-start);
 }
 samples.sort((a,b)=>a-b);console.log(JSON.stringify({probe:'loopback HTTP commit plus second identity SQL read',objects:500,edits:30,importMs:Math.round(importMs),p50Ms:Math.round(samples[14]),p95Ms:Math.round(samples[28]),maxMs:Math.round(samples.at(-1)),node:process.version,platform:process.platform,architecture:process.arch},null,2));
 await call(owner,'archive_board',[b,true]);
}
for(const b of [historyBoard,graph,dependency,leases,draftsBoard,imported])await call(owner,'archive_board',[b,true]);
console.log('PASS: multi-step undo/redo, redo branching, stale tombstones, retry bounds, graph references, lease and draft revocation, atomic validated import, restore lease conflicts, private SQL, and operator authorization.');
await import('./field-integration.mjs');
await import('./workspace-integration.mjs');
await import('./generation-integration.mjs');


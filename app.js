(()=>{'use strict';
const API=(window.APP_CONFIG?.API_BASE||'').replace(/\/$/,'');const $=id=>document.getElementById(id);const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('vi').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let vocab=[],running=false,raf=0,lastFrame=0,elapsed=0,score=0,combo=0,comboUntil=0,targets=[],missed=0,lastSpawnedTarget=null,adminToken=sessionStorage.getItem('vr_admin_token')||'',boardBusy=false;
const playerId=localStorage.getItem('vr_player_id')||crypto.randomUUID();localStorage.setItem('vr_player_id',playerId);const bestLocal=Number(localStorage.getItem('vr_best_score')||0);
function toast(msg){const t=$('toast');t.textContent=msg;t.classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>t.classList.remove('show'),2600)}
async function api(path,opts={}){if(!API||API.includes('YOUR-WORKER'))throw new Error('Chưa cấu hình API Worker trong config.js');const res=await fetch(API+path,{...opts,headers:{'Content-Type':'application/json',...(opts.headers||{})}});const data=await res.json().catch(()=>({error:'Phản hồi máy chủ không hợp lệ'}));if(!res.ok)throw new Error(data.error||`HTTP ${res.status}`);return data}
function fromJSON(x){return {word:String(x.tuVung??x.word??'').trim(),pos:String(x.tuLoai??x.pos??'').trim(),ipa:String(x.phienAm??x.ipa??'').trim(),meaning:String(x.nghiaTiengViet??x.meaning??'').trim()}}
async function loadVocab(){try{let data;if(API&&!API.includes('YOUR-WORKER')){try{data=(await api('/api/vocab')).items}catch(_){}}if(!data){const r=await fetch('./data/vocabulary.json?'+Date.now());if(!r.ok)throw Error('Không tải được vocabulary.json');data=await r.json()}vocab=data.map(fromJSON).filter(x=>x.word&&x.meaning);$('vocabCount').textContent=vocab.length+' từ';renderVocab();$('wordCount').textContent=vocab.length+' từ trong kho';return true}catch(e){toast('Không tải được kho từ vựng: '+e.message);return false}}
function switchView(id){document.querySelectorAll('.view').forEach(v=>v.classList.toggle('active-view',v.id===id));document.querySelectorAll('.nav-btn').forEach(b=>b.classList.toggle('active',b.dataset.view===id));if(id==='leaderView')loadLeaderboard();if(id==='adminView'){loadVocab();syncAdminUI()}}
document.querySelectorAll('.nav-btn').forEach(b=>b.addEventListener('click',()=>switchView(b.dataset.view)));
let speechPrimed=false;
function prepareSpeech(){
 if(!('speechSynthesis'in window)||typeof SpeechSynthesisUtterance==='undefined')return;
 try{
  const synth=window.speechSynthesis;
  synth.getVoices();
  // Prime iOS Safari's speech engine during the user's tap on Start.
  const primer=new SpeechSynthesisUtterance(' ');
  primer.lang='en-US';primer.volume=0;
  synth.speak(primer);
  speechPrimed=true;
 }catch(_){speechPrimed=false}
}
function speak(word){
 if(!('speechSynthesis'in window)||typeof SpeechSynthesisUtterance==='undefined')return;
 try{
  const synth=window.speechSynthesis;
  synth.getVoices();
  if(synth.speaking||synth.pending)synth.cancel();
  const u=new SpeechSynthesisUtterance(String(word||''));
  u.lang='en-US';u.rate=.92;u.volume=1;
  // Call speak synchronously from the Enter key event after a correct answer.
  synth.speak(u);
 }catch(_){/* Speech is optional; gameplay must continue if iOS blocks audio. */}
}
let activeTargetId=null,fallSpeed=16,inputErrorTimer=null,reviewItems=[];
function updateHUD(){ $('score').textContent=String(score).padStart(6,'0');$('combo').innerHTML=`${combo} <i>×${Math.max(1,combo)}</i>`;$('lives').textContent=String(missed);if(combo&&Date.now()<comboUntil)$('comboTime').textContent=Math.max(0,((comboUntil-Date.now())/1000)).toFixed(1)+'s';else $('comboTime').textContent='—';const remain=Math.max(0,600-Math.floor(elapsed));$('gameTimer').textContent=String(Math.floor(remain/60)).padStart(2,'0')+':'+String(remain%60).padStart(2,'0');$('wordCount').textContent=targets.length+' mục tiêu'}
function letterIndices(word){return [...word].map((c,i)=>/[a-z0-9]/i.test(c)?i:-1).filter(i=>i>=0)}
function targetMarkup(entry,revealed){const chars=[...entry.word];return `<div class="target-word">${chars.map((ch,i)=>{const sep=!/[a-z0-9]/i.test(ch),hint=revealed.has(i);return `<span class="letter-slot ${sep?'separator filled':''} ${hint?'filled clue':''}" data-index="${i}">${sep||hint?esc(ch):''}</span>`}).join('')}</div><div class="target-meaning">${esc(entry.meaning)}</div>`}
function selectTarget(t){if(!t)return;activeTargetId=t.id;targets.forEach(x=>x.el.classList.toggle('selected',x.id===t.id));$('feedback').textContent=`Đang chọn: ${t.entry.meaning} · gõ chữ rồi nhấn Enter để xác nhận`}
function activeTarget(){return targets.find(t=>t.id===activeTargetId)||null}
function nearestTarget(){return targets.slice().sort((a,b)=>b.y-a.y)[0]||null}
function lanePositions(){const w=$('arena').clientWidth;return w<600?[22,78]:w<900?[17,50,83]:[12,38,62,88]}
function getComboDuration(){/* Seconds by falling-speed difficulty; never below 10s. */
 const seconds=fallSpeed<=9?20:fallSpeed<=16?15:fallSpeed<=27?12:10;
 return Math.max(10,seconds);
}
function spawn(){if(!running||targets.length>=4||!vocab.length)return null;const lanes=lanePositions();const open=lanes.filter(x=>!targets.some(t=>Math.abs(t.x-x)<2&&t.y<175));if(!open.length)return null;const lane=open[Math.floor(Math.random()*open.length)];const entry=vocab[Math.floor(Math.random()*vocab.length)];const id=crypto.randomUUID(),el=document.createElement('div');const indices=letterIndices(entry.word),revealed=new Set();const hintPercent=Math.max(30,Math.min(75,Number($('hintPercent').value)||30));const hints=Math.min(Math.max(0,indices.length-1),Math.round(indices.length*hintPercent/100));const shuffled=indices.slice().sort(()=>Math.random()-.5);shuffled.slice(0,hints).forEach(i=>revealed.add(i));el.className='target';el.innerHTML=targetMarkup(entry,revealed);el.style.left=lane+'%';el.addEventListener('click',()=>selectTarget(targets.find(t=>t.id===id)));$('targets').appendChild(el);const t={id,entry,y:-125,x:lane,speed:fallSpeed,revealed,typed:new Set(),el,comboDeadline:0};targets.push(t);lastSpawnedTarget=t;if(!activeTarget())selectTarget(t);updateHUD();return t}
function startGame(){prepareSpeech();const name=$('playerName').value.trim();if(name.length<2){toast('Tên người chơi cần ít nhất 2 ký tự.');$('playerName').focus();return}if(vocab.length<5){toast('Kho từ vựng cần ít nhất 5 từ.');return}score=0;combo=0;comboUntil=0;missed=0;elapsed=0;fallSpeed=Number($('fallSpeed').value)||9;$('playerName').blur();reviewItems=[];renderReview();targets.forEach(t=>t.el.remove());targets=[];lastSpawnedTarget=null;activeTargetId=null;$('projectiles').innerHTML='';running=true;lastFrame=performance.now();$('playerName').blur();$('startPanel').classList.add('hidden');$('gameOver').classList.add('hidden');$('reviewDock').classList.remove('review-expanded','review-collapsed');$('toggleReview').textContent='−';$('gameStatus').textContent='ĐANG CHIẾN ĐẤU · '+$('fallSpeed').selectedOptions[0].textContent.toUpperCase();$('feedback').textContent='Gõ chữ trực tiếp. Enter để xác nhận. Sai không bị giới hạn lượt.';updateHUD();cancelAnimationFrame(raf);spawn();raf=requestAnimationFrame(loop)}
function loop(ts){if(!running)return;const dt=Math.min(.05,(ts-lastFrame)/1000);lastFrame=ts;elapsed+=dt;if(elapsed>=600){elapsed=600;updateHUD();endGame();return}const arenaHeight=$('arena').clientHeight;const canSpawn=!targets.length||(lastSpawnedTarget&&!lastSpawnedTarget.spawnedNext&&lastSpawnedTarget.y>=arenaHeight*2/3);if(canSpawn&&targets.length<2){if(lastSpawnedTarget)lastSpawnedTarget.spawnedNext=true;spawn();}if(combo&&Date.now()>comboUntil){combo=0;updateHUD();$('feedback').textContent='Combo đã hết thời gian. Hãy bắt đầu chuỗi mới!'}for(let i=targets.length-1;i>=0;i--){const t=targets[i];t.y+=t.speed*dt;t.el.style.top=t.y+'px';
// Bắt đầu thời gian combo khi toàn bộ block đã nằm trong vùng chơi.
if(!t.comboDeadline&&t.y>=0&&t.y+t.el.offsetHeight<=arenaHeight){
  t.comboDeadline=Date.now()+getComboDuration()*1000;
  if(combo>0)comboUntil=t.comboDeadline;
}
if(t.y>arenaHeight-118){addReview(t);t.el.remove();targets.splice(i,1);if(activeTargetId===t.id){activeTargetId=null;selectTarget(nearestTarget())}missed++;combo=0;$('feedback').textContent='Từ đã chạm đáy và được chuyển vào Từ cần ôn. Bạn vẫn có thể chơi tiếp.';updateHUD()}}updateHUD();raf=requestAnimationFrame(loop)}
function launchLetter(slot,ch){
  const arena=$('arena');
  const ship=$('.ship');
  const projectiles=$('projectiles');

  // Bo qua hieu ung neu thieu phan tu giao dien; khong anh huong nhap chu.
  if(!arena||!ship||!slot||!projectiles||!slot.isConnected||!ship.isConnected||!arena.isConnected)return;

  const from=ship.getBoundingClientRect();
  const to=slot.getBoundingClientRect();
  const base=arena.getBoundingClientRect();
  const projectile=document.createElement('span');
  projectile.className='letter-projectile';
  projectile.textContent=ch;
  projectile.style.left=(from.left+from.width/2-base.left)+'px';
  projectile.style.top=(from.top-base.top+5)+'px';
  projectiles.appendChild(projectile);

  const dx=to.left+to.width/2-(from.left+from.width/2);
  const dy=to.top+to.height/2-(from.top+5);
  const anim=projectile.animate([
    {transform:'translate(0,0) scale(1)',opacity:1},
    {transform:`translate(${dx}px,${dy}px) scale(.7)`,opacity:.2}
  ],{duration:280,easing:'cubic-bezier(.2,.8,.2,1)'});
  anim.onfinish=()=>projectile.remove();
  anim.oncancel=()=>projectile.remove();
}
function explodeVisual(t,success){const rect=t.el.getBoundingClientRect(),base=$('arena').getBoundingClientRect(),boom=document.createElement('div');boom.className='explosion'+(success?'':' explosion-fail');boom.textContent=success?'✦':'✕';boom.style.left=(rect.left+rect.width/2-base.left)+'px';boom.style.top=(rect.top+rect.height/2-base.top)+'px';$('targets').appendChild(boom);setTimeout(()=>boom.remove(),550);t.el.classList.add(success?'hit':'failed-hit');setTimeout(()=>t.el.remove(),250)}
function removeTarget(t){targets=targets.filter(x=>x.id!==t.id);if(activeTargetId===t.id){activeTargetId=null;const next=nearestTarget();if(next)selectTarget(next)}}
function renderReview(){ $('reviewCount').textContent=reviewItems.length; $('reviewList').innerHTML=reviewItems.length?reviewItems.slice().reverse().map((r,i)=>`<div class="review-item"><b>${esc(r.word)}</b><span>${esc(r.meaning)}</span><small>Đã nhập: ${esc(r.typed||'—')}</small></div>`).join(''):'<small>Chưa có từ sai</small>' }
function addReview(t){const word=[...t.entry.word];const typed=word.map((c,i)=>t.typed.has(i)?c:'_').join('');reviewItems.push({word:t.entry.word,meaning:t.entry.meaning,typed});renderReview()}
function confirmTarget(){if(!running)return;const t=activeTarget()||nearestTarget();if(!t){$('feedback').textContent='Chưa có khối mục tiêu. Chờ từ tiếp theo!';return}selectTarget(t);const all=letterIndices(t.entry.word);const complete=all.every(i=>t.revealed.has(i)||t.typed.has(i));if(complete){explodeVisual(t,true);removeTarget(t);combo=(combo>0&&Date.now()<=comboUntil&&t.comboDeadline&&Date.now()<=t.comboDeadline)?combo+1:1;comboUntil=t.comboDeadline||0;const speedMultiplier=fallSpeed<=9?1:fallSpeed<=16?2:fallSpeed<=27?3:5;const earned=100*combo*speedMultiplier;score+=earned;speak(t.entry.word);$('feedback').textContent=`BOOM! ${t.entry.word} · +${earned} điểm (tốc độ ×${speedMultiplier})`;updateHUD()}else{addReview(t);explodeVisual(t,false);removeTarget(t);combo=0;missed++;$('feedback').textContent=`Chưa hoàn thành “${t.entry.word}”. Đã đưa vào Từ cần ôn. Không giới hạn số lần sai.`;updateHUD()}}
function typeLetter(ch){if(!running)return;let t=activeTarget()||nearestTarget();if(!t){$('feedback').textContent='Chưa có khối mục tiêu. Chờ từ tiếp theo!';return}if(activeTargetId!==t.id)selectTarget(t);const word=[...t.entry.word],next=letterIndices(t.entry.word).find(i=>!t.revealed.has(i)&&!t.typed.has(i));if(next===undefined){$('feedback').textContent='Đã đủ chữ. Nhấn Enter để xác nhận!';return}const expected=word[next];if(ch.toLowerCase()!==expected.toLowerCase()){const slot=t.el.querySelector(`.letter-slot[data-index="${next}"]`);if(slot){slot.textContent=ch.toUpperCase();slot.classList.add('wrong-letter');clearTimeout(inputErrorTimer);inputErrorTimer=setTimeout(()=>{if(slot&&!t.typed.has(next)){slot.textContent='';slot.classList.remove('wrong-letter')}},550)}$('feedback').textContent=`Sai chữ “${ch.toUpperCase()}”. Hãy thử lại chữ tiếp theo.`;return}t.typed.add(next);const slot=t.el.querySelector(`.letter-slot[data-index="${next}"]`);if(slot){slot.textContent=expected;slot.classList.add('filled','letter-pop');slot.classList.remove('wrong-letter');/* The projectile animation measures and animates elements while iOS Safari
   has the virtual keyboard open. Skip only this decorative effect on phones
   to avoid triggering Safari's visual-viewport auto-scroll. Desktop is unchanged. */
if(!window.matchMedia('(max-width:700px)').matches)launchLetter(slot,expected);
setTimeout(()=>slot.classList.remove('letter-pop'),300)}const complete=letterIndices(t.entry.word).every(i=>t.revealed.has(i)||t.typed.has(i));$('feedback').textContent=complete?'Đã đủ chữ chính xác. Nhấn ENTER để bắn nổ!':`Đúng chữ ${expected.toUpperCase()} · ${t.typed.size+t.revealed.size}/${letterIndices(t.entry.word).length} ô`;}
function undoLastLetter(){const t=activeTarget()||nearestTarget();if(!t)return;const last=[...t.typed].at(-1);if(last!==undefined){t.typed.delete(last);const slot=t.el.querySelector(`.letter-slot[data-index="${last}"]`);if(slot){slot.textContent='';slot.classList.remove('filled')}}}
document.addEventListener('keydown',e=>{if(!running)return;if(e.target&&(/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)||e.target.isContentEditable))return;if(e.key==='Enter'){e.preventDefault();confirmTarget();return}if(e.key==='Backspace'){e.preventDefault();undoLastLetter();return}if(e.key.length===1&&/[a-z0-9]/i.test(e.key)){e.preventDefault();typeLetter(e.key)}});
const mobileLetter=$('mobileLetter');
const mobileConfirm=$('mobileConfirm');
/* Keep the same input node mounted and focused. Do not call focus() or scrollTo()
   from the input event: iOS Safari can move the visual viewport and dismiss its keyboard. */
mobileLetter.addEventListener('input',e=>{
 const field=e.currentTarget;
 const value=field.value;
 field.value='';
 if(!running)return;
 for(const ch of value){if(/[a-z0-9]/i.test(ch))typeLetter(ch)}
});
mobileLetter.addEventListener('keydown',e=>{
 if(e.key==='Enter'){e.preventDefault();confirmTarget();e.currentTarget.value=''}
 else if(e.key==='Backspace'&&!e.currentTarget.value){e.preventDefault();undoLastLetter()}
});
/* A tap on the confirm button is a user gesture, so restore input focus synchronously
   with preventScroll. This keeps the iOS keyboard available after confirmation. */
mobileConfirm.addEventListener('click',()=>{
 confirmTarget();
 mobileLetter.focus({preventScroll:true});
});
$('startBtn').addEventListener('click',startGame);$('finishGame').addEventListener('click',endGame);$('playAgain').addEventListener('click',()=>{$('startPanel').classList.remove('hidden');$('gameOver').classList.add('hidden');$('playerName').focus()});$('showReview').addEventListener('click',()=>{$('reviewDock').classList.remove('review-collapsed');$('reviewDock').classList.add('review-expanded');$('reviewDock').scrollIntoView({behavior:'smooth',block:'nearest'})});$('toggleReview').addEventListener('click',()=>{$('reviewDock').classList.toggle('review-collapsed');$('toggleReview').textContent=$('reviewDock').classList.contains('review-collapsed')?'＋':'−';$('toggleReview').setAttribute('aria-label',$('reviewDock').classList.contains('review-collapsed')?'Mở rộng danh sách từ cần ôn':'Thu nhỏ danh sách từ cần ôn')});
async function endGame(){if(!running)return;running=false;cancelAnimationFrame(raf);$('gameStatus').textContent='KẾT THÚC LƯỢT';$('finalLine').textContent=`${$('playerName').value.trim()} · ${score.toLocaleString('vi-VN')} điểm · Combo ${combo} · Bỏ lỡ ${missed} mục tiêu · ${reviewItems.length} từ cần ôn · ${Math.floor(elapsed/60)} phút ${Math.floor(elapsed%60)} giây`;$('gameOver').classList.remove('hidden');$('reviewDock').classList.add('review-expanded');if(score>Number(localStorage.getItem('vr_best_score')||0))localStorage.setItem('vr_best_score',String(score));try{await api('/api/score',{method:'POST',body:JSON.stringify({playerId,playerName:$('playerName').value.trim(),score,combo,duration:Math.round(elapsed),missed,runId:crypto.randomUUID()})});toast('Đã lưu thành tích lên bảng xếp hạng chung!')}catch(e){toast('Chưa đồng bộ được điểm: '+e.message)}}
async function loadLeaderboard(){if(boardBusy)return;boardBusy=true;$('boardStatus').textContent='Đang tải…';try{const r=await api('/api/leaderboard?limit=50');const rows=r.items||[];$('leaderBody').innerHTML=rows.length?rows.map((x,i)=>`<tr><td class="rank">${i+1}</td><td><b>${esc(x.playerName)}</b></td><td>${Number(x.bestScore).toLocaleString('vi-VN')}</td><td>×${x.bestCombo}</td><td>${x.games}</td></tr>`).join(''):'<tr><td colspan="5">Chưa có thành tích. Hãy là người đầu tiên!</td></tr>';$('boardStatus').textContent=`${rows.length} người chơi · cập nhật trực tiếp`}catch(e){$('boardStatus').textContent='Chưa kết nối máy chủ';$('leaderBody').innerHTML=`<tr><td colspan="5">${esc(e.message)}. Hãy kiểm tra cấu hình Worker.</td></tr>`}finally{boardBusy=false}}
$('refreshBoard').addEventListener('click',loadLeaderboard);
function syncAdminUI(){const logged=!!adminToken;$('logoutBtn').classList.toggle('hidden',!logged);$('addWordBtn').disabled=!logged;$('uploadBulk').disabled=!logged||!bulkEntries.length;$('loginStatus').textContent=logged?'Đã đăng nhập quản trị.':'Chưa đăng nhập.'}
$('loginForm').addEventListener('submit',async e=>{e.preventDefault();$('loginStatus').textContent='Đang xác thực…';try{const r=await api('/api/admin/login',{method:'POST',body:JSON.stringify({password:$('adminPassword').value})});adminToken=r.token;sessionStorage.setItem('vr_admin_token',adminToken);$('adminPassword').value='';syncAdminUI();toast('Đăng nhập quản trị thành công.')}catch(err){$('loginStatus').textContent=err.message;adminToken='';sessionStorage.removeItem('vr_admin_token')}});
$('logoutBtn').addEventListener('click',()=>{adminToken='';sessionStorage.removeItem('vr_admin_token');syncAdminUI();toast('Đã đăng xuất.')});
$('addWordForm').addEventListener('submit',async e=>{e.preventDefault();if(!adminToken)return;const entry={tuVung:$('newWord').value.trim(),tuLoai:$('newPos').value.trim(),phienAm:$('newIpa').value.trim(),nghiaTiengViet:$('newMeaning').value.trim()};$('addWordBtn').disabled=true;$('addStatus').textContent='Đang ghi vào GitHub…';try{const r=await api('/api/admin/vocab',{method:'POST',headers:{Authorization:'Bearer '+adminToken},body:JSON.stringify(entry)});$('addStatus').textContent=`Đã thêm ${r.entry.tuVung} vào kho chung. Commit: ${r.commit||'thành công'}`;$('addWordForm').reset();await loadVocab();toast('Đã cập nhật kho từ vựng GitHub.')}catch(err){$('addStatus').textContent=err.message;if(/token|session|unauthorized/i.test(err.message)){adminToken='';sessionStorage.removeItem('vr_admin_token');syncAdminUI()}}finally{$('addWordBtn').disabled=!adminToken}});

// Nhập hàng loạt theo định dạng cũ: 4 cột TAB.
let bulkEntries=[];
function parseBulkText(raw){
 const lines=String(raw||'').replace(/^\uFEFF/,'').split(/\r?\n/),entries=[],errors=[],seen=new Set();
 lines.forEach((line,index)=>{if(!line.trim())return;const cols=line.split('\t').map(x=>x.trim());
  if(cols.length!==4){errors.push(`Dòng ${index+1}: cần đúng 4 cột TAB, hiện có ${cols.length} cột.`);return}
  const [tuVung,tuLoai,phienAm,nghiaTiengViet]=cols;
  if(!tuVung||!nghiaTiengViet){errors.push(`Dòng ${index+1}: thiếu từ tiếng Anh hoặc nghĩa tiếng Việt.`);return}
  if(tuVung.length>120||nghiaTiengViet.length>300){errors.push(`Dòng ${index+1}: từ tối đa 120 ký tự, nghĩa tối đa 300 ký tự.`);return}
  const key=norm(tuVung);if(seen.has(key)){errors.push(`Dòng ${index+1}: trùng từ "${tuVung}" trong file.`);return}seen.add(key);
  entries.push({tuVung,tuLoai,phienAm,nghiaTiengViet});
 });return {entries,errors};
}
function refreshBulkPreview(){
 const parsed=parseBulkText($('bulkText').value);bulkEntries=parsed.entries;
 $('bulkPreview').innerHTML=bulkEntries.slice(0,12).map((x,i)=>`<div class="bulk-row"><b>${i+1}. ${esc(x.tuVung)}</b><span>${esc(x.tuLoai)} · ${esc(x.phienAm)}</span><small>${esc(x.nghiaTiengViet)}</small></div>`).join('')+(bulkEntries.length>12?`<small>… và ${bulkEntries.length-12} từ khác</small>`:'');
 $('bulkStatus').textContent=`Hợp lệ: ${bulkEntries.length} từ · Lỗi: ${parsed.errors.length} dòng`+(parsed.errors.length?'\n'+parsed.errors.slice(0,8).join('\n'):'');
 $('uploadBulk').disabled=!adminToken||!bulkEntries.length||parsed.errors.length>0;return parsed;
}
$('bulkFile').addEventListener('change',async e=>{const file=e.target.files?.[0];if(!file)return;$('bulkText').value=await file.text();refreshBulkPreview()});
$('bulkText').addEventListener('input',refreshBulkPreview);$('previewBulk').addEventListener('click',refreshBulkPreview);
$('uploadBulk').addEventListener('click',async()=>{
 if(!adminToken)return;const parsed=refreshBulkPreview();if(parsed.errors.length||!parsed.entries.length)return;
 $('uploadBulk').disabled=true;$('previewBulk').disabled=true;$('bulkStatus').textContent=`Đang tải ${parsed.entries.length} từ lên kho chung…`;
 try{const result=await api('/api/admin/vocab/bulk',{method:'POST',headers:{Authorization:'Bearer '+adminToken},body:JSON.stringify({entries:parsed.entries})});
  $('bulkStatus').textContent=`Hoàn tất: thêm ${result.added} từ; bỏ qua ${result.skipped} từ đã tồn tại. Commit: ${result.commit||'thành công'}`;
  $('bulkText').value='';$('bulkFile').value='';bulkEntries=[];$('bulkPreview').innerHTML='';await loadVocab();toast(`Đã thêm ${result.added} từ vào kho chung.`);
 }catch(err){$('bulkStatus').textContent='Upload thất bại: '+err.message;if(/token|session|unauthorized/i.test(err.message)){adminToken='';sessionStorage.removeItem('vr_admin_token');syncAdminUI()}}
 finally{$('previewBulk').disabled=false;$('uploadBulk').disabled=!adminToken||!bulkEntries.length}
});

function renderVocab(){const q=norm($('vocabSearch').value);const list=vocab.filter(x=>!q||norm([x.word,x.pos,x.ipa,x.meaning].join(' ')).includes(q));$('vocabBody').innerHTML=list.slice(0,300).map(x=>`<tr><td><b>${esc(x.word)}</b></td><td>${esc(x.pos)}</td><td>${esc(x.ipa)}</td><td>${esc(x.meaning)}</td></tr>`).join('')||'<tr><td colspan="4">Không tìm thấy từ phù hợp.</td></tr>';}
$('vocabSearch').addEventListener('input',renderVocab);$('reloadVocab').addEventListener('click',loadVocab);$('loginForm').addEventListener('submit',()=>{});
loadVocab();syncAdminUI();if('serviceWorker'in navigator&&location.protocol.startsWith('http'))window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').catch(()=>{}));
})();
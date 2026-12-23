/* Payravon: Supabase-connected frontend. NO passwords or attendance in localStorage. */
'use strict';
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function toast(message){const n=$('toast');n.textContent=message;n.classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>n.classList.remove('show'),3800)}
function view(name){if(name!=='dashboard'&&document.body.classList.contains('mobile-nav-open'))closeMobileMenu();['setup','welcome','register','login','forgot','hold','recovery','dashboard'].forEach(x=>$(x).classList.toggle('hidden',x!==name))}
function fail(err){
 console.error('Payravon API error', err);
 const code = String(err?.code || '').toLowerCase();
 const detail = String(err?.message || '');
 let msg = detail || 'Хатои сервер. Интернет ва танзимоти Supabase-ро санҷед.';
 if(code==='email_address_not_authorized'||/email address not authorized/i.test(detail))
   msg='Supabase ҳоло ба ин email иҷозати фиристодан намедиҳад. Барои сабти ном SMTP-ро танзим кунед (README).';
 else if(code==='over_email_send_rate_limit'||/email rate limit exceeded/i.test(detail))
   msg='Маҳдудияти фиристодани email дар Supabase пур шуд. SMTP-и алоҳида лозим аст.';
 else if(code==='invalid_credentials'||/invalid login credentials/i.test(detail))
   msg='Email ё парол нодуруст аст.';
 else if(code==='email_not_confirmed'||/email not confirmed/i.test(detail))
   msg='Почтаи электрониро тасдиқ кунед, баъд ворид шавед.';
 else if(/database error saving new user/i.test(detail))
   msg='Сабти корбар дар база қатъ шуд. Мигратсия/триггери profiles-ро дар Supabase санҷед.';
 toast(msg);
}
const config = window.PAYRAVON_CONFIG || {};
const configured = /^https:\/\/[^\s]+\.supabase\.co\/?$/.test(config.supabaseUrl || '')
  && typeof config.supabasePublishableKey === 'string'
  && config.supabasePublishableKey.length > 15
  && (config.supabasePublishableKey.startsWith('sb_publishable_') || config.supabasePublishableKey.startsWith('eyJ'));
const client = configured && window.supabase ? window.supabase.createClient(config.supabaseUrl, config.supabasePublishableKey, {
  auth: { persistSession: true, autoRefreshToken: true }
}) : null;
let current=null, activeTab='home', busy=false, recovering=false;
let data={universities:[],students:[],lessons:[],attendance:[],announcements:[],warnings:[],points:[],registrations:[]};
function role(){return current?.role||'student'}
function isStaff(){return role()==='admin'||role()==='super_admin'}
function roleText(r){return ({student:'Донишҷӯ',admin:'Admin',super_admin:'Super Admin'})[r] || r}
function universityName(id){return data.universities.find(u=>u.id===id)?.name||'—'}
function lessonName(id){return data.lessons.find(l=>l.id===id)?.title||'Дарс'}
function dateTime(x){return x?new Date(x).toLocaleString('tg-TJ'):'—'}
function updateBusy(form,state){
 const button=Array.from(form?.elements || []).find(control=>control.type==='submit');
 if(button)button.disabled=state;
}
async function q(table,options={}){
  // Supabase REST returns at most 1000 rows per request, so page for 500 students/30 lessons.
  const rows=[];const pageSize=800;
  for(let page=0;page<40;page++){
    let request=client.from(table).select(options.select||'*').range(page*pageSize,page*pageSize+pageSize-1);
    if(options.filter)request=request.eq(...options.filter);
    if(options.order)request=request.order(options.order,{ascending:options.ascending!==false});
    if(options.secondaryOrder)request=request.order(options.secondaryOrder);
    const {data:part,error}=await request;
    if(error)throw error;
    rows.push(...(part||[]));
    if(!part||part.length<pageSize)break;
  }
  return rows;
}
async function getUniversities(){const {data:unis,error}=await client.from('universities').select('id,name').order('name');if(error)throw error;data.universities=unis||[];fillUniversities()}
function fillUniversities(){const box=$('regUniversity');box.innerHTML='<option value="">Интихоб кунед</option>'+data.universities.map(u=>`<option value="${u.id}">${esc(u.name)}</option>`).join('')}
const dataLoaders={
 lessons:()=>q('lessons',{order:'id'}),
 attendance:()=>q('attendance',{order:'id',ascending:false}),
 attendanceCount:async()=>{
  const {count,error}=await client.from('attendance').select('id',{count:'exact',head:true});
  if(error)throw error;
  return count??0;
 },
 announcements:()=>q('announcements',{order:'id',ascending:false}),
 students:()=>isStaff()?q('profiles',{select:'id,full_name,phone,university_id,course,role,status,approved_at,excluded_at,created_at,updated_at',order:'created_at',secondaryOrder:'id',ascending:false}):[current],
 registrations:()=>isStaff()?[]:q('announcement_registrations',{order:'announcement_id'}),
 warnings:async()=>{
  if(!isStaff())return [];
  const {data:rows,error}=await client.rpc('absence_warnings');
  if(error){console.warn('Payravon absence_warnings',error);return []}
  return rows||[];
 },
 points:async()=>{
  const groups=await Promise.all([
   q('points_ledger',{order:'created_at',ascending:false}),
   q('event_points_awards',{select:'student_id,points,reason,created_at',order:'created_at',ascending:false}),
   q('point_deductions',{order:'created_at',secondaryOrder:'id',ascending:false})
  ]);
  return groups.flat().sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
 }
};
const tabData={
 home:['lessons','attendanceCount','students','warnings','announcements'],
 my:['lessons','attendance','points'],lessons:['lessons'],qr:['lessons'],scan:[],
 attendance:['lessons','attendance','students'],students:['students','points','warnings'],
 announcements:['announcements','registrations'],reports:['lessons','attendance','students','points'],
 points:['announcements','students','points'],settings:['students'],account:[]
};
const loadedAt=new Map(),pendingLoads=new Map();
let tabRequest=0;
function resetDashboardData(){
 loadedAt.clear();pendingLoads.clear();tabRequest++;
 for(const key of Object.keys(dataLoaders))data[key]=key==='attendanceCount'?0:[];
}
function loadData(keys,force=false){
 const viewer=current;
 return Promise.all(keys.map(key=>{
  const existing=pendingLoads.get(key);
  if(existing&&!force)return existing;
  if(!force&&Date.now()-(loadedAt.get(key)||0)<30000)return;
  const request=Promise.resolve().then(dataLoaders[key]).then(result=>{
   if(current===viewer&&pendingLoads.get(key)===request){
    data[key]=result;
    loadedAt.set(key,Date.now());
   }
  }).finally(()=>{if(pendingLoads.get(key)===request)pendingLoads.delete(key)});
  pendingLoads.set(key,request);
  return request;
 }));
}
async function loadCurrent(){
  if(recovering)return;
  const {data:auth,error:authError}=await client.auth.getUser();
  if(recovering)return;
  if(authError||!auth?.user){current=null;resetDashboardData();$('logoutBtn').hidden=true;view('welcome');return}
  const {data:profile,error}=await client.from('profiles').select('*').eq('id',auth.user.id).single();
  if(error){fail(error);view('welcome');return}
  if(current?.id!==profile.id||current?.role!==profile.role)resetDashboardData();
  current=profile;
  showAvatar($('dashAvatar'),profile.avatar);
  $('logoutBtn').hidden=false;
  $('roleLabel').textContent=roleText(profile.role);
  if(profile.role==='student'&&profile.status!=='approved'){
    const labels={pending:['Дархост дар интизорӣ','Баъди тасдиқи Admin кабинети донишҷӯ фаъол мешавад.'],rejected:['Дархост рад шуд','Барои маълумот ба маъмурияти курс муроҷиат кунед.'],excluded:['Аз курс хориҷ шудед','Ҳисоб аз курс хориҷ шудааст. Бо Admin тамос гиред.'],removed:['Ҳисоб ғайрифаъол аст','Барои маълумот бо Admin тамос гиред.']};
    const label=labels[profile.status]||['Дастрасӣ нест','Бо маъмурияти курс тамос гиред.'];
    $('holdTitle').textContent=label[0];$('holdText').textContent=label[1];view('hold');return;
  }
  await openDashboard();
}
async function refresh(tab=activeTab,keys=tabData[tab]||[]){
 if(!current||$('dashboard').classList.contains('hidden'))return;
 const viewer=current,request=tabRequest;
 await loadData(keys,true);
 if(current===viewer&&request===tabRequest)await renderTabs(tab);
}
function openDashboard(){
 $('staffSearch').hidden=!isStaff();if(!isStaff())closeStaffSearch();
 view('dashboard');document.body.classList.toggle('staff-layout',isStaff());$('dashRole').textContent=role()==='student'?'КАБИНЕТИ ДОНИШҶӮ':role()==='admin'?'КАБИНЕТИ ADMIN':'ИДОРАКУНИИ УМУМӢ';
 $('dashTitle').textContent=role()==='student'?'Салом, '+current.full_name:'Панели идоракунӣ';
 $('dashSubtitle').textContent=role()==='student'?'Маълумоти курс ва иштироки шумо':'Идоракунии донишҷӯён ва 30 дарс';
 return renderTabs(activeTab);
}
let indexedPoints,indexedStudents,pointTotals,people,ranking,ranks;
const nameOrder=new Intl.Collator('tg');
function updateStudentIndex(){
 if(indexedStudents===data.students&&indexedPoints===data.points)return;
 indexedStudents=data.students;
 indexedPoints=data.points;
 pointTotals=new Map();
 for(const row of data.points)pointTotals.set(row.student_id,(pointTotals.get(row.student_id)||0)+Number(row.points||0));
 people=new Map(data.students.map(student=>[student.id,student]));
 ranking=data.students.filter(student=>student.role==='student'&&student.status==='approved')
  .sort((a,b)=>(pointTotals.get(b.id)||0)-(pointTotals.get(a.id)||0)||
   nameOrder.compare(a.full_name||'',b.full_name||'')||String(a.id).localeCompare(String(b.id)));
 ranks=new Map(ranking.map((student,index)=>[student.id,index+1]));
}
function studentPoints(id){updateStudentIndex();return pointTotals.get(id)||0}
function rankedStudents(){updateStudentIndex();return ranking}
function studentRank(id){updateStudentIndex();return isStaff()?ranks.get(id)??null:null}
function rankTheme(rank){return !rank?'rank-unranked':rank<=120?'rank-green':rank<=150?'rank-yellow':'rank-red'}
function rankBadge(rank){if(!rank)return '<span class="rank-badge rank-unranked">—</span>';
 const medal=rank===1?'🏆':rank===2?'🥇':rank===3?'🥈':rank===4?'🥉':'';
 return `<span class="rank-badge ${rankTheme(rank)}">${medal?medal+' ':''}№${rank}${rank===1?' · Шоҳҷоиза':''}</span>`;
}
// Fetch only visible photos, grouped to avoid one request per row.
const visibleAvatars=new IntersectionObserver(async entries=>{
 const viewer=current;
 const nodes=entries.filter(e=>e.isIntersecting).map(e=>e.target);
 nodes.forEach(node=>visibleAvatars.unobserve(node));
 if(!isStaff())return;
 const ids=[...new Set(nodes.map(node=>node.dataset.id))];
 while(ids.length&&current===viewer){
  const {data:rows,error}=await client.from('profiles').select('id,avatar').in('id',ids.splice(0,30));
  if(error||current!==viewer)return;
  for(const row of rows){
   if(!row.avatar?.startsWith('data:image/jpeg;base64,'))continue;
   for(const node of nodes){
    if(!node.isConnected||node.dataset.id!==row.id)continue;
    const img=new Image(32,32);
    img.alt='';img.src=row.avatar;
    node.replaceChildren(img);
   }
  }
 }
},{rootMargin:'100px'});
customElements.define('student-avatar',class extends HTMLElement{
 connectedCallback(){visibleAvatars.observe(this)}
 disconnectedCallback(){visibleAvatars.unobserve(this)}
});
function studentNameHtml(id,fallback='—'){
 updateStudentIndex();
 const person=people.get(id);
 const rank=studentRank(id);
 const name=`<span class="student-name ${rankTheme(rank)}">${esc(person?.full_name||fallback)}</span>`;
 if(!isStaff()||!person)return name;
 return `<span class="name-photo">${name}<student-avatar data-id="${esc(id)}"></student-avatar></span>`;
}
function secondsLeft(value){return Math.max(0,Math.floor((new Date(value).getTime()-Date.now())/1000))}
function renderCountdown(seconds){
 const days=Math.floor(seconds/86400),hours=Math.floor((seconds%86400)/3600),mins=Math.floor((seconds%3600)/60),secs=seconds%60;
 return seconds===0?'Вақт фаро расид':`${days} рӯз · ${String(hours).padStart(2,'0')} соат · ${String(mins).padStart(2,'0')} дақ · ${String(secs).padStart(2,'0')} сония`;
}
function registrationClosed(a){
 return a.is_active===false || a.attendance_finalized_at || (a.countdown_to && new Date(a.countdown_to).getTime()<=Date.now());
}
function registrationEnabled(a){return a.registration_mode==='all'||a.registration_mode==='limited'}
function registrationFull(a){return a.registration_mode==='limited'&&a.registered_count>=a.participant_limit}
function registrationCount(a){
 return a.registration_mode==='limited'
  ? `${Number(a.registered_count)} аз ${Number(a.participant_limit)} ҷой`
  : `Барои ҳама · ${Number(a.registered_count)} сабт`;
}
function registrationStatus(a){
 if(a.attendance_finalized_at)return '<span class="status ok">Иштирок тасдиқ шуд</span>';
 if(registrationFull(a))return '<span class="status no">Ҷойҳо пур шуданд</span>';
 if(registrationClosed(a))return '<span class="status no">Сабти ном баста аст</span>';
 return '';
}
function registrationInfo(a){
 if(!registrationEnabled(a))return '';
 const joined=data.registrations.some(r=>String(r.announcement_id)===String(a.id));
 const status=registrationStatus(a);
 let action=joined?'<span class="status ok">Сабт шудед</span>':status;
 if(isStaff())action=`<span data-registration-status>${status}</span>
  <button type="button" class="btn secondary" data-event-roster="${esc(a.id)}" aria-expanded="false">Рӯйхати иштирокчиён</button>
  <div class="event-roster" hidden>
   <button type="button" class="btn primary" data-export-event="${esc(a.id)}">Боргирии CSV</button>
   <div data-roster-content></div>
   ${!a.attendance_finalized_at&&Number(a.bonus_points)>0?`<button type="button" class="btn secondary" data-take-attendance="${esc(a.id)}">Тасдиқи иштирок ва додани хол</button>`:''}
  </div>`;
 else if(!action)action=`<button type="button" class="btn primary" data-join-event="${esc(a.id)}">Ман иштирок мекунам</button>`;
 return `<div class="announcement-actions"><strong data-event-count="${esc(a.id)}">${registrationCount(a)}</strong> ${action}</div>`;
}
function renderUrgentBanner(){
 const container=$('urgentBanner');if(!container||!current)return;
 const now=Date.now();
 const featured=data.announcements.filter(a=>!a.deleted_at&&a.is_active!==false&&a.is_urgent&&a.is_pinned&&(!a.countdown_to||new Date(a.countdown_to).getTime()>now))
  .sort((a,b)=>Number(b.id)-Number(a.id))[0];
 if(!featured){
  const latest=!isStaff()&&data.announcements.find(a=>!a.deleted_at&&registrationEnabled(a)&&!registrationClosed(a));
  container.hidden=!latest;
  container.innerHTML=latest?`<div class="panel-card"><strong>📢 ${esc(latest.title)}</strong> <button type="button" class="btn secondary" id="openEventAnnouncements">Дидани эълонҳо</button></div>`:'';
  if(latest)$('openEventAnnouncements').onclick=()=>renderTabs('announcements');
  return;
 }
 container.hidden=false;
 container.innerHTML=`<div class="urgent-banner"><div class="urgent-head">🔥 ХАБАРИ ФАВРӢ · РӮЗҲОИ НАЗДИК</div><strong class="urgent-title">${esc(featured.title)}</strong><p>${esc(featured.body)}</p>${featured.bonus_points?`<span class="urgent-bonus">⭐ ${Number(featured.bonus_points)} хол барои иштирок</span>`:''}${featured.countdown_to?`<div class="urgent-clock" data-end="${esc(featured.countdown_to)}" aria-live="off">⏳ ${renderCountdown(secondsLeft(featured.countdown_to))}</div>`:''}<span class="urgent-date">${featured.countdown_to?'Санаи чорабинӣ: '+dateTime(featured.countdown_to):'Эълони муҳим'}</span>${registrationEnabled(featured)&&!isStaff()?' <button type="button" class="btn secondary" id="openEventAnnouncements">Дидани эълонҳо</button>':''}</div>`;
 if($('openEventAnnouncements'))$('openEventAnnouncements').onclick=()=>renderTabs('announcements');
}

async function renderTabs(tab='home'){
 if(!current)return;activeTab=tab;
 const request=++tabRequest;
 const studentTabs=[['home','Асосӣ'],['my','Саҳифаи ман'],['lessons','Дарсҳо'],['scan','Скан кардани QR'],['attendance','Иштироки ман'],['announcements','Эълонҳо'],['account','Профил ва парол']];
 const staffTabs=[['home','Асосӣ'],['students',`Шунавандагони курс${data.warnings.length?' ('+data.warnings.length+')':''}`],['lessons','30 дарс'],['qr','QR-коди дарс'],['attendance','Иштирок'],['announcements','Эълонҳо'],['reports','Ҳисобот'],['points','Холҳо'],['account','Профил ва парол']];
 if(role()==='super_admin')staffTabs.splice(staffTabs.findIndex(t=>t[0]==='account'),0,['settings','Танзимот']);
 const tabs=role()==='student'?studentTabs:staffTabs;
 if(!tabs.some(t=>t[0]===tab)){tab='home';activeTab='home'}
 $('nav').innerHTML=tabs.map(([k,n])=>`<button class="tab ${k===tab?'active':''}" data-tab="${k}">${esc(n)}</button>`).join('');
 $('nav').querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{closeMobileMenu();renderTabs(b.dataset.tab)}));
 const pages={home,my:myPage,students,lessons,qr:qrPanel,scan:scanPanel,attendance,announcements,reports,points:pointsPage,settings,account:accountSettings};
 if(tabData[tab].some(key=>!loadedAt.has(key)))panel('<div class="panel-card" role="status">Маълумот бор мешавад…</div>');
 try{
  await loadData([...new Set([...tabData[tab],'announcements',...(isStaff()?['students',...(tab==='attendance'?['points']:[])]:[])])]);
  if(request!==tabRequest)return;
  $('statCount').textContent=String(data.lessons.length||30);
  const studentTab=$('nav').querySelector('[data-tab="students"]');
  if(studentTab)studentTab.textContent='Шунавандагони курс'+(data.warnings.length?' ('+data.warnings.length+')':'');
  renderUrgentBanner();
  pages[tab]?.();if(tab==='my')loadPersonalRank();
 }catch(error){
  if(request!==tabRequest)return;
  panel('<div class="panel-card"><p>Маълумот бор нашуд.</p><button id="retryTab" class="btn secondary">Аз нав кӯшиш кардан</button></div>');
  $('retryTab').onclick=()=>renderTabs(tab);
  fail(error);
 }
}
function panel(html){$('panel').innerHTML=html}
function home(){
 const present=data.attendanceCount;
 const approved=data.students.filter(s=>s.role==='student'&&s.status==='approved').length;
 panel(`<div class="grid-cards"><div class="mini-card"><small>${isStaff()?'Донишҷӯёни тасдиқшуда':'Иштироки ман'}</small><b>${isStaff()?approved:present}</b></div><div class="mini-card"><small>Дарсҳои умумӣ</small><b>30</b></div><div class="mini-card"><small>${isStaff()?'Сабтҳои иштирок':'Дарсҳои анҷомёфта'}</small><b>${isStaff()?present:data.lessons.filter(l=>l.status==='completed').length}</b></div></div><div class="panel-card"><h3>Маълумоти курс</h3><p class="muted">Курси «Пайравони Пешвои миллат» аз 30 дарс иборат аст. Иштирок танҳо баъди скан кардани QR-коди эътибордор дар база сабт мешавад.</p></div>${role()==='student'?`<div class="panel-card"><h3>Маълумоти шахсӣ</h3><p>${esc(universityName(current.university_id))} · Курси ${esc(current.course)}</p></div>`:`<div class="panel-card"><h3>Огоҳиҳои иштироки пайдарпай</h3><p>${data.warnings.length?`<strong>${data.warnings.length}</strong> донишҷӯ ду дарси пайдарпай ғоиб аст. Аз бахши «Донишҷӯён» дида бароед.`:'Огоҳии нав нест.'}</p></div>`}`);
}
function attachStudentButtons(){
 $('panel').querySelectorAll('button[data-act]').forEach(b=>b.addEventListener('click',()=>changeStudent(b.dataset.id,b.dataset.act)));
}
function students(){
 if(!isStaff())return;
 const pending=data.students.filter(s=>s.role==='student'&&s.status==='pending');
 const approved=rankedStudents();
 const studentRows=(list,kind)=>list.length?`<div class="table-wrap"><table><thead><tr><th>Ҷой</th><th>Ному насаб</th><th>Телефон</th><th>Донишгоҳ</th><th>Курс</th><th>Хол</th><th>Амалиёт</th></tr></thead><tbody>${list.map(s=>`<tr class="student-row ${rankTheme(studentRank(s.id))}"><td>${rankBadge(studentRank(s.id))}</td><td>${studentNameHtml(s.id,s.full_name)}</td><td>${esc(s.phone)}</td><td>${esc(universityName(s.university_id))}</td><td>${esc(s.course)}</td><td>${studentPoints(s.id)}</td><td>${kind==='pending'?`<button class="btn primary" data-act="approve" data-id="${esc(s.id)}">Тасдиқ</button> <button class="btn danger" data-act="reject" data-id="${esc(s.id)}">Рад</button>`:`<button class="btn danger" data-act="remove" data-id="${esc(s.id)}">Нест кардан</button>`}</td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">Маълумот нест.</div>';
 panel(`<div class="panel-card"><h3>Огоҳӣ: ду дарси пайдарпай ғоиб</h3>${data.warnings.length?data.warnings.map(w=>`<div class="mini-card"><b style="font-size:17px">${studentNameHtml(w.student_id,w.full_name)}</b><p>Дарсҳои ${w.lesson_a} ва ${w.lesson_b}: иштирок сабт нашудааст.</p><button class="btn danger" data-act="exclude" data-id="${esc(w.student_id)}">Бо тасдиқ хориҷ кардан</button></div>`).join(''):'<p class="muted">Огоҳӣ нест.</p>'}</div><div class="panel-card"><div class="panel-title"><h3>Дархостҳои бақайдгирӣ</h3><span class="status">${pending.length} интизор</span></div>${studentRows(pending,'pending')}</div><div class="panel-card"><h3>Шунавандагони курс (тасдиқшуда)</h3>${approved.length?`<div class="table-wrap"><table class="listeners-table"><thead><tr><th>Ному насаб</th><th>Донишгоҳ</th><th>Амалиёт</th></tr></thead><tbody>${approved.map(s=>`<tr><td>${studentNameHtml(s.id,s.full_name)}</td><td>${esc(universityName(s.university_id))}</td><td><button class="btn danger" data-act="remove" data-id="${esc(s.id)}">Нест кардан</button></td></tr>`).join('')}</tbody></table></div>`:'<p>Маълумот нест.</p>'}</div><div class="notice">«Нест кардан» ҳисоб ва ҳамаи сабтҳои донишҷӯро бебозгашт пок мекунад.</div>`);
 attachStudentButtons();
}
async function changeStudent(id,action){
 if(!isStaff())return;
 const student=data.students.find(s=>s.id===id);
 if(!student)return;
 const messages={approve:`Дархости «${student.full_name}» тасдиқ шавад?`,reject:`Дархости «${student.full_name}» рад шавад?`,remove:`Ҳисоби «${student.full_name}» (${student.phone}), акс, холҳо, иштирок ва сабти ном дар чорабиниҳо пурра нест шаванд? Ин амал бебозгашт аст.`,exclude:`«${student.full_name}» ду дарси пайдарпай ғоиб буд. Аз курс хориҷ карда шавад?`};
 if(!confirm(messages[action]))return;
 if(action==='remove'){
  const viewer=current;
  try{
   const {error}=await client.rpc('delete_student',{p_student:id});
   if(error)throw error;
  }catch(error){fail(error);return false}
  if(current===viewer){
   resetDashboardData();
   closeStaffSearch();
   try{await renderTabs('students');toast('Ҳисоби донишҷӯ пурра нест шуд.')}
   catch(error){toast('Ҳисоб нест шуд. Саҳифаро нав кунед.')}
  }
  return true;
 }
 try{const {error}=await client.rpc('manage_student',{p_student:id,p_action:action});if(error)throw error;await refresh('students',['students','warnings']);toast('Амалиёт иҷро шуд.');return true}catch(e){fail(e);return false}
}
function lessons(){
 const staff=isStaff();
 panel(`<div class="panel-card"><div class="panel-title"><h3>Рӯйхати 30 дарси курс</h3><span class="status ok">${data.lessons.length} дарс</span></div><div class="table-wrap"><table><thead><tr><th>№</th><th>Номи дарс</th><th>Сана</th><th>Вақт</th><th>Баргузоркунанда</th><th>Ҳолат</th>${staff?'<th>Амалиёт</th>':''}</tr></thead><tbody>${data.lessons.map(l=>`<tr><td>${l.id}</td><td>${esc(l.title)}</td><td>${esc(l.lesson_date||'—')}</td><td>${esc(l.starts_at?.slice(0,5)||'—')} ${l.ends_at?'– '+esc(l.ends_at.slice(0,5)):''}</td><td>${esc(l.speaker||'—')}</td><td>${({scheduled:'Банақшагирифташуда',active:'Фаъол',completed:'Анҷомёфта'})[l.status]}</td>${staff?`<td><button class="btn secondary" data-edit="${l.id}">Таҳрир</button></td>`:''}</tr>`).join('')}</tbody></table></div></div>${staff?`<div id="lessonEditor" class="panel-card"><h3>Таҳрири маълумоти дарс</h3><form id="lessonForm" class="inline-form"><label>Рақами дарс<select name="id">${data.lessons.map(l=>`<option value="${l.id}">${l.id}</option>`).join('')}</select></label><label class="wide">Номи дарс<input name="title" required maxlength="300"></label><label>Сана<input name="date" type="date"></label><label>Оғоз<input name="start" type="time"></label><label>Анҷом<input name="end" type="time"></label><label>Ҷойи баргузорӣ<input name="place"></label><label>Меҳмони дарс<input name="speaker"></label><button class="btn primary">Нигоҳ доштан</button></form></div>`:''}`);
 if(!staff)return;
 const fillLesson=id=>{const l=data.lessons.find(z=>z.id===+id),f=$('lessonForm');if(!l)return;f.elements.id.value=l.id;f.elements.title.value=l.title||'';f.elements.date.value=l.lesson_date||'';f.elements.start.value=l.starts_at?.slice(0,5)||'';f.elements.end.value=l.ends_at?.slice(0,5)||'';f.elements.place.value=l.place||'';f.elements.speaker.value=l.speaker||''};
 fillLesson(1);
 $('panel').querySelectorAll('button[data-edit]').forEach(b=>b.onclick=()=>{fillLesson(b.dataset.edit);$('lessonEditor').scrollIntoView({behavior:'smooth'})});
 $('lessonForm').onsubmit=async e=>{
  e.preventDefault();const f=new FormData(e.target);
  const patch={title:String(f.get('title')).trim(),lesson_date:f.get('date')||null,starts_at:f.get('start')||null,ends_at:f.get('end')||null,place:f.get('place')||null,speaker:f.get('speaker')||null};
  try{updateBusy(e.target,true);const {error}=await client.from('lessons').update(patch).eq('id',Number(f.get('id')));if(error)throw error;await refresh('lessons');toast('Дарс нигоҳ дошта шуд.')}catch(ex){fail(ex)}finally{updateBusy(e.target,false)}
 };
}
function qrPanel(){
 if(!isStaff())return;
 panel(`<div class="panel-card"><h3>QR-коди дарс</h3><div class="qr-layout"><div class="qr-info"><label>Интихоби дарс<select id="qrLesson">${data.lessons.map(l=>`<option value="${l.id}">${l.id} — ${esc(l.title)} ${l.status==='completed'?'(Анҷом ёфтааст)':''}</option>`).join('')}</select></label><label>Муҳлати QR (дақиқа)<input id="lessonMinutes" type="number" min="1" max="1440" step="1" value="20" required></label><button class="btn primary" id="makeQR">Сохтан / дубора кушодани QR</button><button class="btn danger" id="stopQR">Анҷом додани дарс</button><div id="qrMeta" class="muted">Ҳоло QR сохта нашудааст.</div></div><div class="qr-box"><div id="qrcode"></div><div id="qrPlaceholder" class="qr-placeholder">QR-код дар ин ҷо намоиш дода мешавад.</div></div></div></div>`);
 $('makeQR').onclick=async()=>{
  const minutes=$('lessonMinutes');if(!minutes.reportValidity())return;
  const button=$('makeQR');button.disabled=true;
  try{const id=Number($('qrLesson').value);const {data:qr,error}=await client.rpc('start_lesson_qr',{p_lesson:id,p_minutes:Number(minutes.value)});if(error)throw error;
   if(!button.isConnected)return;
   if(typeof QRCode==='undefined')throw Error('Китобхонаи QR бор нашуд. Интернетро санҷед.');
   $('qrcode').innerHTML='';$('qrPlaceholder').hidden=true;
   new QRCode($('qrcode'),{text:JSON.stringify({lesson:qr.lesson,token:qr.token}),width:420,height:420,correctLevel:QRCode.CorrectLevel.H});
   $('qrMeta').textContent=`Дарси ${id} · Эътибор то: ${dateTime(qr.expires_at)}`;toast('QR-код сохта шуд.');
  }catch(e){fail(e)}finally{button.disabled=false}
 };
 $('stopQR').onclick=async()=>{
  const id=Number($('qrLesson').value);
  if(!confirm(`Дарси ${id} анҷомёфта ҳисоб шавад? Баъд аз ин ҳузур сабт намешавад ва ғоибӣ ҳисоб мешавад.`))return;
  try{const {error}=await client.rpc('complete_lesson',{p_lesson:id});if(error)throw error;await refresh('qr',['lessons','warnings']);toast('Дарс анҷом ёфт.');}catch(e){fail(e)}
 };
}
function scanPanel(){
 if(role()!=='student')return;
 panel(`<div class="panel-card scan-area"><h3>Скан кардани QR-коди дарс ё чорабинӣ</h3><p class="muted">Барои камера HTTPS ё localhost лозим аст. QR танҳо 20 дақиқа кор мекунад.</p><div id="reader"></div><div id="scanResult" class="notice">QR ҳоло скан нашудааст.</div><button class="btn secondary" id="startScan">Оғози скан</button> <button class="btn ghost" id="stopScan">Қатъи камера</button></div>`);
 let scanner=null,handling=false;
 $('startScan').onclick=async()=>{
  if(scanner)return;
  if(typeof Html5Qrcode==='undefined'){toast('Китобхонаи сканер бор нашуд.');return}
  try{
   scanner=new Html5Qrcode('reader');
   await scanner.start({facingMode:'environment'},{fps:8,qrbox:260},async decoded=>{
    if(handling)return;handling=true;
    try{
     const qr=JSON.parse(decoded);
     const eventCode=qr?.type==='event-points';
     if(typeof qr?.token!=='string'||(!eventCode&&!Number.isInteger(qr.lesson)))throw Error('QR-и нодуруст.');
     if(scanner){await scanner.stop();scanner=null}
     const result=eventCode
      ? await client.rpc('claim_event_points_qr',{p_token:qr.token})
      : await client.rpc('mark_attendance',{p_lesson:qr.lesson,p_token:qr.token});
     if(result.error)throw result.error;
     const message=eventCode
      ? (result.data.already_awarded?'Холи ин чорабинӣ қаблан сабт шудааст.':`+${result.data.points} хол барои чорабинӣ!`)
      : `Иштироки шумо барои дарси ${qr.lesson} сабт шуд. +3 хол!`;
     if($('scanResult'))$('scanResult').textContent=message;
     toast(message);
     for(const key of ['attendance','attendanceCount','points'])loadedAt.delete(key);
    }catch(e){if($('scanResult'))$('scanResult').textContent=e.message||'Скан хато шуд.';fail(e)}finally{handling=false}
   },()=>{});
  }catch(e){scanner=null;fail(e)}
 };
 $('stopScan').onclick=async()=>{if(scanner){await scanner.stop().catch(()=>{});scanner=null}};
}
function attendance(page=0){
 const pageSize=100;
 const total=data.attendance.length;
 const rows=data.attendance.slice(page*pageSize,(page+1)*pageSize);
 const pages=Math.ceil(total/pageSize);
 panel(`<div class="panel-card"><div class="panel-title"><h3>${isStaff()?'Иштироки донишҷӯён':'Таърихи иштироки ман'}</h3><span class="status ok">${total} сабт</span></div>${rows.length?`<div class="table-wrap"><table><thead><tr><th>Ҷой</th><th>Донишҷӯ</th><th>Дарс</th><th>Сана ва вақт</th></tr></thead><tbody>${rows.map(a=>`<tr class="student-row ${rankTheme(studentRank(a.student_id))}"><td>${rankBadge(studentRank(a.student_id))}</td><td>${studentNameHtml(a.student_id,current?.full_name||'—')}</td><td>${a.lesson_id} — ${esc(lessonName(a.lesson_id))}</td><td>${dateTime(a.attended_at)}</td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">Ҳоло сабти иштирок нест.</div>'}${pages>1?`<div class="announcement-actions"><button id="attendancePrev" class="btn secondary" ${page===0?'disabled':''}>Пешина</button><span>Саҳифа ${page+1} аз ${pages}</span><button id="attendanceNext" class="btn secondary" ${page+1>=pages?'disabled':''}>Навбатӣ</button></div>`:''}</div>`);
 if(pages>1){
  $('attendancePrev').onclick=()=>attendance(page-1);
  $('attendanceNext').onclick=()=>attendance(page+1);
 }
}
function announcementStaffActions(a){
 const id=esc(a.id);
 return `<div class="announcement-actions">
  ${a.is_urgent?`<button class="btn secondary" data-ann-action="pin" data-ann-id="${id}">${a.is_pinned?'Аз боло гирифтан':'Ба боло гузоштан'}</button>`:''}
  ${a.is_urgent||registrationEnabled(a)?`<button class="btn secondary" data-ann-action="toggle" data-ann-id="${id}">${a.is_active===false?'Фаъол кардан':'Хомӯш кардан'}</button>`:''}
  ${!a.attendance_finalized_at?`<button class="btn secondary" data-ann-action="qr" data-ann-id="${id}">QR-коди хол</button>`:''}
  <button class="btn danger" data-ann-action="delete" data-ann-id="${id}">Нест кардан</button>
 </div>`;
}
function announcementCards(list,staff){
 return list.map(a=>`<div class="mini-card announcement-card ${a.is_urgent?'announcement-important':''}"><div class="announcement-title"><strong>${a.is_urgent?'🔥 ':''}${esc(a.title)}</strong>${a.is_pinned&&a.is_active!==false?'<span class="status ok">📌 Мустаҳкам</span>':''}${a.is_active===false?'<span class="status no">Хомӯш</span>':''}</div><p>${esc(a.body)}</p>${a.bonus_points?`<p>⭐ ${Number(a.bonus_points)} хол барои иштирок</p>`:''}${a.countdown_to?`<p class="muted">⏳ ${dateTime(a.countdown_to)}</p>`:''}<small>${esc(a.audience_university_id?universityName(a.audience_university_id):'Ҳама')} · ${dateTime(a.created_at)}</small>${registrationInfo(a)}${staff?announcementStaffActions(a):''}</div>`).join('');
}
function announcementList(){
 const list=data.announcements.filter(a=>!a.deleted_at&&(isStaff()||a.is_active!==false));
 return list.length?announcementCards(list,isStaff()):'<div class="empty">Эълон нест.</div>';
}
const rosterLoads=new WeakMap();
const rosterDateTime=new Intl.DateTimeFormat('ru-RU',{
 timeZone:'Asia/Dushanbe',dateStyle:'short',timeStyle:'medium'
});
function refreshEventRoster(target,id){
 if(rosterLoads.has(target))return rosterLoads.get(target);
 const content=target.querySelector('[data-roster-content]');
 const button=target.querySelector('[data-export-event]');
 button.disabled=true;
 if(!content.textContent)content.textContent='Рӯйхат бор мешавад…';
 const load=q('announcement_registrations',{
  select:'student_id,created_at,attended,profiles(full_name)',
  order:'created_at',secondaryOrder:'student_id',filter:['announcement_id',id]
 }).then(registrations=>{
  const rows=registrations.map((row,index)=>[
   index+1,row.profiles?.full_name||'Донишҷӯ',rosterDateTime.format(new Date(row.created_at)),row.attended===true?'Ҳозир':row.attended===false?'Ғоиб':'—'
  ]);
  content.innerHTML=`<p><strong>Сабтшудагон: ${rows.length} нафар</strong></p>`+(rows.length
   ? `<ol>${rows.map(([,name,time,attendance])=>`<li>${esc(name)} · ${esc(time)} · ${esc(attendance)}</li>`).join('')}</ol>`
   : '<p>Ҳоло касе сабт нашудааст.</p>');
  return rows;
 }).catch(error=>{
  content.textContent='Рӯйхат бор нашуд. Аз нав кӯшиш кунед.';
  throw error;
 }).finally(()=>{
  rosterLoads.delete(target);
  button.disabled=false;
 });
 rosterLoads.set(target,load);
 return load;
}
function announcements(){
 const staff=isStaff();
 panel(`${staff?`<div class="panel-card"><h3>📢 Нашри эълон / хабари фаврӣ</h3><form id="announceForm" class="form-grid"><label class="full">Сарлавҳа<input name="title" minlength="2" maxlength="200" required placeholder="Масалан: РӮЗҲОИ НАЗДИК — ШАНБЕГӢ"></label><label class="full">Матни эълон<textarea name="body" rows="3" minlength="2" maxlength="5000" required></textarea></label><label>Сабти иштирок<select name="registration_mode"><option value="none">Танҳо эълон</option><option value="limited">Шумораи муайян</option><option value="all">Ҳамаи донишҷӯён</option></select></label><label id="participantLimitLabel" hidden>Шумораи ҷойҳо<input name="participant_limit" type="number" min="1" max="2147483647" step="1" placeholder="100" disabled></label><label>Аудитория<select name="audience"><option value="">Ҳама</option>${data.universities.map(u=>`<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></label><label>Сана ва вақти чорабинӣ<input type="datetime-local" name="countdown_to"></label><label>Хол барои чорабинӣ (ихтиёрӣ)<input type="number" name="bonus_points" min="0" max="100" value="0"></label><label class="check-label"><input type="checkbox" name="is_urgent" id="urgentCheck"> 🔥 Хабари фаврӣ</label><label class="check-label"><input type="checkbox" name="is_pinned" id="pinCheck"> 📌 Дар болои ҳама панелҳо нишон додан</label><button class="btn primary full">Нашр кардан</button></form><p class="hint">Барои ҳисобкунаки вақт, сана ва соатро муайян кунед. Сабти иштирок ба ҳамаи донишҷӯёни тасдиқшуда дастрас аст. Барои холдиҳӣ рӯйхати иштирокчиён ё QR-коди холро кушоед.</p></div>`:''}<div class="panel-card"><h3>Эълонҳо</h3><div id="announcementList">${announcementList()}</div></div>`);
 $('announcementList').onclick=async e=>{
  const action=e.target.closest('[data-ann-action]');
  const takeAttendance=e.target.closest('[data-take-attendance]');
  if(action&&staff){await changeAnnouncement(action);return}
  if(takeAttendance&&staff){await openAttendanceRoster(takeAttendance);return}
  const join=e.target.closest('[data-join-event]');
  const roster=e.target.closest('[data-event-roster]');
  if(join){
   const list=$('announcementList');
   list.dataset.joining='true';
   join.disabled=true;
   try{
    const {data:result,error}=await client.rpc('join_payravon_event',{p_announcement:Number(join.dataset.joinEvent)});
    if(error)throw error;
    const [rows,registrations]=await Promise.all([q('announcements',{order:'id',ascending:false}),q('announcement_registrations',{order:'announcement_id'})]);
    pendingLoads.delete('announcements');pendingLoads.delete('registrations');
    loadedAt.set('announcements',Date.now());loadedAt.set('registrations',Date.now());
    data.announcements=rows;
    data.registrations=registrations;
    if(list.isConnected)list.innerHTML=announcementList();
    toast(({joined:'Иштироки шумо сабт шуд.',already:'Шумо аллакай сабт шудаед.',full:'Ҷойҳо пур шуданд.',closed:'Сабти ном баста аст.'})[result]);
   }catch(error){fail(error)}finally{delete list.dataset.joining;join.disabled=false}
  }
  if(roster&&staff){
   const target=roster.nextElementSibling;
   target.hidden=!target.hidden;
   roster.setAttribute('aria-expanded',String(!target.hidden));
   if(!target.hidden){
    try{await refreshEventRoster(target,roster.dataset.eventRoster)}catch(error){fail(error)}
   }
  }
  const download=e.target.closest('[data-export-event]');
  if(download&&staff){
   const id=download.dataset.exportEvent;
   try{
    const rows=await refreshEventRoster(download.closest('.event-roster'),id);
    if(!current||!isStaff()||!download.isConnected||$('dashboard').classList.contains('hidden'))return;
    if(!rows.length){toast('Ҳоло касе сабт нашудааст.');return}
    const title=data.announcements.find(a=>String(a.id)===id)?.title||'чорабинӣ';
    const safeTitle=title.replace(/[^\p{L}\p{M}\p{N}]+/gu,'-').slice(0,70);
    downloadCsv(`ishtirok-${id}-${safeTitle}.csv`,[
     ['№','Ному насаб','Сана ва вақти сабт (Душанбе)','Иштирок'],...rows
    ]);
   }catch(error){fail(error)}
  }
 };
 if(staff){
  const fields=$('announceForm').elements;
  fields.registration_mode.onchange=()=>{
   const limited=fields.registration_mode.value==='limited';
   $('participantLimitLabel').hidden=!limited;
   fields.participant_limit.disabled=!limited;
   fields.participant_limit.required=limited;
   fields.audience.disabled=fields.registration_mode.value!=='none';
   if(fields.audience.disabled)fields.audience.value='';
  };
  $('pinCheck').onchange=e=>{if(e.target.checked)$('urgentCheck').checked=true};
  $('announceForm').onsubmit=async e=>{
   e.preventDefault();const f=new FormData(e.target),when=String(f.get('countdown_to')||'');
   const urgent=f.has('is_urgent')||f.has('is_pinned');
   if(urgent&&(!when||!Number.isFinite(new Date(when).getTime())||new Date(when).getTime()<=Date.now())){toast('Барои хабари фаврӣ сана ва вақти ояндаро интихоб кунед.');return}
   const points=Number(f.get('bonus_points')||0);
   if(!Number.isInteger(points)||points<0||points>100){toast('Хол аз 0 то 100 бошад.');return}
   const mode=f.get('registration_mode');
   const limit=mode==='limited'?Number(f.get('participant_limit')):null;
   if(mode==='limited'&&(!Number.isInteger(limit)||limit<1||limit>2147483647)){toast('Шумораи дурусти ҷойҳоро ворид кунед.');return}
   if(mode!=='none'&&when&&new Date(when).getTime()<=Date.now()){toast('Санаи чорабинӣ бояд дар оянда бошад.');return}
   const payload={registration_mode:mode,participant_limit:limit,title:String(f.get('title')).trim(),body:String(f.get('body')).trim(),audience_university_id:f.get('audience')?Number(f.get('audience')):null,created_by:current.id,is_urgent:urgent,is_pinned:f.has('is_pinned'),countdown_to:when?new Date(when).toISOString():null,bonus_points:points,is_active:true};
   try{updateBusy(e.target,true);const {error}=await client.from('announcements').insert(payload);if(error)throw error;await refresh('announcements');toast('Эълон нашр шуд.')}catch(ex){fail(ex)}finally{updateBusy(e.target,false)}
  };
 }
}
async function changeAnnouncement(button){
 const id=button.dataset.annId, action=button.dataset.annAction;
 const item=data.announcements.find(a=>String(a.id)===id&&!a.deleted_at);
 if(!item)return;
 if(action==='qr'){
  await renderTabs('points');
  const form=$('eventPointsForm');if(!form)return;
  form.elements.announcement.value=id;
  form.elements.announcement.onchange();
  form.elements.minutes.focus();
  return;
 }
 if(action==='delete'&&!confirm(`Эълони «${item.title}» аз сайт нест карда шавад? Таърихи иштирок ва холҳо нигоҳ дошта мешавад.`))return;
 const patch=action==='pin'?{is_pinned:!item.is_pinned,is_urgent:true}:{is_active:item.is_active===false};
 if(patch.is_pinned&&item.countdown_to&&secondsLeft(item.countdown_to)===0){toast('Муҳлати ин эълон гузашт.');return}
 button.disabled=true;
 try{
  const {error}=action==='delete'
   ?await client.rpc('archive_payravon_announcement',{p_announcement:id})
   :await client.from('announcements').update(patch).eq('id',id).is('deleted_at',null);
  if(error)throw error;
  await refresh('announcements');
  toast(action==='delete'?'Эълон нест шуд.':'Эълон нав шуд.');
 }catch(error){fail(error)}finally{button.disabled=false}
}
async function openAttendanceRoster(button){
 const id=button.dataset.takeAttendance;
 const event=data.announcements.find(a=>String(a.id)===id);
 if(!event||event.attendance_finalized_at)return;
 button.disabled=true;
 try{
  const rows=await q('announcement_registrations',{
   select:'student_id,profiles(full_name,role,status)',order:'created_at',secondaryOrder:'student_id',
   filter:['announcement_id',id]
  });
  if(!button.isConnected)return;
  if(!rows.length){toast('Ҳоло касе сабти ном накардааст.');return}
  const box=document.createElement('dialog');
  box.className='roster-dialog';
  if(document.querySelector('.roster-dialog'))return;
  box.setAttribute('aria-labelledby','rosterTitle');
  box.innerHTML=`<form><h2 id="rosterTitle">${esc(event.title)}</h2>
   <p>✓ Ҳозир · × Ғоиб. Барои ҳар ҳозир ${Number(event.bonus_points)} хол.</p>
   <p data-roster-total aria-live="polite"></p>
   <div class="roster-choices">${rows.map(row=>{
    const eligible=row.profiles?.role==='student'&&row.profiles?.status==='approved';
    return `<label class="roster-choice"><input name="present" type="checkbox" value="${esc(row.student_id)}" ${eligible?'checked':'disabled'}><span class="roster-mark" aria-hidden="true"></span><span>${esc(row.profiles?.full_name||'Донишҷӯ')}${eligible?'':' (ғайрифаъол)'}</span></label>`;
   }).join('')}</div>
   <p class="danger-text" data-roster-error role="alert" hidden></p>
   <div class="actions"><button class="btn primary">Сабти иштирок ва хол</button><button type="button" class="btn secondary" data-close>Пӯшидан</button></div></form>`;
  document.body.appendChild(box);
  const form=box.querySelector('form');
  let saving=false;
  box.addEventListener('cancel',e=>{if(saving)e.preventDefault()});
  const selected=()=>new FormData(form).getAll('present');
  const showTotal=()=>{const count=selected().length;box.querySelector('[data-roster-total]').textContent=`Ҳозир: ${count} · Ғоиб: ${rows.length-count}`};
  form.onchange=showTotal;
  showTotal();
  box.querySelector('[data-close]').onclick=()=>{if(!saving)box.close()};
  box.addEventListener('close',()=>box.remove(),{once:true});
  form.onsubmit=async e=>{
   e.preventDefault();
   if(saving)return;
   const present=selected();
   if(!confirm(`${present.length} ҳозир, ${rows.length-present.length} ғоиб. Сабти ном баста мешавад. Тасдиқ мекунед?`))return;
   saving=true;
   const status=box.querySelector('[data-roster-error]');
   status.hidden=true;
   updateBusy(form,true);
   try{
    const {data:awarded,error}=await client.rpc('finalize_payravon_roster',{
     p_announcement:id,p_roster:rows.map(row=>row.student_id),p_present:present
    });
    if(error)throw error;
    box.close();
    loadedAt.delete('points');
    await refresh('announcements');
    toast(`Иштирок тасдиқ шуд. ${awarded} нафар хол гирифтанд.`);
   }catch(error){
    if(box.open){status.textContent=error.message||'Сабт иҷро нашуд.';status.hidden=false}
    else fail(error);
   }finally{saving=false;updateBusy(form,false)}
  };
  box.showModal();
 }catch(error){fail(error)}finally{button.disabled=false}
}
function getReport(){
 const completed=data.lessons.filter(l=>l.status==='completed'&&l.completed_at);
 const byStudent=new Map();
 for(const row of data.attendance){
  if(!byStudent.has(row.student_id))byStudent.set(row.student_id,{scans:0,lessons:new Set()});
  const record=byStudent.get(row.student_id);
  record.scans++;
  record.lessons.add(row.lesson_id);
 }
 return data.students.filter(s=>s.role==='student'&&s.status==='approved').map(s=>{
  const eligible=completed.filter(l=>s.approved_at&&new Date(l.completed_at)>=new Date(s.approved_at));
  const record=byStudent.get(s.id);
  const attended=record?eligible.filter(l=>record.lessons.has(l.id)).length:0;
  const scans=record?.scans??0;
  const absent=eligible.length-attended;
  return {id:s.id,name:s.full_name,university:universityName(s.university_id),course:s.course,present:scans,absent,total:eligible.length,percent:eligible.length?(attended/eligible.length*100).toFixed(1):'—',points:studentPoints(s.id)};
 });
}
function downloadCsv(filename,cells){
 const csv='\uFEFF'+cells.map(row=>row.map(value=>{
  let cell=String(value??'');
  if(/^\s*[=+@-]|^[\t\r\n]/.test(cell))cell="'"+cell;
  return '"'+cell.replaceAll('"','""')+'"';
 }).join(';')).join('\r\n');
 const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
 const link=document.createElement('a');
 link.href=url;
 link.download=filename;
 link.click();
 setTimeout(()=>URL.revokeObjectURL(url),1500);
}
function reports(){
 if(!isStaff())return;
 const rows=getReport().sort((a,b)=>studentPoints(b.id)-studentPoints(a.id)||String(a.name).localeCompare(String(b.name),'tg'));
 panel(`<div class="panel-card"><div class="panel-title"><h3>Ҳисоботи курс</h3><button class="btn primary" id="csv">Содироти CSV</button></div><p class="muted">Ҳозир — ҳар QR-и бомуваффақият сабтшуда (ҳатто дарси фаъол). Ғоибӣ ва фоиз танҳо аз дарсҳои анҷомёфтаи баъди тасдиқ ҳисоб мешаванд. Ҳангоми кушода будани ҳисобот, маълумот ҳар 30 сония нав мешавад.</p>${rows.length?`<div class="table-wrap"><table><thead><tr><th>Ҷой</th><th>Донишҷӯ</th><th>Донишгоҳ</th><th>Курс</th><th>Дарсҳои ҳисобшаванда</th><th>Ҳозир (QR)</th><th>Ғоиб</th><th>Иштирок</th><th>Хол</th></tr></thead><tbody>${rows.map(r=>`<tr class="student-row report-select ${rankTheme(studentRank(r.id))}" data-profile="${esc(r.id)}" tabindex="0" role="button"><td>${rankBadge(studentRank(r.id))}</td><td>${studentNameHtml(r.id,r.name)}</td><td>${esc(r.university)}</td><td>${esc(r.course)}</td><td>${r.total}</td><td>${r.present}</td><td>${r.absent}</td><td>${r.percent==='—'?'—':r.percent+'%'}</td><td>${r.points}</td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">Маълумоти кофӣ нест.</div>'}</div>`);
 $('panel').querySelectorAll('[data-profile]').forEach(el=>{const open=()=>showListenerProfile(el.dataset.profile);el.addEventListener('click',open);el.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open()}})});
 $('csv').onclick=()=>{
  const cells=[['Ҷой','Ному насаб','Донишгоҳ','Курс','Дарсҳои ҳисобшаванда','Ҳозир','Ғоиб','Фоизи иштирок','Хол'],...rows.map(r=>[studentRank(r.id),r.name,r.university,r.course,r.total,r.present,r.absent,r.percent,r.points])];
  downloadCsv('hisoboti-payravon.csv',cells);
 };
}
async function showListenerProfile(id){
 if(!isStaff())return;
 const s=data.students.find(x=>x.id===id&&x.role==='student');if(!s)return;
 const viewer=current;
 try{await loadData(['lessons','attendance','points'])}catch(error){fail(error);return}
 if(current!==viewer)return;
 const row=getReport().find(x=>x.id===id);
 const history=data.points.filter(x=>x.student_id===id);
 const box=document.createElement('div');box.className='profile-overlay';
 box.innerHTML=`<div class="profile-sheet" role="dialog" aria-modal="true" aria-label="Маълумоти шунаванда"><button class="btn ghost profile-close" type="button">✕ Пӯшидан</button><h2>Маълумоти шунаванда</h2><div class="profile-facts"><div><h2>${studentNameHtml(s.id,s.full_name)}</h2><span class="status">${esc(s.status)}</span><div class="actions">${s.status==='approved'?'<button type="button" class="btn secondary" data-adjust-student>Додан / кам кардани хол</button>':''}<button type="button" class="btn danger" data-remove-student>Нест кардан</button>${role()==='super_admin'?'<button type="button" class="btn secondary" data-recover-student>Барқарор кардани парол</button>':''}</div></div><div><p><b>Донишгоҳ:</b> ${esc(universityName(s.university_id))}</p><p><b>Курс:</b> ${esc(s.course)}</p><p><b>Телефон:</b> ${esc(s.phone)}</p><p><b>Санаи тасдиқ:</b> ${dateTime(s.approved_at)}</p></div></div><div class="profile-metrics"><div><small>Холҳо</small><b>${studentPoints(s.id)}</b></div><div><small>Иштирок (QR)</small><b>${row?.present??0}</b></div><div><small>Ғоиб</small><b>${row?.absent??0}</b></div></div><h3>Таърихи холҳо</h3><div class="table-wrap"><table><thead><tr><th>Хол</th><th>Сабаб</th><th>Сана</th></tr></thead><tbody>${history.map(h=>`<tr><td>${signedPoints(h.points)}</td><td>${esc(h.reason)}</td><td>${dateTime(h.created_at)}</td></tr>`).join('')||'<tr><td colspan="3">Ҳоло хол нест</td></tr>'}</tbody></table></div></div>`;
 document.body.appendChild(box);const close=()=>box.remove();box.querySelector('.profile-close').onclick=close;box.addEventListener('click',e=>{if(e.target===box)close()});box.querySelector('.profile-close').focus();
 box.querySelector('[data-adjust-student]')?.addEventListener('click',async()=>{
  close();await renderTabs('points');const form=$('pointsForm');if(!form)return;
  form.elements.student.value=s.id;form.elements.operation.focus();
  form.scrollIntoView({block:'center'});
 });
 box.querySelector('[data-remove-student]')?.addEventListener('click',async e=>{
  const button=e.currentTarget;button.disabled=true;
  try{if(await changeStudent(s.id,'remove'))close()}finally{button.disabled=false}
 });
 box.querySelector('[data-recover-student]')?.addEventListener('click',async e=>{
  if(!confirm(`Ба почтаи «${s.full_name}» пайванди барқарорсозӣ фиристода шавад?`))return;
  const button=e.currentTarget;button.disabled=true;
  try{
   const {error}=await client.functions.invoke('recover-student-password',{body:{studentId:s.id}});
   if(error){
    const response=error.context;
    const detail=await response?.json?.().catch(()=>null);
    throw new Error(detail?.message||'Пайванди барқарорсозӣ фиристода нашуд.');
   }
   toast('Пайванди барқарорсозӣ ба email фиристода шуд.');
  }catch(error){fail(error)}finally{button.disabled=false}
 });
}
function settings(){
 if(role()!=='super_admin')return;
 const possible=data.students.filter(s=>s.role==='student'&&s.status==='approved');
 const admins=data.students.filter(s=>s.role==='admin');
 const adminRows=admins.length?`<div class="table-wrap"><table><thead><tr><th>Ному насаб</th><th>Телефон</th><th>Донишгоҳ</th><th>Амалиёт</th></tr></thead><tbody>${admins.map(a=>`<tr><td>${esc(a.full_name)}</td><td>${esc(a.phone)}</td><td>${esc(universityName(a.university_id))}</td><td><button class="btn danger" data-demote="${esc(a.id)}">Аз Admin баровардан</button></td></tr>`).join('')}</tbody></table></div>`:'<p class="muted">Ҳоло Admin нест.</p>';
 panel(`<div class="panel-card"><h3>Донишгоҳҳо</h3><form id="universityForm" class="form-grid"><label>Иловаи донишгоҳ<input name="name" required maxlength="200"></label><button class="btn primary">Илова кардан</button></form><p class="muted">${data.universities.map(u=>esc(u.name)).join(' · ')}</p></div><div class="panel-card"><h3>Admin-ҳои фаъол (${admins.length})</h3>${adminRows}<p class="hint">Баровардан танҳо ҳуқуқи Admin-ро бекор мекунад, ҳисоб ва таърихи иштироки ӯро нест намекунад.</p></div><div class="panel-card"><h3>Таъин кардани Admin</h3>${possible.length?`<form id="staffForm" class="form-grid"><label>Интихоби ҳисоб<select name="user">${possible.map(u=>`<option value="${esc(u.id)}">${esc(u.full_name)} — ${esc(u.phone)}</option>`).join('')}</select></label><button class="btn primary">Admin таъин кардан</button></form>`:'<p>Ҳисоби мувофиқ нест.</p>'}</div>`);
 $('universityForm').onsubmit=async e=>{
  e.preventDefault();const name=String(new FormData(e.target).get('name')||'').trim();
  try{updateBusy(e.target,true);const {error}=await client.from('universities').insert({name});if(error)throw error;await getUniversities();renderTabs('settings');toast('Донишгоҳ илова шуд.')}catch(ex){fail(ex)}finally{updateBusy(e.target,false)}
 };
 if(possible.length)$('staffForm').onsubmit=async e=>{
  e.preventDefault();const user=new FormData(e.target).get('user');
  if(!confirm('Ба ин ҳисоб ҳуқуқи Admin дода шавад?'))return;
  try{updateBusy(e.target,true);const {error}=await client.rpc('set_staff_role',{p_user:user,p_role:'admin'});if(error)throw error;await refresh('settings');toast('Ҳуқуқи Admin дода шуд.')}catch(ex){fail(ex)}finally{updateBusy(e.target,false)}
 };
 $('panel').querySelectorAll('[data-demote]').forEach(b=>b.onclick=async()=>{
  const person=admins.find(a=>a.id===b.dataset.demote);
  if(!person||!confirm(`Ҳуқуқи Admin-и «${person.full_name}» бекор шавад?`))return;
  try{b.disabled=true;const {error}=await client.rpc('set_staff_role',{p_user:person.id,p_role:'student'});if(error)throw error;await refresh('settings');toast('Ҳуқуқи Admin бекор шуд.')}catch(e){fail(e);b.disabled=false}
 });
}
function signedPoints(points){const value=Number(points);return value>0?'+'+value:String(value)}
function eventPointsPanel(){
 const options=data.announcements.filter(a=>!a.deleted_at&&!a.attendance_finalized_at).map(a=>`<option value="${esc(a.id)}">${esc(a.title)} · ${esc(dateTime(a.created_at))}</option>`).join('');
 return `<div class="panel-card"><h3>QR-код барои холҳои чорабинӣ</h3>
  <form id="eventPointsForm" class="form-grid">
   <label>Эълон<select name="announcement"><option value="">Чорабинии бе эълон</option>${options}</select></label>
   <label>Хол (1–100)<input type="number" name="points" min="1" max="100" value="7" required></label>
   <label>Муҳлати QR (дақиқа)<input type="number" name="minutes" min="1" max="1440" step="1" value="20" required></label>
   <label class="full" id="eventReasonLabel">Номи чорабинӣ<input name="reason" minlength="2" maxlength="300" required></label>
   <button class="btn primary full">Сохтани QR-код</button>
  </form>
  <p class="hint">Донишҷӯ QR-кодро аз бахши «Скан кардани QR» мехонад. Барои чорабинии бе эълон ба ҳама донишҷӯёни тасдиқшудае, ки QR-ро скан мекунанд, хол дода мешавад.</p>
  <div id="eventPointsOutput" hidden><p id="eventPointsMeta" role="status"></p><div id="eventPointsCode"></div></div>
 </div>`;
}
function bindEventPointsForm(){
 const form=$('eventPointsForm');
 form.elements.announcement.onchange=()=>{
  const event=data.announcements.find(a=>String(a.id)===form.elements.announcement.value);
  form.elements.reason.disabled=Boolean(event);
  form.elements.reason.required=!event;
  $('eventReasonLabel').hidden=Boolean(event);
  if(event)form.elements.points.value=event.bonus_points||7;
 };
 form.onsubmit=async e=>{
  e.preventDefault();
  if(typeof QRCode==='undefined'){toast('Китобхонаи QR бор нашуд. Интернетро санҷед.');return}
  const fields=new FormData(form);
  try{
   updateBusy(form,true);
   const {data:qr,error}=await client.rpc('make_event_points_qr',{
    p_announcement:fields.get('announcement')||null,
    p_minutes:Number(fields.get('minutes')),
    p_points:Number(fields.get('points')),
    p_reason:fields.get('reason')?.trim()||null
   });
   if(error)throw error;
   if(!form.isConnected)return;
   $('eventPointsCode').replaceChildren();
   new QRCode($('eventPointsCode'),{
    text:JSON.stringify({type:'event-points',token:qr.token}),
    width:420,height:420,correctLevel:QRCode.CorrectLevel.H
   });
   $('eventPointsMeta').textContent=`+${qr.points} хол · Эътибор то ${dateTime(qr.expires_at)}`;
   $('eventPointsOutput').hidden=false;
  }catch(error){fail(error)}finally{updateBusy(form,false)}
 };
}
function renderPointsSummary(){
 const students=rankedStudents();
 const summary=$('pointsSummary');
 summary.innerHTML=`<div class="panel-card"><div class="panel-title"><h3>Ҷамъи холҳои донишҷӯён</h3><button class="btn secondary" type="button" id="refreshPoints">Нав кардани холҳо</button></div><div class="table-wrap"><table><thead><tr><th>Ҷой</th><th>Донишҷӯ</th><th>Хол</th></tr></thead><tbody>${students.map(s=>`<tr class="student-row ${rankTheme(studentRank(s.id))}"><td>${rankBadge(studentRank(s.id))}</td><td>${studentNameHtml(s.id,s.full_name)}</td><td>${studentPoints(s.id)}</td></tr>`).join('')}</tbody></table></div></div><div class="panel-card"><h3>Таърихи холҳо</h3><div class="table-wrap"><table><thead><tr><th>Донишҷӯ</th><th>Хол</th><th>Сабаб</th><th>Сана</th></tr></thead><tbody>${data.points.map(p=>`<tr><td>${studentNameHtml(p.student_id)}</td><td>${signedPoints(p.points)}</td><td>${esc(p.reason)}</td><td>${dateTime(p.created_at)}</td></tr>`).join('')}</tbody></table></div></div>`;
 $('refreshPoints').onclick=async e=>{
  const button=e.currentTarget;
  button.disabled=true;
  try{
   await loadData(['students','points'],true);
   if(summary.isConnected)renderPointsSummary();
  }catch(error){fail(error)}finally{button.disabled=false}
 };
}
function pointsPage(){
 if(!isStaff())return;
 const students=rankedStudents();
 panel(`${eventPointsPanel()}<div class="panel-card"><h3>Додан ё кам кардани хол</h3><p class="muted">Ҳар QR-и нав барои як дарс худкор 3 хол медиҳад. Барои кори иловагӣ метавонед хол илова кунед; сабаб ва номи диҳанда сабт мешаванд.</p>${students.length?`<form id="pointsForm" class="form-grid"><label>Донишҷӯ<select name="student" required>${students.map(s=>`<option value="${esc(s.id)}">${esc(s.full_name)}</option>`).join('')}</select></label><label>Амалиёт<select name="operation"><option value="award">Илова кардан</option><option value="deduct">Кам кардан</option></select></label><label>Хол (1–100)<input type="number" name="points" min="1" max="100" value="3" required></label><label class="full">Сабаб<input name="reason" minlength="5" maxlength="300" required placeholder="Масалан: иштирок дар чорабинӣ"></label><button class="btn primary full">Сабт кардан</button></form>`:'<p>Донишҷӯи тасдиқшуда нест.</p>'}</div><div id="pointsSummary"></div>`);
 bindEventPointsForm();
 renderPointsSummary();
 let deductionRequest;
 if(students.length)$('pointsForm').onsubmit=async e=>{
  e.preventDefault();const f=new FormData(e.target),v=Number(f.get('points'));
  if(!Number.isInteger(v)||v<1||v>100){toast('Хол аз 1 то 100 бошад.');return}
  const deduction=f.get('operation')==='deduct';
  const reason=String(f.get('reason')).trim();
  if(reason.length<5){toast('Сабабро бо на камтар аз 5 аломат нависед.');return}
  const params={p_student:f.get('student'),p_points:v,p_reason:reason};
  if(deduction){
   const student=students.find(s=>s.id===params.p_student);
   if(!confirm(`Аз «${student.full_name}» ${v} хол кам карда шавад?`))return;
   const signature=JSON.stringify(params);
   if(deductionRequest?.signature!==signature)deductionRequest={signature,id:crypto.randomUUID()};
   params.p_request=deductionRequest.id;
  }
  try{
   updateBusy(e.target,true);
   const {error}=await client.rpc(deduction?'deduct_payravon_points':'award_manual_points',params);
   if(error)throw error;
   await refresh('points',['points']);
   toast(deduction?'Хол кам карда шуд.':'Хол илова шуд.');
  }catch(ex){fail(ex)}finally{updateBusy(e.target,false)}
 };
}
function myPage(){
 if(role()!=='student')return;
 const attended=new Set(data.attendance.filter(a=>a.student_id===current.id).map(a=>a.lesson_id));
 const eligible=data.lessons.filter(l=>l.status==='completed'&&l.completed_at&&current.approved_at&&new Date(l.completed_at)>=new Date(current.approved_at));
 const present=eligible.filter(l=>attended.has(l.id)).length,absent=eligible.length-present;
 const allPresent=attended.size;
 const pct=eligible.length?Math.round(present*100/eligible.length):0;
 panel(`<div class="grid-cards student-summary-grid"><div class="mini-card"><small>Холҳои ман</small><b>${studentPoints(current.id)}</b></div><div class="mini-card"><small>Ғоиб</small><b>${absent}</b></div><div class="mini-card"><small>Рейтинг</small><b id="personalRank">—</b></div><div class="mini-card"><small>Дарси иштирок карда</small><b>${allPresent}</b></div></div><div class="panel-card"><h3>Маълумоти шахсии ман</h3><p><b>Ному насаб:</b> ${esc(current.full_name)}</p><p><b>Телефон:</b> ${esc(current.phone)}</p><p><b>Донишгоҳ:</b> ${esc(universityName(current.university_id))}</p><p><b>Курс:</b> ${esc(current.course)}</p><p><b>Ҳолат:</b> ${current.status==='approved'?'Тасдиқшуда':esc(current.status)}</p></div><div class="panel-card"><h3>Графики иштирок</h3><p class="muted">Фоизи иштирок дар дарсҳои анҷомёфтаи баъди тасдиқи ҳисоб: ${eligible.length?pct+'%':'Ҳоло дарси ҳисобшаванда нест'}</p><div class="bar-chart"><div class="bar-row"><span>Ҳозир (${allPresent})</span><div class="bar-track"><div class="bar-fill present" style="width:${pct}%"></div></div></div><div class="bar-row"><span>Ғоиб (${absent})</span><div class="bar-track"><div class="bar-fill absent" style="width:${eligible.length?100-pct:0}%"></div></div></div></div><h3>Натиҷа аз рӯйи дарс</h3><div class="lesson-chart">${data.lessons.map(l=>{const eligibleLesson=eligible.some(x=>x.id===l.id);const state=attended.has(l.id)?'present':eligibleLesson?'absent':'pending';return `<div class="lesson-dot ${state}" title="${esc(l.title)}: ${state==='present'?'Иштирок':state==='absent'?'Ғоиб':'Ҳоло ҳисоб намешавад'}">${l.id}</div>`}).join('')}</div><p class="hint">Сабз — QR сабт шудааст; сурх — дарси анҷомёфта бе сабти иштирок; хокистарӣ — ҳоло ҳисоб намешавад. Агар скан хатогӣ дода бошад, ба админ муроҷиат кунед.</p></div><div class="panel-card"><h3>Таърихи холҳои ман</h3>${data.points.length?`<div class="table-wrap"><table><thead><tr><th>Хол</th><th>Сабаб</th><th>Сана</th></tr></thead><tbody>${data.points.map(p=>`<tr><td>${signedPoints(p.points)}</td><td>${esc(p.reason)}</td><td>${dateTime(p.created_at)}</td></tr>`).join('')}</tbody></table></div>`:'<p class="muted">Ҳоло хол нест.</p>'}</div>`);
}
async function loadPersonalRank(){
 if(role()!=='student')return;
 const el=document.getElementById('personalRank');if(!el)return;
 try{const {data:rank,error}=await client.rpc('my_course_rank');if(error)throw error;const value=Array.isArray(rank)?rank[0]?.rank:rank?.rank??rank;if(Number.isInteger(Number(value))&&Number(value)>0)el.textContent='№'+Number(value);else el.textContent='—';}catch(e){console.info('Рейтинг RPC ҳоло насб нашудааст',e?.message);el.title='Барои рейтинг функсияи бехатари my_course_rank лозим аст';}
}
function showAvatar(img,src){
 img.hidden=!src;
 if(src)img.src=src;
 else img.removeAttribute('src');
}
async function compressAvatar(file){
 if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>8*1024*1024)
  throw new Error('Акс бояд JPG, PNG ё WebP ва то 8 МБ бошад.');
 const bitmap=await createImageBitmap(file);
 try{
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=224;
  const ctx=canvas.getContext('2d'),side=Math.min(bitmap.width,bitmap.height);
  ctx.fillStyle='white';ctx.fillRect(0,0,224,224);
  ctx.drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,224,224);
  return canvas.toDataURL('image/jpeg',0.82);
 }finally{bitmap.close()}
}
function bindProfile(){
 const user=current,form=$('profileForm'),preview=$('previewAvatar'),file=form.elements.photo;
 let avatar=user.avatar,version=0;
 form.elements.full_name.value=user.full_name;
 showAvatar(preview,avatar);
 file.onchange=async()=>{
  const request=++version;
  updateBusy(form,true);
  try{
   const src=file.files.length?await compressAvatar(file.files[0]):user.avatar;
   if(request===version)showAvatar(preview,avatar=src);
  }catch(error){
   if(request!==version)return;
   file.value='';showAvatar(preview,avatar=user.avatar);
   toast(error.name==='Error'?error.message:'Акс хонда нашуд. Акси дигарро интихоб кунед.');
  }finally{if(request===version)updateBusy(form,false)}
 };
 $('removeAvatar').onclick=()=>{
  version++;file.value='';showAvatar(preview,avatar=null);updateBusy(form,false);
 };
 form.onsubmit=async e=>{
  e.preventDefault();
  if(form.querySelector('[type=submit]').disabled)return;
  const full_name=form.elements.full_name.value.trim();
  if(full_name.length<2)return toast('Ному насабро пурра нависед.');
  const controls=Array.from(form.elements);
  controls.forEach(c=>c.disabled=true);
  try{
   const {error}=await client.from('profiles').update({full_name,avatar}).eq('id',user.id).select('id').single();
   if(error)throw error;
   if(current!==user)return;
   Object.assign(user,{full_name,avatar});
   const cached=data.students.find(s=>s.id===user.id);
   if(cached)cached.full_name=full_name;
   indexedStudents=null;
   if(role()==='student')$('dashTitle').textContent='Салом, '+full_name;
   showAvatar($('dashAvatar'),avatar);
   file.value='';toast('Маълумоти шахсӣ сабт шуд.');
  }catch(error){fail(error)}finally{controls.forEach(c=>c.disabled=false)}
 };
}
function accountSettings(){
 panel(`<div class="panel-card"><h3>Маълумоти шахсӣ</h3>
 <form id="profileForm" class="form-grid one">
 <label>Ному насаб<input name="full_name" autocomplete="name" required minlength="2" maxlength="200"></label>
 <img class="avatar" id="previewAvatar" hidden alt="Намуди акс">
 <label>Акси профил (JPG, PNG ё WebP, то 8 МБ)<input name="photo" type="file" accept="image/jpeg,image/png,image/webp"></label>
 <button class="btn ghost" id="removeAvatar" type="button">Хориҷ кардани акс</button>
 <button class="btn primary" type="submit">Сабти тағйирот</button></form></div>
 <div class="panel-card"><h3>Иваз кардани логин (email)</h3><p class="muted">Email-и ҳозира: <span id="currentEmail">...</span></p><form id="emailForm" class="form-grid one"><label>Email-и нав<input type="email" name="email" required></label><button class="btn primary">Иваз кардани email</button></form><p class="hint">Supabase метавонад тасдиқи почтаи кӯҳна ва навро талаб кунад.</p></div><div class="panel-card"><h3>Иваз кардани парол</h3><form id="passwordForm" class="form-grid one"><label>Пароли ҳозира<input name="current_password" type="password" autocomplete="current-password" required></label><label>Пароли нав (камаш 8 аломат)<input name="password" type="password" autocomplete="new-password" minlength="8" required></label><label>Такрори пароли нав<input name="confirm" type="password" autocomplete="new-password" minlength="8" required></label><button class="btn primary">Иваз кардани парол</button></form></div>`);
 bindProfile();
 client.auth.getUser().then(({data})=>{$('currentEmail').textContent=data?.user?.email||'—';$('emailForm').elements.email.value=data?.user?.email||''}).catch(fail);
 $('emailForm').onsubmit=async e=>{
  e.preventDefault();const email=String(new FormData(e.target).get('email')||'').trim();
  try{updateBusy(e.target,true);const {error}=await client.auth.updateUser({email});if(error)throw error;toast('Дархости ивазкунии email фиристода шуд. Почтаро санҷед.')}catch(ex){fail(ex)}finally{updateBusy(e.target,false)}
 };
 $('passwordForm').onsubmit=async e=>{
  e.preventDefault();const f=Object.fromEntries(new FormData(e.target));
  if(f.password!==f.confirm){toast('Паролҳои нав мувофиқат намекунанд.');return}
  try{updateBusy(e.target,true);const {error}=await client.auth.updateUser({password:f.password,current_password:f.current_password});if(error)throw error;toast('Парол нав карда шуд.');e.target.reset()}catch(ex){fail(ex)}finally{updateBusy(e.target,false)}
 };
}
function closeMobileMenu(){document.body.classList.remove('mobile-nav-open');$('menuToggle')?.setAttribute('aria-expanded','false');$('menuToggle')?.setAttribute('aria-label','Кушодани меню')}
$('menuToggle').onclick=()=>{const isOpen=document.body.classList.toggle('mobile-nav-open');$('menuToggle').setAttribute('aria-expanded',String(isOpen));$('menuToggle').setAttribute('aria-label',isOpen?'Пӯшидани меню':'Кушодани меню')};
$('navBackdrop').onclick=closeMobileMenu;
async function logout(){closeMobileMenu();closeStaffSearch();try{if(client)await client.auth.signOut()}catch(e){console.error(e)}current=null;resetDashboardData();$('logoutBtn').hidden=true;$('roleLabel').textContent='Кушодани система';activeTab='home';view('welcome')}
$('logoutBtn').onclick=logout;$('holdLogout').onclick=logout;
document.querySelectorAll('[data-view]').forEach(b=>b.addEventListener('click',()=>view(b.dataset.view)));
$('registerForm').onsubmit=async e=>{
 e.preventDefault();if(!client){view('setup');return}
 const f=Object.fromEntries(new FormData(e.target));
 try{
  updateBusy(e.target,true);
  const {data:registration,error}=await client.auth.signUp({email:f.email.trim(),password:f.password,options:{data:{full_name:f.name.trim(),phone:f.phone.trim(),university_id:Number(f.university),course:Number(f.course)},emailRedirectTo:location.origin+location.pathname}});
  if(error)throw error;
  e.target.reset();
  if(registration.session){
   await loadCurrent();
   return;
  }
  view('login');
  toast('Почтаатонро санҷед ва пас аз тасдиқи email ворид шавед.');
 }catch(ex){fail(ex)}finally{updateBusy(e.target,false)}
};
$('loginForm').onsubmit=async e=>{
 e.preventDefault();if(!client){view('setup');return}
 const f=Object.fromEntries(new FormData(e.target));
 try{updateBusy(e.target,true);const {error}=await client.auth.signInWithPassword({email:f.identity.trim(),password:f.password});if(error)throw error;await loadCurrent()}catch(ex){fail(ex)}finally{updateBusy(e.target,false)}
};
$('forgotBtn').onclick=()=>{
 $('forgotForm').elements.email.value=$('loginForm').elements.identity.value;
 $('forgotStatus').textContent='';
 view('forgot');
};
$('forgotForm').onsubmit=async e=>{
 e.preventDefault();
 const form=e.target,status=$('forgotStatus');
 updateBusy(form,true);
 status.textContent='Дархост фиристода мешавад…';
 try{
  const {error}=await client.auth.resetPasswordForEmail(form.elements.email.value.trim(),{
   redirectTo:location.origin+location.pathname
  });
  if(error)throw error;
  status.textContent='Агар ин почта сабт шуда бошад, пайванди барқарорсозиро мегиред. Паёмдон ва ҷузвдони спамро санҷед.';
 }catch(error){
  status.textContent=error.status===429?'Каме интизор шавед ва боз кӯшиш кунед.':'Паём фиристода нашуд. Боз кӯшиш кунед.';
 }finally{updateBusy(form,false)}
};
async function init(){
 const params=new URLSearchParams(location.hash.slice(1));
 if(client&&params.get('error_code')==='otp_expired'){
  history.replaceState(null,'',location.pathname);
  $('forgotBtn').click();
  $('forgotStatus').textContent='Пайванд дигар эътибор надорад. Пайванди нав дархост кунед.';
  getUniversities().catch(fail);
  return;
 }
 if(!client){view('setup');return}
 try{await Promise.all([getUniversities(),loadCurrent()]);if(activeTab==='home'&&current&&!$('dashboard').classList.contains('hidden'))home()}catch(e){fail(e);if(recovering)return;if(!$('dashboard').classList.contains('hidden'))return;view('welcome')}
}
if(client)client.auth.onAuthStateChange(event=>{
 if(event!=='PASSWORD_RECOVERY')return;
 recovering=true;
 view('recovery');
});
$('recoveryForm').onsubmit=async e=>{
 e.preventDefault();
 if(!recovering)return;
 const form=e.target;
 if(form.elements.password.value!==form.elements.confirm.value)return toast('Паролҳои нав мувофиқат намекунанд.');
 try{
  updateBusy(form,true);
  const {error}=await client.auth.updateUser({password:new FormData(form).get('password')});
  if(error)throw error;
  form.reset();recovering=false;
  await logout();view('login');toast('Пароли нав сабт шуд.');
 }catch(error){fail(error)}finally{updateBusy(form,false)}
};
init();
// Refresh visible staff reports while other students scan on different devices.
let reportRefreshing=false;
setInterval(async()=>{
 if(reportRefreshing||!client||!current||!isStaff()||activeTab!=='reports'||!$('csv')||document.hidden||$('dashboard').classList.contains('hidden'))return;
 reportRefreshing=true;
 const viewer=current,request=tabRequest;
 try{await loadData(tabData.reports,true);if(current===viewer&&request===tabRequest)reports()}catch(error){console.warn('Report refresh failed',error)}finally{reportRefreshing=false}
},30000);

// A lightweight countdown redraws text, without disrupting a user editing a form.
setInterval(()=>{
 const clock=$('urgentBanner')?.querySelector('[data-end]');
 if(clock){const remaining=secondsLeft(clock.dataset.end);clock.textContent='⏳ '+renderCountdown(remaining);if(!remaining)renderUrgentBanner()}
},1000);
// Receive new pinned announcements from other logged-in accounts.
setInterval(async()=>{
 if(!client||!current||document.hidden||$('dashboard').classList.contains('hidden'))return;
 try{
  const profile=current.id;
  const previous=data.announcements;
  await loadData(['announcements'],true);
  if(current?.id!==profile)return;
  const rows=data.announcements;
  const list=$('announcementList');
  if(list?.dataset.joining)return;
  const changed=JSON.stringify(rows)!==JSON.stringify(previous);
  renderUrgentBanner();
  if(!list)return;
  if(!isStaff()){
   if(changed||rows.some(a=>a.countdown_to&&registrationEnabled(a)))list.innerHTML=announcementList();
   return;
  }
  const events=new Map(rows.map(event=>[String(event.id),event]));
  list.querySelectorAll('[data-event-count]').forEach(count=>{
   const event=events.get(count.dataset.eventCount);
   if(!event)return;
   count.textContent=registrationCount(event);
   count.nextElementSibling.innerHTML=registrationStatus(event);
  });
  const rosters=list.querySelectorAll('.event-roster:not([hidden])');
  await Promise.allSettled(Array.from(rosters,target=>refreshEventRoster(
   target,target.querySelector('[data-export-event]').dataset.exportEvent
  )));
 }catch(error){console.warn('Announcement polling failed',error)}
},30000);

function closeStaffSearch(){
 $('staffSearchBox').hidden=true;
 $('staffSearchToggle').setAttribute('aria-expanded','false');
 $('staffSearchInput').value='';
 $('staffSearchResults').replaceChildren();
}
function normalizeName(value){
 return String(value||'').normalize('NFC').toLocaleLowerCase().trim();
}
$('staffSearchToggle').onclick=()=>{
 if(!$('staffSearchBox').hidden){closeStaffSearch();return}
 if(!isStaff())return;
 $('staffSearchBox').hidden=false;
 $('staffSearchToggle').setAttribute('aria-expanded','true');
 $('staffSearchInput').focus();
};
$('staffSearchInput').oninput=()=>{
 const query=normalizeName($('staffSearchInput').value);
 const results=$('staffSearchResults');
 if(!query||!isStaff()){results.replaceChildren();return}
 const matches=data.students.filter(student=>student.role==='student'&&
  query.split(/\s+/).every(part=>normalizeName(student.full_name).includes(part)));
 results.innerHTML=matches.length?matches.slice(0,12).map(student=>`<button type="button" class="btn ghost" data-search-student="${esc(student.id)}">${studentNameHtml(student.id,student.full_name)}<small>${esc(universityName(student.university_id))} · ${esc(student.phone||'—')}</small></button>`).join('')+
 (matches.length>12?'<p class="hint">Барои натиҷаҳои камтар номро пурратар нависед.</p>':''):'<p class="hint">Донишҷӯ ёфт нашуд.</p>';
};
$('staffSearchResults').onclick=e=>{
 const button=e.target.closest('[data-search-student]');
 if(!button||!isStaff())return;
 closeStaffSearch();
 showListenerProfile(button.dataset.searchStudent);
};
document.addEventListener('click',e=>{if(!$('staffSearchBox').hidden&&!$('staffSearch').contains(e.target))closeStaffSearch()});
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&!$('staffSearchBox').hidden){closeStaffSearch();$('staffSearchToggle').focus()}
});

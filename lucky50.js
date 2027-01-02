'use strict';
/* BCL LUCKY 50 - runs inside the BCL app (iframe). Separate game: it does not touch the lotto system, its options or its settings.
   Data lives in its own Firebase collections: bcl_l50_tickets, bcl_l50_draws, bcl_l50_pay, bcl_l50_sum, bcl_l50_state.
   The Master Admin device makes every draw (secure random numbers first, tickets read only afterwards). */
const FE=window.frameElement, B=(FE&&FE.__bridge)||parent.BCL_L50;
const db=B.db(), FB=B.firebase, FV=FB.firestore.FieldValue, TSt=FB.firestore.Timestamp;
const ME=B.user(), ROLE=B.role();
const PICKS=5, POOL=50, DRAWN=20, CYCLE=450000, SALES_MS=360000, CLOSE_MS=10000, DRAW_DELAY=4000, MAX_LINES=10, MULT=48, COMM=0.15;
const DAY_MS=864e5, KEEP_DAYS=90, TZ=3600000, LIFE=24*3600e3, KEEP_MS=26*3600e3;
const STAKES=[100,200,300,400,500,600,700,800,900,1000];
const DOW=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const S={draws:{},tickets:{},pays:{},sums:{},limits:{same:1000,cap:2000000,weekEnd:0},offset:0,lastDone:null,engSeen:false,hbChange:Date.now(),hbVal:0,
  drawsReady:false,sel:new Set(),lines:[],stake:100,shown:{},lastDraw:null,busy:false,tab:'play',expUnsub:null,expNo:null,exp:null,engErr:''};
const $=id=>document.getElementById(id);
const money=n=>'₦'+Math.round(n).toLocaleString('en-US');
const pad=(n,l)=>String(n).padStart(l||2,'0');
const lag=ts=>new Date(ts+TZ).toISOString();
const hms=ts=>lag(ts).slice(11,19);
const dmy=ts=>{const x=lag(ts);return x.slice(8,10)+'/'+x.slice(5,7)+'/'+x.slice(2,4)};
const dayKey=ts=>lag(ts).slice(0,10);
const now=()=>Date.now()+S.offset;
const col=n=>db.collection('bcl_l50_'+n);
const srvTs=()=>FV.serverTimestamp();
const dayDraw=no=>pad((((no-184)%192)+192)%192+1,3);
const esc=x=>String(x).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

/* ---- maths ---- */
function comb(n,k){let r=1;for(let i=1;i<=k;i++)r=r*(n-k+i)/i;return r}
const P_WIN=comb(DRAWN,PICKS)/comb(POOL,PICKS);
function rnd(n){const a=new Uint32Array(1),lim=Math.floor(4294967296/n)*n;do{crypto.getRandomValues(a)}while(a[0]>=lim);return a[0]%n}
function sample(k,keep){const p=Array.from({length:POOL},(_,i)=>i+1);for(let i=0;i<k;i++){const j=i+rnd(p.length-i);[p[i],p[j]]=[p[j],p[i]]}const r=p.slice(0,k);return keep?r:r.sort((a,b)=>a-b)}
const keyOf=p=>p.slice().sort((a,b)=>a-b).join('-');
function mkSerial(no){const c='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';let x='';for(let i=0;i<6;i++)x+=c[rnd(c.length)];return 'L50-'+no+'-'+x}
/* Firebase lives in the main page; plain objects made in this frame are refused by it, so every write is copied into main-page objects */
function fx(v){
  if(Array.isArray(v)){const a=B.arr?B.arr():[];for(let i=0;i<v.length;i++)a.push(fx(v[i]));return a}
  if(v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype){const o=B.obj?B.obj():{};for(const k of Object.keys(v))o[k]=fx(v[k]);return o}
  return v;
}
const MERGE=fx({merge:true}),FROM_SERVER=fx({source:'server'});
const withTimeout=(p,ms)=>Promise.race([p,new Promise((_,no)=>setTimeout(()=>no(new Error('timeout')),ms))]);

/* ---- connection to Firebase ---- */
$('who').textContent=ROLE==='admin'?'Master Admin':'Agent '+ME;
$('tabAdmin').hidden=ROLE!=='admin';
col('state').doc('engine').onSnapshot(s=>{
  const d=s.exists?s.data():{};
  if(d.lastDone!=null)S.lastDone=d.lastDone;
  const hb=d.hb&&d.hb.toMillis?d.hb.toMillis():0;
  if(hb&&hb!==S.hbVal){
    if(S.engSeen&&!s.metadata.hasPendingWrites)S.offset=hb-Date.now(); /* fresh heartbeat = server clock */
    S.hbVal=hb;S.hbChange=Date.now();
  }
  S.engSeen=true;
},e=>{S.engErr=(e&&e.code)||'error'});
col('state').doc('limits').onSnapshot(s=>{if(s.exists){const d=s.data();S.limits=Object.assign(S.limits,d);paintLimits();paintAll()}},()=>{});
col('draws').where('at','>=',Date.now()-KEEP_MS-3600e3).onSnapshot(q=>{
  let fresh=null;
  q.docChanges().forEach(ch=>{
    const d=ch.doc.data();
    if(ch.type==='removed'){delete S.draws[d.no];return}
    S.draws[d.no]=d;
    if(d.status==='done'&&!S.shown[d.no]&&d.at>now()-120000){S.shown[d.no]=1;if(!fresh||d.no>fresh.no)fresh=d}
  });
  S.drawsReady=true;
  const list=drawList();S.lastDraw=list[0]||null;
  if(fresh)showDraw(fresh);
  paintAll();
},e=>{S.engErr=(e&&e.code)||'error'});
col('tickets').where('agent','==',ME).onSnapshot(q=>{
  q.docChanges().forEach(ch=>{const d=ch.doc.data();if(ch.type==='removed')delete S.tickets[ch.doc.id];else S.tickets[ch.doc.id]=d});
  paintAll();
},()=>{});
col('pay').where('agent','==',ME).onSnapshot(q=>{
  q.docChanges().forEach(ch=>{if(ch.type==='removed')delete S.pays[ch.doc.id];else S.pays[ch.doc.id]=ch.doc.data()});
  paintAll();
},()=>{});
function drawList(){return Object.values(S.draws).filter(d=>d.status==='done').sort((a,b)=>b.no-a.no)}

/* ---- the clock: one shared clock, closes 10 seconds before each draw ---- */
function status(){
  const t=now(),no=Math.floor(t/CYCLE)+1,at=no*CYCLE,remain=at-t,phase=t-(no-1)*CYCLE,opensIn=Math.max(0,CYCLE-SALES_MS-CLOSE_MS-phase);
  let block='';
  if(ROLE!=='admin'&&Date.now()-S.hbChange>45000)block='Draw engine is offline. Tell the admin to open BCL on the main device.';
  const last=Math.floor(t/CYCLE),lastD=S.draws[last];
  if(!block&&S.drawsReady&&phase>60000&&!(lastD&&lastD.status==='done'))block='Waiting for the draw. Sales start again after it.';
  const drawing=phase<CYCLE-SALES_MS-CLOSE_MS||!!S.revealing;
  return{t,no,at,remain,phase,opensIn,drawing,left:Math.max(0,remain-CLOSE_MS),open:!drawing&&remain>CLOSE_MS&&!block,block};
}
function tick(){
  const st=status();
  $('clock').classList.toggle('closed',!st.open);
  $('dn').textContent='#'+dayDraw(st.no);
  const s=Math.max(0,Math.ceil((st.drawing?st.opensIn:(st.open?st.left:st.remain))/1000));
  $('cd').textContent=Math.floor(s/60)+':'+pad(s%60);
  $('st').textContent=st.drawing&&!st.block?'DRAW IN PROGRESS':st.block?'SALES PAUSED':(st.open?'SALES OPEN':'SALES CLOSED');
  $('bar').style.width=st.drawing?'0%':Math.min(100,100*(1-st.left/SALES_MS))+'%';
  $('sub').textContent=st.block||(st.drawing?'Draw in progress. Sales open at '+hms(st.at-SALES_MS-CLOSE_MS)+' for 6 full minutes.':(st.open?'Sales time left. Draw at '+hms(st.at):'Sales closed. Drawing at '+hms(st.at)+'.'));
  $('boxBoard').classList.toggle('locked',!st.open);
  const n=$('netLine');
  if(navigator.onLine===false){n.hidden=false;n.textContent='No internet. Selling and paying need internet.'}else n.hidden=true;
  paintButtons(st.open);
  if(S.tab==='admin')paintEng();
}
setInterval(tick,500);

/* ---- play screen ---- */
const board=$('board');
for(let i=1;i<=POOL;i++){const b=document.createElement('button');b.type='button';b.className='n';b.id='n'+i;b.textContent=i;b.setAttribute('aria-pressed','false');b.onclick=()=>toggle(i);board.appendChild(b)}
STAKES.forEach(v=>{const b=document.createElement('button');b.type='button';b.className='sk'+(v===S.stake?' on':'');b.dataset.v=v;b.textContent='₦'+v.toLocaleString('en-US');b.onclick=()=>{S.stake=v;document.querySelectorAll('.sk').forEach(x=>x.classList.toggle('on',+x.dataset.v===v));paintButtons()};$('stakes').appendChild(b)});
const curPicks=()=>[...S.sel].sort((a,b)=>a-b);
function effLines(){
  const arr=S.lines.slice();
  if(S.sel.size===PICKS&&arr.length<MAX_LINES){const p=curPicks(),k=keyOf(p);if(!arr.some(l=>l.key===k))arr.push({picks:p,key:k,stake:S.stake})}
  return arr;
}
function paintButtons(open){
  if(open===undefined)open=status().open;
  const eff=effLines(),tot=eff.reduce((a,l)=>a+l.stake,0);
  $('addLine').disabled=!(S.sel.size===PICKS&&S.lines.length<MAX_LINES);
  $('issue').disabled=S.busy||!(open&&eff.length>0);
  $('issue').textContent=S.busy?'SAVING...':'ISSUE TICKET'+(tot?' '+money(tot):'');
}
function paintSel(){
  for(let i=1;i<=POOL;i++){const on=S.sel.has(i),b=$('n'+i);b.classList.toggle('on',on);b.setAttribute('aria-pressed',on)}
  const arr=curPicks();
  $('picks').innerHTML=Array.from({length:PICKS},(_,i)=>'<div class="slot'+(arr[i]?' on':'')+'">'+(arr[i]||'')+'</div>').join('');
  paintButtons();
}
function renderLines(){
  $('lines').innerHTML=S.lines.length?S.lines.map((l,i)=>'<div class="ln"><span class="lnN">'+(i+1)+'</span><b>'+l.picks.map(n=>pad(n)).join(' ')+'</b><span class="lnS">'+money(l.stake)+'<small>wins '+money(l.stake*MULT)+'</small></span><button type="button" data-i="'+i+'" aria-label="Remove line '+(i+1)+'">✕</button></div>').join(''):'<div class="empty" style="padding:6px">No lines yet. Pick 5 numbers, choose the stake, tap Add line.</div>';
  $('lines').querySelectorAll('button[data-i]').forEach(b=>b.onclick=()=>{S.lines.splice(+b.dataset.i,1);renderLines();paintButtons()});
  const tot=S.lines.reduce((a,l)=>a+l.stake,0);
  $('totLines').textContent=S.lines.length+' of '+MAX_LINES+' lines';$('totStake').textContent=money(tot);
}
function toggle(i){if(S.sel.has(i))S.sel.delete(i);else if(S.sel.size<PICKS)S.sel.add(i);else toast('Pick only 5 numbers. Tap one to remove it.');paintSel()}
$('qp').onclick=()=>{S.sel=new Set(sample(PICKS));paintSel()};
$('clr').onclick=()=>{S.sel.clear();paintSel()};
$('addLine').onclick=()=>{
  if(S.sel.size!==PICKS)return;const p=curPicks(),k=keyOf(p);
  if(S.lines.some(l=>l.key===k)){toast('This line is already on the ticket.');return}
  if(S.lines.length>=MAX_LINES){toast('A ticket can have 10 lines at most.');return}
  S.lines.push({picks:p,key:k,stake:S.stake});S.sel.clear();renderLines();paintSel();
};
function myStakeOn(at,key){let s=0;for(const t of Object.values(S.tickets)){if(t.at!==at)continue;for(const l of t.lines)if(keyOf(l.p)===key)s+=l.s}return s}
$('issue').onclick=async()=>{
  const eff=effLines();if(!eff.length||S.busy)return;
  const st=status();
  if(!st.open){toast(st.block||'Sales are closed for this draw.');return}
  for(let i=0;i<eff.length;i++){
    const left=S.limits.same-myStakeOn(st.at,eff[i].key);
    if(eff[i].stake>left){toast(left>0?'Line '+(i+1)+': only '+money(left)+' more is allowed on these numbers in this draw.':'Line '+(i+1)+': these numbers are full for this draw. Change the numbers.');return}
  }
  const serial=mkSerial(st.no),total=eff.reduce((a,l)=>a+l.stake,0);
  const doc={serial,agent:ME,no:st.no,at:st.at,lines:eff.map(l=>({p:l.picks,s:l.stake})),total,savedAt:srvTs(),expireAt:TSt.fromMillis(st.at+KEEP_MS)};
  S.busy=true;paintButtons();
  let ok=false,msg='';
  try{
    /* a transaction is never queued offline: the ticket is either saved on the server now, or not at all */
    await withTimeout(db.runTransaction(async tx=>{tx.set(col('tickets').doc(serial),fx(doc))}),15000);ok=true;
  }catch(e){
    if(e&&e.message==='timeout'){
      try{const g=await withTimeout(col('tickets').doc(serial).get(FROM_SERVER),8000);ok=g.exists}catch(e2){}
      if(!ok)msg='Not confirmed. Do NOT give a ticket. Check your internet and try again.';
    }else if(e&&e.code==='permission-denied')msg='Refused: sales for this draw just closed, or this account is not allowed. Try again for the next draw.';
    else msg='Not saved ('+((e&&(e.code||e.message))||'error')+'). Check internet and try again. Do NOT give a ticket.';
  }
  S.busy=false;
  if(!ok){paintButtons();alert(msg);return}
  S.tickets[serial]=Object.assign({},doc,{savedAt:null});
  S.lines=[];S.sel.clear();renderLines();paintSel();paintAll();
  printSlip(pTicket(S.tickets[serial]),true);
};
$('oddsNote').textContent='Your chance on each line: 1 in '+(1/P_WIN).toFixed(1)+'. All 5 numbers must be among the 20 drawn.';

/* ---- slips (58mm). Inline styles, same look as the other BCL tickets ---- */
const hr='<div style="border-top:2px dashed #000;margin:5px 0"></div>';
const row=(a,b)=>'<div style="display:flex;justify-content:space-between;gap:6px"><span style="white-space:nowrap">'+a+'</span><span style="white-space:nowrap">'+b+'</span></div>';
const head='<div style="text-align:center;line-height:1.1"><div style="font-weight:900;font-size:30px;line-height:1.02;letter-spacing:1px;white-space:nowrap">BIG CHOICE<br>LOTTO</div>';
function pTicket(t){
  return head+'<div style="font-weight:900;font-size:16px;margin-top:2px">BCL LUCKY 50</div><div style="font-weight:900;font-size:11px">5 OF 50 &bull; N100 WINS N4,800</div></div>'+hr+
  '<div style="font-weight:900;font-size:13px;line-height:1.35">'+row('Agent',esc(t.agent))+row('Issued',dmy(Date.now())+' '+hms(Date.now()))+'</div>'+hr+
  '<div style="text-align:center;font-weight:900;font-size:17px">DRAW #'+dayDraw(t.no)+'</div><div style="text-align:center;font-weight:900;font-size:13px">'+dmy(t.at)+' '+hms(t.at)+'</div>'+hr+
  t.lines.map((l,i)=>'<div style="margin-bottom:4px"><div style="display:flex;justify-content:space-between;font-weight:900;font-size:12px"><span>LINE '+(i+1)+'</span><span>N'+l.s+'</span></div><div style="font-weight:900;font-size:22px;line-height:1.1;letter-spacing:1px">'+l.p.map(n=>pad(n)).join('-')+'</div></div>').join('')+hr+
  '<div style="display:flex;justify-content:space-between;font-weight:900;font-size:17px"><span>'+t.lines.length+' LINE'+(t.lines.length>1?'S':'')+'</span><span>TOTAL N'+t.total+'</span></div>'+hr+
  '<div style="font-weight:900;font-size:10px;line-height:1.3">A line wins when ALL 5 of its numbers are among the 20 numbers drawn. It pays 48 times its stake. Valid for this draw only. Claim within 24 hours. Winnings are paid only after this barcode is scanned at a BCL terminal. Each ticket is paid once. Max payout per draw N'+Math.round(S.limits.cap).toLocaleString('en-US')+', shared by winners if more is due.</div>'+
  '<div style="text-align:center">'+B.code128(t.serial)+'<div style="font-weight:900;font-size:12px">'+t.serial+'</div><div style="font-weight:900;font-size:11px">18+ &bull; Play responsibly</div></div>';
}
function pResult(d){
  const rows=[];for(let i=0;i<d.nums.length;i+=5)rows.push('<div style="font-weight:900;font-size:20px;text-align:center;letter-spacing:1px;line-height:1.25">'+d.nums.slice(i,i+5).map(n=>pad(n)).join(' ')+'</div>');
  return head+'<div style="font-weight:900;font-size:16px;margin-top:2px">BCL LUCKY 50</div></div>'+
  '<div style="text-align:center;font-weight:900;font-size:15px;border:2px solid #000;padding:2px;margin-top:4px">DRAW RESULT</div>'+hr+
  '<div style="text-align:center;font-weight:900;font-size:16px">DRAW #'+dayDraw(d.no)+'</div><div style="text-align:center;font-weight:900;font-size:13px">'+dmy(d.at)+' '+hms(d.at)+'</div>'+hr+
  '<div style="text-align:center;font-weight:900;font-size:11px">20 WINNING NUMBERS</div>'+rows.join('')+hr+
  '<div style="font-weight:900;font-size:10px">A line wins when all 5 of its numbers are in this list.</div><div style="text-align:center;font-weight:900;font-size:11px;margin-top:4px">Printed '+dmy(Date.now())+' '+hms(Date.now())+' &bull; 18+</div>';
}
function pPaid(t,amount){
  return head+'<div style="font-weight:900;font-size:16px;margin-top:2px">BCL LUCKY 50</div></div>'+
  '<div style="text-align:center;font-weight:900;font-size:15px;border:2px solid #000;padding:2px;margin-top:4px">PAYOUT RECEIPT</div>'+hr+
  '<div style="font-weight:900;font-size:12px;line-height:1.35"><div style="text-align:center;font-size:13px">'+t.serial+'</div>'+row('Sold by',esc(t.agent))+row('Draw','#'+dayDraw(t.no)+' '+dmy(t.at))+row('Paid by',esc(ME))+row('Paid at',dmy(Date.now())+' '+hms(Date.now()))+'</div>'+hr+
  row('<b>AMOUNT PAID</b>','<b>N'+Math.round(amount).toLocaleString('en-US')+'</b>')+'<div style="text-align:center;font-weight:900;font-size:12px;margin-top:5px">TICKET CLOSED<br>NO SECOND PAYMENT</div>';
}
function pStmt(agent,st){
  return head+'<div style="font-weight:900;font-size:15px;margin-top:2px">LUCKY 50 STATEMENT</div></div>'+hr+
  '<div style="font-weight:900;font-size:12px;line-height:1.35">'+row('Agent',esc(agent))+row('From',st.keys[0])+row('To',st.keys[6])+'</div>'+hr+
  '<div style="font-weight:900;font-size:12px;line-height:1.35">'+st.rows.map(r=>row(r.label,'N'+Math.round(r.sales).toLocaleString('en-US'))).join('')+'</div>'+hr+
  '<div style="font-weight:900;font-size:12px;line-height:1.4">'+row('Sales','N'+Math.round(st.sales).toLocaleString('en-US'))+row('Commission 15%','-N'+Math.round(st.comm).toLocaleString('en-US'))+row('Winners paid','-N'+Math.round(st.paid).toLocaleString('en-US'))+'</div>'+hr+
  '<div style="display:flex;justify-content:space-between;font-weight:900;font-size:15px"><span>PAY COMPANY</span><span>N'+Math.round(st.owes).toLocaleString('en-US')+'</span></div>'+hr+
  '<div style="text-align:center;font-weight:900;font-size:11px">Printed '+dmy(Date.now())+' '+hms(Date.now())+'</div>';
}
function printSlip(html,auto){
  if(auto){$('slipModal').hidden=true;setTimeout(()=>doPrint(html),150);return}
  $('paper').innerHTML=html;$('slipModal').hidden=false;
}
function doPrint(html){
  try{B.print(html||$('paper').innerHTML)}catch(e){toast('Print failed: '+(e.message||e))}
}
$('slipClose').onclick=()=>{$('slipModal').hidden=true};
$('slipPrint').onclick=()=>doPrint();
$('backBtn').onclick=()=>{try{B.close()}catch(e){}};

/* ---- draw reveal: one number at a time, slowly ---- */
let revealTimer=null,ovTimer=null;
function showDraw(rec){
  clearTimeout(revealTimer);clearTimeout(ovTimer);S.revealing=true;
  $('ovTitle').textContent='DRAW #'+dayDraw(rec.no);$('ovTime').textContent=hms(rec.at)+' \u2022 20 numbers, one by one';
  $('ovBalls').innerHTML='';$('ovMine').innerHTML='';$('ovBig').textContent='';$('drawOvl').hidden=false;
  const order=rec.order||rec.nums,gap=2500;let i=0;
  const step=()=>{
    if(i<order.length){
      const n=order[i++];$('ovBig').textContent=n;$('ovBig').classList.remove('pop');void $('ovBig').offsetWidth;$('ovBig').classList.add('pop');
      const b=document.createElement('div');b.className='ball pop';b.textContent=n;$('ovBalls').appendChild(b);
      $('ovTime').textContent=hms(rec.at)+' \u2022 number '+i+' of '+order.length;
      revealTimer=setTimeout(step,gap);return}
    $('ovBig').textContent='';$('ovTime').textContent=hms(rec.at)+' \u2022 all 20 numbers, in order';
    $('ovBalls').innerHTML=rec.nums.map(n=>'<div class="ball">'+n+'</div>').join('');
    const mine=Object.values(S.tickets).filter(t=>t.no===rec.no),w=mine.filter(t=>rec.winners&&rec.winners[t.serial]);
    $('ovMine').innerHTML=w.length?'<div class="winbox">WINNER on this terminal<br>'+w.length+' ticket'+(w.length>1?'s':'')+' &bull; scan the ticket to confirm before paying</div>':
      '<div class="nowin">'+(mine.length?mine.length+' ticket'+(mine.length>1?'s':'')+' from this terminal. No winner.':'No tickets from this terminal in this draw.')+'</div>';
    ovTimer=setTimeout(()=>{$('drawOvl').hidden=true;S.revealing=false;if(w.length)toast('WINNER on this terminal: '+w.length+' ticket'+(w.length>1?'s':'')+'. Scan the ticket to confirm before paying.')},w.length?7000:5000);
  };
  revealTimer=setTimeout(step,600);
}
$('ovClose').onclick=()=>{clearTimeout(revealTimer);clearTimeout(ovTimer);$('drawOvl').hidden=true;S.revealing=false};
$('ovPrint').onclick=()=>{if(S.lastDraw){clearTimeout(ovTimer);$('drawOvl').hidden=true;S.revealing=false;printSlip(pResult(S.lastDraw),false)}};

/* ---- results ---- */
function renderResults(){
  const r=S.lastDraw;
  if(!r){$('lastCard').innerHTML='<h2>Latest draw</h2><div class="empty">No draw yet in the last 24 hours.</div>';$('hist').innerHTML='<div class="empty">No draws yet.</div>';return}
  const set=new Set(r.nums);
  $('lastCard').innerHTML='<h2>Latest draw &bull; #'+dayDraw(r.no)+'</h2><div style="text-align:center;color:var(--mute);font-weight:700;font-size:13px">'+dmy(r.at)+' '+hms(r.at)+'</div>'+
    '<div class="balls">'+r.nums.map(n=>'<div class="ball">'+n+'</div>').join('')+'</div>'+
    '<div class="mini">'+Array.from({length:POOL},(_,i)=>'<span class="'+(set.has(i+1)?'hit':'')+'">'+(i+1)+'</span>').join('')+'</div>'+
    '<button class="btn alt wide" id="prRes" type="button" style="margin-top:10px">Print this result</button>';
  $('prRes').onclick=()=>printSlip(pResult(r),false);
  $('hist').innerHTML='<table class="hist">'+drawList().slice(0,20).map(d=>'<tr><td style="width:62px"><b>#'+dayDraw(d.no)+'</b><br><span style="color:var(--mute);font-size:11px">'+hms(d.at)+'</span></td><td class="nums">'+d.nums.map(n=>pad(n)).join(' ')+'</td><td style="text-align:right;width:70px"><span class="pill '+(d.winLines?'w':'l')+'">'+(d.winLines?d.winLines+' won':'no win')+'</span></td></tr>').join('')+'</table>';
}

/* ---- tickets, scan / confirm / pay ---- */
function evalTicket(t,dr){
  const d=dr||S.draws[t.no];
  if(!d||d.status!=='done')return{state:'pending',lines:t.lines.map(l=>({p:l.p,s:l.s,hits:0,win:false,pay:0}))};
  const set=new Set(d.nums),f=d.f||1,w=d.winners&&d.winners[t.serial];
  const lines=t.lines.map(l=>{const hits=l.p.filter(n=>set.has(n)).length;const win=hits===PICKS;return{p:l.p,s:l.s,hits,win,pay:win?Math.floor(l.s*MULT*f):0}});
  return{state:w?'won':'lost',pay:w?w.p:0,lines,capped:!!d.capped};
}
function pillFor(t){
  const e=evalTicket(t);
  return e.state==='won'?(S.pays[t.serial]?'<span class="pill l">Paid '+money(e.pay)+'</span>':'<span class="pill w">WON '+money(e.pay)+'</span>'):e.state==='lost'?'<span class="pill l">Lost</span>':'<span class="pill p">Waiting</span>';
}
function renderTickets(){
  const mine=Object.values(S.tickets).sort((a,b)=>b.at-a.at).slice(0,30);
  $('tkList').innerHTML=mine.length?mine.map(t=>{const e=evalTicket(t);return '<div class="tk"><div><b>'+t.lines.length+' line'+(t.lines.length>1?'s':'')+' &bull; '+money(t.total)+'</b><small>Draw #'+dayDraw(t.no)+' &bull; '+t.serial+'</small></div><div class="rt">'+pillFor(t)+'<br>'+(e.state==='won'&&!S.pays[t.serial]?'<button class="chip" type="button" data-pay="'+t.serial+'" style="margin:4px 4px 0 0;padding:4px 10px;background:var(--good);color:#052e16">Scan &amp; pay '+money(e.pay)+'</button>':'')+'<button class="chip" type="button" data-s="'+t.serial+'" style="margin-top:4px;padding:4px 10px">Reprint</button></div></div>'}).join(''):'<div class="empty">No tickets yet. Go to Play and issue one.</div>';
  $('tkList').querySelectorAll('button[data-s]').forEach(b=>b.onclick=()=>{const t=S.tickets[b.dataset.s];if(t)reprint(t)});
  $('tkList').querySelectorAll('button[data-pay]').forEach(b=>b.onclick=()=>{checkTicket(b.dataset.pay);$('chkIn').scrollIntoView({behavior:'smooth',block:'center'})});
}
function reprint(t){
  if(Date.now()-((t.savedAt&&t.savedAt.toMillis)?t.savedAt.toMillis():t.at-CYCLE)>10*60*1000&&now()>t.at){toast('Reprint time is over for a ticket whose draw is done.');return}
  printSlip(pTicket(t).replace('BCL LUCKY 50</div>','BCL LUCKY 50</div><div style="font-weight:900;font-size:13px;border:2px solid #000;display:inline-block;padding:0 6px">RE-PRINT (COPY)</div>'),false);
}
const lineHtml=(l,e)=>e.lines.map((x,i)=>'<br>'+(i+1)+'. <b>'+x.p.map(n=>pad(n)).join(' ')+'</b> &bull; '+money(x.s)+' '+(x.win?'<b style="color:var(--good)">WON '+money(x.pay)+'</b>':e.state==='lost'?'<span style="color:var(--mute)">matched '+x.hits+'</span>':'')).join('');
async function checkTicket(raw){
  const q=(raw||$('chkIn').value).trim().toUpperCase();$('chkIn').value=q;
  const box=$('found');
  if(!q){box.innerHTML='<div class="chk wait">Scan the barcode on the ticket, or type the serial.</div>';return}
  box.innerHTML='<div class="chk wait">Checking...</div>';
  let t,dr,pay;
  try{
    const g=await withTimeout(col('tickets').doc(q).get(FROM_SERVER),12000);
    if(!g.exists){box.innerHTML='<div class="chk no">NO SUCH TICKET<br><span style="font-weight:600">Not found. It may be older than 24 hours, or the serial is wrong. Do not pay.</span></div>';return}
    t=g.data();
    const ds=await withTimeout(col('draws').doc(String(t.no)).get(FROM_SERVER),12000);dr=ds.exists?ds.data():null;
    const ps=await withTimeout(col('pay').doc(q).get(FROM_SERVER),12000);pay=ps.exists?ps.data():null;
  }catch(e){box.innerHTML='<div class="chk no">CANNOT CHECK<br><span style="font-weight:600">'+(e&&e.message==='timeout'?'Slow or no internet.':'Error: '+esc((e&&(e.code||e.message))||''))+' Do not pay yet. Try again.</span></div>';return}
  const e=evalTicket(t,dr),hd='<span style="font-size:12px;color:var(--mute)">'+t.serial+' &bull; Draw #'+dayDraw(t.no)+' &bull; sold by '+esc(t.agent)+'</span>',ln=lineHtml(null,e);
  if(e.state==='pending'){box.innerHTML='<div class="chk wait">'+(now()<t.at?'DRAW NOT DONE YET':'RESULT NOT READY YET')+'<br>'+hd+'<br>Draw at '+hms(t.at)+'.'+ln+'</div>';return}
  if(e.state==='lost'){box.innerHTML='<div class="chk no">NOT A WINNER<br>'+hd+ln+'</div>';return}
  if(pay){box.innerHTML='<div class="chk no">ALREADY PAID<br>'+hd+'<br>'+money(pay.amount)+' was paid by '+esc(pay.by||t.agent)+(pay.paidAt&&pay.paidAt.toMillis?' at '+hms(pay.paidAt.toMillis()):'')+'. Do not pay again.'+ln+'</div>';return}
  if(ROLE!=='admin'&&t.agent!==ME){box.innerHTML='<div class="chk no">SOLD BY ANOTHER AGENT<br>'+hd+'<br>Winner. It must be paid by '+esc(t.agent)+', so that weekly accounts stay correct.'+ln+'</div>';return}
  box.innerHTML='<div class="chk ok">CONFIRMED WINNER<div class="amt">'+money(e.pay)+'</div>'+hd+ln+(e.capped?'<br><span style="color:var(--gold)">Payout was reduced because this draw reached the payout limit.</span>':'')+
    '<button class="btn main wide" id="chkPay" type="button" style="margin-top:10px">CONFIRM &amp; PAY '+money(e.pay)+'</button></div>';
  $('chkPay').onclick=()=>payTicket(t,dr,e.pay);
}
async function payTicket(t,dr,amount){
  const w=dr&&dr.winners&&dr.winners[t.serial];
  if(!w||w.p!==amount){alert('Amount does not match the draw record. Do not pay.');return}
  const btn=$('chkPay');if(btn){btn.disabled=true;btn.textContent='SAVING...'}
  const day=dayKey(t.at),pr=col('pay').doc(t.serial),sr=col('sum').doc(day+'_'+t.agent);
  try{
    await withTimeout(db.runTransaction(async tx=>{
      const ex=await tx.get(pr);if(ex.exists)throw Object.assign(new Error('paid'),{code:'already-paid'});
      tx.set(pr,fx({serial:t.serial,agent:t.agent,no:t.no,amount,day,at:t.at,by:ME,paidAt:srvTs(),expireAt:TSt.fromMillis(t.at+KEEP_MS)}));
      tx.update(sr,fx({paid:FV.increment(amount),paySerial:t.serial}));
    }),15000);
  }catch(e){
    if(e&&e.code==='already-paid'){checkTicket(t.serial);return}
    alert(e&&e.message==='timeout'?'Not confirmed. Check the ticket again before paying anyone.':'Could not save the payment ('+((e&&(e.code||e.message))||'error')+'). Do NOT pay. Check internet and try again.');
    checkTicket(t.serial);return;
  }
  toast('Paid '+money(amount)+'. Ticket closed.');
  S.pays[t.serial]={serial:t.serial,agent:t.agent,amount,by:ME};
  delete S.sums[day+'_'+t.agent];
  checkTicket(t.serial);paintAll();
  printSlip(pPaid(t,amount),true);
}
$('chkBtn').onclick=()=>checkTicket();
$('chkIn').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();checkTicket()}});
/* camera scan */
let scanStream=null,scanTimer=null;
function stopScan(){clearInterval(scanTimer);if(scanStream)scanStream.getTracks().forEach(x=>x.stop());scanStream=null;$('scanVideo').style.display='none'}
function loadZX(){return new Promise((ok,no)=>{if(window.ZXing)return ok();const x=document.createElement('script');x.src='https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js';x.onload=ok;x.onerror=()=>no(new Error('decoder'));document.head.appendChild(x)})}
$('chkScan').onclick=async()=>{
  if(scanStream){stopScan();return}
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){toast('Camera is not available here. Type the serial or use a barcode scanner.');return}
  try{scanStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}}})}catch(e){stopScan();toast('Camera not allowed. Type the serial instead.');return}
  const v=$('scanVideo');v.srcObject=scanStream;v.style.display='block';try{await v.play()}catch(e){}
  const found=c=>{stopScan();checkTicket(String(c).trim().toUpperCase())};
  if('BarcodeDetector' in window){const det=new BarcodeDetector({formats:['code_128','qr_code']});scanTimer=setInterval(async()=>{try{const b=await det.detect(v);if(b.length)found(b[0].rawValue)}catch(e){}},400);return}
  try{await loadZX()}catch(e){stopScan();toast('No decoder here. Type the serial.');return}
  const rd=new ZXing.MultiFormatReader();rd.setHints(new Map([[ZXing.DecodeHintType.POSSIBLE_FORMATS,[ZXing.BarcodeFormat.CODE_128,ZXing.BarcodeFormat.QR_CODE]],[ZXing.DecodeHintType.TRY_HARDER,true]]));const cv=document.createElement('canvas');
  scanTimer=setInterval(()=>{try{if(!v.videoWidth)return;cv.width=v.videoWidth;cv.height=v.videoHeight;cv.getContext('2d').drawImage(v,0,0);const res=rd.decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(cv))));if(res)found(res.getText())}catch(e){}},350);
};

/* ---- daily records and weekly statement ---- */
function aggr(fromK,toK,agent){
  const out={tickets:0,lines:0,sales:0,winLines:0,winnings:0,paid:0,expired:0};
  for(const r of Object.values(S.sums)){if(r.day<fromK||r.day>toK)continue;if(agent&&r.agent!==agent)continue;for(const f in out)out[f]+=(r[f]||0)}
  return out;
}
function weekKeys(off){
  const t=now()+TZ,dow=new Date(t).getUTCDay(),until=(S.limits.weekEnd-dow+7)%7;
  const endMs=Math.floor(t/DAY_MS)*DAY_MS+(until+7*off)*DAY_MS;
  return[6,5,4,3,2,1,0].map(i=>new Date(endMs-i*DAY_MS).toISOString().slice(0,10));
}
async function loadAgentDays(keys,agent){
  await Promise.all(keys.map(k=>col('sum').doc(k+'_'+agent).get().then(s=>{if(s.exists)S.sums[s.id]=s.data()}).catch(()=>{})));
}
function stmtOf(agent,keys){
  const rows=keys.map(k=>{const a=aggr(k,k,agent),d=new Date(k+'T00:00:00Z');return{k,label:DOW[d.getUTCDay()]+' '+k.slice(8,10)+'/'+k.slice(5,7),sales:a.sales,winnings:a.winnings,paid:a.paid,expired:a.expired}});
  let sales=0,winnings=0,paid=0,expired=0;rows.forEach(r=>{sales+=r.sales;winnings+=r.winnings;paid+=r.paid;expired+=r.expired});
  const comm=Math.round(sales*COMM);
  return{keys,rows,sales,comm,winnings,paid,expired,waiting:Math.max(0,winnings-paid-expired),owes:sales-comm-paid};
}
function stmtHtml(st){
  return '<div style="font-size:12px;color:var(--mute);font-weight:700;margin-bottom:6px">'+st.keys[0]+' to '+st.keys[6]+'</div>'+
  '<div style="overflow-x:auto"><table class="st2"><tr><th>Day</th><th>Sales</th><th>Winnings</th><th>Paid</th></tr>'+
  st.rows.map(r=>'<tr><td>'+r.label+'</td><td>'+money(r.sales)+'</td><td>'+money(r.winnings)+'</td><td>'+money(r.paid)+'</td></tr>').join('')+
  '<tr class="t"><td>Total</td><td>'+money(st.sales)+'</td><td>'+money(st.winnings)+'</td><td>'+money(st.paid)+'</td></tr></table></div>'+
  '<div class="fine" style="margin-top:8px">Commission 15%: <b>'+money(st.comm)+'</b>'+(st.waiting?' &bull; Winners not paid yet: '+money(st.waiting)+' (not deducted)':'')+(st.expired?' &bull; Expired unclaimed: '+money(st.expired):'')+'</div>'+
  '<div class="owe"><span>Agent pays company</span><b>'+money(st.owes)+'</b></div>';
}
async function renderMyStmt(){
  const keys=weekKeys(+$('myWeek').value);
  await loadAgentDays(keys,ME);
  $('myStmt').innerHTML=stmtHtml(stmtOf(ME,keys));
}
$('myWeek').onchange=renderMyStmt;
$('myPrint').onclick=async()=>{const keys=weekKeys(+$('myWeek').value);await loadAgentDays(keys,ME);printSlip(pStmt(ME,stmtOf(ME,keys)),false)};

/* ---- admin (only the Master Admin) ---- */
const agentCodes=()=>{const s=new Set([ME]);try{B.agents().forEach(a=>s.add(a.code))}catch(e){}Object.values(S.sums).forEach(r=>s.add(r.agent));return[...s].sort()};
function rangeKeys(){
  const v=$('rng').value;
  if(v==='today'){const k=dayKey(now());return[k,k]}
  if(v==='week'){const k=weekKeys(0);return[k[0],k[6]]}
  if(v==='last'){const k=weekKeys(-1);return[k[0],k[6]]}
  return[dayKey(now()-KEEP_DAYS*DAY_MS),dayKey(now())];
}
function paintEng(){
  if(ROLE!=='admin')return;
  const age=Math.round((Date.now()-S.hbChange)/1000);
  $('eng').innerHTML='Status: <b style="color:'+(S.engErr?'var(--bad)':'var(--good)')+'">'+(S.engErr?'ERROR '+esc(S.engErr):'RUNNING on this device')+'</b><br>Last draw made: #'+(S.lastDone!=null?dayDraw(S.lastDone):'none yet')+'<br>Next draw: #'+dayDraw(Math.floor(now()/CYCLE)+1)+' at '+hms((Math.floor(now()/CYCLE)+1)*CYCLE)+(ENG.msg?'<br><span style="color:var(--mute);font-weight:600">'+esc(ENG.msg)+'</span>':'');
}
function renderRisk(){
  const e=S.exp,keep=e?e.sales*(1-COMM):0,w=[],no=Math.floor(now()/CYCLE)+1;
  if(!e||!e.sales)w.push('<div class="warn g">No sales yet in draw #'+dayDraw(no)+'.</div>');
  else{
    e.top.forEach(([k,st])=>{
      const pay=st*MULT,nm=k.split('-').map(Number).map(n=>pad(n)).join(' ');
      if(pay>keep)w.push('<div class="warn a">'+nm+' has '+money(st)+'. If it hits, you pay '+money(pay)+', more than this draw keeps after commission ('+money(keep)+').</div>');
      else if(st>=S.limits.same)w.push('<div class="warn r">'+nm+' has '+money(st)+' in total. If it hits, you pay '+money(pay)+'.</div>');
    });
    if(!w.length)w.push('<div class="warn g">No warning. Highest single number set: '+money(e.top[0][1])+' (pays '+money(e.top[0][1]*MULT)+' if it hits).</div>');
  }
  $('risk').innerHTML='<div style="font-size:13px;font-weight:800;color:var(--mute);margin-bottom:8px">Draw #'+dayDraw(no)+' &bull; '+(e?e.tickets:0)+' tickets &bull; '+(e?e.lines:0)+' lines &bull; sales '+money(e?e.sales:0)+' &bull; expected payout '+money((e?e.sales:0)*P_WIN*MULT)+'</div>'+w.join('');
}
function watchExposure(){
  if(ROLE!=='admin')return;
  const no=Math.floor(now()/CYCLE)+1;
  if(S.tab!=='admin'){if(S.expUnsub){S.expUnsub();S.expUnsub=null;S.expNo=null}return}
  if(S.expNo===no)return;
  if(S.expUnsub)S.expUnsub();
  S.expNo=no;S.exp=null;
  S.expUnsub=col('tickets').where('no','==',no).onSnapshot(q=>{
    const m=new Map();let sales=0,lines=0,tickets=0;
    q.forEach(d=>{const t=d.data();tickets++;(t.lines||[]).forEach(l=>{if(!Array.isArray(l.p))return;lines++;sales+=l.s||0;const k=keyOf(l.p);m.set(k,(m.get(k)||0)+(l.s||0))})});
    S.exp={tickets,lines,sales,top:[...m.entries()].sort((a,b)=>b[1]-a[1]).slice(0,4)};
    if(S.tab==='admin')renderRisk();
  },()=>{});
}
let admBusy=false;
async function renderAdmin(){
  if(ROLE!=='admin'||admBusy)return;
  admBusy=true;
  try{
    paintEng();watchExposure();renderRisk();
    const[f,t]=rangeKeys();
    try{const q=await col('sum').where('day','>=',f).where('day','<=',t).get();q.forEach(d=>{S.sums[d.id]=d.data()})}catch(e){}
    const a=aggr(f,t),comm=Math.round(a.sales*COMM),keep=a.sales-comm-a.winnings;
    $('kpis').innerHTML=
     '<div class="kpi k1"><small>SALES</small><b>'+money(a.sales)+'</b></div><div class="kpi k2"><small>AGENT COMMISSION 15%</small><b>'+money(comm)+'</b></div>'+
     '<div class="kpi k3"><small>WINNINGS</small><b>'+money(a.winnings)+'</b></div><div class="kpi k4"><small>WINNING LINES</small><b>'+a.winLines+'</b></div>'+
     '<div class="kpi k5"><small>COMPANY KEEPS &bull; '+(a.sales?(100*keep/a.sales).toFixed(1):'0.0')+'% OF SALES (TARGET ABOUT 50%)</small><b>'+money(keep)+'</b></div>';
    $('waiting').textContent=a.lines+' lines in '+a.tickets+' tickets. Long run: players get back '+(100*P_WIN*MULT).toFixed(1)+'%, agents 15%, company '+(100*(1-COMM-P_WIN*MULT)).toFixed(1)+'%.';
    const codes=agentCodes();
    $('agTbl').innerHTML='<tr><th>Agent</th><th>Sales</th><th>Comm.</th><th>Paid</th><th>Owes</th></tr>'+codes.map(g=>{const r=aggr(f,t,g),c=Math.round(r.sales*COMM);return '<tr><td>'+esc(g)+'</td><td>'+money(r.sales)+'</td><td>'+money(c)+'</td><td>'+money(r.paid)+'</td><td>'+money(r.sales-c-r.paid)+'</td></tr>'}).join('')+'<tr><td colspan="5" style="text-align:left;color:var(--mute);font-size:11px;white-space:normal">Owes = sales minus commission minus winners the agent paid.</td></tr>';
    const cur=$('stAgent').value;$('stAgent').innerHTML=codes.map(c=>'<option value="'+esc(c)+'">'+esc(c)+'</option>').join('');if(cur&&codes.includes(cur))$('stAgent').value=cur;
    $('stEnd').value=String(S.limits.weekEnd||0);
    await renderStOut();
    $('stored').innerHTML='Draws stored now: '+drawList().length+'<br>Daily agent summaries loaded: '+Object.keys(S.sums).length+' (kept '+KEEP_DAYS+' days)';
  }finally{admBusy=false}
}
async function renderStOut(){const ag=$('stAgent').value||ME,keys=weekKeys(+$('stWeek').value);await loadAgentDays(keys,ag);$('stOut').innerHTML=stmtHtml(stmtOf(ag,keys))}
$('stAgent').onchange=renderStOut;$('stWeek').onchange=renderStOut;$('rng').onchange=renderAdmin;
$('stEnd').onchange=async()=>{S.limits.weekEnd=+$('stEnd').value;try{await col('state').doc('limits').set(fx({weekEnd:S.limits.weekEnd}),MERGE);toast('Week end day saved.')}catch(e){toast('Could not save.')}renderAdmin();renderMyStmt()};
$('stPrint').onclick=async()=>{const ag=$('stAgent').value||ME,keys=weekKeys(+$('stWeek').value);await loadAgentDays(keys,ag);printSlip(pStmt(ag,stmtOf(ag,keys)),false)};
function paintLimits(){$('limSame').value=S.limits.same;$('limCap').value=S.limits.cap}
$('limSave').onclick=async()=>{
  const a=Math.round(+$('limSame').value),b=Math.round(+$('limCap').value);
  if(!(a>=100)||!(b>=5000)){toast('Same-numbers limit must be at least ₦100 and payout limit at least ₦5,000.');return}
  try{await col('state').doc('limits').set(fx({same:a,cap:b}),MERGE);S.limits.same=a;S.limits.cap=b;toast('Limits saved.')}catch(e){toast('Could not save limits.')}
};

/* ---- the draw engine: runs only on the admin device ---- */
const ENG={running:false,lastHb:0,lastClean:0,msg:''};
function validTicket(t,n){
  if(!t||typeof t.agent!=='string'||!t.agent||t.no!==n||t.at!==n*CYCLE||!Array.isArray(t.lines)||t.lines.length<1||t.lines.length>MAX_LINES)return null;
  const lines=[];const seen=new Set();let total=0;
  for(const l of t.lines){
    if(!l||!Array.isArray(l.p)||l.p.length!==PICKS||!STAKES.includes(l.s))return null;
    if(!l.p.every(x=>Number.isInteger(x)&&x>=1&&x<=POOL)||new Set(l.p).size!==PICKS)return null;
    const k=keyOf(l.p);if(seen.has(k))return null;seen.add(k);
    lines.push({p:l.p,s:l.s});total+=l.s;
  }
  return{serial:t.serial,agent:t.agent,lines,total};
}
async function settle(n,nums){
  const at=n*CYCLE,day=dayKey(at),set=new Set(nums);
  const qs=await col('tickets').where('no','==',n).get();
  const tk=[];let raw=0;
  qs.forEach(doc=>{const v=validTicket(doc.data(),n);if(!v)return;v.lines.forEach(l=>{l.win=l.p.every(x=>set.has(x));if(l.win)raw+=l.s*MULT});tk.push(v)});
  const cap=S.limits.cap,f=raw>cap?cap/raw:1,capped=f<1;
  const winners={},per={};let sales=0,lineCount=0,winLines=0,winnings=0;
  tk.forEach(t=>{
    let pay=0,wl=0;t.lines.forEach(l=>{if(l.win){pay+=Math.floor(l.s*MULT*f);wl++}});
    if(pay>0)winners[t.serial]={a:t.agent,p:pay};
    const r=per[t.agent]||(per[t.agent]={tickets:0,lines:0,sales:0,winLines:0,winnings:0});
    r.tickets++;r.lines+=t.lines.length;r.sales+=t.total;r.winLines+=wl;r.winnings+=pay;
    sales+=t.total;lineCount+=t.lines.length;winLines+=wl;winnings+=pay;
  });
  const sumOps=Object.keys(per).map(a=>{const r=per[a];return{ref:col('sum').doc(day+'_'+a),data:{day,agent:a,tickets:FV.increment(r.tickets),lines:FV.increment(r.lines),sales:FV.increment(r.sales),winLines:FV.increment(r.winLines),winnings:FV.increment(r.winnings),paid:FV.increment(0),expired:FV.increment(0),expireAt:TSt.fromMillis(at+KEEP_DAYS*DAY_MS)}}});
  for(let i=0;i<sumOps.length;i+=400){
    const last=i+400>=sumOps.length,b=db.batch();
    sumOps.slice(i,i+400).forEach(o=>b.set(o.ref,fx(o.data),MERGE));
    if(last){
      b.update(col('draws').doc(String(n)),fx({status:'done',tickets:tk.length,lines:lineCount,sales,winLines,winnings,capped,f,winners,doneAt:srvTs()}));
      b.set(col('state').doc('engine'),fx({lastDone:n}),MERGE);
    }
    await b.commit();
  }
  if(!sumOps.length){
    const b=db.batch();
    b.update(col('draws').doc(String(n)),fx({status:'done',tickets:0,lines:0,sales:0,winLines:0,winnings:0,capped:false,f:1,winners:{},doneAt:srvTs()}));
    b.set(col('state').doc('engine'),fx({lastDone:n}),MERGE);
    await b.commit();
  }
}
async function settleSlot(n){
  const at=n*CYCLE,ref=col('draws').doc(String(n));
  const res=await db.runTransaction(async tx=>{
    const s=await tx.get(ref);
    if(s.exists){
      const d=s.data();
      if(d.status==='done')return{done:true};
      if(d.claimBy!==ME&&Date.now()-(d.claimAtLocal||0)<60000)return{skip:true};
      return{nums:d.nums};
    }
    /* the 20 numbers are drawn FIRST; tickets are only read after this is saved */
    const order=sample(DRAWN,true),nums=order.slice().sort((a,b)=>a-b);
    tx.set(ref,fx({no:n,at,nums,order,status:'drawing',claimBy:ME,claimAtLocal:Date.now(),expireAt:TSt.fromMillis(at+KEEP_MS)}));
    return{nums};
  });
  if(res.skip)return false;
  if(res.done){await col('state').doc('engine').set(fx({lastDone:n}),MERGE);return true}
  await settle(n,res.nums);
  S.lastDone=n;
  return true;
}
async function cleanup(){
  const cut=now()-LIFE;let nt=0,nd=0;
  for(;;){
    const q=await col('tickets').where('at','<',cut).limit(400).get();if(q.empty)break;
    const b=db.batch();q.forEach(d=>b.delete(d.ref));await b.commit();nt+=q.size;if(q.size<400)break;
  }
  const dq=await col('draws').where('at','<',cut).limit(60).get();
  for(const doc of dq.docs){
    const d=doc.data(),b=db.batch();
    if(d.status==='done'&&d.winners){
      const day=dayKey(d.at),exp={};
      for(const serial of Object.keys(d.winners)){const w=d.winners[serial];const p=await col('pay').doc(serial).get();if(!p.exists)exp[w.a]=(exp[w.a]||0)+w.p}
      Object.keys(exp).forEach(a=>b.set(col('sum').doc(day+'_'+a),fx({expired:FV.increment(exp[a])}),MERGE));
    }
    const pq=await col('pay').where('no','==',d.no).get();pq.forEach(x=>b.delete(x.ref));
    b.delete(doc.ref);await b.commit();nd++;
  }
  const oq=await col('pay').where('at','<',cut).limit(200).get();
  if(!oq.empty){const b=db.batch();oq.forEach(x=>b.delete(x.ref));await b.commit()}
  const cd=dayKey(now()-KEEP_DAYS*DAY_MS);
  for(;;){
    const q=await col('sum').where('day','<',cd).limit(400).get();if(q.empty)break;
    const b=db.batch();q.forEach(d=>b.delete(d.ref));await b.commit();if(q.size<400)break;
  }
  ENG.msg='Cleanup '+hms(now())+': '+nt+' tickets, '+nd+' draws removed.';
}
async function engineStep(){
  if(ROLE!=='admin'||ENG.running||!S.engSeen)return;
  ENG.running=true;
  try{
    if(Date.now()-ENG.lastHb>15000){await col('state').doc('engine').set(fx({hb:srvTs(),by:ME}),MERGE);ENG.lastHb=Date.now()}
    const due=Math.floor((now()-DRAW_DELAY)/CYCLE);
    const from=S.lastDone==null?due:Math.max(S.lastDone+1,due-239);
    for(let n=from;n<=due;n++){if(!(await settleSlot(n)))break}
    if(Date.now()-ENG.lastClean>600000){ENG.lastClean=Date.now();await cleanup()}
    S.engErr='';
  }catch(e){S.engErr=(e&&(e.code||e.message))||'error';ENG.msg='Problem: '+S.engErr+' - '+String((e&&e.message)||'').slice(0,160)+'. It tries again by itself.'}
  ENG.running=false;
}
if(ROLE==='admin')setInterval(engineStep,1000);

/* ---- tabs, toast ---- */
function paintAll(){renderResults();renderTickets();if(S.tab==='tickets')renderMyStmt()}
function goTab(name){
  S.tab=name;
  document.querySelectorAll('.tabs button').forEach(x=>x.classList.toggle('on',x.dataset.t===name));
  ['play','results','tickets','admin'].forEach(n=>{$('v-'+n).hidden=n!==name});
  if(name==='results')renderResults();
  if(name==='tickets'){renderTickets();renderMyStmt()}
  if(name==='admin'){paintLimits();renderAdmin()}
  watchExposure();
  window.scrollTo(0,0);
}
document.querySelectorAll('.tabs button').forEach(b=>b.onclick=()=>goTab(b.dataset.t));
let toastTimer=null;
function toast(m){let t=document.querySelector('.toast');if(!t){t=document.createElement('div');t.className='toast';t.setAttribute('role','status');document.body.appendChild(t)}t.textContent=m;t.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{t.hidden=true},3600)}
setInterval(()=>{if(S.tab==='admin')renderAdmin()},30000);
paintSel();renderLines();tick();paintLimits();
window.__L50={showDraw,S,status,evalTicket,settle,settleSlot,cleanup,engineStep,weekKeys,stmtOf,aggr,dayDraw,dayKey,validTicket,ENG,checkTicket};

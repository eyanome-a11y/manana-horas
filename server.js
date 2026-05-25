require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const crypto = require('crypto');

const app = express();
app.use(express.json());

const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const DASHBOARD_TOKEN = process.env.DASHBOARD_TOKEN || 'manana-admin-2024';

function uid() { return crypto.randomBytes(6).toString('hex'); }

async function initDB() {
  await pool.query(`CREATE TABLE IF NOT EXISTS employees (
    id SERIAL PRIMARY KEY, name TEXT NOT NULL, token TEXT UNIQUE NOT NULL,
    active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS punches (
    id SERIAL PRIMARY KEY, employee_id INTEGER REFERENCES employees(id),
    type TEXT NOT NULL, punched_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  const { rows } = await pool.query('SELECT COUNT(*) FROM employees');
  if (parseInt(rows[0].count) === 0) {
    for (const name of ['Eizo','Tanya','Sally','Amber']) {
      await pool.query('INSERT INTO employees(name,token) VALUES($1,$2)', [name, uid()]);
    }
    console.log('Employees seeded');
  }
  console.log('DB ready');
}

function getWeekStart() {
  const now = new Date();
  const daysSinceTue = (now.getDay() + 5) % 7;
  const tue = new Date(now);
  tue.setDate(now.getDate() - daysSinceTue);
  tue.setHours(0,0,0,0);
  return tue;
}

// ── API ────────────────────────────────────────────────────────────────────
app.get('/api/employees', async (req, res) => {
  try { res.json((await pool.query('SELECT id,name,token,active FROM employees ORDER BY id')).rows); }
  catch(e) { res.status(500).json({error:e.message}); }
});

app.post('/api/employees', async (req, res) => {
  try {
    const { name } = req.body;
    if (!name || !name.trim()) return res.status(400).json({error:'Name required'});
    const r = await pool.query('INSERT INTO employees(name,token) VALUES($1,$2) RETURNING *', [name.trim(), uid()]);
    res.json(r.rows[0]);
  } catch(e) { res.status(500).json({error:e.message}); }
});

app.patch('/api/employees/:id', async (req, res) => {
  try {
    const r = await pool.query('UPDATE employees SET active=$1 WHERE id=$2 RETURNING *', [req.body.active, req.params.id]);
    res.json(r.rows[0]);
  } catch(e) { res.status(500).json({error:e.message}); }
});

app.post('/api/punch', async (req, res) => {
  try {
    const { token, type } = req.body;
    const emp = (await pool.query('SELECT * FROM employees WHERE token=$1 AND active=true', [token])).rows[0];
    if (!emp) return res.status(404).json({error:'Employee not found'});
    const r = await pool.query('INSERT INTO punches(employee_id,type) VALUES($1,$2) RETURNING *', [emp.id, type]);
    res.json({ punch: r.rows[0], employee: emp });
  } catch(e) { res.status(500).json({error:e.message}); }
});

app.get('/api/punches/:token', async (req, res) => {
  try {
    const emp = (await pool.query('SELECT * FROM employees WHERE token=$1', [req.params.token])).rows[0];
    if (!emp) return res.status(404).json({error:'Not found'});
    const punches = (await pool.query(
      'SELECT * FROM punches WHERE employee_id=$1 AND punched_at>=$2 ORDER BY punched_at',
      [emp.id, getWeekStart()]
    )).rows;
    res.json({ employee: emp, punches });
  } catch(e) { res.status(500).json({error:e.message}); }
});

app.get('/api/dashboard', async (req, res) => {
  try {
    const emps = (await pool.query('SELECT * FROM employees WHERE active=true ORDER BY id')).rows;
    const punches = (await pool.query(
      'SELECT p.*,e.name FROM punches p JOIN employees e ON p.employee_id=e.id WHERE p.punched_at>=$1 ORDER BY p.punched_at',
      [getWeekStart()]
    )).rows;
    res.json({ employees: emps, punches, weekStart: getWeekStart() });
  } catch(e) { res.status(500).json({error:e.message}); }
});

app.delete('/api/punches/:id', async (req, res) => {
  try { await pool.query('DELETE FROM punches WHERE id=$1', [req.params.id]); res.json({ok:true}); }
  catch(e) { res.status(500).json({error:e.message}); }
});

// ── Employee punch page ────────────────────────────────────────────────────
app.get('/clock/:token', (req, res) => {
  const token = req.params.token;
  res.setHeader('Content-Type', 'text/html');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Mañana · Clock</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=DM+Sans:wght@300;400;500;600&display=swap');
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'DM Sans',sans-serif;background:#0f0f0f;color:#f0f0f0;min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:2rem 1rem}
.logo{font-family:'DM Mono',monospace;font-size:11px;letter-spacing:.2em;color:#555;text-transform:uppercase;margin-bottom:3rem;margin-top:1rem}
.name{font-size:32px;font-weight:300;letter-spacing:-.5px;margin-bottom:4px;text-align:center}
.status{font-family:'DM Mono',monospace;font-size:12px;color:#555;margin-bottom:2.5rem;letter-spacing:.05em}
.hours-box{background:#1a1a1a;border:1px solid #2a2a2a;border-radius:16px;padding:20px 28px;margin-bottom:2rem;text-align:center;width:100%;max-width:320px}
.hours-label{font-size:11px;color:#555;text-transform:uppercase;letter-spacing:.08em;margin-bottom:6px;font-family:'DM Mono',monospace}
.hours-val{font-size:42px;font-weight:300;letter-spacing:-1px}
.hours-sub{font-size:11px;color:#555;margin-top:4px;font-family:'DM Mono',monospace}
.btn-grid{display:grid;gap:10px;width:100%;max-width:320px}
.btn{padding:16px;border-radius:12px;font-size:15px;font-weight:500;cursor:pointer;border:none;font-family:'DM Sans',sans-serif;transition:opacity .15s,transform .1s;width:100%}
.btn:active{transform:scale(.97);opacity:.85}
.btn:disabled{opacity:.3;cursor:default}
.btn-in{background:#1D9E75;color:#fff}
.btn-out{background:#E24B4A;color:#fff}
.btn-break{background:#2a2a2a;color:#f0f0f0;border:1px solid #3a3a3a}
.log{width:100%;max-width:320px;margin-top:1.5rem}
.log-title{font-family:'DM Mono',monospace;font-size:10px;color:#444;text-transform:uppercase;letter-spacing:.1em;margin-bottom:10px}
.log-row{display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-top:1px solid #1a1a1a;font-size:13px}
.log-row:first-child{border-top:none}
.log-type{color:#555;font-family:'DM Mono',monospace;font-size:11px}
.toast{position:fixed;top:20px;left:50%;transform:translateX(-50%);background:#1D9E75;color:#fff;padding:10px 22px;border-radius:8px;font-size:14px;font-weight:500;display:none;z-index:100;white-space:nowrap}
</style>
</head>
<body>
<div class="logo">Mañana Kitchen</div>
<div class="name" id="empName">...</div>
<div class="status" id="empStatus">loading...</div>
<div class="hours-box">
  <div class="hours-label">Hours this week</div>
  <div class="hours-val" id="hoursVal">0h</div>
  <div class="hours-sub">Tue – Sun</div>
</div>
<div class="btn-grid">
  <button class="btn btn-in" id="btnIn" onclick="punch('in')">&#9654; Clock In</button>
  <button class="btn btn-break" id="btnBreak" onclick="toggleBreak()">&#9646;&#9646; Start Break</button>
  <button class="btn btn-out" id="btnOut" onclick="punch('out')">&#9632; Clock Out</button>
</div>
<div class="log">
  <div class="log-title">Today's log</div>
  <div id="logList"></div>
</div>
<div class="toast" id="toast"></div>
<script>
var TOKEN = '${token}';
var allPunches = [];

function fmtTime(ts){ return new Date(ts).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'}); }
function fmtHours(mins){
  if(!mins||mins<=0) return '0h';
  var h=Math.floor(mins/60),m=mins%60;
  return h+'h'+(m?' '+m+'m':'');
}
function calcMins(punches){
  var total=0,inTime=null;
  punches.forEach(function(p){
    if(p.type==='in') inTime=new Date(p.punched_at);
    else if((p.type==='break_start'||p.type==='out')&&inTime){total+=new Date(p.punched_at)-inTime;inTime=null;}
    else if(p.type==='break_end') inTime=new Date(p.punched_at);
  });
  if(inTime) total+=Date.now()-inTime;
  return Math.floor(total/60000);
}
function getLastType(punches){ return punches.length ? punches[punches.length-1].type : null; }
function updateUI(punches){
  var last=getLastType(punches);
  var active=last==='in'||last==='break_end';
  var onBreak=last==='break_start';
  document.getElementById('btnIn').disabled=active||onBreak;
  document.getElementById('btnOut').disabled=!active;
  document.getElementById('btnBreak').disabled=!active&&!onBreak;
  document.getElementById('btnBreak').textContent=onBreak?'▶ End Break':'⏸ Start Break';
  var statusMap={in:'Shift active',break_start:'On break',break_end:'Shift active',out:'Shift closed'};
  document.getElementById('empStatus').textContent=last?statusMap[last]:'No records yet';
  document.getElementById('hoursVal').textContent=fmtHours(calcMins(punches));
  var today=new Date().toDateString();
  var todayP=punches.filter(function(p){return new Date(p.punched_at).toDateString()===today;});
  var labels={in:'Clock in',out:'Clock out',break_start:'Break start',break_end:'Break end'};
  document.getElementById('logList').innerHTML=todayP.length
    ?todayP.map(function(p){return '<div class="log-row"><span class="log-type">'+(labels[p.type]||p.type)+'</span><span>'+fmtTime(p.punched_at)+'</span></div>';}).join('')
    :'<div style="color:#444;font-size:12px;padding:8px 0">No records today</div>';
}
function showToast(msg){
  var t=document.getElementById('toast');
  t.textContent=msg;t.style.display='block';
  setTimeout(function(){t.style.display='none';},2000);
}
function load(){
  fetch('/api/punches/'+TOKEN).then(function(r){return r.json();}).then(function(d){
    if(d.error){document.getElementById('empName').textContent='Invalid link';return;}
    document.getElementById('empName').textContent=d.employee.name;
    allPunches=d.punches;
    updateUI(d.punches);
  });
}
function punch(type){
  var msgs={in:'Good shift!',out:'See you soon!',break_start:'Enjoy your break',break_end:'Welcome back!'};
  fetch('/api/punch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:TOKEN,type:type})})
    .then(function(r){return r.json();}).then(function(d){
      if(d.error){alert(d.error);return;}
      showToast(msgs[type]||'Saved');
      load();
    });
}
function toggleBreak(){
  var last=getLastType(allPunches);
  punch(last==='break_start'?'break_end':'break_start');
}
load();
setInterval(load,30000);
</script>
</body>
</html>`);
});

// ── Dashboard ──────────────────────────────────────────────────────────────
app.get('/dashboard/:token', (req, res) => {
  if (req.params.token !== DASHBOARD_TOKEN) return res.status(403).send('<h2>Access denied</h2>');
  res.setHeader('Content-Type', 'text/html');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Mañana · Hours Dashboard</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=DM+Sans:wght@300;400;500;600&display=swap');
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'DM Sans',sans-serif;background:#f6f6f4;color:#1a1a1a;min-height:100vh;padding:1.5rem 1rem 3rem}
.top{display:flex;justify-content:space-between;align-items:flex-start;max-width:900px;margin:0 auto 2rem;flex-wrap:wrap;gap:10px}
.logo{font-family:'DM Mono',monospace;font-size:10px;letter-spacing:.15em;color:#999;text-transform:uppercase}
h1{font-size:22px;font-weight:500;margin-top:2px}
.badge{font-family:'DM Mono',monospace;font-size:11px;background:#fff;border:1px solid rgba(0,0,0,.1);border-radius:6px;padding:4px 10px;color:#666}
.wrap{max-width:900px;margin:0 auto}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-bottom:1.5rem}
.card{background:#fff;border:1px solid rgba(0,0,0,.1);border-radius:14px;padding:16px 20px}
.card-name{font-size:16px;font-weight:500;margin-bottom:2px}
.card-hours{font-size:30px;font-weight:300;letter-spacing:-.5px;margin:4px 0}
.card-status{font-family:'DM Mono',monospace;font-size:10px;text-transform:uppercase;letter-spacing:.06em}
.s-active{color:#1D9E75}.s-break{color:#E5A000}.s-closed{color:#aaa}
.card-link{font-family:'DM Mono',monospace;font-size:10px;color:#bbb;margin-top:10px;cursor:pointer;word-break:break-all;padding:6px 8px;background:#f6f6f4;border-radius:6px;display:block}
.card-link:hover{color:#666;background:#eee}
.section-title{font-family:'DM Mono',monospace;font-size:10px;color:#999;text-transform:uppercase;letter-spacing:.1em;margin-bottom:10px}
.add-row{background:#fff;border:1px solid rgba(0,0,0,.1);border-radius:12px;padding:14px 18px;margin-bottom:1.5rem;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.add-row input{flex:1;min-width:160px;font-size:14px;padding:8px 12px;border:1px solid rgba(0,0,0,.15);border-radius:8px;font-family:inherit;outline:none}
.add-row input:focus{border-color:#1a1a1a}
.btn{padding:9px 20px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;border:none;background:#1a1a1a;color:#fff;font-family:inherit}
.btn:hover{opacity:.85}
.tbl{width:100%;border-collapse:collapse;background:#fff;border-radius:12px;overflow:hidden;border:1px solid rgba(0,0,0,.08);font-size:13px;margin-bottom:1.5rem}
.tbl th{background:#f6f6f4;font-size:10px;font-weight:600;color:#999;text-transform:uppercase;letter-spacing:.06em;padding:8px 14px;text-align:left}
.tbl td{padding:10px 14px;border-top:1px solid rgba(0,0,0,.05)}
.tbl tr:hover td{background:#fafafa}
.tbadge{font-family:'DM Mono',monospace;font-size:10px;padding:2px 8px;border-radius:4px;font-weight:600}
.t-in{background:#EAF3DE;color:#3B6D11}.t-out{background:#F8D7DA;color:#A32D2D}
.t-bs{background:#FFF3CD;color:#854F0B}.t-be{background:#E6F1FB;color:#0C447C}
.del{background:transparent;border:1px solid rgba(0,0,0,.1);border-radius:5px;cursor:pointer;color:#ccc;padding:2px 7px;font-size:12px}
.del:hover{color:#E24B4A;border-color:#E24B4A}
.msg{color:#aaa;text-align:center;padding:1.5rem;font-size:13px}
</style>
</head>
<body>
<div class="top wrap">
  <div><div class="logo">Mañana Kitchen</div><h1>Hours Dashboard</h1></div>
  <span class="badge" id="weekBadge">Week</span>
</div>
<div class="wrap">
  <div class="cards" id="empCards"></div>
  <div class="section-title">Add employee</div>
  <div class="add-row">
    <input id="newName" placeholder="Employee name" onkeydown="if(event.key==='Enter')addEmp()">
    <button class="btn" onclick="addEmp()">+ Add</button>
  </div>
  <div class="section-title">This week's records</div>
  <table class="tbl">
    <thead><tr><th>Employee</th><th>Type</th><th>Time</th><th>Date</th><th></th></tr></thead>
    <tbody id="logBody"></tbody>
  </table>
</div>
<script>
var BASE=window.location.origin;
function fmtH(m){if(!m||m<=0)return'0h';var h=Math.floor(m/60),mn=m%60;return h+'h'+(mn?' '+mn+'m':'');}
function fmtTime(ts){return new Date(ts).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});}
function fmtDate(ts){return new Date(ts).toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'});}
function calcMins(punches,eid){
  var eps=punches.filter(function(p){return p.employee_id===eid;}),total=0,inT=null;
  eps.forEach(function(p){
    if(p.type==='in')inT=new Date(p.punched_at);
    else if((p.type==='break_start'||p.type==='out')&&inT){total+=new Date(p.punched_at)-inT;inT=null;}
    else if(p.type==='break_end')inT=new Date(p.punched_at);
  });
  if(inT)total+=Date.now()-inT;
  return Math.floor(total/60000);
}
function getStatus(punches,eid){
  var eps=punches.filter(function(p){return p.employee_id===eid;});
  if(!eps.length)return{t:'No records',c:'s-closed'};
  var last=eps[eps.length-1].type;
  if(last==='in'||last==='break_end')return{t:'Active',c:'s-active'};
  if(last==='break_start')return{t:'On break',c:'s-break'};
  return{t:'Clocked out',c:'s-closed'};
}
function load(){
  fetch('/api/dashboard').then(function(r){return r.json();}).then(function(d){
    var ws=new Date(d.weekStart);
    document.getElementById('weekBadge').textContent='Week from '+ws.toLocaleDateString('en-GB',{day:'numeric',month:'short'});
    document.getElementById('empCards').innerHTML=d.employees.map(function(e){
      var mins=calcMins(d.punches,e.id),st=getStatus(d.punches,e.id);
      var link=BASE+'/clock/'+e.token;
      return '<div class="card">'+
        '<div class="card-name">'+e.name+'</div>'+
        '<div class="card-hours">'+fmtH(mins)+'</div>'+
        '<div class="card-status '+st.c+'">'+st.t+'</div>'+
        '<a class="card-link" href="'+link+'" target="_blank" title="Open link">&#128279; /clock/'+e.token+'</a>'+
        '</div>';
    }).join('');
    var typeMap={in:'Clock in',out:'Clock out',break_start:'Break start',break_end:'Break end'};
    var clsMap={in:'t-in',out:'t-out',break_start:'t-bs',break_end:'t-be'};
    var rows=d.punches.slice().reverse().map(function(p){
      return '<tr><td>'+p.name+'</td>'+
        '<td><span class="tbadge '+clsMap[p.type]+'">'+typeMap[p.type]+'</span></td>'+
        '<td>'+fmtTime(p.punched_at)+'</td>'+
        '<td>'+fmtDate(p.punched_at)+'</td>'+
        '<td><button class="del" onclick="delP('+p.id+')">✕</button></td></tr>';
    }).join('');
    document.getElementById('logBody').innerHTML=rows||'<tr><td colspan="5" class="msg">No records this week</td></tr>';
  }).catch(function(e){console.error(e);});
}
function addEmp(){
  var name=document.getElementById('newName').value.trim();
  if(!name)return;
  fetch('/api/employees',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:name})})
    .then(function(r){return r.json();})
    .then(function(d){
      if(d.error){alert(d.error);return;}
      document.getElementById('newName').value='';
      load();
    }).catch(function(e){alert('Error: '+e);});
}
function delP(id){
  if(!confirm('Delete this record?'))return;
  fetch('/api/punches/'+id,{method:'DELETE'}).then(load).catch(function(e){alert('Error: '+e);});
}
load();
setInterval(load,15000);
</script>
</body>
</html>`);
});

app.get('/', (req,res) => res.send(`<!DOCTYPE html><html><body style="font-family:sans-serif;background:#0f0f0f;color:#f0f0f0;text-align:center;padding:4rem 1rem">
  <p style="font-size:11px;letter-spacing:.2em;color:#555;text-transform:uppercase;margin-bottom:1rem">Mañana Kitchen</p>
  <h1 style="font-weight:300;font-size:24px">Hours Tracker</h1>
  <p style="color:#555;margin-top:1rem;font-size:13px">Use your personal link to clock in.</p>
</body></html>`));

const PORT = process.env.PORT || 3000;
initDB().then(() => app.listen(PORT, '0.0.0.0', () => console.log('Manana Horas running on ' + PORT)));

require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const crypto = require('crypto');

const app = express();
app.use(express.json());

const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });

function uid() { return crypto.randomBytes(6).toString('hex'); }

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS employees (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      token TEXT UNIQUE NOT NULL,
      active BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS punches (
      id SERIAL PRIMARY KEY,
      employee_id INTEGER REFERENCES employees(id),
      type TEXT NOT NULL, -- 'in', 'out', 'break_start', 'break_end'
      punched_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  // Seed employees if empty
  const { rows } = await pool.query('SELECT COUNT(*) FROM employees');
  if (parseInt(rows[0].count) === 0) {
    const names = ['Eizo', 'Tanya', 'Sally', 'Amber'];
    for (const name of names) {
      await pool.query('INSERT INTO employees(name, token) VALUES($1, $2)', [name, uid()]);
    }
    console.log('Employees seeded');
  }
  console.log('DB ready');
}

// ── Dashboard HTML ─────────────────────────────────────────────────────────
const DASHBOARD_TOKEN = process.env.DASHBOARD_TOKEN || 'manana-admin-2024';

function getWeekStart() {
  const now = new Date();
  const day = now.getDay(); // 0=Sun
  const daysSinceTue = (day + 5) % 7;
  const tue = new Date(now);
  tue.setDate(now.getDate() - daysSinceTue);
  tue.setHours(0, 0, 0, 0);
  return tue;
}

// ── API: employees ─────────────────────────────────────────────────────────
app.get('/api/employees', async (req, res) => {
  try {
    res.json((await pool.query('SELECT id, name, token, active FROM employees ORDER BY id')).rows);
  } catch(e) { res.status(500).json({error: e.message}); }
});

app.post('/api/employees', async (req, res) => {
  try {
    const { name } = req.body;
    const token = uid();
    const r = await pool.query('INSERT INTO employees(name, token) VALUES($1,$2) RETURNING *', [name, token]);
    res.json(r.rows[0]);
  } catch(e) { res.status(500).json({error: e.message}); }
});

app.patch('/api/employees/:id', async (req, res) => {
  try {
    const { active } = req.body;
    const r = await pool.query('UPDATE employees SET active=$1 WHERE id=$2 RETURNING *', [active, req.params.id]);
    res.json(r.rows[0]);
  } catch(e) { res.status(500).json({error: e.message}); }
});

// ── API: punches ───────────────────────────────────────────────────────────
app.post('/api/punch', async (req, res) => {
  try {
    const { token, type } = req.body;
    const emp = (await pool.query('SELECT * FROM employees WHERE token=$1 AND active=true', [token])).rows[0];
    if (!emp) return res.status(404).json({error: 'Employee not found'});
    const r = await pool.query('INSERT INTO punches(employee_id, type) VALUES($1,$2) RETURNING *', [emp.id, type]);
    res.json({ punch: r.rows[0], employee: emp });
  } catch(e) { res.status(500).json({error: e.message}); }
});

app.get('/api/punches/:token', async (req, res) => {
  try {
    const emp = (await pool.query('SELECT * FROM employees WHERE token=$1', [req.params.token])).rows[0];
    if (!emp) return res.status(404).json({error: 'Not found'});
    const weekStart = getWeekStart();
    const punches = (await pool.query(
      'SELECT * FROM punches WHERE employee_id=$1 AND punched_at>=$2 ORDER BY punched_at',
      [emp.id, weekStart]
    )).rows;
    res.json({ employee: emp, punches });
  } catch(e) { res.status(500).json({error: e.message}); }
});

app.get('/api/dashboard', async (req, res) => {
  try {
    const weekStart = getWeekStart();
    const emps = (await pool.query('SELECT * FROM employees WHERE active=true ORDER BY id')).rows;
    const punches = (await pool.query(
      'SELECT p.*, e.name FROM punches p JOIN employees e ON p.employee_id=e.id WHERE p.punched_at>=$1 ORDER BY p.punched_at',
      [weekStart]
    )).rows;
    res.json({ employees: emps, punches, weekStart });
  } catch(e) { res.status(500).json({error: e.message}); }
});

app.delete('/api/punches/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM punches WHERE id=$1', [req.params.id]);
    res.json({ok: true});
  } catch(e) { res.status(500).json({error: e.message}); }
});

// ── Employee punch page ────────────────────────────────────────────────────
app.get('/fichar/:token', (req, res) => {
  const token = req.params.token;
  res.setHeader('Content-Type', 'text/html');
  res.send(`<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Mañana · Fichar</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=DM+Sans:wght@300;400;500;600&display=swap');
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'DM Sans',sans-serif;background:#0f0f0f;color:#f0f0f0;min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:2rem 1rem}
.logo{font-family:'DM Mono',monospace;font-size:11px;letter-spacing:.2em;color:#666;text-transform:uppercase;margin-bottom:3rem;margin-top:1rem}
.name{font-size:32px;font-weight:300;letter-spacing:-.5px;margin-bottom:4px}
.status{font-family:'DM Mono',monospace;font-size:12px;color:#666;margin-bottom:2.5rem;letter-spacing:.05em}
.hours-box{background:#1a1a1a;border:1px solid #2a2a2a;border-radius:16px;padding:20px 28px;margin-bottom:2rem;text-align:center;width:100%;max-width:320px}
.hours-label{font-size:11px;color:#555;text-transform:uppercase;letter-spacing:.08em;margin-bottom:6px;font-family:'DM Mono',monospace}
.hours-val{font-size:42px;font-weight:300;letter-spacing:-1px;color:#f0f0f0}
.hours-sub{font-size:11px;color:#555;margin-top:4px;font-family:'DM Mono',monospace}
.btn-grid{display:grid;gap:10px;width:100%;max-width:320px}
.btn{padding:16px;border-radius:12px;font-size:15px;font-weight:500;cursor:pointer;border:none;font-family:'DM Sans',sans-serif;transition:opacity .15s,transform .1s;width:100%}
.btn:active{transform:scale(.97);opacity:.85}
.btn-in{background:#1D9E75;color:#fff}
.btn-out{background:#E24B4A;color:#fff}
.btn-break{background:#2a2a2a;color:#f0f0f0;border:1px solid #3a3a3a}
.btn:disabled{opacity:.35;cursor:default}
.log{width:100%;max-width:320px;margin-top:1.5rem}
.log-title{font-family:'DM Mono',monospace;font-size:10px;color:#444;text-transform:uppercase;letter-spacing:.1em;margin-bottom:10px}
.log-row{display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-top:1px solid #1a1a1a;font-size:13px}
.log-row:first-child{border-top:none}
.log-type{color:#666;font-family:'DM Mono',monospace;font-size:11px}
.log-time{color:#f0f0f0}
.toast{position:fixed;top:20px;left:50%;transform:translateX(-50%);background:#1D9E75;color:#fff;padding:10px 20px;border-radius:8px;font-size:14px;font-weight:500;display:none;z-index:100}
</style>
</head>
<body>
<div class="logo">Mañana Kitchen</div>
<div class="name" id="empName">...</div>
<div class="status" id="empStatus">cargando...</div>
<div class="hours-box">
  <div class="hours-label">Horas esta semana</div>
  <div class="hours-val" id="hoursVal">0h</div>
  <div class="hours-sub" id="hoursSub">Mar – Dom</div>
</div>
<div class="btn-grid">
  <button class="btn btn-in" id="btnIn" onclick="punch('in')">▶ Entrada</button>
  <button class="btn btn-break" id="btnBreak" onclick="punch('break_start')">⏸ Iniciar descanso</button>
  <button class="btn btn-out" id="btnOut" onclick="punch('out')">■ Salida</button>
</div>
<div class="log">
  <div class="log-title">Registros de hoy</div>
  <div id="logList"></div>
</div>
<div class="toast" id="toast"></div>
<script>
var TOKEN = '${token}';
var state = null;

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString('es-MX', {hour:'2-digit',minute:'2-digit'});
}

function fmtHours(mins) {
  if (!mins || mins <= 0) return '0h';
  var h = Math.floor(mins/60), m = mins%60;
  return h + 'h' + (m ? ' ' + m + 'm' : '');
}

function calcHours(punches) {
  var total = 0, inTime = null, breakStart = null;
  punches.forEach(function(p) {
    if (p.type === 'in') inTime = new Date(p.punched_at);
    else if (p.type === 'break_start' && inTime) { total += new Date(p.punched_at) - inTime; inTime = null; breakStart = new Date(p.punched_at); }
    else if (p.type === 'break_end') { inTime = new Date(p.punched_at); breakStart = null; }
    else if (p.type === 'out' && inTime) { total += new Date(p.punched_at) - inTime; inTime = null; }
  });
  if (inTime) total += Date.now() - inTime;
  return Math.floor(total / 60000);
}

function getStatus(punches) {
  if (!punches.length) return 'sin registros';
  var last = punches[punches.length-1];
  if (last.type === 'in') return 'turno activo';
  if (last.type === 'break_start') return 'en descanso';
  if (last.type === 'break_end') return 'turno activo';
  if (last.type === 'out') return 'turno cerrado';
  return '';
}

function updateButtons(punches) {
  var btnIn = document.getElementById('btnIn');
  var btnOut = document.getElementById('btnOut');
  var btnBreak = document.getElementById('btnBreak');
  var last = punches.length ? punches[punches.length-1].type : null;
  var active = last === 'in' || last === 'break_end';
  var onBreak = last === 'break_start';
  var closed = last === 'out';
  btnIn.disabled = active || onBreak || false;
  btnOut.disabled = !active;
  btnBreak.disabled = !active && !onBreak;
  if (onBreak) {
    btnBreak.textContent = '▶ Terminar descanso';
    btnBreak.onclick = function() { punch('break_end'); };
  } else {
    btnBreak.textContent = '⏸ Iniciar descanso';
    btnBreak.onclick = function() { punch('break_start'); };
  }
}

function renderLog(punches) {
  var today = new Date().toDateString();
  var todayPunches = punches.filter(function(p) { return new Date(p.punched_at).toDateString() === today; });
  var labels = {in:'Entrada',out:'Salida',break_start:'Descanso',break_end:'Regreso'};
  document.getElementById('logList').innerHTML = todayPunches.length
    ? todayPunches.map(function(p) {
        return '<div class="log-row"><span class="log-type">' + (labels[p.type]||p.type) + '</span><span class="log-time">' + fmtTime(p.punched_at) + '</span></div>';
      }).join('')
    : '<div style="color:#444;font-size:12px;padding:8px 0">Sin registros hoy</div>';
}

function load() {
  fetch('/api/punches/' + TOKEN).then(function(r){return r.json();}).then(function(d) {
    if (d.error) { document.getElementById('empName').textContent = 'Link inválido'; return; }
    document.getElementById('empName').textContent = d.employee.name;
    var mins = calcHours(d.punches);
    document.getElementById('hoursVal').textContent = fmtHours(mins);
    document.getElementById('empStatus').textContent = getStatus(d.punches);
    updateButtons(d.punches);
    renderLog(d.punches);
    state = d;
  });
}

function punch(type) {
  fetch('/api/punch', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:TOKEN,type:type})})
    .then(function(r){return r.json();}).then(function(d) {
      if (d.error) { alert(d.error); return; }
      var labels = {in:'¡Buen turno!',out:'¡Hasta pronto!',break_start:'Disfruta tu descanso',break_end:'¡Bienvenido de vuelta!'};
      var t = document.getElementById('toast');
      t.textContent = labels[type] || 'Registrado';
      t.style.display = 'block';
      setTimeout(function(){t.style.display='none';},2000);
      load();
    });
}

load();
setInterval(load, 30000);
</script>
</body>
</html>`);
});

// ── Dashboard page ─────────────────────────────────────────────────────────
app.get('/dashboard/:token', (req, res) => {
  if (req.params.token !== DASHBOARD_TOKEN) {
    return res.status(403).send('<h2>Acceso denegado</h2>');
  }
  res.setHeader('Content-Type', 'text/html');
  res.send(`<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Mañana · Dashboard</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=DM+Sans:wght@300;400;500;600&display=swap');
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'DM Sans',sans-serif;background:#f6f6f4;color:#1a1a1a;min-height:100vh;padding:1.5rem 1rem 3rem}
.header{display:flex;justify-content:space-between;align-items:flex-start;max-width:860px;margin:0 auto 2rem;flex-wrap:wrap;gap:10px}
.logo{font-family:'DM Mono',monospace;font-size:11px;letter-spacing:.15em;color:#999;text-transform:uppercase}
h1{font-size:22px;font-weight:500;margin-top:2px}
.week-badge{font-family:'DM Mono',monospace;font-size:11px;background:#fff;border:1px solid rgba(0,0,0,.1);border-radius:6px;padding:4px 10px;color:#666}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;max-width:860px;margin:0 auto 1.5rem}
.card{background:#fff;border:1px solid rgba(0,0,0,.1);border-radius:14px;padding:16px 20px}
.card-name{font-size:16px;font-weight:500;margin-bottom:4px}
.card-hours{font-size:28px;font-weight:300;letter-spacing:-.5px;color:#1a1a1a}
.card-status{font-family:'DM Mono',monospace;font-size:10px;margin-top:4px;text-transform:uppercase;letter-spacing:.06em}
.status-in{color:#1D9E75}
.status-break{color:#E5A000}
.status-out{color:#aaa}
.card-link{font-family:'DM Mono',monospace;font-size:10px;color:#bbb;margin-top:8px;word-break:break-all;cursor:pointer}
.card-link:hover{color:#666}
.section{max-width:860px;margin:0 auto 1.5rem}
.section-title{font-family:'DM Mono',monospace;font-size:10px;color:#999;text-transform:uppercase;letter-spacing:.1em;margin-bottom:10px}
.table{width:100%;border-collapse:collapse;background:#fff;border-radius:12px;overflow:hidden;border:1px solid rgba(0,0,0,.08);font-size:13px}
.table th{background:#f6f6f4;font-size:10px;font-weight:600;color:#999;text-transform:uppercase;letter-spacing:.06em;padding:8px 14px;text-align:left}
.table td{padding:10px 14px;border-top:1px solid rgba(0,0,0,.05)}
.table tr:hover td{background:#fafafa}
.type-badge{font-family:'DM Mono',monospace;font-size:10px;padding:2px 7px;border-radius:4px;font-weight:600}
.t-in{background:#EAF3DE;color:#3B6D11}
.t-out{background:#F8D7DA;color:#A32D2D}
.t-break{background:#FFF3CD;color:#854F0B}
.t-breakend{background:#E6F1FB;color:#0C447C}
.add-form{background:#fff;border:1px solid rgba(0,0,0,.1);border-radius:14px;padding:16px 20px;max-width:860px;margin:0 auto 1.5rem;display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap}
.add-form input{flex:1;min-width:150px;font-size:14px;padding:8px 12px;border:1px solid rgba(0,0,0,.15);border-radius:8px;font-family:inherit}
.btn{padding:8px 18px;border-radius:8px;font-size:13px;font-weight:500;cursor:pointer;border:1px solid rgba(0,0,0,.15);background:#1a1a1a;color:#fff;font-family:inherit}
.btn-sm{padding:4px 10px;font-size:11px;border-radius:6px;cursor:pointer;border:1px solid rgba(0,0,0,.1);background:#fff;color:#666;font-family:inherit}
.btn-del{border-color:#E24B4A;color:#E24B4A;background:#fff}
</style>
</head>
<body>
<div class="header">
  <div><div class="logo">Mañana Kitchen</div><h1>Dashboard de Horas</h1></div>
  <span class="week-badge" id="weekBadge">Semana</span>
</div>

<div class="cards" id="empCards"></div>

<div class="section">
  <div class="section-title">Agregar empleado</div>
  <div class="add-form">
    <input id="newName" placeholder="Nombre del empleado">
    <button class="btn" onclick="addEmployee()">+ Agregar</button>
  </div>
</div>

<div class="section">
  <div class="section-title">Registros de esta semana</div>
  <table class="table">
    <thead><tr><th>Empleado</th><th>Tipo</th><th>Hora</th><th>Fecha</th><th></th></tr></thead>
    <tbody id="punchLog"></tbody>
  </table>
</div>

<script>
var BASE = window.location.origin;
var DASH_TOKEN = '${DASHBOARD_TOKEN}';

function fmtHours(mins) {
  if (!mins || mins<=0) return '0h';
  var h=Math.floor(mins/60),m=mins%60;
  return h+'h'+(m?' '+m+'m':'');
}

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit'});
}
function fmtDate(ts) {
  return new Date(ts).toLocaleDateString('es-MX',{weekday:'short',day:'numeric',month:'short'});
}

function calcHours(punches, empId) {
  var eps = punches.filter(function(p){return p.employee_id===empId;});
  var total=0,inTime=null;
  eps.forEach(function(p){
    if(p.type==='in') inTime=new Date(p.punched_at);
    else if((p.type==='break_start'||p.type==='out')&&inTime){total+=new Date(p.punched_at)-inTime;inTime=null;}
    else if(p.type==='break_end') inTime=new Date(p.punched_at);
  });
  if(inTime) total+=Date.now()-inTime;
  return Math.floor(total/60000);
}

function getStatus(punches, empId) {
  var eps = punches.filter(function(p){return p.employee_id===empId;});
  if(!eps.length) return {label:'sin registros',cls:'status-out'};
  var last=eps[eps.length-1].type;
  if(last==='in'||last==='break_end') return {label:'turno activo',cls:'status-in'};
  if(last==='break_start') return {label:'en descanso',cls:'status-break'};
  return {label:'turno cerrado',cls:'status-out'};
}

function load() {
  fetch('/api/dashboard').then(function(r){return r.json();}).then(function(d) {
    var weekStart = new Date(d.weekStart);
    document.getElementById('weekBadge').textContent = 'Semana desde ' + weekStart.toLocaleDateString('es-MX',{day:'numeric',month:'short'});

    // Cards
    var cards = d.employees.map(function(e) {
      var mins = calcHours(d.punches, e.id);
      var st = getStatus(d.punches, e.id);
      var link = BASE+'/fichar/'+e.token;
      return '<div class="card">' +
        '<div class="card-name">'+e.name+'</div>' +
        '<div class="card-hours">'+fmtHours(mins)+'</div>' +
        '<div class="card-status '+st.cls+'">'+st.label+'</div>' +
        '<div class="card-link" onclick="copyLink(\''+link+'\')" title="Click para copiar">🔗 '+link.replace(BASE,'')+'</div>' +
        '</div>';
    }).join('');
    document.getElementById('empCards').innerHTML = cards;

    // Log
    var typeMap = {in:'Entrada',out:'Salida',break_start:'Descanso',break_end:'Regreso'};
    var typeCls = {in:'t-in',out:'t-out',break_start:'t-break',break_end:'t-breakend'};
    var rows = d.punches.slice().reverse().map(function(p) {
      return '<tr><td>'+p.name+'</td>' +
        '<td><span class="type-badge '+typeCls[p.type]+'">'+typeMap[p.type]+'</span></td>' +
        '<td>'+fmtTime(p.punched_at)+'</td>' +
        '<td>'+fmtDate(p.punched_at)+'</td>' +
        '<td><button class="btn-sm btn-del" onclick="delPunch('+p.id+')">✕</button></td></tr>';
    }).join('');
    document.getElementById('punchLog').innerHTML = rows || '<tr><td colspan="5" style="color:#aaa;text-align:center;padding:20px">Sin registros esta semana</td></tr>';
  });
}

function copyLink(link) {
  navigator.clipboard.writeText(link).then(function(){ alert('Link copiado: '+link); });
}

function addEmployee() {
  var name = document.getElementById('newName').value.trim();
  if(!name) return;
  fetch('/api/employees',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:name})})
    .then(function(r){return r.json();}).then(function(){
      document.getElementById('newName').value='';
      load();
    });
}

function delPunch(id) {
  if(!confirm('¿Borrar este registro?')) return;
  fetch('/api/punches/'+id,{method:'DELETE'}).then(load);
}

load();
setInterval(load, 15000);
</script>
</body>
</html>`);
});

// ── Root redirect ──────────────────────────────────────────────────────────
app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html><html><body style="font-family:sans-serif;padding:2rem;background:#0f0f0f;color:#f0f0f0;text-align:center;padding-top:4rem">
    <p style="font-size:12px;letter-spacing:.2em;color:#666;text-transform:uppercase;margin-bottom:1rem">Mañana Kitchen</p>
    <h1 style="font-weight:300;font-size:24px">Sistema de Horas</h1>
    <p style="color:#666;margin-top:1rem;font-size:13px">Usa tu link personal para fichar.</p>
  </body></html>`);
});

const PORT = process.env.PORT || 3000;
initDB().then(() => app.listen(PORT, '0.0.0.0', () => console.log('Manana Horas running on ' + PORT)));

const express = require('express');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const app = express();
app.use(express.json({ limit: '30kb' }));
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
app.get('/', (req,res,next) => { fs.readFile(path.join(__dirname,'public','index.html'),'utf8',(err,html)=>{ if(err)return next(err); const tag='<script src="/frontier-upgrades.js"></script>'; res.type('html').send(html.includes(tag)?html:html.replace('</body>',tag+'</body>')); }); });
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL?.includes('localhost') ? false : { rejectUnauthorized: false } });
const JWT_SECRET = process.env.JWT_SECRET || 'development-only-change-this-secret';
const ADMIN_KEY = process.env.ADMIN_KEY || 'change-this-admin-key';

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS members (
      id SERIAL PRIMARY KEY, member_code TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, age_band TEXT NOT NULL,
      reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS polls (
      id SERIAL PRIMARY KEY, question TEXT NOT NULL, options JSONB NOT NULL,
      active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS votes (
      id SERIAL PRIMARY KEY, poll_id INTEGER REFERENCES polls(id) ON DELETE CASCADE,
      member_id INTEGER REFERENCES members(id) ON DELETE CASCADE, option_index INTEGER NOT NULL,
      UNIQUE(poll_id, member_id)
    );
    CREATE TABLE IF NOT EXISTS submissions (
      id SERIAL PRIMARY KEY, member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
      kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, stance TEXT,
      status TEXT DEFAULT 'pending', created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS board (
      id SERIAL PRIMARY KEY, display_name TEXT NOT NULL, role TEXT NOT NULL, description TEXT DEFAULT '', sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS statements (
      id SERIAL PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, category TEXT NOT NULL,
      author TEXT DEFAULT 'F.R.O.N.T.I.E.R Editorial Desk', created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS clans (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT 'General', status TEXT NOT NULL DEFAULT 'pending',
      created_by INTEGER REFERENCES members(id) ON DELETE SET NULL, created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS clan_requests (
      id SERIAL PRIMARY KEY, clan_id INTEGER REFERENCES clans(id) ON DELETE CASCADE,
      member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(clan_id, member_id)
    );
  `);
  const p = await pool.query('SELECT COUNT(*) FROM polls');
  if (Number(p.rows[0].count) === 0) {
    await pool.query('INSERT INTO polls(question, options) VALUES ($1,$2)', ['Should schools teach practical financial literacy as a compulsory subject?', JSON.stringify(['Absolutely — it is an essential life skill', 'Yes, but as an optional module', 'No — the curriculum is already crowded', 'Undecided'])]);
  }
  const b = await pool.query('SELECT COUNT(*) FROM board');
  if (Number(b.rows[0].count) === 0) await pool.query('INSERT INTO board(display_name,role,description,sort_order) VALUES ($1,$2,$3,0)', ['Aryan Shrotriya', 'Founder', 'Founder of F.R.O.N.T.I.E.R; platform direction and editorial vision']);
  await pool.query("UPDATE board SET display_name='Aryan Shrotriya', description='Founder of F.R.O.N.T.I.E.R; platform direction and editorial vision' WHERE role ILIKE 'Founder%' AND display_name='Founder / Administrator'");
  const s = await pool.query('SELECT COUNT(*) FROM statements');
  if (Number(s.rows[0].count) === 0) {
    await pool.query('INSERT INTO statements(title,body,category,author) VALUES ($1,$2,$3,$4)', ['The value of a question', 'A confident opinion is not necessarily a correct one. The strength of an idea is measured by how well it withstands thoughtful questions.', 'All Time', 'F.R.O.N.T.I.E.R Editorial Desk']);
  }
}
const asyncRoute = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);
function memberAuth(req,res,next) {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  try { req.member = jwt.verify(token, JWT_SECRET); next(); }
  catch { res.status(401).json({ error: 'Please sign in with an approved membership.' }); }
}
function adminAuth(req,res,next) {
  if (!ADMIN_KEY || req.headers['x-admin-key'] !== ADMIN_KEY) return res.status(403).json({ error: 'Administrator access denied.' });
  next();
}
app.get('/api/health', (req,res) => res.json({ ok: true, name: 'F.R.O.N.T.I.E.R' }));
app.get('/api/public', asyncRoute(async (req,res) => {
  const polls = await pool.query('SELECT * FROM polls WHERE active = TRUE ORDER BY created_at DESC LIMIT 5');
  const pollData = await Promise.all(polls.rows.map(async p => {
    const counts = await pool.query('SELECT option_index, COUNT(*)::int AS count FROM votes WHERE poll_id=$1 GROUP BY option_index', [p.id]);
    const total = counts.rows.reduce((n,r)=>n+r.count,0);
    return { id:p.id, question:p.question, options:p.options, total, results:p.options.map((_,i)=>counts.rows.find(r=>r.option_index===i)?.count || 0) };
  }));
  const featured = await pool.query("SELECT id,title,body,created_at FROM submissions WHERE kind='forum' AND status='published' ORDER BY created_at DESC LIMIT 1");
  const debates = await pool.query("SELECT id,title,body,stance,created_at FROM submissions WHERE kind='debate' AND status='published' ORDER BY created_at DESC LIMIT 8");
  const boardRows = await pool.query('SELECT display_name,role,description FROM board ORDER BY sort_order,id');
  const statements = await pool.query('SELECT id,title,body,category,author,created_at FROM statements ORDER BY created_at DESC LIMIT 30');
  const clans = await pool.query("SELECT c.id,c.name,c.description,c.topic,COUNT(cr.id)::int AS members FROM clans c LEFT JOIN clan_requests cr ON cr.clan_id=c.id AND cr.status='approved' WHERE c.status='approved' GROUP BY c.id ORDER BY c.created_at DESC");
  res.json({ polls:pollData, featured:featured.rows[0] || null, debates:debates.rows, board:boardRows.rows, statements:statements.rows, clans:clans.rows });
}));
app.post('/api/apply', asyncRoute(async (req,res) => {
  const { displayName,email,password,ageBand,reason } = req.body || {};
  if (!displayName || !email || !password || !ageBand || !reason) return res.status(400).json({error:'Please complete every field.'});
  if (String(displayName).trim().length < 2 || String(displayName).length > 35) return res.status(400).json({error:'Display name must be 2–35 characters.'});
  if (!/^\S+@\S+\.\S+$/.test(email) || String(password).length < 10 || String(password).length > 100) return res.status(400).json({error:'Enter a valid email and a password of at least 10 characters.'});
  if (String(reason).trim().length < 25 || String(reason).length > 700) return res.status(400).json({error:'Your application statement must be 25–700 characters.'});
  const hash = await bcrypt.hash(password, 12);
  const code = 'FR-' + new Date().getFullYear() + '-' + Math.random().toString(36).slice(2,8).toUpperCase();
  try {
    const result = await pool.query('INSERT INTO members(member_code,display_name,email,password_hash,age_band,reason) VALUES($1,$2,$3,$4,$5,$6) RETURNING member_code,status', [code,displayName.trim(),email.toLowerCase().trim(),hash,ageBand,reason.trim()]);
    res.status(201).json({ message:'Application received. You can sign in once the Board approves it.', application:result.rows[0] });
  } catch(e) { if(e.code==='23505') return res.status(409).json({error:'An application already exists for this email address.'}); throw e; }
}));
app.post('/api/login', asyncRoute(async (req,res) => {
  const {email,password}=req.body||{};
  const r=await pool.query('SELECT * FROM members WHERE email=$1',[String(email||'').toLowerCase().trim()]);
  if(!r.rows[0] || !(await bcrypt.compare(password||'',r.rows[0].password_hash))) return res.status(401).json({error:'Email or password is incorrect.'});
  const m=r.rows[0]; if(m.status!=='approved') return res.status(403).json({error:m.status==='pending'?'Your application is still under review.':'This membership is not active.'});
  const token=jwt.sign({id:m.id,memberCode:m.member_code,name:m.display_name},JWT_SECRET,{expiresIn:'7d'});
  res.json({token,member:{memberCode:m.member_code,name:m.display_name,email:m.email}});
}));
app.get('/api/me',memberAuth,asyncRoute(async(req,res)=>{const r=await pool.query('SELECT member_code,display_name,email,status,created_at FROM members WHERE id=$1',[req.member.id]);res.json(r.rows[0]||{});}));
app.post('/api/vote',memberAuth,asyncRoute(async(req,res)=>{const {pollId,optionIndex}=req.body||{};const p=await pool.query('SELECT options FROM polls WHERE id=$1 AND active=TRUE',[pollId]);if(!p.rows[0]||!Number.isInteger(optionIndex)||optionIndex<0||optionIndex>=p.rows[0].options.length)return res.status(400).json({error:'That poll option is not available.'});try{await pool.query('INSERT INTO votes(poll_id,member_id,option_index) VALUES($1,$2,$3)',[pollId,req.member.id,optionIndex]);res.json({message:'Your vote has been recorded.'});}catch(e){if(e.code==='23505')return res.status(409).json({error:'You have already voted in this poll.'});throw e;}}));
app.post('/api/submit',memberAuth,asyncRoute(async(req,res)=>{const {kind,title,body,stance}=req.body||{};if(!['forum','debate','statement'].includes(kind)||!title||!body||String(title).length>100||String(body).length>1600)return res.status(400).json({error:'Please provide a valid title and contribution.'});await pool.query('INSERT INTO submissions(member_id,kind,title,body,stance) VALUES($1,$2,$3,$4,$5)',[req.member.id,kind,title.trim(),body.trim(),stance||null]);res.status(201).json({message:'Submission sent to the editorial team for review.'});}));
app.get('/api/admin/applications',adminAuth,asyncRoute(async(req,res)=>{const r=await pool.query('SELECT id,member_code,display_name,email,age_band,reason,status,created_at FROM members ORDER BY created_at DESC');res.json(r.rows);}));
app.get('/api/admin/submissions',adminAuth,asyncRoute(async(req,res)=>{const r=await pool.query('SELECT s.id,s.kind,s.title,s.body,s.stance,s.status,s.created_at,m.display_name,m.member_code FROM submissions s LEFT JOIN members m ON m.id=s.member_id ORDER BY s.created_at DESC');res.json(r.rows);}));
app.post('/api/admin/review',adminAuth,asyncRoute(async(req,res)=>{const {id,decision}=req.body||{};if(!['approved','rejected','suspended'].includes(decision))return res.status(400).json({error:'Invalid decision.'});const r=await pool.query('UPDATE members SET status=$1 WHERE id=$2 RETURNING member_code,status',[decision,id]);if(!r.rows[0])return res.status(404).json({error:'Application not found.'});res.json(r.rows[0]);}));
app.post('/api/admin/polls',adminAuth,asyncRoute(async(req,res)=>{const {question,options}=req.body||{};if(!question||!Array.isArray(options)||options.length<2||options.length>6||options.some(x=>!String(x).trim()))return res.status(400).json({error:'Add a question and 2–6 options.'});await pool.query('UPDATE polls SET active=FALSE');const r=await pool.query('INSERT INTO polls(question,options) VALUES($1,$2) RETURNING id',[question,JSON.stringify(options)]);res.json({id:r.rows[0].id});}));
app.post('/api/admin/publish',adminAuth,asyncRoute(async(req,res)=>{const {submissionId,action}=req.body||{};if(!['published','rejected'].includes(action))return res.status(400).json({error:'Invalid action.'});await pool.query('UPDATE submissions SET status=$1 WHERE id=$2',[action,submissionId]);res.json({message:'Updated.'});}));
app.post('/api/admin/statements',adminAuth,asyncRoute(async(req,res)=>{const {title,body,category,author}=req.body||{};if(!title||!body||!['Week','Year','All Time'].includes(category))return res.status(400).json({error:'Complete all statement fields.'});await pool.query('INSERT INTO statements(title,body,category,author) VALUES($1,$2,$3,$4)',[title,body,category,author||'F.R.O.N.T.I.E.R Editorial Desk']);res.json({message:'Statement published.'});}));
app.post('/api/admin/board',adminAuth,asyncRoute(async(req,res)=>{const {displayName,role,description}=req.body||{};if(!displayName||!role)return res.status(400).json({error:'Name and role are required.'});await pool.query('INSERT INTO board(display_name,role,description) VALUES($1,$2,$3)',[displayName,role,description||'']);res.json({message:'Board entry added.'});}));

// ---------------- F.R.O.N.T.I.E.R UPGRADE ROUTES ----------------
app.get('/api/clans', asyncRoute(async(req,res)=>{
  const r=await pool.query("SELECT c.id,c.name,c.description,c.topic,COUNT(cr.id)::int AS members FROM clans c LEFT JOIN clan_requests cr ON cr.clan_id=c.id AND cr.status='approved' WHERE c.status='approved' GROUP BY c.id ORDER BY c.created_at DESC"); res.json(r.rows);
}));
app.post('/api/clans/propose',memberAuth,asyncRoute(async(req,res)=>{
  const {name,description,topic}=req.body||{};
  if(!name||!description||String(name).trim().length<3||String(name).length>40||String(description).trim().length<20||String(description).length>500) return res.status(400).json({error:'Use a 3–40 character name and a 20–500 character description.'});
  try { await pool.query('INSERT INTO clans(name,description,topic,created_by) VALUES($1,$2,$3,$4)',[name.trim(),description.trim(),String(topic||'General').slice(0,40),req.member.id]); res.status(201).json({message:'Clan proposal sent for review.'}); }
  catch(e){if(e.code==='23505')return res.status(409).json({error:'A clan with that name already exists.'});throw e;}
}));
app.post('/api/clans/join',memberAuth,asyncRoute(async(req,res)=>{
  const {clanId}=req.body||{}; const c=await pool.query("SELECT id FROM clans WHERE id=$1 AND status='approved'",[clanId]);
  if(!c.rows[0])return res.status(404).json({error:'Clan not found.'});
  try{await pool.query('INSERT INTO clan_requests(clan_id,member_id) VALUES($1,$2)',[clanId,req.member.id]);res.status(201).json({message:'Join request sent.'});}
  catch(e){if(e.code==='23505')return res.status(409).json({error:'You already requested to join this clan.'});throw e;}
}));
app.get('/api/admin/overview',adminAuth,asyncRoute(async(req,res)=>{
 const [a,m,s,c,j]=await Promise.all([
  pool.query("SELECT COUNT(*)::int n FROM members WHERE status='pending'"),pool.query("SELECT COUNT(*)::int n FROM members WHERE status='approved'"),
  pool.query("SELECT COUNT(*)::int n FROM submissions WHERE status='pending'"),pool.query("SELECT COUNT(*)::int n FROM clans WHERE status='pending'"),
  pool.query("SELECT COUNT(*)::int n FROM clan_requests WHERE status='pending'")]);
 res.json({pendingApplications:a.rows[0].n,approvedMembers:m.rows[0].n,pendingSubmissions:s.rows[0].n,pendingClans:c.rows[0].n,pendingJoinRequests:j.rows[0].n});
}));
app.get('/api/admin/clans',adminAuth,asyncRoute(async(req,res)=>{const r=await pool.query('SELECT c.*,m.display_name AS proposer FROM clans c LEFT JOIN members m ON m.id=c.created_by ORDER BY c.created_at DESC');res.json(r.rows);}));
app.get('/api/admin/clan-requests',adminAuth,asyncRoute(async(req,res)=>{const r=await pool.query('SELECT cr.id,cr.status,cr.created_at,c.name AS clan_name,m.display_name,m.member_code FROM clan_requests cr JOIN clans c ON c.id=cr.clan_id JOIN members m ON m.id=cr.member_id ORDER BY cr.created_at DESC');res.json(r.rows);}));
app.post('/api/admin/clan-review',adminAuth,asyncRoute(async(req,res)=>{const {id,decision}=req.body||{};if(!['approved','rejected'].includes(decision))return res.status(400).json({error:'Invalid decision.'});const r=await pool.query('UPDATE clans SET status=$1 WHERE id=$2 RETURNING id,status',[decision,id]);if(!r.rows[0])return res.status(404).json({error:'Clan not found.'});res.json(r.rows[0]);}));
app.post('/api/admin/clan-join-review',adminAuth,asyncRoute(async(req,res)=>{const {id,decision}=req.body||{};if(!['approved','rejected'].includes(decision))return res.status(400).json({error:'Invalid decision.'});const r=await pool.query('UPDATE clan_requests SET status=$1 WHERE id=$2 RETURNING id,status',[decision,id]);if(!r.rows[0])return res.status(404).json({error:'Request not found.'});res.json(r.rows[0]);}));
app.post('/api/admin/statement-edit',adminAuth,asyncRoute(async(req,res)=>{const {id,title,body,category,author}=req.body||{};if(!id||!title||!body||!['Week','Year','All Time'].includes(category))return res.status(400).json({error:'Complete all statement fields.'});const r=await pool.query('UPDATE statements SET title=$1,body=$2,category=$3,author=$4 WHERE id=$5 RETURNING id',[title,body,category,author||'F.R.O.N.T.I.E.R Editorial Desk',id]);if(!r.rows[0])return res.status(404).json({error:'Statement not found.'});res.json({message:'Statement updated.'});}));
app.delete('/api/admin/statement/:id',adminAuth,asyncRoute(async(req,res)=>{const r=await pool.query('DELETE FROM statements WHERE id=$1 RETURNING id',[req.params.id]);if(!r.rows[0])return res.status(404).json({error:'Statement not found.'});res.json({message:'Statement deleted.'});}));

// The upgrade UI is served from this same server.js, so no other file needs replacing.
app.get('/frontier-upgrades.js',(req,res)=>{res.type('application/javascript').send(upgradeClient);});
const upgradeClient = `
(()=>{
 const $=s=>document.querySelector(s), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const langs={en:{home:'Home',polls:'Polls',forum:'Forum',debates:'Debates',board:'The Board',archive:'Archive',clans:'Clans',join:'Become a member',signin:'Sign in',manifesto:'Eight letters. Eight principles.',pulse:'What do you think?',floor:'Ideas meet opposition.',people:'People behind the principles.',words:'Words worth remembering.'},hi:{home:'मुखपृष्ठ',polls:'मतदान',forum:'मंच',debates:'बहस',board:'बोर्ड',archive:'अभिलेख',clans:'क्लान',join:'सदस्य बनें',signin:'साइन इन',manifesto:'आठ अक्षर। आठ सिद्धांत।',pulse:'आपकी क्या राय है?',floor:'विचारों का सामना तर्कों से।',people:'सिद्धांतों के पीछे लोग।',words:'याद रखने योग्य विचार।'},fr:{home:'Accueil',polls:'Sondages',forum:'Forum',debates:'Débats',board:'Le conseil',archive:'Archives',clans:'Clans',join:'Devenir membre',signin:'Connexion',manifesto:'Huit lettres. Huit principes.',pulse:'Qu’en pensez-vous ?',floor:'Les idées rencontrent leurs oppositions.',people:'Les personnes derrière les principes.',words:'Des mots à retenir.'},de:{home:'Startseite',polls:'Umfragen',forum:'Forum',debates:'Debatten',board:'Vorstand',archive:'Archiv',clans:'Clans',join:'Mitglied werden',signin:'Anmelden',manifesto:'Acht Buchstaben. Acht Prinzipien.',pulse:'Was meinst du?',floor:'Ideen treffen auf Widerspruch.',people:'Menschen hinter den Prinzipien.',words:'Worte, die bleiben.'}};
 const labels={en:'English',hi:'हिन्दी',fr:'Français',de:'Deutsch'};
 function translate(lang){const d=langs[lang]||langs.en;document.documentElement.lang=lang;const links=[...document.querySelectorAll('#nav .nav-link')];['home','polls','forum','debates','board','archive'].forEach((k,i)=>{if(links[i])links[i].textContent=d[k]});const h=[...document.querySelectorAll('.manifesto-intro h2,.section-title-row h2')];if(h[0])h[0].textContent=d.manifesto;if(h[1])h[1].textContent=d.pulse;if(h[2])h[2].textContent=d.floor;if(h[3])h[3].textContent=d.people;if(h[4])h[4].textContent=d.words;const join=document.querySelector('[data-open="join"]');if(join)join.childNodes[0].textContent=d.join+' ';const sign=document.querySelector('[data-open="login"]');if(sign&&sign.textContent.trim()==='Sign in')sign.textContent=d.signin;localStorage.setItem('frontier_language',lang)}
 const bar=document.createElement('div');bar.style.cssText='position:fixed;z-index:1000;right:18px;top:88px;background:#17191d;border:1px solid #a98b50;border-radius:8px;padding:7px 10px;color:#eee;font:12px sans-serif;box-shadow:0 8px 25px #0008';bar.innerHTML='<label for="frontierLang">LANGUAGE </label><select id="frontierLang" style="background:#17191d;color:#eee;border:0;padding:5px"><option value="en">English</option><option value="hi">हिन्दी</option><option value="fr">Français</option><option value="de">Deutsch</option></select>';document.body.append(bar);const sel=$('#frontierLang');sel.value=localStorage.getItem('frontier_language')||'en';sel.onchange=()=>translate(sel.value);
 const section=document.createElement('section');section.id='clans';section.className='section';section.style.cssText='padding:70px 7%;background:#101216;color:#eee';section.innerHTML='<div class="section-head"><span class="eyebrow">07 / COMMUNITY</span><span class="head-rule"></span><span class="muted mono">IDEAS IN COMMON</span></div><div class="section-title-row"><h2>Find your <em>clan.</em></h2><span class="mono muted">MEMBER COMMUNITIES</span></div><p class="muted">Join a topic-based group for thoughtful discussion. Clan proposals and join requests are reviewed.</p><div id="frontierClanList" class="feature-grid" style="margin:25px 0"></div><div class="panel" style="padding:24px;max-width:700px"><h3>Propose a clan</h3><form id="frontierClanForm"><div class="field"><label>CLAN NAME</label><input name="name" maxlength="40" required></div><div class="field"><label>TOPIC</label><input name="topic" maxlength="40" placeholder="Science, literature, philosophy…"></div><div class="field"><label>DESCRIPTION</label><textarea name="description" minlength="20" maxlength="500" required></textarea></div><button class="btn btn-gold">Send proposal ↗</button></form></div>';
 const nav=$('#nav');if(nav){const a=document.createElement('a');a.href='#clans';a.className='nav-link';a.textContent='Clans';nav.append(a)}const main=document.querySelector('main');if(main)main.append(section);
 const token=()=>localStorage.getItem('frontier_token')||'';const req=async(url,opts={})=>{const h={'Content-Type':'application/json',...(opts.headers||{})};if(token())h.Authorization='Bearer '+token();const r=await fetch('/api'+url,{...opts,headers:h});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'Request failed');return d};
 async function clans(){try{const rows=await req('/clans');$('#frontierClanList').innerHTML=rows.length?rows.map(c=>'<article class="panel" style="padding:20px"><span class="tag">'+esc(c.topic)+'</span><h3>'+esc(c.name)+'</h3><p>'+esc(c.description)+'</p><p class="muted small">'+c.members+' members</p><button class="btn btn-outline" data-clan-join="'+c.id+'">Request to join</button></article>').join(''):'<div class="empty-state">No approved clans yet. You can propose the first one.</div>';}catch(e){$('#frontierClanList').textContent=e.message}}
 section.addEventListener('click',async e=>{const b=e.target.closest('[data-clan-join]');if(!b)return;if(!token()){alert('Sign in with an approved membership to request to join.');return}try{const d=await req('/clans/join',{method:'POST',body:JSON.stringify({clanId:Number(b.dataset.clanJoin)})});alert(d.message)}catch(err){alert(err.message)}});
 $('#frontierClanForm').onsubmit=async e=>{e.preventDefault();if(!token()){alert('Sign in with an approved membership before proposing a clan.');return}try{const d=await req('/clans/propose',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});alert(d.message);e.target.reset()}catch(err){alert(err.message)}};
 // Replace the old admin modal flow with an expanded, tabbed admin workspace.
 const adminTrigger=document.querySelector('[data-open="admin"]');if(adminTrigger)adminTrigger.addEventListener('click',e=>{e.preventDefault();e.stopImmediatePropagation();adminLogin()},true);
 async function adminLogin(){const key=prompt('Enter your administrator key. It stays in this browser tab and is not saved.');if(!key)return;try{const r=await fetch('/api/admin/overview',{headers:{'x-admin-key':key}});if(!r.ok)throw Error('Administrator key not accepted.');adminPanel(key)}catch(e){alert(e.message)}}
 async function adminPanel(key){let tab='overview';const modal=$('#modalBackdrop'),title=$('#modalTitle'),intro=$('#modalIntro'),content=$('#modalContent');modal.classList.add('open');modal.setAttribute('aria-hidden','false');document.body.style.overflow='hidden';title.textContent='Administrator dashboard';intro.textContent='Private moderation and platform management workspace.';
 content.innerHTML='<div style="display:flex;gap:8px;flex-wrap:wrap;margin:15px 0">'+['overview','applications','submissions','clans','join requests','statements'].map(x=>'<button class="btn btn-outline" data-admin-tab="'+x+'">'+x+'</button>').join('')+'</div><div id="frontierAdminBody">Loading…</div>';
 const call=async(path,method='GET',body)=>{const r=await fetch('/api/admin'+path,{method,headers:{'Content-Type':'application/json','x-admin-key':key},...(body?{body:JSON.stringify(body)}:{})});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'Admin action failed');return d};
 const render=async()=>{const out=$('#frontierAdminBody');out.textContent='Loading…';try{
 if(tab==='overview'){const d=await call('/overview');out.innerHTML='<div class="feature-grid">'+Object.entries({'Pending applications':d.pendingApplications,'Approved members':d.approvedMembers,'Pending submissions':d.pendingSubmissions,'Clan proposals':d.pendingClans,'Join requests':d.pendingJoinRequests}).map(([k,v])=>'<article class="panel" style="padding:20px"><span class="eyebrow">'+k+'</span><h2>'+v+'</h2></article>').join('')+'</div>'}
 if(tab==='applications'){const rows=await call('/applications');out.innerHTML=rows.map(a=>'<article class="admin-row"><span class="tag">'+esc(a.status)+'</span><h4>'+esc(a.display_name)+' · '+esc(a.member_code)+'</h4><p>'+esc(a.age_band)+' · '+esc(a.email)+'</p><p>'+esc(a.reason)+'</p><div class="admin-actions">'+(a.status!=='approved'?'<button class="btn btn-gold" data-review="approved" data-id="'+a.id+'">Approve</button>':'')+(a.status!=='rejected'?'<button class="btn btn-outline" data-review="rejected" data-id="'+a.id+'">Reject</button>':'')+(a.status==='approved'?'<button class="btn btn-outline" data-review="suspended" data-id="'+a.id+'">Suspend</button>':'')+'</div></article>').join('')||'No applications.'}
 if(tab==='submissions'){const rows=await call('/submissions');out.innerHTML=rows.map(a=>'<article class="admin-row"><span class="tag">'+esc(a.status)+' · '+esc(a.kind)+'</span><h4>'+esc(a.title)+'</h4><p>'+esc(a.display_name||'Former member')+' · '+esc(a.member_code||'')+'</p><p>'+esc(a.body)+'</p><div class="admin-actions"><button class="btn btn-gold" data-publish="published" data-id="'+a.id+'">Publish</button><button class="btn btn-outline" data-publish="rejected" data-id="'+a.id+'">Reject</button></div></article>').join('')||'No submissions.'}
 if(tab==='clans'){const rows=await call('/clans');out.innerHTML=rows.map(a=>'<article class="admin-row"><span class="tag">'+esc(a.status)+'</span><h4>'+esc(a.name)+' · '+esc(a.topic)+'</h4><p>'+esc(a.description)+'</p><p>Proposed by '+esc(a.proposer||'Unknown')+'</p><button class="btn btn-gold" data-clan-review="approved" data-id="'+a.id+'">Approve</button> <button class="btn btn-outline" data-clan-review="rejected" data-id="'+a.id+'">Reject</button></article>').join('')||'No clan proposals.'}
 if(tab==='join requests'){const rows=await call('/clan-requests');out.innerHTML=rows.map(a=>'<article class="admin-row"><span class="tag">'+esc(a.status)+'</span><h4>'+esc(a.display_name)+' → '+esc(a.clan_name)+'</h4><p>'+esc(a.member_code)+'</p><button class="btn btn-gold" data-join-review="approved" data-id="'+a.id+'">Approve</button> <button class="btn btn-outline" data-join-review="rejected" data-id="'+a.id+'">Reject</button></article>').join('')||'No join requests.'}
 if(tab==='statements'){const rows=await fetch('/api/public').then(r=>r.json()).then(d=>d.statements);out.innerHTML='<form id="frontierStatementForm" class="panel" style="padding:18px"><h3>Publish statement</h3><input name="title" placeholder="Title" required><textarea name="body" placeholder="Statement" required></textarea><select name="category"><option>Week</option><option>Year</option><option>All Time</option></select><input name="author" value="F.R.O.N.T.I.E.R Editorial Desk"><button class="btn btn-gold">Publish</button></form>'+rows.map(a=>'<article class="admin-row"><h4>'+esc(a.title)+'</h4><p>'+esc(a.body)+'</p><button class="btn btn-outline" data-statement-edit="'+a.id+'">Edit</button> <button class="btn btn-outline" data-statement-delete="'+a.id+'">Delete</button></article>').join('')}
 }catch(e){out.textContent=e.message}};
 content.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;try{if(b.dataset.adminTab){tab=b.dataset.adminTab;await render();return}if(b.dataset.review){await call('/review','POST',{id:Number(b.dataset.id),decision:b.dataset.review})}else if(b.dataset.publish){await call('/publish','POST',{submissionId:Number(b.dataset.id),action:b.dataset.publish})}else if(b.dataset.clanReview){await call('/clan-review','POST',{id:Number(b.dataset.id),decision:b.dataset.clanReview})}else if(b.dataset.joinReview){await call('/clan-join-review','POST',{id:Number(b.dataset.id),decision:b.dataset.joinReview})}else if(b.dataset.statementDelete){if(!confirm('Delete this statement permanently?'))return;await call('/statement/'+b.dataset.statementDelete,'DELETE')}else if(b.dataset.statementEdit){const all=await fetch('/api/public').then(r=>r.json());const a=all.statements.find(x=>x.id===Number(b.dataset.statementEdit));if(!a)return;const title=prompt('Edit title:',a.title);if(title===null)return;const body=prompt('Edit statement:',a.body);if(body===null)return;await call('/statement-edit','POST',{id:a.id,title,body,category:a.category,author:a.author})}await render()}catch(err){alert(err.message)}});
 content.addEventListener('submit',async e=>{if(e.target.id!=='frontierStatementForm')return;e.preventDefault();try{await call('/statements','POST',Object.fromEntries(new FormData(e.target)));await render();alert('Statement published.')}catch(err){alert(err.message)}});
 await render();}
 clans();
})();`;

app.use((err,req,res,next)=>{console.error(err);res.status(500).json({error:'Something went wrong. Please try again.'});});
const port=process.env.PORT||3000;
init().then(()=>app.listen(port,()=>console.log(`F.R.O.N.T.I.E.R running on ${port}`))).catch(e=>{console.error('Database setup failed:',e);process.exit(1);});

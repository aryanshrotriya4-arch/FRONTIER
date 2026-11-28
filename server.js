const express = require('express');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const app = express();
app.use(express.json({ limit: '30kb' }));
app.use(express.static(path.join(__dirname, 'public')));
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
  `);
  const p = await pool.query('SELECT COUNT(*) FROM polls');
  if (Number(p.rows[0].count) === 0) {
    await pool.query('INSERT INTO polls(question, options) VALUES ($1,$2)', ['Should schools teach practical financial literacy as a compulsory subject?', JSON.stringify(['Absolutely — it is an essential life skill', 'Yes, but as an optional module', 'No — the curriculum is already crowded', 'Undecided'])]);
  }
  const b = await pool.query('SELECT COUNT(*) FROM board');
  if (Number(b.rows[0].count) === 0) await pool.query('INSERT INTO board(display_name,role,description,sort_order) VALUES ($1,$2,$3,0)', ['Founder / Administrator', 'Founder', 'Platform direction, membership decisions and administration']);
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
  res.json({ polls:pollData, featured:featured.rows[0] || null, debates:debates.rows, board:boardRows.rows, statements:statements.rows });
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
app.use((err,req,res,next)=>{console.error(err);res.status(500).json({error:'Something went wrong. Please try again.'});});
const port=process.env.PORT||3000;
init().then(()=>app.listen(port,()=>console.log(`F.R.O.N.T.I.E.R running on ${port}`))).catch(e=>{console.error('Database setup failed:',e);process.exit(1);});

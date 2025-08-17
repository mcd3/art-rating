import fs from "fs";
import express from "express";
import http from "http";
import { Server as SocketIO } from "socket.io";
import sqlite3 from "sqlite3";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ────────────────────────────── App base
const app = express();
const server = http.createServer(app);
const io = new SocketIO(server, { cors: { origin: "*", methods: ["GET", "POST"] } });

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json());
app.use(cookieParser());

// ────────────────────────────── DB (SQLite)
sqlite3.verbose();
const db = new sqlite3.Database(path.join(__dirname, "data.db"));

db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS comments(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    art TEXT NOT NULL,
    nick TEXT NOT NULL,
    score10 INTEGER NOT NULL CHECK(score10 BETWEEN 1 AND 10),
    stars REAL NOT NULL,
    comment TEXT,
    created_at INTEGER NOT NULL,
    ip TEXT, ua TEXT,
    hidden INTEGER NOT NULL DEFAULT 0
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS artworks(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    art TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    image_path TEXT,
    published INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )`);
});

// ────────────────────────────── Static
app.use(express.static(path.join(__dirname, "public"), {
  setHeaders(res){ res.setHeader("Cache-Control","no-store"); }
}));

// ────────────────────────────── Utils
const clamp = (n,min,max)=> Math.max(min, Math.min(max, n));
const nowMs = ()=> Date.now();

// ────────────────────────────── API pública (guardar y listar)
app.post("/api/save_comment", (req, res) => {
  const { art, nick, score10, comment } = req.body || {};
  if (!art || !nick || typeof score10 !== "number") {
    return res.status(400).json({ ok: false, error: "invalid_input" });
  }

  const s10 = clamp(Math.round(score10), 1, 10);
  const stars = Math.round(s10) / 2; // medias de 0.5
  const comm = (comment || "").toString().slice(0, 200);
  const ts = nowMs();

  db.run(
    `INSERT INTO comments(art,nick,score10,stars,comment,created_at,ip,ua)
     VALUES(?,?,?,?,?,?,?,?)`,
    [
      art,
      nick.toString().slice(0, 50),
      s10,
      stars,
      comm,
      ts,
      (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").toString().slice(0,45),
      (req.headers["user-agent"] || "").toString().slice(0,200)
    ],
    function (err) {
      if (err) {
        console.error("DB insert error", err);
        return res.status(500).json({ ok: false, error: "db_error" });
      }
      // push en tiempo real a la "sala" del art
      io.to(`art-${art}`).emit("new-comment", {
        art, nick, score10: s10, stars, comment: comm, ts
      });
      res.json({ ok: true });
    }
  );
});

app.get("/api/list_comments", (req, res) => {

app.get("/api/default-art", (req,res)=>{ res.json({ art: DEFAULT_ART }); });
app.post("/api/default-art", (req,res)=>{
  const art = (req.body?.art||"").toString().trim();
  if(!art) return res.status(400).json({ok:false,error:"missing_art"});
  DEFAULT_ART = art;
  const ok = saveDefaultArtToDisk(art);
  res.json({ ok, art: DEFAULT_ART });
});

  const art = (req.query.art || "").toString();
  const take = clamp(parseInt(req.query.take || "50", 10) || 50, 1, 200);
  if (!art) return res.status(400).json({ ok: false, error: "missing_art" });

  db.all(
    `SELECT art,nick,score10,stars,comment,created_at as ts
     FROM comments
     WHERE art=? AND hidden=0
     ORDER BY created_at DESC
     LIMIT ?`,
    [art, take],
    (err, rows) => {
      if (err) return res.status(500).json({ ok: false, error: "db_error" });
      res.json({ ok: true, items: rows || [] });
    }
  );
});

// ---- ADMIN: listar comentarios (incluye todos, últimos primero)
app.get("/api/admin/comments", (req,res)=>{
  const art = (req.query.art || "").toString();
  const take = Math.min(parseInt(req.query.take||"200",10) || 200, 500);
  if(!art) return res.status(400).json({ok:false,error:"missing_art"});

  db.all(
    `SELECT id, art, nick, score10, stars, comment, created_at AS ts
     FROM comments
     WHERE art=?
     ORDER BY created_at DESC
     LIMIT ?`,
    [art, take],
    (err, rows)=>{
      if(err) return res.status(500).json({ok:false,error:"db_error"});
      res.json({ok:true, items: rows || []});
    }
  );
});

// ---- ADMIN: borrar comentario (eliminar definitivo)
app.post("/api/admin/comments/delete", (req,res)=>{
  const { id } = req.body || {};
  if(!id) return res.status(400).json({ok:false,error:"missing_id"});
  db.run(`DELETE FROM comments WHERE id=?`, [id], (err)=>{
    if(err) return res.status(500).json({ok:false,error:"db_error"});
    res.json({ok:true});
  });
});

// ────────────────────────────── Sockets (join por art)
io.on("connection", (socket) => {
  socket.on("join", (art) => {
    if (typeof art === "string" && art.length > 0) {
      socket.join(`art-${art}`);
    }
  });
});


// Obtener datos de una obra concreta
app.get("/api/art/:id", async (req, res) => {
  const id = req.params.id;
  try {
    const row = await db.get("SELECT id, title, image FROM artworks WHERE id = ?", [id]);
    if (!row) return res.status(404).json({ error: "not_found" });
    res.json(row);
  } catch (e) {
    console.error("DB error /api/art/:id", e);
    res.status(500).json({ error: "db_error" });
  }
});


// ────────────────────────────── Páginas especiales

// 1) SPLASH: muestra "JABenito.es", a los 20s entra en fullscreen y abre /display.
//    Si se pulsa una tecla, sale a /admin.
app.get("/splash", (req, res) => {
  const art = (req.query.art || "obra-123").toString();
  res.send(`<!doctype html>
<html lang="es"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Splash</title>
<style>
  html,body{height:100%;margin:0;background:#000;color:#fff;font-family:system-ui,Segoe UI,Roboto,Arial,sans-serif}
  .center{height:100%;display:grid;place-items:center}
  h1{font-size:10vw;letter-spacing:.02em;margin:0}
  .sub{position:fixed;bottom:24px;width:100%;text-align:center;color:#aaa;font-size:14px}
</style>
</head>
<body>
  <div class="center"><h1>JABenito.es</h1></div>
  <div class="sub">Pulsa cualquier tecla para administrar</div>
<script>
  const art = ${JSON.stringify(art)};
  function goKiosk(){
    const el = document.documentElement;
    if (el.requestFullscreen) el.requestFullscreen().catch(()=>{});
    setTimeout(()=>{ location.replace('/display.html'; }, 250);
  }
  // tecla → salir a admin
  window.addEventListener('keydown', async ()=>{
    try{ if(document.fullscreenElement) await document.exitFullscreen(); }catch(e){}
    location.href = '/admin.html';
  });
  // auto a kiosko tras 20s
  setTimeout(goKiosk, 20000);
</script>
</body></html>`);
});

// 2) ADMIN: vista mínima con botón para volver a kiosko y abrir formulario
app.get("/admin", (req, res) => {
  const art = (req.query.art || "obra-123").toString();
  res.send(`<!doctype html>
<html lang="es"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Administración</title>
<style>
  html,body{height:100%;margin:0;background:#0b0e13;color:#e6eefc;font-family:system-ui,Segoe UI,Roboto,Arial,sans-serif}
  .wrap{height:100%;display:grid;place-items:center;padding:24px}
  .card{background:#121722;border:1px solid #1f2735;border-radius:16px;padding:22px;min-width:280px;max-width:680px}
  h1{margin-top:0}
  button{padding:12px 16px;border:0;border-radius:12px;background:#2a6bff;color:#fff;font-weight:700;cursor:pointer}
  .row{display:grid;gap:12px}
  label{display:block;color:#cdd5e0}
  input[type=text]{width:100%;padding:10px;border-radius:10px;border:1px solid #202a3a;background:#0c111b;color:#e6eefc}
  a{color:#9ec1ff}
</style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <h1>Administración</h1>
      <div class="row">
        <label>ID de la obra (art)</label>
        <input id="artId" value="${art}" />
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button id="toKiosk">Volver a modo kiosko</button>
          <a id="formLink" target="_blank">Abrir formulario (rate.html)</a>
        </div>
      </div>
      <p style="color:#9db0c7;margin-top:14px">
        Pulsa el botón para ir a pantalla completa y mostrar el muro.<br/>
        Atajo: tecla <strong>K</strong> también vuelve a kiosko.
      </p>
    </div>
  </div>
<script>
  const artInput = document.getElementById('artId');
  const formLink = document.getElementById('formLink');
  function updateLinks(){
    const art = artInput.value.trim() || 'obra-123';
    formLink.href = '/rate.html';
  }
  updateLinks();
  artInput.addEventListener('input', updateLinks);

  document.getElementById('toKiosk').addEventListener('click', async ()=>{
    try{
      const el = document.documentElement;
      if (el.requestFullscreen) await el.requestFullscreen();
    }catch(e){}
    const art = artInput.value.trim() || 'obra-123';
    location.href = '/display.html';
  });

  window.addEventListener('keydown', async (e)=>{
    if(e.key.toLowerCase()==='k'){
      try{ if(!document.fullscreenElement){ await document.documentElement.requestFullscreen(); } }catch(e){}
      const art = artInput.value.trim() || 'obra-123';
      location.href = '/display.html';
    }
  });
</script>
</body></html>`);
});

// 3) DISPLAY: muro en vivo (pantalla completa). Cualquier tecla → salir a admin
app.get("/display", (req, res) => {
  const art = (req.query.art || "obra-123").toString();
  res.send(`<!doctype html>
<html lang="es"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Muro</title>
<style>
  html,body{height:100%;margin:0;background:#06080f;color:#e6eefc;font-family:system-ui}
  header{display:flex;justify-content:space-between;align-items:center;padding:12px 14px;background:#0a1220;border-bottom:1px solid #152037}
  .grid{padding:16px;display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px}
  .card{background:#0d1422;border:1px solid #16233d;border-radius:16px;padding:12px;opacity:0;transform:translateY(10px);animation:pop .4s forwards}
  @keyframes pop{to{opacity:1;transform:translateY(0)}}
  .muted{color:#9db0c7;font-size:12px}
  .empty{opacity:.7;text-align:center;padding:40px 0}
  .title{font-size:18px;font-weight:700}
  .artbox{display:flex;flex-direction:column;align-items:center;gap:8px;padding:10px}
  .artbox img{max-width:80vw;max-height:40vh;border-radius:12px;border:1px solid #20304f}
</style>
</head>
<body>
<header>
  <div><strong>Muro en vivo</strong> · <span id="art"></span></div>
  <div class="muted">Pulsa cualquier tecla para administrar</div>
</header>
<main class="grid" id="list"><div class="empty" id="empty">Sin comentarios todavía…</div></main>
<audio id="ding" preload="auto" src="data:audio/mp3;base64,//uQZAAAA...reemplaza_por_un_beep_base64..."></audio>
<script src="/socket.io/socket.io.js"></script>
<script>
  const art = ${JSON.stringify(art)};
  document.getElementById('art').textContent = art;
  const list = document.getElementById('list'); const empty = document.getElementById('empty'); const ding = document.getElementById('ding');

  function addItem(it, play=false){
    empty?.remove();
    const card = document.createElement('div'); card.className='card';
    const when = new Date(it.ts||Date.now());
    card.innerHTML = '<div class="title">'+(it.nick||'Anónimo').replace(/[<>&]/g,s=>({'<':'&lt;','>':'&gt;','&':'&amp;'}[s]))+'</div>'
                   + '<div class="muted">'+when.toLocaleString()+' · '+(it.stars||0).toFixed(1)+' ★</div>'
                   + '<div>'+(it.comment||'')+'</div>';
    if(play){ try{ding.currentTime=0; ding.play();}catch(e){} }
    list.prepend(card);
  }

  (async()=>{
    try{
      const r = await fetch('/api/list_comments?art='+encodeURIComponent(art)+'&take=50');
      const j = await r.json();
      if(j.ok && j.items.length){
        empty.remove();
        j.items.sort((a,b)=>b.ts-a.ts).forEach(i=>addItem(i,false));
      }
    }catch(e){}
  })();

  const socket = io(); socket.emit('join', art);
  socket.on('new-comment', i=> addItem(i,true));

  // Tecla → salir de fullscreen (si lo hay) y abrir admin
  window.addEventListener('keydown', async ()=>{
    try{ if(document.fullscreenElement) await document.exitFullscreen(); }catch(e){}
    location.href = '/admin.html';
  });
</script>
</body></html>`);
});

// ────────────────────────────── Arranque
const PORT = process.env.PORT || 3000;

// Fuerza usar los HTML nuevos aunque alguien pida las rutas antiguas
app.get('/display', (req,res) => {
  const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  res.redirect('/display.html' + q);
});
app.get('/splash', (req,res) => {
  const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  res.redirect('/splash.html' + q);
});

server.listen(PORT, () => console.log(`Servidor OK en http://0.0.0.0:${PORT}`));
app.get("/", (req,res) => {
  res.redirect("/splash.html");
});

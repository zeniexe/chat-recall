// Search everything you and Claude Code ever said to each other, plus your notes and every picture, sound, video and model in a folder, in one place.
// It lives in one file on your PC. Nothing goes online and it does not use your Claude plan.
//   node recall.js -work ./my-folder "flower sketch"     (-n 20 for more, -kind picture, -since 2026-12-01)
const fs = require('fs'),
  path = require('path'),
  os = require('os'),
  crypto = require('crypto');
const WIN = process.platform === 'win32',
  DAY = 864e5;
const SKIP =
  /(^|[\\/])(node_modules|\.git|_to_delete|backup[^\\/]*|before[^\\/]*|rooms|to-omen|__pycache__|voice|voice maker|site-packages|env|venv|sounds|fonts|vendor|app|User Data|transfer)([\\/]|$)/i;
const KIND = {
  png: 'picture',
  jpg: 'picture',
  jpeg: 'picture',
  webp: 'picture',
  gif: 'picture',
  wav: 'sound',
  mp3: 'sound',
  ogg: 'sound',
  mp4: 'video',
  webm: 'video',
  glb: 'model',
  stl: 'model',
  html: 'page',
  svg: 'page',
};
// a line that looks like it holds a secret never goes in
const SECRET =
  /\b(pass ?words?|passwd|pass ?code|pin (?:number|code)|ssn|social security|routing (?:number|#)|cvv|api[ _-]?key|secret[ _-]?key|access[ _-]?token|auth[ _-]?token)\b\s*(?:is|was|:|=|#)|\b(?:sk|pk|ghp|gho|shpat|xox[bp])[-_][A-Za-z0-9_-]{12,}|\b\d{3}-\d{2}-\d{4}\b|\b(?:\d{4}[ -]){3}\d{4}\b/i;
const clean = (s) =>
  String(s || '')
    .split('\n')
    .filter((l) => !SECRET.test(l))
    .join('\n')
    .replace(/\u0000/g, '');
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

function open(file) {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`pragma journal_mode=wal;pragma synchronous=normal;pragma busy_timeout=4000;
create table if not exists d(id integer primary key,kind text,at integer,title text,path text,chat text,src text,uid text unique,body text,reply text);
create index if not exists d_at on d(at);create index if not exists d_src on d(src);create table if not exists seen(src text primary key,sig text,off integer);
create virtual table if not exists f using fts5(title,body,reply,tokenize='porter unicode61 remove_diacritics 2');`);
  const q = {
    add: db.prepare(
      'insert or ignore into d(kind,at,title,path,chat,src,uid,body,reply) values(?,?,?,?,?,?,?,?,?)',
    ),
    fadd: db.prepare('insert into f(rowid,title,body,reply) values(?,?,?,?)'),
    seen: db.prepare('select sig,off from seen where src=?'),
    mark: db.prepare(
      'insert into seen(src,sig,off) values(?,?,?) on conflict(src) do update set sig=excluded.sig,off=excluded.off',
    ),
  };
  const put = (x) => {
    const r = q.add.run(
      x.kind,
      Math.round(x.at) || 0,
      x.title || '',
      x.path || '',
      x.chat || '',
      x.src,
      x.uid,
      x.body || '',
      x.reply || '',
    );
    if (r.changes) q.fadd.run(r.lastInsertRowid, x.title || '', x.body || '', x.reply || '');
    return r.changes;
  };
  const drop = (src) => {
    db.prepare('delete from f where rowid in (select id from d where src=?)').run(src);
    db.prepare('delete from d where src=?').run(src);
  };
  const tx = (f) => {
    db.exec('begin');
    try {
      const r = f();
      db.exec('commit');
      return r;
    } catch (e) {
      db.exec('rollback');
      throw e;
    }
  };
  return {
    db,
    put,
    drop,
    tx,
    seen: (s) => q.seen.get(s),
    mark: (s, sig, off = 0) => q.mark.run(s, sig, off),
  };
}

// ---- what the user said and what came back. One entry for each time the user spoke
const said = (c) => {
  let t =
    typeof c === 'string'
      ? c
      : Array.isArray(c)
        ? c
            .filter((b) => b.type === 'text')
            .map((b) => b.text)
            .join('\n')
        : '';
  return t
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<(command-[a-z]+|local-command-[a-z]+|task-notification|ide_[a-z_]+)>[\s\S]*?<\/\1>/g, '')
    .replace(/^\s*\[voice\]\s*/i, '')
    .replace(/\n\nFiles I attached:\n[\s\S]*$/, '')
    .replace(/\[\[[^\]]*\]\]/g, '')
    .trim();
};
const NOISE =
  /^(\[Request interrupted|Caveat: The messages below|This session is being continued|Base directory for this skill|API Error|Tool loaded\.?$|No response requested)/i;
function chat(M, file) {
  let z;
  try {
    z = fs.statSync(file);
  } catch {
    return 0;
  }
  const o = M.seen(file);
  if (o && o.off === z.size) return 0;
  let from = o && o.off < z.size ? o.off : 0;
  if (o && o.off > z.size) {
    M.drop(file);
    from = 0;
  }
  const id = path.basename(file, '.jsonl'),
    fd = fs.openSync(file, 'r'),
    B = Buffer.alloc(1 << 22);
  let pos = from,
    rest = Buffer.alloc(0),
    end = from,
    cur = null,
    n = 0;
  const save = () => {
    if (!cur) return;
    const x = cur;
    cur = null;
    if (!x.body && !x.reply) return;
    n += M.put({
      kind: 'talk',
      at: x.at,
      title: '',
      path: file,
      chat: id,
      src: file,
      uid: x.uid,
      body: clean(x.body).slice(0, 6000),
      reply: clean(x.reply).slice(0, 9000),
    });
  };
  const line = (s, at0) => {
    if (s.length < 20 || !/"type":"(user|assistant)"/.test(s.length > 4e5 ? s.slice(0, 4e5) : s)) return;
    if (
      s.includes('"type":"tool_result"') ||
      s.includes('"isMeta":true') ||
      s.includes('"isCompactSummary":true') ||
      s.includes('"isSidechain":true')
    )
      return;
    if (s.length > 4e6) return;
    let j;
    try {
      j = JSON.parse(s);
    } catch {
      return;
    }
    const c = j.message?.content,
      at = +new Date(j.timestamp) || z.mtimeMs;
    if (j.type === 'user') {
      const t = said(c);
      if (!t || NOISE.test(t)) return;
      save();
      cur = { uid: 't' + (j.uuid || sha(id + at + t)), at, body: t, reply: '', from: at0 };
    } else if (j.type === 'assistant' && Array.isArray(c)) {
      const t = c
        .filter((b) => b.type === 'text')
        .map((b) => b.text.replace(/\[\[[^\]]*\]\]/g, ''))
        .join('\n')
        .trim();
      if (t && cur) cur.reply += (cur.reply ? '\n' : '') + t;
    }
  };
  M.tx(() => {
    for (;;) {
      const k = fs.readSync(fd, B, 0, B.length, pos);
      if (!k) break;
      pos += k;
      let b = rest.length ? Buffer.concat([rest, B.subarray(0, k)]) : B.subarray(0, k),
        i,
        s = 0;
      while ((i = b.indexOf(10, s)) >= 0) {
        line(b.toString('utf8', s, i), end);
        end += i - s + 1;
        s = i + 1;
      }
      rest = Buffer.from(b.subarray(s));
    }
    // the last thing the user said may still be getting its answer. Come back for it next time, unless it has been quiet a while
    if (cur && Date.now() - z.mtimeMs < 6e5) end = cur.from;
    else save();
    M.mark(file, String(z.mtimeMs | 0), end);
  });
  fs.closeSync(fd);
  return n;
}

// ---- notes, cut at their headings so an answer lands on the right part
function note(M, file) {
  let z;
  try {
    z = fs.statSync(file);
  } catch {
    return 0;
  }
  if (z.size > 6e5) return 0;
  const sig = `${Math.round(z.mtimeMs)}.${z.size}`,
    o = M.seen(file);
  if (o?.sig === sig) return 0;
  const t = fs.readFileSync(file, 'utf8').replace(/^---\n[\s\S]*?\n---\n/, ''),
    name = path.basename(file).replace(/\.\w+$/, '');
  const day = /(20\d\d)-(\d\d)-(\d\d)/.exec(name),
    at = day ? +new Date(+day[1], day[2] - 1, +day[3], 12) : z.mtimeMs;
  const P = [];
  let h = '',
    b = [];
  const cut = () => {
    const s = b.join('\n').trim();
    if (s) for (let i = 0; i < s.length; i += 1800) P.push([h, s.slice(i, i + 1800)]);
    b = [];
  };
  for (const l of t.split(/\r?\n/)) {
    const m = /^#{1,3}\s+(.+)/.exec(l);
    if (m) {
      cut();
      h = m[1].trim();
    } else b.push(l);
  }
  cut();
  return M.tx(() => {
    M.drop(file);
    let n = 0;
    P.slice(0, 120).forEach(([h, s], i) => {
      n += M.put({
        kind: 'note',
        at,
        title: h && h !== name ? `${name}: ${h}` : name,
        path: file,
        src: file,
        uid: 'n' + sha(file + i),
        body: clean(s),
      });
    });
    M.mark(file, sig);
    return n;
  });
}

// ---- things that got made. The words are its name and the folders it lives in
const words = (s) =>
  s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
function made(M, file, z, root) {
  const sig = `${Math.round(z.mtimeMs)}.${z.size}`,
    o = M.seen(file);
  if (o?.sig === sig) return 0;
  const k = KIND[path.extname(file).slice(1).toLowerCase()],
    name = words(path.basename(file).replace(/\.\w+$/, '')),
    where = words(path.relative(root, path.dirname(file)).split(/[\\/]/).join(' '));
  M.drop(file);
  const n = M.put({
    kind: k,
    at: z.mtimeMs,
    title: name,
    path: file,
    src: file,
    uid: 'm' + sha(file),
    body: where,
  });
  M.mark(file, sig);
  return n;
}
function* walk(d, n = 0) {
  if (n > 9) return;
  let L;
  try {
    L = fs.readdirSync(d, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of L) {
    const f = path.join(d, e.name);
    if (SKIP.test(path.sep + e.name + path.sep) || e.name.startsWith('.') || e.isSymbolicLink()) continue;
    if (e.isDirectory()) yield* walk(f, n + 1);
    else yield f;
  }
}
function sweep(M, { work, chats, say = () => {} }) {
  const t0 = Date.now();
  let n = 0;
  for (const c of chats) {
    let D;
    try {
      D = fs.readdirSync(c);
    } catch {
      continue;
    }
    for (const d of D) {
      let L;
      try {
        L = fs.readdirSync(path.join(c, d));
      } catch {
        continue;
      }
      for (const f of L)
        if (f.endsWith('.jsonl')) {
          n += chat(M, path.join(c, d, f));
          say('chats');
        }
    }
  }
  const F = new Map(),
    here = new Set(),
    texts = [];
  for (const f of walk(work)) {
    const x = path.extname(f).slice(1).toLowerCase();
    if (x === 'md' || x === 'txt') {
      texts.push(f);
      here.add(f);
    } else if (KIND[x]) {
      /* working folders: the finished film counts, the thousands of frames and screen pictures do not */ const d =
        path.dirname(f);
      (F.get(d) || F.set(d, []).get(d)).push(f);
    }
  }
  for (const f of texts) {
    try {
      n += note(M, f);
    } catch {}
  }
  say('notes');
  // a folder with hundreds of pictures is frames from a film, not things the user would look for
  M.tx(() => {
    for (const L of F.values()) {
      const pics = L.filter((f) => /\.(png|jpe?g|webp)$/i.test(f)),
        flood =
          pics.length > 120 ||
          (pics.length > 30 &&
            pics.filter((f) => /(^|\D)\d{3,}\.\w+$/.test(path.basename(f))).length > pics.length * 0.7);
      for (const f of L) {
        if (flood && /\.(png|jpe?g|webp)$/i.test(f)) continue;
        let z;
        try {
          z = fs.statSync(f);
        } catch {
          continue;
        }
        if (z.size < 2000 || z.size > 2e9) continue;
        here.add(f);
        n += made(M, f, z, work);
      }
    }
    // gone from the disk, gone from here. What was said stays
    for (const r of M.db.prepare("select distinct src from d where kind<>'talk'").all())
      if (!here.has(r.src) && !fs.existsSync(r.src)) {
        M.drop(r.src);
        M.db.prepare('delete from seen where src=?').run(r.src);
      }
  });
  return { added: n, ms: Date.now() - t0, ...count(M) };
}
const count = (M) => {
  const o = {};
  for (const r of M.db.prepare('select kind,count(*) n from d group by kind').all()) o[r.kind] = r.n;
  const s = M.db.prepare('select min(at) a,max(at) b,count(*) n from d where at>0').get();
  return { by: o, total: s.n, from: s.a, to: s.b };
};

// ---- asking. Plain words, the way the user talks: "that flower from last night", "pictures of the hoodie in July"
const STOP = new Set(
  'a an and any are as at be been but by can could did do does for from get give had has have he her him his how i if im in into is it its just like look me memory mine my now of off on one or our out over pull really remember said say saying search show so some that thats the their them then there these they thing things think this those to told tell up us was we were what whats when where which who why will with would yeah you your about bro man dude please find us once time'.split(
    ' ',
  ),
);
const MON = 'january february march april may june july august september october november december'.split(
    ' ',
  ),
  WD = 'sunday monday tuesday wednesday thursday friday saturday'.split(' ');
function dates(q, now = Date.now()) {
  let s =
      ' ' +
      q
        .toLowerCase()
        .replace(/[^a-z0-9' -]/g, ' ')
        .replace(/\s+/g, ' ') +
      ' ',
    a = 0,
    b = 0;
  const n = new Date(now),
    d0 = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime(),
    add = (d, k) => {
      const x = new Date(d);
      x.setDate(x.getDate() + k);
      return +x;
    },
    take = (r, f) => {
      if (a) return;
      const m = r.exec(s);
      if (!m) return;
      [a, b] = f(m);
      s = s.replace(m[0], ' ');
    };
  take(/ (last night) /, () => [add(d0, -1) + 17 * 36e5, d0 + 5 * 36e5]);
  take(/ (yesterday) /, () => [add(d0, -1), d0]);
  take(/ (today|this morning|tonight|earlier) /, () => [d0, add(d0, 1)]);
  take(/ (this week) /, () => [add(d0, -n.getDay()), add(d0, 1)]);
  take(/ (last week) /, () => [add(d0, -n.getDay() - 7), add(d0, -n.getDay())]);
  take(/ (this month) /, () => [+new Date(n.getFullYear(), n.getMonth(), 1), add(d0, 1)]);
  take(/ (last month) /, () => [
    +new Date(n.getFullYear(), n.getMonth() - 1, 1),
    +new Date(n.getFullYear(), n.getMonth(), 1),
  ]);
  take(/ (\d+|a|two|three|four|five|six) (day|week|month)s? ago /, (m) => {
    const k = +m[1] || { a: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }[m[1]] || 1,
      w = { day: 1, week: 7, month: 30 }[m[2]];
    return [add(d0, -k * w - (w > 1 ? (w / 2) | 0 : 0)), add(d0, -k * w + (w > 1 ? (w / 2) | 0 : 0) + 1)];
  });
  take(new RegExp(` (?:on |back in |in )?(${MON.join('|')}) (\\d{1,2})(?:st|nd|rd|th)? `), (m) => {
    const mo = MON.indexOf(m[1]);
    let x = new Date(n.getFullYear(), mo, +m[2]);
    if (+x > now) x = new Date(n.getFullYear() - 1, mo, +m[2]);
    return [+x, add(x, 1)];
  });
  take(new RegExp(` (?:back in|in|from|during|since) (${MON.join('|')}) `), (m) => {
    const mo = MON.indexOf(m[1]);
    let y = n.getFullYear();
    if (mo > n.getMonth()) y--;
    return [+new Date(y, mo, 1), /since/.test(m[0]) ? add(d0, 1) : +new Date(y, mo + 1, 1)];
  });
  take(new RegExp(` (?:on |last |this )?(${WD.join('|')}) `), (m) => {
    let k = (n.getDay() - WD.indexOf(m[1]) + 7) % 7;
    if (!k && /last/.test(m[0])) k = 7;
    return [add(d0, -k), add(d0, -k + 1)];
  });
  return { q: s.trim(), a, b };
}
const KW = [
  [/\b(pictures?|photos?|images?|pics?|renders?|screenshots?)\b/i, ['picture']],
  [/\b(videos?|clips?|films?|movies?)\b/i, ['video']],
  [/\b(sounds?|sound effects?|audio)\b/i, ['sound']],
  [/\b(3d|models?)\b/i, ['model', 'picture']],
  [/\b(notes?|handoffs?)\b/i, ['note']],
  [/\b(chats?|conversations?)\b/i, ['talk']],
];
function ask(M, q0, { n = 40, kind = '', since = 0, now = Date.now(), raw = 0 } = {}) {
  const D = dates(q0, now);
  let q = D.q,
    K = kind ? [kind] : null;
  if (!K && !raw)
    for (const [r, k] of KW)
      if (r.test(q) && (D.a || q.replace(r, '').trim())) {
        K = k;
        q = q.replace(r, ' ');
        break;
      }
  const W = [
      ...new Set(
        q
          .toLowerCase()
          .replace(/'/g, '')
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length > 1 && !STOP.has(w)),
      ),
    ].slice(0, 10),
    a = since || D.a,
    b = D.b || 9e15,
    wh = (K ? ` and d.kind in (${K.map(() => '?').join()})` : '') + ' and d.at>=? and d.at<?',
    args = [...(K || []), a, b];
  if (!W.length) {
    if (!a && !K) return { hits: [], words: [], span: null, kinds: K };
    return {
      hits: M.db
        .prepare(`select id,kind,at,title,path,chat,body,reply from d where 1${wh} order by at desc limit ?`)
        .all(...args, n)
        .map((r) => row(r, [])),
      words: [],
      span: a ? [a, D.b || now] : null,
      kinds: K,
    };
  }
  const mine = /\b(did i|i (said|say|told|tell|asked|wanted)|we (said|talked|talk|decided))\b/i.test(q0);
  const S = M.db.prepare(
      `select d.id,d.kind,d.at,d.title,d.path,d.chat,d.body,d.reply,bm25(f,6.0,3.0,1.0) s from f join d on d.id=f.rowid where f match ?${wh} order by s limit 240`,
    ),
    m = W.map((w) => (w.length > 3 ? `"${w}"*` : `"${w}"`));
  const R = S.all(m.join(' OR '), ...args).map((r) => {
    const t = (r.title + ' ' + r.body + ' ' + r.reply).toLowerCase(),
      head = (r.title + ' ' + r.body.slice(0, 400)).toLowerCase();
    let c = 0,
      h = 0;
    for (const w of W) {
      const x = w.length > 5 ? w.slice(0, -2) : w;
      if (t.includes(x)) c++;
      if (head.includes(x)) h++;
    }
    const age = Math.max(0, (now - r.at) / DAY);
    return {
      ...r,
      sc:
        -r.s *
        (0.35 + 0.65 * (c / W.length) ** 2) *
        (1 + (0.35 * h) / W.length) *
        (1 + 0.5 * Math.exp(-age / 21)) *
        (mine && (r.kind === 'talk' || /[\\/]Remember[\\/]/.test(r.path)) ? 1.6 : 1),
    };
  });
  /* "that thing with the sounds" is not always about a sound file */ if (!R.length && K && !kind)
    return ask(
      M,
      q0.replace(
        /\b(pictures?|photos?|images?|pics?|renders?|screenshots?|videos?|clips?|films?|movies?|sounds?|audio|3d|models?|notes?|handoffs?|chats?|conversations?)\b/gi,
        (m) => m.toLowerCase().replace(/s$/, '') + '~',
      ),
      { n, since, now, kind: '', raw: 1 },
    );
  R.sort((x, y) => y.sc - x.sc);
  const seen = new Map(),
    out = [];
  for (const r of R) {
    const k = r.kind === 'talk' ? r.body.slice(0, 80) : r.path,
      z = seen.get(k) || 0;
    if (z >= (r.kind === 'note' ? 2 : 1)) continue;
    seen.set(k, z + 1);
    out.push(row(r, W));
    if (out.length >= n) break;
  }
  return { hits: out, words: W, span: a ? [a, D.b || now] : null, kinds: K };
}
// the part of it that matters, around the first word that hit
function near(t, W, n = 230) {
  t = String(t || '')
    .replace(/[*_`#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  let i = -1;
  const l = t.toLowerCase();
  for (const w of W) {
    const k = l.indexOf(w.length > 5 ? w.slice(0, -2) : w);
    if (k >= 0 && (i < 0 || k < i)) i = k;
  }
  const a = i > 90 ? t.lastIndexOf(' ', i - 60) + 1 : 0;
  return (a ? '... ' : '') + t.slice(a, a + n) + (t.length > a + n ? ' ...' : '');
}
const row = (r, W) => ({
  id: r.id,
  kind: r.kind,
  at: r.at,
  title: r.title,
  path: r.path,
  chat: r.chat,
  ...(r.kind === 'talk'
    ? { me: near(r.body, W, 200), he: near(r.reply, W, 260) }
    : r.kind === 'note'
      ? { me: near(r.body, W, 280) }
      : { me: r.body }),
});
// everything as dots on one line of time, for the picture of it
const quip = (s) => {
  s = String(s || '')
    .split('\n')[0]
    .replace(/https?:\S+|[A-Z]:\\\S+|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length >= 14 &&
    /[a-z]{3}/i.test(s) &&
    !/^[<{[]|^PS\b|^\W*\d+[:.\d]*\s|^(claude|npm|git|cd|node|python|pip) |--\w|\w>\s/.test(s) &&
    s.replace(/[^a-z ]/gi, '').length > s.length * 0.85
    ? s.length > 110
      ? s.slice(0, 110).replace(/\s\S*$/, '') + ' ...'
      : s
    : '';
};
const sky = (M) =>
  M.db
    .prepare(
      "select id,kind,at,title,path,length(body)+length(reply) z,case when kind='talk' then substr(body,1,130) end b from d where at>0 order by at",
    )
    .all()
    .map((r) => [
      r.id,
      r.kind,
      r.at,
      r.kind === 'talk' ? quip(r.b) : r.kind === 'note' ? '' : r.title,
      r.kind === 'talk' || r.kind === 'note' ? '' : r.path,
      r.z,
    ]);
const one = (M, id) =>
  M.db.prepare('select id,kind,at,title,path,chat,body,reply from d where id=?').get(id) || null;

const DB = (ud) => path.join(ud, 'memory.db'),
  UD = () => path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'chat-recall'),
  ROOTS = () => [path.join(os.homedir(), '.claude', 'projects')];
// ---- the side Omen holds. The work happens in another process
function host({ utilityProcess, ud, work, on = () => {}, log = () => {} }) {
  let w = null,
    id = 0,
    tries = 0,
    dead = false,
    T0 = null;
  const rest = () => {
    clearTimeout(T0);
    T0 = setTimeout(() => {
      if (wait.size) return rest();
      const q = w;
      w = null;
      try {
        q?.kill();
      } catch {}
    }, 4 * 6e4);
  };
  const wait = new Map();
  function up() {
    if (dead) return null;
    rest();
    if (w) return w;
    w = utilityProcess.fork(__filename, ['--worker'], { serviceName: 'recall', stdio: 'ignore' });
    const me = w;
    w.on('message', (m) => {
      if (m.id) {
        const f = wait.get(m.id);
        wait.delete(m.id);
        f?.(m.r);
      } else on(m);
    });
    w.on('exit', () => {
      if (me !== w) return;
      w = null;
      for (const f of wait.values()) f(null);
      wait.clear();
      tries++;
    });
    w.postMessage({ t: 'init', db: DB(ud), work, chats: ROOTS() });
    return w;
  }
  const call = (t, x = {}, ms = 15000) =>
    new Promise((y) => {
      if (tries > 6 || !up()) return y(null);
      const k = ++id,
        T = setTimeout(() => {
          wait.delete(k);
          y(null);
        }, ms);
      wait.set(k, (r) => {
        clearTimeout(T);
        y(r);
      });
      w.postMessage({ t, id: k, ...x });
    });
  return {
    start: up,
    ask: (q, o) => call('ask', { q, o }),
    sky: () => call('sky'),
    one: (i) => call('one', { i }),
    sweep: () => call('sweep', {}, 18e4),
    count: () => call('count'),
    stop() {
      dead = true;
      try {
        w?.kill();
      } catch {}
      w = null;
    },
  };
}
if (process.parentPort && process.argv.includes('--worker')) {
  const P = process.parentPort;
  let M = null,
    x = null,
    busy = false,
    last = 0;
  const go = () => {
    if (busy || !M) return null;
    busy = true;
    try {
      const r = sweep(M, x);
      P.postMessage({ t: 'swept', ...r });
      return r;
    } catch (e) {
      P.postMessage({ t: 'err', why: String(e.message) });
      return null;
    } finally {
      busy = false;
    }
  };
  P.on('message', ({ data: m }) => {
    const back = (r) => m.id && P.postMessage({ id: m.id, r });
    try {
      if (m.t === 'init') {
        x = m;
        try {
          os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch {}
        M = open(m.db);
        go();
        last = Date.now();
      } else if (!M) back(null);
      else if (
        m.t === 'ask' || m.t === 'sky'
          ? (Date.now() - last > 45e3 && ((last = Date.now()), go()), m.t === 'ask')
          : 0
      )
        back(ask(M, String(m.q || ''), m.o || {}));
      else if (m.t === 'sky') back({ dots: sky(M), ...count(M) });
      else if (m.t === 'one') back(one(M, m.i));
      else if (m.t === 'count') back(count(M));
      else if (m.t === 'sweep') back(go());
      else back(null);
    } catch (e) {
      back(null);
      P.postMessage({ t: 'err', why: String(e.message) });
    }
  });
}
module.exports = { open, sweep, ask, dates, sky, one, count, host, clean, said, near, chat, note };
if (require.main === module && !process.parentPort) {
  const A = process.argv.slice(2),
    get = (k) => {
      const i = A.indexOf(k);
      return i < 0 ? '' : A.splice(i, 2)[1] || '';
    },
    n = +get('-n') || 12,
    kind = get('-kind'),
    since = +new Date(get('-since') || 0) || 0,
    ud = get('-ud') || UD(),
    work = get('-work') || process.cwd();
  const M = open(DB(ud));
  const s = sweep(M, { work, chats: ROOTS() });
  if (!A.length) {
    console.log(JSON.stringify(s));
    process.exit();
  }
  const r = ask(M, A.join(' '), { n, kind, since });
  for (const h of r.hits) {
    console.log(
      `${new Date(h.at).toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}  [${h.kind}] ${h.title || ''}${h.kind === 'talk' ? '' : '  ' + h.path}`,
    );
    if (h.me && h.kind !== 'picture') console.log(`   ${h.kind === 'talk' ? 'You: ' : ''}${h.me}`);
    if (h.he) console.log(`   Claude: ${h.he}`);
  }
  if (!r.hits.length) console.log('Nothing in memory for that.');
}

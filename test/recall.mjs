// A throwaway home and folder, a few notes and one chat. Nothing real is read.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { open, sweep, ask } = createRequire(import.meta.url)('../recall.js');
let bad = 0;
const ok = (t, v, x = '') => { if (!v) bad++; console.log(v ? '  ok ' : 'FAIL ', t, x) };
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-')), work = path.join(d, 'work'), chats = path.join(d, 'chats');
fs.mkdirSync(work); fs.mkdirSync(path.join(chats, 'one'), { recursive: true });
fs.writeFileSync(path.join(work, 'Paint for the garage.md'), '# Garage\nThe color is called Harbor Fog, satin.\npassword: hunter2\n');
fs.writeFileSync(path.join(work, 'red_lantern.png'), Buffer.alloc(4000));
const line = (type, text) => JSON.stringify({ type, uuid: type + '1', timestamp: '2026-11-02T10:00:00Z', message: { content: [{ type: 'text', text }] } });
const f = path.join(chats, 'one', 'chat.jsonl');
fs.writeFileSync(f, line('user', 'why does the sprinkler timer reset every night') + '\n' + line('assistant', 'The backup battery is dead.') + '\n');
fs.utimesSync(f, new Date('2026-11-02'), new Date('2026-11-02'));
const M = open(path.join(d, 'memory.db')), r = sweep(M, { work, chats: [chats] });
ok('it read a note, a picture and a chat', r.by.note === 1 && r.by.picture === 1 && r.by.talk === 1, JSON.stringify(r.by));
ok('finds the note', /Harbor Fog/.test(ask(M, 'what was the garage paint').hits[0]?.me));
ok('finds the chat and its answer', /battery/.test(ask(M, 'sprinkler timer').hits[0]?.he));
ok('finds the picture by its name', ask(M, 'picture of the lantern').hits[0]?.kind === 'picture');
ok('a line with a password in it was never saved', !JSON.stringify(M.db.prepare('select body from d').all()).includes('hunter2'));
ok('a second look reads nothing twice', sweep(M, { work, chats: [chats] }).added === 0);
M.db.close();
fs.rmSync(d, { recursive: true, force: true });
process.exit(bad ? 1 : 0);

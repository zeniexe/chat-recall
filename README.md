# Chat recall

Search everything you and Claude Code ever said to each other, plus your notes, pictures, sounds, videos and 3D models, from one place.

```
node recall.js -work ./my-folder "garage paint"
```

You need Node 22.13 or newer. There is nothing to install.

| Option | What it does |
|---|---|
| `-work <folder>` | The folder to search. Without it, the one you are in |
| `-n 20` | How many results |
| `-kind picture` | Only one kind: `talk`, `note`, `picture`, `sound`, `video`, `model` or `page` |
| `-since 2026-12-01` | Nothing older |

## How it works

It reads Claude Code's own chat files and your folder into one SQLite file, and after that only reads what changed. Search uses SQLite's full text index. It finds words, not meanings, so if nothing comes up, try another word.

## Privacy

Everything stays on your PC. Nothing goes online and it uses none of your Claude plan. Lines that look like a password, a key or a card number are left out before anything is saved. That check goes by patterns, so it can miss one written in an unusual way.

## Tests

```
npm test
```

Six checks in a throwaway folder. Your own chats are never read.

## Who made this

Zander Covell. I build software by directing AI: I decide what it should do, how it should feel and what it must never do, use every build myself, and send it back until it is right. Claude writes the code and runs most of the tests. This piece comes out of Omen, the system that runs my PC. More at [firstroundleads.com](https://firstroundleads.com).

The code is here to read and run. If you want to use it in something of yours, ask me.

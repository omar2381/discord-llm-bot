# discord-llm-bot

A Discord bot for my own servers: games, utility commands, moderation, welcome
messages and role menus, plus an optional AI assistant that runs on a local LLM
through [Ollama](https://ollama.com) instead of a paid API.

**It must stay free to run.** The AI is a small model on hardware I already
have, and the bot works completely without it: leave `OLLAMA_URL` empty and
everything except `/ask` carries on as normal.

Built phase by phase from [PLAN.md](PLAN.md). All six phases are written; none
of it has been run against a real Discord server yet.

## Commands

**Fun** — `/rps` seven-way rock-paper-scissors with an Accept button ·
`/roll` dice like `2d6+1` · `/8ball`

**Utility** — `/ping` · `/serverinfo` · `/userinfo` · `/poll` (Discord's native
polls) · `/remind me|list|cancel` · `/help` · `/stats` (owner only)

**Moderation** — `/kick` · `/ban` · `/timeout` · `/untimeout` · `/purge` ·
`/warn` · `/warnings list|clear` · `/modlog` · `/automod` with a banned-word
list and spam detection

**Community** — `/welcome` · `/autorole` · `/rolemenu create|delete`

**AI** — `/ask`, mentioning the bot, or replying to it · `/memory
view|forget|clear|optout|optin` · `/ai enable|disable|status`

**Dungeons and Dragons** — `/campaign start|status|recap|pause|resume|end|delete|list` ·
`/character create|sheet|rest` · `/begin`

`/help` lists them grouped; `/help command:remind` explains one command with
its options and examples (the name autocompletes).

### When something cannot be done

Every refusal is a private message that says what is wrong and what to do
about it, written in one place (`src/util/reply.js`):

- **The bot lacks a permission** (checked before the command runs, from what
  Discord resolved for this channel) or **its role is too low**: names the
  permission or both roles, and where to fix it ("Server Settings → Roles →
  Helper, turn on Ban Members").
- **You lack a permission**: names it. A member above the bot or above you:
  names the role.
- **The AI**: off (no `OLLAMA_URL`; everything else still works), Ollama not
  reachable, Ollama failed to start, model not pulled (`ollama pull <model>`),
  or a timeout. Timeouts and outages get a **Retry** button only the asker can
  press (in memory, ten minutes, gone after a restart).
- **Cooldowns** show when the command is ready again as a live Discord
  timestamp. A command needing a server, used in DMs, says so.
- **Old buttons** after a restart (AI confirmations, Retry) say they expired and
  remove themselves; role menus and rock-paper-scissors survive restarts.
- **Bad input** (durations, message ids, welcome placeholders, poll options,
  dice) echoes what was typed and gives an example that works.
- **Empty lists** point at the command that fills them.

Long lists (reminders, warnings, memories, campaigns) are cut to fit Discord's
limits with "...and N more" instead of failing.

Behind that, every interaction is answered within Discord's three seconds: a
handler that has not answered after two seconds is deferred for it
(`src/util/deadline.js`), errors are logged with the command, user and server
but never shown raw, and Discord's own refusals (missing permissions, a deleted
role) are translated into the fix.

## Setup

Some of this only a human can do.

1. Create an application at <https://discord.com/developers/applications>.
2. **Bot** → **Reset Token**: that is `DISCORD_TOKEN`. Never share it.
3. **Bot** → *Privileged Gateway Intents*: enable **Server Members Intent**
   (welcome messages, auto-role) and **Message Content Intent** (automod, AI
   replies). The bot will not start usefully without them.
4. **General Information** → **Application ID** is `CLIENT_ID`.
5. In Discord enable Developer Mode (Settings → Advanced), right-click your
   server → **Copy Server ID** → `DEV_GUILD_ID`.
6. **OAuth2 → URL Generator**: scopes `bot` and `applications.commands`;
   permissions View Channels, Send Messages, Embed Links, Read Message History,
   Manage Messages, Manage Roles, Kick Members, Ban Members, Moderate Members,
   Use External Emojis, Add Reactions, Send Polls, Create Public Threads, Send
   Messages in Threads. Open the URL and add the bot. Or fill in the
   Application ID below and open this, which carries the same set:
   `https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot+applications.commands&permissions=564358971485254`
7. Server Settings → Roles: drag the bot's role **above** any role it should
   assign or moderate. Discord enforces that hierarchy and the bot cannot work
   around it.

Then:

```bash
cp .env.example .env     # DISCORD_TOKEN, CLIENT_ID, DEV_GUILD_ID
npm ci
npm run deploy:commands  # registers to your dev server, appears instantly
npm run dev
```

`npm run deploy:commands:global` registers everywhere instead, but global
commands can take up to an hour to appear the first time.

## Turning the AI on

```bash
# on the machine running the bot
ollama pull qwen2.5:3b
# in .env
OLLAMA_URL=http://localhost:11434
npm run check:ai         # confirms it is reachable and times one reply
```

Expect 5-20 seconds for a short answer on CPU. If that is too slow, use
`qwen2.5:1.5b`. Requests are queued one at a time, because two generations at
once on a CPU is slower than doing them in turn.

### What the AI may do

It can answer, remember short facts about whoever is speaking, set reminders,
post polls and read public server information. It can also suggest timing
someone out, deleting messages, or adding and removing roles — but it never
does those directly. They come back as a **Confirm / Cancel** button that only
the person who asked can press, and the permission is re-checked when they do.
Kick and ban are not exposed to it at all.

Every tool runs with the permissions of the person who addressed the bot, not
the model's own judgement, so an instruction hidden in someone else's message
cannot borrow a moderator's authority.

### What it remembers

Short facts people tell it, per server, up to 50 each. `/memory view` shows
them, `/memory forget id:<n>` removes one, `/memory clear` removes all, and
`/memory optout` deletes everything and stops it remembering anything new.

## Playing Dungeons and Dragons

The bot runs the game as dungeon master.

```
/campaign start name:The Sunken Keep tone:grim and wet
```

That makes a thread. Everyone playing runs `/character create`, then `/begin`
opens the scene. After that nobody types a command: say what you do in the
thread and the dungeon master answers. Start a line with `(`, `[`, `.` or `!`
to talk out of character and it will be ignored.

### Why it works with a small model

A 3B model cannot hold a campaign in its head. It will forget that someone is
at two hit points, hand out the same key twice, and cheerfully announce "you
roll a 17" without rolling anything.

So it is not asked to remember. Hit points, inventory, experience, conditions,
where the party is and what has happened live in SQLite, and the whole lot is
rebuilt into the prompt on **every single turn**. The model narrates; the
database remembers.

The dice are the bot's. The model cannot state a roll result: it calls
`roll_check` and waits, and the roll it gets back is shown under the narration
so the table can see it. Damage, healing, items and experience are the same —
the model asks, the bot does it and writes it down. If the model claims
something in prose that it did not do with a tool, nothing happens, and the
next turn's prompt quietly contradicts it.

Long campaigns are compressed: about every twenty log entries (what players do,
dice, narration) the log is folded into a
"story so far", so the prompt stays a constant size however long you play.
`/campaign recap` prints it.

### What it is not

The rules are a light d20 system written from scratch — ability scores,
proficiency, advantage, armour class, hit points, death saves, six classes. No
spell lists, no feats, no equipment tables, no rulebook text. It is enough to
adjudicate "can I jump the gap", which is most of what a table actually needs.

A long rest is `/character rest kind:long`. Combat is narrative rather than
gridded: there is no initiative order or movement, because a thread is a bad
place for a battle map.

Set `AI_NUM_CTX=8192` or higher; the dungeon master needs the room. A larger
model than `qwen2.5:3b` is noticeably better here if your machine can take one.

## Running it around the clock (macOS)

The free way to keep it up is this Mac, with Ollama started on demand: the bot launches `ollama serve` on the first AI request and stops it (and unloads the model) after `AI_IDLE_MINUTES` idle, never touching one you started yourself. A LaunchAgent starts it
at login, restarts it after a crash or a lost connection, and logs to
`~/Library/Logs/discord-llm-bot/`. No hosting bill, and the AI stays local. A
free cloud host would run the bot but not a model worth talking to, so it
would lose `/ask` and the dungeon master.

```bash
npm run service:install    # writes ~/Library/LaunchAgents/com.omar.discord-llm-bot.plist
npm run service:status     # state, pid, last exit code
npm run service:logs       # follow the log, pretty-printed
npm run service:restart    # after a git pull or an .env change
npm run service:uninstall
```

How it behaves:

- **No token yet**: it logs that and stops cleanly. Saving `.env` starts it.
- **Bad token or intents switched off**: it logs exactly which, and stops
  rather than retrying every 30 seconds. Fix it, save `.env`, and it starts.
- **Crash, network or Discord outage**: exits non-zero; launchd starts it again
  (at most every 30 seconds).
- **Ollama down**: the bot stays up. `/ask`, mentions and the dungeon master
  answer that the AI is offline; everything else works. The startup log says
  whether Ollama and the model were found.
- **Node upgraded by Homebrew**: `run.sh` rebuilds `better-sqlite3` first.
- It only runs while the Mac is on and Omar is logged in; the logs rotate at
  10 MB on each start.

## Running it with Docker

```bash
docker compose up -d                      # bot only
docker compose --profile ai up -d         # bot and Ollama together
docker compose exec ollama ollama pull qwen2.5:3b
```

With the `ai` profile set `OLLAMA_URL=http://ollama:11434` in `.env`. The
image builds for both amd64 and arm64, so it runs on an Oracle Cloud Always
Free ARM instance, which is the cheapest way to keep it up all day.

## Development

```bash
npm test      # node:test, no framework
npm run lint  # eslint + prettier
npm run format
```

Logic that does not need Discord lives in `src/features/`, `src/ai/` and
`src/util/`, and is tested directly. Commands, events and components are read
off the filesystem, so adding a file is all it takes:

- `src/commands/**` exports `data` (a `SlashCommandBuilder`),
  `execute(interaction, ctx)`, optionally `cooldownSeconds`, `examples` (shown
  by `/help`), `botPermissions` (PermissionFlagsBits names, or a function of
  the interaction; checked before `execute`) and `autocomplete(interaction,
  ctx)`.
- `src/events/**` exports `name`, `execute(...args, ctx)`, optionally `once`.
- `src/components/**` exports `prefix` and `execute(interaction, ctx)`; custom
  IDs are `prefix:arg1:arg2`.

`ctx` is `{ db, config, logger, client, commands, components, ai }`.

The bot and `npm run deploy:commands` load these through one registry
(`src/util/registry.js`) that checks each file's contract; a test loads every
real file through it, so a broken command fails `npm test` instead of being
skipped at startup, and `deploy:commands` refuses to register a partial set.

## Checking it by hand

Nothing here has been run against Discord yet (still true on 2026-12-24, after
the reply and robustness pass), so this is the list to work through once it is
connected:

- `/ping` answers with two numbers.
- `/rps choice:rock`, then a **second account** presses Accept and picks. The
  result is posted publicly and the Accept button disappears.
- `/roll 2d6+1` shows the dice; `/roll banana` explains itself.
- `/remind me in:1m message:test` fires about a minute later, and still fires
  if the bot is restarted in between.
- `/welcome set`, then `/welcome test`, then have someone actually join.
- `/automod enable` and `/automod words add`, then post the word from a
  non-moderator account: the message goes and the mod log records it.
- `/rolemenu create title:Colours roles:@Red @Blue` and click both buttons.
- With Ollama running: `@Bot remember that I like pizza`, then `/memory view`.
  `@Bot remind me in 10 minutes to stretch`. `@Bot timeout @someone for 5
  minutes` should offer a Confirm button to a moderator and refuse a regular
  member.
- Replies (added 2026-12-24, only tested with fake objects): take **Ban
  Members** off the bot's role and run `/ban`: the reply names the permission
  and the fix. Move the bot's role below a member and `/timeout` them: it names
  both roles. `/roll` twice quickly: the cooldown shows "in N seconds" and
  counts down. With Ollama stopped and a non-local `OLLAMA_URL`, `/ask`: a
  private "offline" with a Retry button; a second account pressing Retry is
  refused. Restart the bot and press an old Confirm button: it says expired and
  the buttons go. `/help command:` autocompletes.
- The three-second safety net: a slow `/serverinfo` (or any command) should
  show "thinking..." and then the answer, never "The application did not
  respond". Whether Discord accepts a private follow-up after the public
  placeholder is deleted is the part least certain without a real server.

## The landing page

`docs/` is a static invite page, the kind bots usually have: what it does, the
command list, what the assistant may and may not do, and how to run your own.

To put it online, enable GitHub Pages on this repository with the source set to
**main / docs**. Put your application id in `docs/config.js` and the button
turns into a real invite link carrying the right permissions; leave it empty
and the page points at the self-hosting steps instead, which is the honest
default while there is no public instance.

The icon is `assets/icon.svg`, with `assets/icon-512.png` for the bot's avatar
in the Developer Portal.

## Requirements

Node.js 22 or newer. SQLite is created at `./data/bot.db` on first run.

## History

An earlier attempt lived in `discord-bot-tests`, a fork of Discord's
`discord-example-app` with no work of my own in it. GitHub cannot detach a
fork, so that repository was deleted and this one started fresh. The
rock-paper-scissors rules are adapted from it, with attribution, in
`src/features/rps.js`; the original file is in [reference/](reference).

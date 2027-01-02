# naevis-bot

A personal bot that runs in both Redstellar's Discord server and Twitch channel.
Built with Node.js, TypeScript, discord.js, and Twurple.

twitch.tv/redstellar_

## Current scope

The bot connects and responds on both platforms: `ping`, `uptime`, `points`,
`naevisbot`, `forget`, and `help`, implemented once in `src/core/commands`
and exposed on both Discord (as slash commands) and Twitch (as `!`-prefixed
chat commands).

**Custom commands** are added and edited while the bot runs, on the admin
portal's Commands page, which can also switch the built-in commands off on
either platform — see [Commands](#commands).

**AI chat** lets the bot hold a short conversation in persona when it is
@-mentioned or when someone replies to one of its messages, on either
platform. Generation runs on a local [Ollama](https://ollama.com) server, so
there are no API keys and nothing leaves the machine. It is off by default —
see [AI chat](#5-ai-chat-optional) below.

Its memory is deliberately small: the last few exchanges **per channel**,
held in process memory. It forgets after 20 idle minutes, forgets on
restart, and forgets when anyone runs `forget` (or just says "forget" at
it). Nothing about a conversation is written to the database.

It tracks a per-platform identity record (`User` in Postgres) for anyone who
sends a message it sees on either platform — no command needed, just
first-seen/last-seen bookkeeping keyed by platform + external user id — and
awards points for chatting via an append-only ledger.

**Cross-platform account linking** ties those per-platform identities
together. Every `User` belongs to an `Account`; a newly seen identity gets an
`Account` of its own, and linking merges two of them so one person is one
internal id. The flow starts on Discord so the code stays private:

1. The user runs `/link` in Discord and gets a one-time code back as an
   ephemeral (only-they-can-see-it) reply.
2. They send `!link <code>` in Twitch chat — the stream doesn't have to be
   live — and the bot confirms in chat.

Codes last 10 minutes, and running `/link` again invalidates the previous
one. Points stay on the identity that earned them, so an account's total is
the sum of its identities and a per-platform breakdown survives linking.

Linking pays a one-time reward of 100 points to _each_ identity — 200 in
total — written to the ledger as `ACCOUNT_LINK` inside the same transaction
as the merge, so the reward and the link can never come apart.

Unlinking isn't implemented yet. When it lands it will need to decide what
happens to that reward, or re-linking becomes a way to farm it — and which
side keeps the account's bias list.

**Bias lists** belong to the linked account, so the bias commands ask
unlinked users to run `/link` first.

- `/bias` (Discord) opens a private editor: pick a group (or Soloists) from a
  paged dropdown, then tick idols in the second dropdown, former members
  included. Changes collect across groups until **Save**, and **Remove from
  my list…** lists every pick for quick removal. Each pick is one idol in one
  act, so IZ\*ONE Chaewon and LE SSERAFIM Chaewon are separate picks.
- `/biaslist [user]` (Discord) and `!biaslist [@name]` (Twitch) show a list
  like `aespa Karina, Winter | LE SSERAFIM OT5, Garam | SOLOISTS: Taeyeon, IU`:
  groups A to Z, members oldest first (unknown birthdays last), soloists at
  the end, also oldest first, split across messages when it's too long. Twitch stops after three
  messages and points to Discord for the rest.
- `/sharedbiases <user>` (Discord) and `!sharedbiases @name` (Twitch) show the
  biases you and someone else both picked, laid out the same way. A pick is
  shared only when it's the same idol in the same act.

Only individual members are stored. "OT" is worked out when the list is
shown: every member the group has ever had reads as `OT<all>`, otherwise
every current member reads as `OT<current>` followed by any former members
picked. It takes at least two people, so there's never an `OT1`.

**Watchtime points** pay 5 points per 10 minutes spent present in a live
Twitch stream, on top of anything earned by chatting — so a lurker earns 5 per
10 minutes and someone talking earns 10. Discord has no equivalent and doesn't
take part.

Twitch exposes no event for a viewer arriving or leaving: EventSub doesn't
cover viewer presence, and IRC `JOIN`/`PART` stops being delivered above 1,000
chatters. So presence is _sampled_ — once a minute the bot asks Helix who is
connected to the chat room, and credits each of them with the time since the
previous sample. Points are paid whenever a viewer's lifetime total crosses a
10-minute boundary. Sampling far more often than the payout interval means a
failed poll costs a minute rather than a whole payout, and nobody can farm by
connecting just before a tick.

Worth being clear about what this measures: Twitch reports who is connected to
_chat_, not who has the video playing. Someone watching on a TV app with chat
closed may not be counted; someone idling on the chat tab with the player
paused will be. There's no better signal available — every watchtime system on
Twitch works this way.

Only live channels are sampled, so the chat room staying populated after a
stream ends doesn't pay anyone.

This needs the bot account to be a **moderator** in each tracked channel, and
its token to carry `moderator:read:chatters`. If either is missing the bot logs
why and carries on without watchtime; chat is unaffected. Two env vars tune it:
`TWITCH_WATCHTIME_ENABLED` (`true`/`false`, default `true`) and
`TWITCH_WATCHTIME_IGNORED_USERS`, a comma-separated list of logins that
shouldn't earn — other bots parked in the channel. The bot excludes itself.

**Reaction roles** let server members pick their own roles. An admin sets up
a message with `/reactroles create`; the bot posts it as an embed with one
reaction per role, and reacting gives you that role while removing the
reaction takes it away. The bot confirms each change by DM, or, if your DMs are
closed, with a short channel message that deletes itself after a few seconds.

`/reactroles` is only visible to members with **Manage Roles** (adjustable
per role under Server Settings → Integrations). It has four subcommands:

- `list` shows every reaction-role message in the server with a jump link,
  and flags any whose message or roles have since been deleted.
- `create` opens a private setup panel: pick the channel, write the content
  (optional title and border colour), then add emoji → role pairs. Type
  standard emoji by pasting them; server emoji can be typed by name
  (`:pepe:`). The panel previews the embed as you go and posts it when you
  press **Publish**. By default an emoji → role list is generated under the
  content and kept in sync; untick **Show the emoji → role list** in the
  content form to describe the pairs in your own words instead.
- `edit` opens the same panel filled in from an existing message. Content
  changes edit the message in place; pairs you add get a new reaction; pairs
  you remove have their reactions cleared. Changing the channel reposts the
  message and deletes the old one.
- `delete` removes the message and its configuration after a confirmation.

None of these take roles away from anyone: deleting or moving a message, or
removing a pair, leaves existing role holders as they are. Unreacting on the
new message is what removes a role. Only roles that already exist can be
picked, and the bot refuses `@everyone`, integration-managed roles, and any
role at or above its own highest role, since Discord won't let it assign those.

**Auto role** gives every new member a role once they've finished joining:
after they accept the rules (membership screening) and, if the server uses
it, complete onboarding — not the moment they press Join. Bots are skipped,
and members who were already in the server when it's set aren't touched.
`/autorole set role:` picks the role, `/autorole show` shows it along with
anything stopping it from being assigned, and `/autorole clear` turns it off
(nobody loses the role). Like `/reactroles` it's only visible to members with
**Manage Roles**, and refuses the same roles. It is off by default — see
step 3 under [Discord application](#1-discord-application).

Not built yet, on purpose:

- **Moderation** — will be added once the specific rules/behavior are
  decided (warn/timeout/ban flows, word filtering, etc).
- **The idol gacha game** — images, rolling, and community submissions. The
  reference data it builds on is in the schema already: idols (with
  nationalities and aliases), acts (with aliases and company history), and
  act memberships with positions. An act is a group, a sub-unit (a group with
  a parent), or one idol's solo career (`kind: SOLO`, one member), so an idol
  who goes solo while still in their group is a member of both. `Country` and
  `Position` are seeded by the migration, and the rest is loaded with an
  import script — see [Importing idol data](#6-importing-idol-data). What's
  built so far: `idol` and `idolcrush` in chat, and the **bias pull**, a
  channel point reward that pulls a random idol and shows a gif of them on
  stream through an OBS overlay (see
  [Stream overlay and admin portal](#7-stream-overlay-and-admin-portal-optional)).
  Collecting, gif review and community submissions are still to come.
  Chat games on stream, starting with This or That, are in
  [Games](#8-games).

## Project layout

```
src/
  core/            platform-agnostic logic: shared commands, user tracking, points, watchtime accrual, account linking, reaction-role and auto-role storage
  core/games/      chat games: the game manager, vote counting, and each game (This or That, Guess the Idol, Name Scramble)
  core/songs/      song titles, looked up on Deezer when a game needs them
  discord/reactionRoles/  reaction-role setup panel, publishing, and reaction handling
  discord/autoRole.ts     assigns the auto role once a new member is past screening and onboarding
  core/ai/         persona, prompt assembly, Ollama provider, rate limits, conversation buffer
  discord/         discord.js client, slash commands, event handling
  twitch/          Twurple chat client, chat commands, watchtime polling, channel point redemptions
  web/             Fastify server: OBS overlay event stream, Twitch sign-in, admin portal pages
  db/              Prisma client singleton
  config.ts        env var loading + validation (zod)
public/
  overlay/         the OBS browser source page
  admin.css        admin portal styles
scripts/
  twitch-auth.ts               one-time OAuth flow to authorize the bot's (or, with --broadcaster, the streamer's) Twitch account
  register-discord-commands.ts registers/updates Discord slash commands
  ai-smoke.ts                  exercises the AI layer without Discord or Twitch
  import-idols.ts              loads idols, acts and companies from a JSON file
data/
  idols.example.json           sample import file (fictional idols)
  idols.seed.json              starting data for real acts, with CHECK notes to verify
prisma/
  schema.prisma    database schema
  migrations/      generated SQL migrations
```

## Setup

### 1. Discord application

1. Create an application + bot at https://discord.com/developers/applications.
2. Invite the bot to your server with the `bot` and `applications.commands`
   scopes. Most features only need it to read and send messages in the
   channels you want it in. Reaction roles also need **Manage Roles**,
   **Manage Messages** (to clear an emoji's reactions when a pair is
   removed), **Add Reactions**, **Embed Links** and **Read Message
   History**. In Server Settings → Roles, drag the bot's role above every
   role it should hand out; Discord won't let a bot assign roles ranked at
   or above its own.
3. Enable the **Message Content** privileged intent under Bot → Privileged
   Gateway Intents. It is free to turn on while the bot is in fewer than 100
   servers, and AI chat and custom commands need it: without it Discord blanks message content
   everywhere except messages that directly mention the bot, so replying to
   the bot with the ping toggled off (one click in Discord's reply box)
   arrives empty and goes unanswered. Everything else works without it.
   For auto role, also enable **Server Members Intent** there and set
   `DISCORD_AUTO_ROLE_ENABLED=true` — Discord only sends join and
   member-update events with it, and refuses the bot's login if the env var
   is on but the intent isn't. Auto role also needs **Manage Roles**, with the
   bot's role above the one it hands out.
   For the `{viewer}` token to pick online members, enable **Presence
   Intent** and set `DISCORD_PRESENCE_ENABLED=true`, in that order, for the
   same reason.
4. Copy the bot token and application (client) ID into `.env`.

### 2. Twitch application

1. Create an app at https://dev.twitch.tv/console/apps with redirect URI
   `http://localhost:3000/callback`.
2. Copy the client ID and secret into `.env`.
3. Set `TWITCH_CHANNELS` to your channel's login name.
4. Make the bot's Twitch account a moderator in each of those channels
   (`/mod <bot account>` in chat). Watchtime points need this — Twitch only
   grants `moderator:read:chatters` to a moderator of the channel being read.
   Follower-only custom commands need it too, for `moderator:read:followers`.
5. Run the auth helper, logged in as the bot's Twitch account, to grant it a
   token and save it to `tokens/twitch.json`:

   ```bash
   npm run twitch:auth
   ```

   Re-run this after pulling changes that add a scope — an existing token keeps
   working without the new scope, and the bot will log which feature it had to
   skip as a result.

### 3. Database

For local development outside Docker:

```bash
docker compose up -d postgres
npm run prisma:deploy
```

`DATABASE_URL` in `.env` already defaults to that local Postgres — adjust if
pointing elsewhere. (Running the full stack via Docker Compose, below,
applies migrations automatically on container start — this step is only
needed for `npm run dev`.)

### 4. Install, register commands, and run

```bash
npm install
npm run discord:register   # set DISCORD_DEV_GUILD_ID in .env first for instant propagation while developing
npm run dev
```

### 5. AI chat (optional)

Generation runs on a local Ollama server. `docker-compose.yml` already
defines an `ollama` service with an NVIDIA GPU reservation, on the compose
network only — Ollama has no authentication of any kind, so its port is
deliberately not published to the host.

1. Start it and pull the model (~2GB, stored in the `ollama-models` volume so
   it survives rebuilds):

   ```bash
   docker compose up -d ollama
   docker compose exec ollama ollama pull qwen2.5:3b-instruct-q4_K_M
   ```

2. **Confirm the GPU is actually being used.** This is the difference between
   the feature working and being unusable, and it is invisible from the
   bot's side:

   ```bash
   docker compose exec ollama nvidia-smi
   docker compose exec ollama ollama ps
   ```

   `ollama ps` must show `100% GPU` in the PROCESSOR column. On CPU a reply
   takes 20-40 seconds instead of 2-5, at which point it isn't worth turning
   on.

   On Windows this goes through Docker Desktop's WSL2 backend, which needs a
   current NVIDIA driver on the Windows side (do not install a driver inside
   WSL) and WSL Integration enabled under Settings → Resources. If the GPU
   doesn't come through, install Ollama natively on Windows instead, delete
   the `ollama` service and its volume from `docker-compose.yml`, and point
   the bot at `http://host.docker.internal:11434` — Docker Desktop resolves
   that name automatically. Native Ollama binds loopback only, so it also
   needs `OLLAMA_HOST=0.0.0.0:11434`; firewall port 11434 to the Docker
   bridge subnet if you do that, since it is unauthenticated.

3. Set `AI_ENABLED=true` in `.env` and restart the bot. `npm run dev` uses
   `AI_BASE_URL=http://localhost:11434`, which the `ollama` service publishes
   on loopback only; under Compose the `bot` service overrides it to
   `http://ollama:11434` and reaches it over the compose network instead.

4. Check the whole prompt-and-persona loop without touching a real channel:

   ```bash
   npm run ai:smoke -- "hey naevis, how are you?"
   ```

   It prints the assembled prompt, tokens/sec (single digits means Ollama
   fell back to CPU), the post-processed reply for both platforms, an
   injection probe, and a four-turn conversation showing how the memory
   buffer grows.

Scoping: `DISCORD_AI_CHANNELS` takes a comma-separated list of channel ids
(empty means anywhere the bot can see). Twitch chat opts in separately via
`TWITCH_AI_ENABLED`, since it is a firehose next to a Discord channel.

Editing the persona means editing `src/core/ai/persona.ts` and rebuilding —
it lives in code so changes get diffed and reviewed like any other behaviour
change.

### 6. Importing idol data

Idols, acts and companies are loaded from a JSON file.
[`data/idols.example.json`](data/idols.example.json) shows the format with
fictional idols: a company with a parent, a group that changed agencies, a
member who left, a leader handover, a sub-unit, a member with a solo career
alongside the group, and a former member who went solo.

```bash
npm run idols:import -- data/idols.json --dry-run   # validate and show what would change
npm run idols:import -- data/idols.json
```

- **Acts.** Everything under `acts` is a group unless it says
  `"kind": "SOLO"`. A solo act has one member (the same idol may appear twice
  if their solo career paused and resumed), no positions, and no parent.
  Solo work by someone still in a group is a solo act they belong to
  alongside the group; it doesn't change their group membership.
- **Slugs are the identity.** Every idol and act needs a `slug` — lowercase
  letters, digits and hyphens, e.g. `nova-2001` — and re-importing a slug
  updates that record instead of adding a second one. Names can't do this:
  they repeat and they change. Stage name plus birth year makes a good idol
  slug. Treat a slug as permanent once imported. Companies are matched by
  name.
- **Re-running is safe.** An idol, act or company in the file replaces
  what's stored for it, and an optional field left out is cleared. Lists are
  different: leave out `aliases`, `nationalities`, `companies`, `members` or
  `positions` and the stored list is left alone; include one, even `[]`, and
  the stored list is made to match it — which removes memberships that aren't
  listed. Anything not in the file is never touched, so files can be split up
  however is convenient. An act's members can refer to idols imported by an
  earlier file.
- **Song games.** An act's `deezerArtistId` lets it come up in
  [This or That (songs)](#8-games).
- **All or nothing.** The file is checked first (dates, codes, references,
  duplicates, at most one current company per act, the solo rules) and every
  problem is listed at once; then it's written in a single transaction.
- Countries are ISO codes (`KR`, `US`, `JP`); positions are the codes in the
  `Position` table (`LEADER`, `MAIN_VOCAL`, `MAIN_RAPPER`, `MAIN_DANCER`, …).
- A sub-unit's members should also be listed in the main group; the import
  warns when they aren't.
- Any record may carry `"notes"`, free text for whoever maintains the file.
  The import ignores it.

[`data/idols.seed.json`](data/idols.seed.json) is real starting data: about
45 girl groups and soloists, with their sub-units and members' solo acts.
Much of it was compiled from memory and fan sites, so values that need
checking are flagged `CHECK:` in `notes`, and facts the schema can't hold yet
(a hiatus, a reunion, a second managing company) are noted as `SCHEMA:`.
Review the flags, and any slugs you'd change, before the first import:

```bash
npm run idols:import -- data/idols.seed.json
```

**Adding one at a time.** The admin portal's **Idols** page adds an idol, an
act, or an existing idol to an act, without editing the file. Each form goes
through the same checks and import as the script, and refuses a slug that's
already taken rather than overwriting it.

**Keeping the file in step.** The portal writes to the database only, so the
data file falls behind. That matters: re-importing an out-of-date file removes
any member the portal added to an act that's in the file, because an act's
`members` list replaces the stored one. So before editing and importing the
file, merge the database back into it:

```bash
npm run idols:merge -- data/idols.json --dry-run   # show what would be added
npm run idols:merge -- data/idols.json
```

The merge appends whatever is stored but missing from the file: companies,
idols and acts, and members of acts the file already lists. It never changes
what the file already has, notes and order included, so the diff shows only
the additions. Where the file and the database disagree, the file is kept and
the difference is listed. Either it's an edit in the file that hasn't been
imported yet, or the database was changed some other way. As a check, an
import's dry run should then show `0 removed` for memberships, unless you
meant to remove someone.

The Idols page can also **Download idols.json**, a fresh export of everything
stored in this format. It's a new file, not a merge: it has no `notes`
(they're never stored) and its own ordering, so use it for backups or a fresh
start rather than to replace a file you maintain.

### 7. Stream overlay and admin portal (optional)

The bias pull is a channel point reward. When a viewer redeems it, the bot
pulls a random idol, announces it in chat, and plays a gif of them on an OBS
browser source. A small admin portal, signed in with Twitch, creates the
reward, sends test pulls and syncs the gif folder. Both are served by the bot
itself and are off until `WEB_ENABLED=true`.

The portal can change things, so it is never put on the internet. The bot's
port stays on the server's loopback, and [Tailscale](https://tailscale.com)
makes it reachable over HTTPS from your own devices only. Twitch sign-in
needs that HTTPS address: Twitch only accepts plain `http` redirects for
`localhost`.

1. **Tailscale.** Install it on the server and on the streaming PC, signed in
   to the same tailnet. On the server, expose the bot's port to the tailnet:

   ```bash
   tailscale serve --bg 8080
   ```

   It prints the HTTPS address, such as `https://naevis.tailnet-xyz.ts.net`.
   Set `WEB_PUBLIC_URL` to it, without a trailing slash.

2. **Twitch app.** In https://dev.twitch.tv/console/apps, add
   `<WEB_PUBLIC_URL>/auth/callback` as another redirect URI on the bot's app.

3. **Secrets and access.** Generate `WEB_SESSION_SECRET` and `OVERLAY_TOKEN`,
   one each:

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

   Set `ADMIN_TWITCH_USER_IDS` to the Twitch user id of everyone allowed in
   (a user id, not a login name; any "Twitch username to id" lookup site gives it).
   Then set `WEB_ENABLED=true` and restart. Changing `WEB_SESSION_SECRET`
   signs everyone out; changing `OVERLAY_TOKEN` means updating the OBS source.

4. **Broadcaster token.** Channel point redemptions can only be read with the
   streamer's own token, kept apart from the bot account's. On any machine
   with a browser:

   ```bash
   npm run twitch:auth -- --broadcaster
   ```

   Sign in as the **streamer** (the consent page has a "Not you?" link if the
   browser is signed in as the bot). Copy the resulting
   `tokens/twitch-broadcaster.json` into `tokens/` on the server and restart.
   Channel points need the channel to be Affiliate or Partner.

5. **The reward.** Open `<WEB_PUBLIC_URL>/admin`, sign in, and create the
   reward there with a title and cost. It has to be created by the bot:
   Twitch only lets the app that made a reward mark redemptions fulfilled, or
   refund them. A redemption that can't pull (no idols imported, no idol with a
   gif yet, or an error) is refunded automatically.

6. **OBS.** On the streaming PC, add a **Browser** source with the overlay URL
   shown on the admin page, at 1920×1080. The page is transparent. Tick
   **Control audio via OBS** so the drum roll and fanfare show up in OBS's
   mixer. Use the **Test** button to check it: it runs a pull the way a
   redemption would, credited to you and without a reward or points, so it
   also posts the pull and its result in the streamer's chat.

**What a pull looks like.** "<viewer> is pulling a bias..." appears and
shakes harder and harder over a 3.5-second drum roll, its border and glow
cycling through every rarity's colour faster and brighter, like a loot box
charging up. About 0.7 seconds before the end it stops dead and flashes the
colour of the rarity that was pulled, with a bell that rings higher the rarer
it is. Then it's replaced by the idol card in that colour: "<viewer> has
pulled", the gif, the rarity's stars, and the act and name in large bold text,
popping in with a cymbal crash, a fanfare and a burst of confetti (more of it,
partly in the rarity's colour, for rarer pulls). The card stays up for 7 seconds. Pulls queue and play one
at a time. The timings are in `PULL_TIMING` in `src/core/overlay/bus.ts`.

In chat, the bot posts "<viewer> is pulling a bias..." as soon as the pull is
made, then "@<viewer> pulled ★★★★ EPIC <act> <name>!" once the overlay reveals it, so
chat doesn't spoil the drum roll. A pull that can't happen (no idols
imported, no idol with a gif yet, or an error) gets a refund message instead
of either of these.

**Sounds.** All the sounds are synthesized in the browser, so there's nothing
to download. To use your own instead, put `drumroll.mp3`, `flash.mp3` (the
rarity flash, the same file for every rarity), `celebrate.mp3` and/or `sad.mp3`
(nobody guessed the idol) in `media/sounds/` and reload the OBS source. The drum roll is cut off at the
reveal, so a file of about 3.5 seconds fits best.

**Gifs.** Put files in `media/gifs/<actSlug>/<idolSlug>/`, using the slugs
from the idol import, e.g. `media/gifs/le-sserafim/chaewon-2000/stage-01.webm`.
The bot creates `media/gifs/` and `media/sounds/` when it starts. GIF, WebP,
PNG, JPEG, WebM and MP4 work, animated or still. WebM or MP4 are much smaller
than GIF for the same clip, and look better. File names are up to you. Then press **Sync media folder** on
the admin page, which also runs on every start. The page lists folders that
don't match an idol in that act, so a typo doesn't go unnoticed. Only idols with
at least one file can be pulled, so the pool grows as you add files. Deleting a file disables it at the next
sync. `media/` is not committed to git.

**Rarities.** Every gif has a rarity: Common ★ (white), Uncommon ★★ (green),
Rare ★★★ (blue), Epic ★★★★ (purple) or Legendary ★★★★★ (orange). Set them on
the admin portal's **Media** page, which shows every gif with a rarity picker
and can filter by act, idol and rarity. Picking a rarity saves it straight
away. New files start as Common. Rarities are kept
in the database rather than in the folders, so the folder layout above doesn't
change. They're matched to files by path, though: renaming or moving a file
makes it a new Common file, and the old name drops out at the next sync.

**Display names.** A gif can have a name of its own, set on its card on the
**Media** page, which replaces the act and idol wherever that gif comes up: a
pull's card and its chat announcement, This or That, and the admin portal. So
"Chaebron" rather than "LE SSERAFIM Chaewon". Clear the name to go back to the
usual text. Like rarities, names are matched to files by path.

**Deleting.** **Delete** on a gif's card on the **Media** page removes the file
from the media folder for good, after asking you to confirm. Past pulls and
games that used it are kept.

Each pull rolls a rarity first, then picks an idol with a gif of that rarity
(each idol equally likely, however many gifs they have), then one of their
gifs of that rarity. The odds are set under **Pull odds** on the admin page as
relative weights, 60 / 25 / 10 / 4 / 1 by default. A rarity with no gifs yet
is skipped and its share goes to the others, so until you rate anything every
pull is Common. Each pull records the rarity it rolled, so re-rating a gif
later doesn't change past pulls. The **Test** button can force a rarity, to
check how each one looks on the overlay.

**Viewer submissions.** Viewers can send in images and clips from Discord,
two ways:

- `/submit file:<attachment> group:<group> idol:<idol>`, with autocomplete for
  the group and its members. Leave out `idol` for a soloist.
- Right-click a message with attachments, then **Apps → Submit to Naevis**,
  and type who it is in the form that opens. This sends every image or clip
  attached to that message, up to 10.

Names don't have to be exact: stage names, native names, slugs and aliases
all match, ignoring case and punctuation. When a name fits several idols the
viewer picks from a dropdown. A name the bot doesn't know goes in as a
request rather than being refused. Every reply is private to the viewer and
has a **Withdraw** button.

Each file is checked when it arrives:

- The type is read from the file's contents, not its name. Anything the
  overlay can't show, such as an iPhone HEIC photo, is refused.
- Location, device and other metadata are stripped from JPEG, PNG and WebP
  images. A JPEG keeps its rotation, so phone photos stay the right way up.
  Clips are stored as sent, metadata included.
- Exact copies of anything sent in before are refused.
- Files over `MEDIA_SUBMISSION_MAX_MB` (25 MB) are refused.
- A viewer can have at most `MEDIA_SUBMISSION_PENDING_LIMIT` (10) files
  waiting at once.

Files wait in `MEDIA_STAGING_DIR` (`media-staging/`), which is deliberately
outside `media/`: everything in `media/` is served without a login. Review
them on the admin portal's **Submissions** page, which previews each file.
The page also lists requests for idols that aren't in the database yet, with
a link to add them on the Idols page. Once one is added, its requests suggest
the match. **Accept** moves the file into `media/gifs/<act>/<idol>/` at the
rarity you pick, and it's pullable at once. **Reject** deletes the file; the
reason is kept for the record. Viewers aren't messaged either way. After
updating, run
`npm run discord:register` once so Discord knows the new commands.

#### Commands

The portal's **Commands** page manages what the bot answers to. Changes apply
straight away, without a restart.

**Built-in commands** can be switched off on Discord and Twitch separately. On
Twitch a command that's off is ignored. On Discord it stays in the slash menu,
because that list is registered ahead of time, but answers that it's turned
off. `help` lists only what's on.

**Custom commands** are a response to a name, called with
`TWITCH_COMMAND_PREFIX` (`!`) in Twitch chat and in Discord messages. They
aren't slash commands on Discord. The bot replies to the message that called
it. Each has:

- A name and any number of aliases up to 20. Each is unique, ignoring case, and
  can't be the name of a built-in Twitch command.
- A response, which can hold [tokens](#tokens). Replies are cut at 500
  characters, one Twitch message. Twitch shows line breaks as spaces.
- Who can use it. Each level includes the ones above it:

  | Level      | Twitch                         | Discord                                                    |
  | ---------- | ------------------------------ | ---------------------------------------------------------- |
  | Streamer   | The broadcaster                | The server's owner                                         |
  | Moderator  | Moderators and lead moderators | Whoever has the moderator role picked on the Commands page |
  | VIP        | VIPs                           | Whoever has the VIP role picked there                      |
  | Subscriber | Subscribers and founders       | Whoever has the subscriber role picked there               |
  | Follower   | Followers                      | Every member, since Discord has nothing like following     |
  | Everyone   | Everyone                       | Everyone                                                   |

- A per-user and a global cooldown, in seconds. Twitch and Discord count
  separately, and a restart clears them. The streamer is never on cooldown, and
  their uses don't start one for anyone else.

Someone who isn't allowed to use a command, or is on cooldown, gets no answer.

Recognising followers on Twitch needs the bot account's token to carry
`moderator:read:followers`. A token from before custom commands existed
doesn't, so re-run `npm run twitch:auth` as the bot account and restart. Until
then follower commands answer only to subscribers and up.

##### Tokens

Tokens in a response are replaced each time the command is used. The editor
lists them, adds one on a click, and has tips and a **Preview** button.

**People**

| Token        | Becomes                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------ |
| `{user}`     | The sender's display name (server nickname on Discord)                                           |
| `{chatter}`  | Someone else who chatted in the channel in the last 30 minutes, or the sender if nobody has      |
| `{viewer}`   | Someone else connected to the stream's chat, lurkers included. On Discord, a member who's online |
| `{follower}` | A random follower, out of the latest 10,000. On Discord, a random server member                  |

**What they typed**

| Token          | Becomes                                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `{1}` to `{9}` | The words typed after the command. The highest number in the response takes all the rest, so a lone `{1}` is everything |
| `{1:everyone}` | The same, with a fallback for when nothing was typed                                                                    |

**Idols and groups**

| Token                       | Becomes                                                                  |
| --------------------------- | ------------------------------------------------------------------------ |
| `{idol}`                    | A random idol                                                            |
| `{idol:aespa}`              | A random current member of one group, or a past one if nobody is current |
| `{bias}`, `{bias:fallback}` | A random idol from the sender's bias list, which needs linked accounts   |
| `{group}`                   | A random group or sub-unit, disbanded ones included                      |
| `{groupidol}`               | A random group and idol pair, worded like `!idol`                        |

**Random**

| Token                      | Becomes                                                        |
| -------------------------- | -------------------------------------------------------------- |
| `{number}`, `{number:1,6}` | A random whole number, both ends included. 0 to 100 by default |
| `{pick:pizza, ramen}`      | A random item from the list                                    |
| `{daily:{idol}}`           | Whatever is inside, but the same all day for each person       |

**AI**

| Token                      | Becomes                                                          |
| -------------------------- | ---------------------------------------------------------------- |
| `{ai:a silly gift}`        | A few words the AI writes to fit the description, new every time |
| `{ai:a silly gift\|a hug}` | The same, with a backup for when the AI has no answer            |

**Stats**

| Token      | Becomes                                                                               |
| ---------- | ------------------------------------------------------------------------------------- |
| `{count}`  | Times the command has been used, on both platforms together. Can be set in the editor |
| `{points}` | The sender's points on that platform                                                  |
| `{uptime}` | How long the stream has been live, or "offline"                                       |

People are always shown as a plain name, never as a mention, so these tokens
don't ping anyone. `{viewer}` and `{follower}` leave out bots, and fall back to a
recent chatter when the list can't be read or has nobody else on it:

- `{viewer}` on Discord needs the Presence intent, see step 3 under
  [Discord application](#1-discord-application).
- `{follower}` on Discord needs the Server Members intent, like auto role.
- On Twitch both need the bot to be a moderator, and `{follower}` needs the same
  permission as follower-only commands. Followers and server members are read
  again every 30 minutes, viewers every minute.

`{ai:…}` uses the same model as AI chat, so it needs `AI_ENABLED=true`. It works
on Twitch whatever `TWITCH_AI_ENABLED` is, which is only about chatting. The model
is shown the rest of the message too, so the answer fits the sentence:

- It can hold other tokens, as in `{idol#1} gifts you {ai:a gift {idol#1} might
give}!`, but not `{user}`, `{1}` or anything else viewers can write, because
  the model would do what it says. Those become "someone" or "something" in what
  the model sees, and still work elsewhere in the message.
- An answer usually takes under a second, or up to 20 or so when the model has to
  be loaded first. After 30 seconds, or when the AI is off or busy, the backup is
  used. Without a backup the bot asks the viewer to try again in a moment.
- The model is small. Short things work better than jokes or facts.
- At most three in one response, since they're written one after another.

Random tokens roll separately each time they appear, and `{idol} and {idol}` is
two different idols. To use the same one again, give it a number from 1 to 9:
`{idol#1}` is the same idol everywhere in the message, and `{idol#2}` is a
different one, as long as there are enough to pick from. This works for `{idol}`,
`{bias}`, `{group}`, `{groupidol}`, `{chatter}`, `{viewer}` and `{follower}`. A
group or fallback given to one of them, as in `{idol#1:aespa}`, goes for all with
that number.

Tokens can go inside each other: `{1:{user}}`, `{pick:{idol}, {group}}`,
`{idol:{group#1}}`, or `{idol:{1}}` to let the viewer name the group (any idol if
the bot doesn't know it). Numbered ones can too, like `{bias#1:{idol#1}}`, as long
as they don't go round in a circle. A mistyped token or group is refused on
saving.

What viewers type is only ever text. Tokens in it aren't replaced, links become
`[link]`, nobody is pinged on Discord, and a reply can't start with a `/`, `!`
or `.` they typed, since the bot's messages carry its moderator powers. It can
still make the bot repeat words, so consider a higher level for commands with
`{1}`.

`{daily:…}` changes at midnight in the bot's time zone, which is UTC under
Docker Compose unless `TZ` is set.

For development, `npm run dev` with `WEB_PUBLIC_URL=http://localhost:8080`
works without Tailscale: add `http://localhost:8080/auth/callback` as a
redirect URI too.

### 8. Games

Chat games run on the stream overlay and are started from the admin portal's
**Games** page. They need the overlay and portal from the previous section,
and Twitch chat connected. Only one game runs at a time. There are four,
**This or That (idols)**, **This or That (songs)**, **Guess the Idol** and
**Name Scramble**; Guess the lyric is planned.

**This or That.** Two random idols appear side by side, each with a random
image or clip of theirs, and chat votes by typing `1` or `2`. Each viewer has
one vote a round and can change it by voting again: the last one counts. Votes
aren't passed on to commands or AI chat.

Viewers see the stream a few seconds late, so votes, and changes of vote, are
still taken for 3 seconds after "Time's up!".

Twitch won't let viewers who aren't mods or VIPs send the same message twice
in a row, which would stop someone voting for side 1 two rounds running. So
the digit repeated (`11`, `222`) and a trailing `!` or `.` (`1!`) count
too, and the game's opening message in chat says so. Chatterino and 7TV add an
invisible character to get round the rule themselves; it's ignored, so those
votes count as typed. Nothing else is a vote: `12`, `1 1` and "2 minutes
left" are ordinary chat.

- **Normal** mode puts up two new idols every round. A tie stays a tie.
- **Elimination** keeps the winner on stage, crowned with their win streak,
  and brings in a challenger for the loser. A tie, or a round nobody votes in,
  is settled by a random pick shown as a roulette. The last idol standing is
  the champion.

The start form sets the mode, the number of rounds (1–50), how long each round
takes votes (5–120 seconds, 10 by default), the pause on each result before the
next round (3–30 seconds, 5 by default), and two options:

- **Hide the vote split**: shows only how many have voted until the round ends,
  so chat can't just pile onto the side that's ahead.
- **Only these groups**: limits the idols to the ticked groups, e.g. one group
  for a member-vs-member game.

The form remembers the last settings.

On stream, the round number and a countdown sit under the title, with a vote
bar on each card; the last three seconds tick. The winner gets "Winner!",
a glow, confetti and the fanfare. At the end, "Game over!" is followed by the
champion and who they beat (elimination) or every round's winner
(normal). In chat, the bot announces the start, each round's two idols, each
result and the end.

**Who can appear.** Only idols with at least one image or clip in
`media/gifs/`, so every card has a picture; the page says how many that is.
Nobody appears twice in a game until everyone in the pool has, and an idol in
two acts never faces themselves. Images aren't fetched from the internet: there
is no source that reliably finds the right person, and a wrong or unsuitable
picture would go straight onto the stream.

**This or That (songs).** The same game with two songs in place of idols, each
shown under its act's name with a random picture of the act. When the act has
none, one of its members in another act is used, such as a soloist's from
their group. **Pictures** can also be set to use every act, picture or not, or to
show none at all; a card without a picture shrinks to fit its text. **Only these
groups** with one group ticked pits its songs against each other.

- **Where songs come from**: titles are looked up on Deezer's public API, which
  needs no key, as the game starts, so starting can take a few seconds. They
  come from each act's most played songs, each counted once however many remixes,
  live takes or other versions there are, and leaving out songs the act only
  features on. If Deezer can't be reached the game doesn't start; once it has
  started, it no longer needs Deezer.
- **What's stored**: no songs. Titles stay in memory for a few hours, and a
  round's record says whose songs were up and which won, not their titles.
- **Which acts can appear**: those with a `deezerArtistId`, the number in the
  act's `deezer.com/artist/` address. Set it in the idol data file, or when
  adding an act in the portal. Check it by the songs on that page rather than
  the name: many artists there share one. `data/idols.seed.json` has it for
  the acts found with songs.
- **Titles only**: Deezer's [terms](https://developers.deezer.com/termsofuse)
  limit its API to non-commercial use and don't allow its content to be
  combined with visuals or its recordings to be played outside its own player,
  so there are no previews or covers.

**Guess the Idol.** One random picture of an idol, zoomed right in on a random
spot. It zooms out twice, each zoom getting an equal share of the round's time,
until the whole picture shows. There are two ways to score:

- **First right answer** wins the round and ends it. The picture is revealed
  with "Guessed by <name>!", confetti and the fanfare.
- **Everyone who gets it** scores. The round runs its full time, and each name
  goes up in a box beside the picture as soon as they get it, with a ding. The
  bot says nothing in chat about right guesses until the round is over, so
  players look for their name on stream. Then it's "<name> got it first!" and
  how many got it. The box has room for ten: the first, then the newest.

If nobody gets it, it's "Nobody got it..." and a sad trombone, and the idol is
still named.

- **What's a guess**: a message that is only the idol's name. Their stage name,
  Korean name and aliases all count, and case, accents, spaces and punctuation
  don't matter, but typos aren't forgiven. Naming a group of theirs with it is
  fine. Viewers can guess as often as they like. Wrong guesses are ordinary
  chat; right ones aren't passed on to commands or AI chat.
- **Hard mode**: the guess must also name the act the picture is filed under
  (its folder in `media/gifs/`), before or after the idol. IZ*ONE Chaewon and
  LE SSERAFIM Chaewon are different answers, so file each picture under the
  right act. A picture under a solo act takes the name alone.
- **Points** depend on the zoom, and ties go to whoever took less time over
  their right answers in all:

  | Right answer at | First right answer | Everyone: the first | Everyone: the rest |
  | --------------- | ------------------ | ------------------- | ------------------ |
  | Closest zoom    | 3                  | 5                   | 4                  |
  | Half zoom       | 2                  | 3                   | 2                  |
  | Whole picture   | 1                  | 2                   | 1                  |

- **Copying**: when everyone can score, chat can see whose guess put a name in
  the box and repeat it. Whoever does that before the next zoom gets the same
  points as someone who worked it out.
- **Stream delay**: viewers see the stream a few seconds late, so guesses are
  still taken for 3 seconds after "Time's up!". The streamer can play too, and
  sees the picture before chat does. The portal's live panel doesn't show the
  answer until the round is over.

At the end, third, second and first place are revealed in turn, first as the
champion, followed by the rest of the top ten. Only viewers who scored are
listed.

The start form sets who scores, images, gifs or both (video clips count as gifs,
WebP files as images), the number of rounds (1–50), the time for each round
(6–180 seconds, 30 by default), the pause on each answer (3–30 seconds, 6 by
default), hard mode and **Only these groups**. It shows how many idols fit the options.
Every idol is equally likely however many files they have, and nobody repeats
until everyone has come up. A file's custom display name is ignored here: the
answer is always the idol's real name.

**Name Scramble.** A group's or idol's name with its letters jumbled up. The
first viewer to type it right in chat wins the round and a point, which ends the
round: the letters go back in order and a picture is revealed in the same card.
If nobody gets it in time, the answer is shown anyway.

- **Names**: the group and idol together, only the group, or only the idol.
  With both, a soloist is just their own name. Solo acts don't come up when it's
  only the group.
- **Normal** scrambles the group and the idol separately, a line for each, with
  spaces left where they are: LE SSERAFIM Chaewon could be `SF REMIESLA` and
  `NWOCEHA`. **Hard** scrambles all the letters together, with no spaces. Symbols
  and numbers are scrambled like letters, so IZ*ONE could be `N*EZIO`. It's all in
  capitals so that a capital doesn't give away the first letter.
- **What's a guess**: a message that is only the answer. Case, accents, spaces and
  punctuation don't matter, and the group can go before or after the idol, but
  both are needed when both are scrambled. Aliases and Korean names don't count,
  since they don't fit the letters. Another real name that does fit is right too:
  Mia for Mai.
- **Pictures**: for a group, a random member's in that group, or in another act
  when the group has none. For an idol, theirs in any act. For both, theirs in
  that act. By default only names with a picture come up; **Pictures** can be set
  to let every name in the database come up, some with nothing to reveal.
- **Left out**: names that can't be rearranged, like J on her own.
- **Stream delay**: as in Guess the Idol, guesses are still taken for 3 seconds
  after "Time's up!". The bot never puts the letters in chat, where they'd arrive
  before the stream shows them.

It ends on the same leaderboard as Guess the Idol, with ties going to whoever took
less time over their wins in all. The start form also sets the number of rounds
(1–50), the time for each (5–180 seconds, 30 by default), the pause on each answer
(3–30 seconds, 6 by default) and **Only these groups**, and shows how many names
fit the options. Nobody repeats until everyone has come up.

**While a game is on**, bias pulls wait instead of being drawn over it: the
redeemer is told `... it'll be revealed after the game!`, and the pulls play
in order once the game ends. A game starts only after any pull already on the
overlay has finished.

**Stopping and restarts.** **Stop game** on the Games page shows "Game stopped"
for a few seconds and tells chat. If the bot restarts mid-game, the overlay
clears and the game is recorded as aborted. Reloading the OBS source mid-game
is fine: it redraws the current screen.

**Records.** Every game and round, the idols (or whose songs, or which name) in it and each vote, or
each scoring guess and its points in Guess the Idol and Name Scramble, are saved (`Game`, `GameRound`, `GameRoundIdol`, `GameVote`),
ready for win rates or leaderboards later. The Games page lists the last 10
games. Playing doesn't earn bot points yet.

**Adding a game.** A game is a session class (see
`src/core/games/thisOrThat/session.ts`) that the manager in
`src/core/games/gameManager.ts` runs for a venue, the place it's shown and
voted in. Today the only venue is the stream: the overlay plus Twitch chat. A
Discord version would be a venue of its own that draws with embeds and buttons
but reuses the same game logic and vote counting, which hold nothing
platform-specific.

### Running everything with Docker Compose

Once `.env` and `tokens/twitch.json` exist:

```bash
docker compose up -d --build
```

This starts Postgres, Ollama and the bot together, running migrations
automatically. If you have never pulled the model, do that once after the
first `up` (see AI chat above) — the bot will run without it and log that AI
chat is off until you do.

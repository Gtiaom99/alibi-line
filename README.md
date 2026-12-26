# Alibi Line — a daily phone interrogation (Twilio Voice AI hackathon entry, Voice-First NPC track)

Call a number. Today's suspect answers. Their story of last night has exactly one lie in it; the public dossier on
the case page holds the fact that proves it. Ask the right questions, hang up, name the fact, share your time.
Same case for everyone each day (case #1 = 1 Jan 2027).

Code written by Claude (an AI by Anthropic); AI use is disclosed in the hackathon entry.

## Run it locally
```
npm ci
npm test                                  # cases, phone server (mock suspect), harness (mock)
ALIBI_BACKEND=mock node server.js         # http://localhost:8080 = today's case page
node cases.js 2027-01-25                  # that day's dossier, suspect brief and solution (spoilers)
```

## Files
- `cases.js` — `generateCase(n)`, `caseNumberFor(date)`, `verify(case)`, `publicDossier(case)` (player view, no answer),
  `suspectBrief(case)` (hidden system prompt for the voice model), `guardReply(case, text)` (flags a reply that adds a
  place, person, film, purchase, tram line, clock time or rain that is not in the suspect's account, so the server
  re-asks the model instead of letting it create a second, accidental lie), `checkGuess(case, factId)`.
  `node cases.js 2027-01-25` prints that day's dossier, brief and solution.
- `test.js` — `node test.js` (730 days verified, weather over the whole trip, guard, time parsing, speed).
- `questionProblem(case, question, reply)` in `cases.js` checks a reply against its question: wrong place for the theft time, or
  'I do not remember' about something the account covers. Both get one re-ask with a hint.
- `harness.js` — a model plays the suspect from `suspectBrief`; each reply goes through `guardReply` (one re-ask, then a
  safe fallback line); a scripted detective asks about every part of the evening. Reports whether the planted lie is
  actually said (else the case can't be solved), inventions, confessions, turn latency. `--backend mock` offline,
  `--backend groq` = Groq free tier (env `GROQ_API_KEY`).

- `suspect.js` — one suspect turn shared by harness and server: model call, `guardReply`, one re-ask, fallback line;
  backends `mock`, `groq`, `github`.
- `server.js` — phone server. `POST /voice` (Twilio incoming-call webhook) answers TwiML
  `<Connect><ConversationRelay url="wss://HOST/relay" welcomeGreeting=…>` with today's case number as a `<Parameter>`;
  `WS /relay` runs one call: setup → each final `prompt` gets one `text` reply (`last: true`), `interrupt` trims the
  suspect's last line to what was actually spoken, partial prompts are ignored, an overtaken slow answer is dropped,
  "goodbye"/`#` or 20 questions / 6 minutes end the call (`end`). `GET /case` = today's public dossier (no future
  cases), `GET /health`. Optional `TWILIO_AUTH_TOKEN` → `/voice` checks `X-Twilio-Signature` (formula checked against
  the example value in Twilio's security docs). Caller numbers are never logged. Run: `npm ci && ALIBI_BACKEND=groq GROQ_API_KEY=… PUBLIC_HOST=your.host node server.js`. ConversationRelay message names come from memory of Twilio's
  docs (twilio.com was unreachable from the build machine): confirm on the first real call.
- `public/index.html` — the case page served at `/`: premise, Call button (`ALIBI_PHONE`), the 6-fact dossier, 3
  accusations via `POST /guess`, then the answer with the suspect's own words and a spoiler-free share line
  (`Alibi Line #25 / Caught the lie on accusation 2 of 3`); progress + streak in localStorage. Loading the page also wakes
  a free host that sleeps, before the player dials.
- Browser calling: when `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` and `TWILIO_TWIML_APP_SID`
  are set, the page shows "Call from your browser". `GET /token` signs a 10-minute Twilio Voice access token (outgoing
  calls through the TwiML App, whose Voice URL is `https://HOST/voice`; byte-identical to twilio-node's AccessToken for the
  same inputs); the Twilio Voice JS SDK 2.19.1 is served from `node_modules` at `/sdk/twilio.min.js`. Each browser call
  uses Twilio credit, so tokens are capped: `ALIBI_WEB_CALLS_PER_DAY` (default 10, all players) and 3 per IP per 10 min.
  No IPs or identities are logged.
- Recording the demo call: set `ALIBI_RECORD_CODE` (12+ characters) and open the page as `/?rec=CODE`; only that browser call
  gets `<Start><Recording channels="dual" trim="do-not-trim"/></Start>` before `<Connect>`, and the page says it is recorded.
  All other calls are never recorded. Remove the variable afterwards. Not yet tried on a real Twilio call.
- Text mode: "Question the suspect in writing" on the case page runs the same interrogation typed, over `WS /chat` (same
  brief, guard and models as a call; no microphone, no Twilio credit). It spends only the free model quota, so it is capped:
  `ALIBI_TEXT_CHATS_PER_DAY` (default 10, all players; 0 = off), 3 per IP per 10 min, 20 questions, 15 min, one answer at a time.
  Questions are never logged.
- `page_test.js` — local browser test (Playwright): phone + desktop, wrong then right guess, 3 wrong, reload, browser
  call flow with a fake Twilio Device, and the real SDK loading from `/sdk` and failing cleanly on a fake token.
- `demo/questions.js`: the questions to read aloud on the recorded demo call for a given date or case number (prints the solution).
- `demo/record.js` — draft demo video (local: Playwright + ffmpeg): records the real case page for a past case with
  captions and a call panel that shows real suspect replies from a stored harness report (nothing invented);
  `node demo/record.js harness.json demo.mp4 --case 1 --turns 0,7,8,9,11`. Final cut with a real recorded call:
  `node demo/record.js --call call.json --audio call.mp3 final.mp4`; call.json (format at the top of the file) lists each
  spoken line with its second in the audio, so bubbles and voice stay together. The rest of the video takes about 50 s:
  keep the call audio under 2 minutes to stay below the 3-minute limit.
- `server_test.js` — 63 offline checks with a real websocket client (Node's built-in WebSocket) and the mock suspect.

## Deploy (free)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Gtiaom99/alibi-line)

- `render.yaml` = Render Blueprint: free Node web service, `npm ci --omit=dev`, `node server.js`, health check `/health`,
  asks for `GROQ_API_KEY`. Render sets `RENDER_EXTERNAL_HOSTNAME`, which the server uses for the `wss://…/relay` URL and
  the signature check. Free services sleep after 15 min idle and take ~1 min to wake; Twilio waits only ~15 s for the
  webhook, so open the case page (it wakes the host) before calling. Checked offline from a clean copy: `npm ci
  --omit=dev`, `/health`, `/`, `/voice` TwiML with the Render host (2026-12-18).
- Twilio: trial numbers only accept calls from numbers verified in the account (changelog Oct 2023); ConversationRelay
  needs the "Predictive and Generative AI/ML Features Addendum" accepted (Voice > Settings; error 95250 otherwise).
  Phone number "A call comes in" webhook = `https://HOST/voice` (POST). Then set `ALIBI_PHONE` and `TWILIO_AUTH_TOKEN` on Render.
  For browser calling: a TwiML App with Voice URL `https://HOST/voice`, an API key (Standard), then the 4 `TWILIO_*`
  values above on Render.
- WebSocket message names (setup/customParameters, prompt/voicePrompt/last, interrupt/utteranceUntilInterrupt, text/token/last,
  end) match Twilio's websocket-messages docs as quoted by search results on 2026-12-18 (twilio.com itself is blocked here).

## How a case is built (solvable by construction)
1. The suspect's evening: 4 places (a cinema, a shop, a café/pub with a friend, one more), with tram/walk/bike trips,
   a film and its start time, a purchase, card payments, a friend, weather remarks on walks/rides.
2. One of 7 fact kinds is used to plant the lie (closure, tram outage, rain, power cut with card payment, friend out
   of town, sold out item, film schedule). The other 5 kinds give honest facts, mostly near misses (same place, line
   or district at another time), so the player must ask about the right part of the evening.
3. `verify()` checks every fact against every part of the story: exactly one broken pair, the planted one.

## Status and next steps
Built and tested: case generator (730 days verified), phone server, case page, browser calling, text mode (mock suspect), real-model harness runs
on Groq (more than 20 cases; the planted lie was spoken every time, 0 confessions), a silent captioned draft demo video.
Not yet done: the first real phone call and a demo video with real call audio.

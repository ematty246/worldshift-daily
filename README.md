# WorldShift Daily

**Reconnect islands. Restore life.**

[![Play WorldShift Daily](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/hero-desktop.webp)](https://www.reddit.com/r/worldshift_daily_dev/comments/1y9xo58/worldshiftdaily/)

*A fully restored world in Daily Challenge #4. Captured from a local development instance; see [About the screenshots](#about-the-screenshots).*

| | |
| --- | --- |
| **Play now** | [WorldShift Daily post on r/worldshift_daily_dev](https://www.reddit.com/r/worldshift_daily_dev/comments/1y9xo58/worldshiftdaily/) |
| **Developer** | Emmanuel Matthew J. (Reddit: u/Honest_Teach_205) |
| **Reddit app listing** | [developers.reddit.com/apps/worldshift-daily](https://developers.reddit.com/apps/worldshift-daily) |
| **Test subreddit** | [r/worldshift_daily_dev](https://www.reddit.com/r/worldshift_daily_dev/) |
| **Platform** | Reddit Developer Platform (Devvit Web), playable inside a Reddit post |

WorldShift Daily is an independent entry for the Game of the Day Hackathon 2026. It is not endorsed, sponsored or approved by Reddit.

---

## Overview

Every day brings a new broken world: six floating islands (power, water, food, industry, homes and forest) scattered on a three-by-three board. You have **ten moves** to slide and turn the islands so the bridges between them carry the right resources, and the whole civilisation comes back to life.

It is a short, calm puzzle you can finish in a few minutes, and then you can walk around the world you just repaired. Everyone gets the same puzzle on the same UTC day. Results are verified on the server, ranked on a daily and weekly leaderboard, and counted toward a community restoration total for the subreddit that installed the app.

**Who it is for:** anyone who enjoys a daily puzzle on Reddit, on desktop or on a phone held upright. Guests can play every mode, but saved progress, verified results, rankings, statistics, achievements and community contributions need a signed-in Reddit account.

**What you need to know to run it:** players need no settings to configure. Developers must configure the secure daily seed secret before rollout (see [Installation, configuration and deployment](#installation-configuration-and-deployment)). A moderator creates the game post from the subreddit menu (the app also creates one when it is installed). Players open the post and press Play. The game plays best on desktop and mobile in portrait orientation.

---

## Table of contents

- [Quick start](#quick-start)
- [How to play](#how-to-play)
- [Meet the six islands](#meet-the-six-islands)
- [A living resource ecosystem](#a-living-resource-ecosystem)
- [A new world every day](#a-new-world-every-day)
- [Built for Reddit communities](#built-for-reddit-communities)
- [A living, explorable 3D civilisation](#a-living-explorable-3d-civilisation)
- [Desktop and mobile controls](#desktop-and-mobile-controls)
- [Settings and accessibility](#settings-and-accessibility)
- [Screenshot gallery](#screenshot-gallery)
- [Suggested judge walkthrough](#suggested-judge-walkthrough)
- [How WorldShift Daily addresses the judging criteria](#how-worldshift-daily-addresses-the-judging-criteria)
- [Technical architecture](#technical-architecture)
- [Performance](#performance)
- [Data handling, privacy and Devvit compliance](#data-handling-privacy-and-devvit-compliance)
- [Installation, configuration and deployment](#installation-configuration-and-deployment)
- [Testing and quality assurance](#testing-and-quality-assurance)
- [Asset credits and licensing](#asset-credits-and-licensing)
- [Feedback and support](#feedback-and-support)
- [Current development status](#current-development-status)

---

## Quick start

1. Open the [WorldShift Daily post](https://www.reddit.com/r/worldshift_daily_dev/comments/1y9xo58/worldshiftdaily/) on Reddit.
2. Press **Play** on the splash screen. The full game opens in the expanded post view.
3. Choose how to begin: **Quick Start** teaches eight essentials in interactive steps, **Full Tutorial** covers the original 20 interactive steps, or **Skip & Play** opens today's puzzle immediately.
4. Click or tap an island to select it, then slide it into an empty cell or turn it, so that matching ports on neighbouring islands face each other.
5. Restore all six islands within ten moves to win a medal. Use **Practice** from the menu to play unlimited extra puzzles without touching your daily result.

During normal gameplay, contextual Helpful Hints explain the mechanics. After eight seconds without an accepted gameplay action, an optional Clue offers guidance specific to the current puzzle.

Both tutorials use isolated practice boards, can be skipped at any step, and can be replayed from **Help**. Tutorial play never changes daily progress or competitive results.

---

## How to play

**The board.** Six islands sit on a 3×3 grid, so **three cells are always empty**. Each island has ports on its sides. A bridge forms between two islands when facing ports carry the same resource, one unit per bridge.

**First-time welcome.** Choose **Quick Start** for eight essential interactive steps, **Full Tutorial** for the original 20 interactive steps, or **Skip & Play** to enter today's puzzle. Both tutorials use isolated practice boards, can be skipped, and can be replayed through **Help** without affecting daily progress or competitive results.

**Your actions.** You have a budget of **ten moves**. Two actions cost one move each:

- **Slide** an island one cell up, down, left or right into an empty cell (no diagonals, one cell at a time).
- **Turn** an island 90° clockwise or anticlockwise, which rotates all its ports.

**Free actions.** Undo (it refunds the move), reset (it restores the starting board and the full budget), orbiting or zooming the camera, Focus Camera, the inspector, the guided tour and walking around an island never cost a move.

**Required and bonus resources.** Each island needs its *required* resources to become operational. *Bonus* resources are optional: they never block an island, but receiving all of them makes an operational island flourish. The island panel shows exactly what has arrived and what is still missing.

**Restoration percentage.** The header shows how much of the world is restored. Islands that have received part of what they need earn partial credit; the figure stays below 100% until all six islands are operational.

### Helpful Hints and Puzzle Clues

**Helpful Hints** automatically explain island requirements, resource connections and gameplay mechanics using the current board. The compact hint bar can be dismissed for the session.

**Puzzle Clues** offer optional, solution-aware guidance in Daily, Archive and Practice modes:

- After eight seconds without an accepted gameplay action, a gently pulsing gold **Clue** button appears outside the HUD, below the moves counter. This is an inactivity trigger, not a time limit. Reduced motion disables the pulse.
- Clicking Clue temporarily replaces the Helpful Hint with a partial clue derived from a verified solution for the current board and remaining moves. Relevant islands and, where appropriate, resource ports receive golden highlights.
- The clue does not reveal exact destinations, rotation directions or the complete solution. It never performs a move, consumes a move or changes medal or ranking rules.
- Close the clue with **×** to clear its highlights and restore the normal hint if it was not dismissed. A clue can be requested again.
- Accepted moves, turns, Undo and Reset invalidate the previous clue and restart the inactivity timer. Guidance is suppressed during tutorials, cinematics, exploration, guided tours and open panels; clues are also disabled on exhausted boards. At 100% restoration all guidance disappears, releasing its layout space.
- If the server proves that restoration is impossible within the remaining moves, it suggests Undo. If a bounded search cannot finish, it reports that a clue is temporarily unavailable instead.

**Winning and losing.**

- **Victory:** when all six islands are operational the "Civilisation restored" card appears with your medal, a verified-result line, a share button and a replay of the celebration.
- **Out of moves:** if the budget runs out before the world is restored, an "Out of moves" card offers Undo and Reset. The board stays visible and explorable.
- **After restoration:** further moves are disabled so your result stands. You can keep exploring, replay the celebration, or press **Play again** to try for a better result. For the ranked daily, only a strictly better move count replaces your best.

**Medals** are graded against the puzzle's own best solution, so a hard puzzle is not judged against an easy one:

| Medal | Moves needed |
| --- | --- |
| Gold | The puzzle's best known (usually proven minimum) solution length |
| Silver | Gold plus a third of the spare moves (at least one more move than Gold) |
| Bronze | Any full restoration within the ten-move budget |

**Onboarding persistence.** If you leave a tutorial unfinished, it reopens from the beginning of the selected mode. Completed or skipped onboarding does not automatically reopen. For signed-in players, the selected tutorial mode and onboarding status persist through Reddit-backed Redis; guests remain supported with local device storage.

---

## Meet the six islands

These requirements come directly from the game's resource rules (`resources-v1`).

| Island | Role | Required | Bonus | Produces |
| --- | --- | --- | --- | --- |
| **Haven** | Residential District | Electricity, Food, Materials | Water | Nothing (the goal of the whole network) |
| **Voltspire** | Renewable Power Station | Nothing (starts on its own) | Materials | Electricity ×2 |
| **Aquafall** | Water Works | Electricity | Ecology | Water ×2 |
| **Harvest** | Agricultural Terraces | Ecology | Water | Food ×2 |
| **Forge** | Fabrication Works | Water | Electricity | Materials ×2 |
| **Verdantia** | Ancient Forest | Nothing (starts on its own) | Water | Ecology ×2 |

Each island is also a small district to explore from outside: Haven is a Tudor-style town around a fountain with a stone watchtower, Voltspire has wind turbines and solar fields, Aquafall a reservoir and cascades, Harvest crop terraces and a barn, Forge process towers and a dock, and Verdantia an old forest with a pond. Ordinary buildings are decorative and cannot be entered; Haven's watchtower remains accessible by elevator.

---

## A living resource ecosystem

The islands depend on each other in a chain. Voltspire and Verdantia are the two self-starting producers. Voltspire's electricity wakes Aquafall; Aquafall's water wakes Forge; Verdantia's ecology wakes Harvest; and Haven needs electricity, food and materials all at once. Because six islands on a 3×3 grid can share only a limited number of edges, the puzzle is about choosing which neighbours to connect and which bonus links to give up.

Resources are drawn in five colours (electricity, water, food, materials, ecology) with distinct connector shapes, and the resource legend (press **L**) explains each one. Every island moves through four visible states as the network wakes up: **Dormant, Recovering, Operational, Flourishing**. A dormant island looks dim and quiet; a restored one lights up and fills with activity.

---

## A new world every day

- **One puzzle for everyone.** The server generates one board per UTC date across all subreddits. A header countdown shows when the next challenge arrives at 00:00 UTC.
- **Always solvable.** The generator scrambles a restored world, then verifies a solution within the ten-move budget before accepting it. If generation ever failed, a pre-verified fallback puzzle for the day's difficulty is used instead.
- **A weekly rhythm of difficulty (UTC):**

| Days | Difficulty | Length of the shortest solution |
| --- | --- | --- |
| Monday, Tuesday | Easy | 3–4 moves |
| Wednesday, Thursday, Friday | Medium | 5–6 moves |
| Saturday, Sunday | Hard | 7–10 moves |

- **Archive.** Past daily challenges can be replayed from the menu. Archive results are kept separate and never count toward today's ranking.
- **Practice.** Pick Easy, Medium or Hard for unlimited extra puzzles, always solvable within ten moves. Practice never touches daily results, rankings, streaks or community totals.
- **Streaks and achievements.** Consecutive days won build a streak, and the profile panel tracks eight achievements (for example *First Restoration*, *On a Roll*, *Weekly Guardian* and *Perfect Efficiency*) with visible progress toward each.

Challenge #1 is 2 December 2026 (UTC) by default.

---

## Built for Reddit communities

- **Reddit-native.** The game is a Reddit post. The splash screen loads in the feed and the full game opens in the expanded view. Your Reddit username and avatar appear in the header, on the leaderboard and on your profile.
- **Daily and weekly leaderboards.** Rankings are based on verified results: fewer moves rank higher, and the earlier result wins a tie. You get one ranked entry per UTC day.
- **Community restoration.** A shared panel counts today's restorers and medals and tracks milestones at 1, 10, 25, 50, 100, 250, 500 and 1,000 restorations. Only verified, on-time daily results count; archive, practice and tutorial play never do.
- **Per community, not global.** Reddit gives every app installation its own storage, so leaderboards, statistics and community totals belong to the subreddit where the app is installed. They are not aggregated across Reddit.
- **Shareable.** After a win you can copy a text summary or open Reddit's share sheet. The dialog shows exactly what will be shared, and nothing is posted unless you choose to share it.

---

## A living, explorable 3D civilisation

When the world is restored the camera sweeps through a short celebration. Afterwards you can:

- **Walk an island on foot** in first person, among animated residents, vehicles, animals and ambient sound (a fountain, birds, rain, engines).
- **Take a guided tour** of any island. Haven's tour climbs the watchtower by elevator to a glazed observation room with a 360° view of every island on the board.
- **Choose the time of day and weather** (see Settings), so the same world can be seen at sunrise, in the afternoon, at night, in the rain or in the snow.

---

## Desktop and mobile controls

### Desktop

| Action | Control |
| --- | --- |
| Select an island | Click it, or press `[` / `]` to cycle through islands |
| Move the selected island | Click a highlighted empty cell, or `Shift` + arrow keys |
| Turn the selected island | `Q` anticlockwise, `E` clockwise (or the Left / Right buttons in the island panel) |
| Undo | `U` |
| Orbit / zoom the camera | Drag or arrow keys / mouse wheel or `+` `-` |
| Reset camera | `R` |
| Focus Camera on the selected island | `F` or `Enter` |
| Resource legend / How to play | `L` / `H` or `?` |
| Close a panel or leave exploration | `Esc` |
| Walk in exploration | `W` `A` `S` `D` or arrow keys; `Shift` to run; drag to look |

### Mobile (portrait)

Selecting an island opens a **radial control ring with ten buttons**, arranged clockwise from the top:

1. Move up
2. Turn clockwise
3. Move right
4. **Focus Camera**
5. Explore on foot
6. Move down
7. Guided tour
8. Island information
9. Move left
10. Turn anticlockwise

All ten icons are always visible. Buttons that do not apply right now (for example moves after the world is restored, or into an occupied cell) are shown muted and do nothing, so the layout never jumps.

- **Focus Camera** frames the selected island close up and hides the radial ring so the island fills the screen. A **× Exit Focus** button restores your previous camera and the ring. Focus Camera never costs a move.
- **Reset Camera** is in the bottom bar. **Undo** and **Reset puzzle** are beside it.
- **Tutorial:** the first-time tutorial can be skipped at any step and replayed from the How to play panel.
- **Exploration** uses an on-screen walk stick on the left and drag-to-look on the right.

---

## Settings and accessibility

Open Settings from the gear icon. For signed-in players, everything below is saved to the Reddit account on the server (with a short retry queue if a save fails), so it should follow you from one device to another. Guests keep their settings on the current device only. Saving and restoring were verified by reloading the game on a local instance; they have been tested across physical devices.

| Setting | Options |
| --- | --- |
| Graphics | Auto (adaptive), High, Medium or Low |
| Motion | Follow system, Reduced or Full |
| Environment time | Auto (follows your device clock), Morning, Afternoon, Evening, Night |
| Weather | Clear (default), Cloudy, Rain, Fog, Storm, After rain, Snow |
| Effects | Effect intensity, environmental particles, lightning effects |
| Audio | Mute all, master volume, music, sound effects, environment, exploration, cinematic, test sound, restore audio defaults |

- **Weather is simulated for atmosphere only.** It is not real-world weather and never affects puzzles or results.
- **Lightning is off by default** and is always off when reduced motion is on.
- The game follows the system reduced-motion preference by default.
- Buttons carry text labels for assistive technology, and status messages (such as saved results and share confirmations) are announced politely.
- A **Restore defaults** action returns settings to their starting values.

---

## Screenshot gallery

### About the screenshots

All screenshots are real captures of the production build of this project's own client and server code, running on a **local development instance** with in-memory storage. They were taken with a local test account (shown as `u/local_tester`), not a real Reddit account. Consequences:

- Leaderboard, community and profile screenshots show **a single local completion**, not real players or real community totals. No leaderboard entries, achievements or statistics were invented.
- Gameplay screenshots show **Daily Challenge #4 (Saturday 5 December 2026, Hard)**, which has rolled over to the archive by the time this README is read.
- **Mobile screenshots are browser-emulated** (390 × 844 CSS pixels at 2× scale with touch emulation).

> WorldShift Daily is designed for desktop and mobile portrait gameplay. Mobile landscape mode is currently under active development, with ongoing improvements to camera framing, interface layout and rendering performance.

### Select the right island, see what it needs

![Island inspector showing Haven's required resources](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-island-inspector.webp)

*The inspector lists exactly which resources Haven still needs and offers moves, turns, a guided tour, exploration and Focus Camera.*

![A partly connected network with bridges carrying resources](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-resource-connections.webp)

*Bridges light up as matching ports meet, and the restoration percentage rises with every connection.*

### Before and after

| Before restoration | After restoration |
| --- | --- |
| ![The fractured world before restoration with dormant islands](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-before-restoration.webp) | ![The same world fully restored with bridges, lights and life](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-day.webp) |

### Victory and medal

![The Civilisation restored card with a Bronze medal and a verified result](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-victory.webp)

*The result card names the medal, shows what the next medal needs and confirms the result was verified on the server.*

### Day, night and weather

| Morning | Night | Rain |
| --- | --- | --- |
| ![The restored world in morning light](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-day.webp) | ![The restored world at night with glowing windows](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-night.webp) | ![The restored world in heavy rain](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-weather.webp) |

### Explore the world on foot

| First-person exploration of Haven | Haven's observation room (guided tour) |
| --- | --- |
| ![First-person view of Haven's town square with a fountain, vehicles and residents](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-exploration.webp) | ![Inside the glazed observation room at the top of Haven's watchtower](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-observation-tower.webp) |

### Reddit community features

| Daily leaderboard | Community restoration |
| --- | --- |
| ![Daily leaderboard showing one local test result](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-leaderboard.webp) | ![Community restoration panel with medal counts and milestones](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-community.webp) |

### On a phone (portrait, browser-emulated)

| Board | Radial controls | Focus Camera |
| --- | --- | --- |
| ![Mobile portrait view of the restored board](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/mobile-portrait-board.webp) | ![Ten radial control buttons around the selected island](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/mobile-portrait-radial-controls.webp) | ![Focus Camera close-up with the radial ring hidden and an exit button](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/mobile-portrait-focus-camera.webp) |

| Island information | Exploration | Victory |
| --- | --- | --- |
| ![Island information sheet for Haven](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/mobile-portrait-island-info.webp) | ![First-person exploration with an on-screen walk stick](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/mobile-portrait-exploration.webp) | ![Mobile victory card with a medal and verified result](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/mobile-portrait-victory.webp) |

<details>
<summary>More screenshots</summary>

| Splash screen | Restoration cinematic |
| --- | --- |
| ![The splash screen with three floating islands and a Play button](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/splash-screen.webp) | ![The camera sweeping low over Haven during the restoration celebration](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-cinematic.webp) |

| Haven's village from the guided tour | Profile and achievements |
| --- | --- |
| ![Overview of Haven's town from the guided tour](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-haven-village.webp) | ![Profile panel with statistics and eight achievements](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-achievements.webp) |

| Puzzle archive | Practice mode |
| --- | --- |
| ![Puzzle archive listing past daily challenges](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-archive.webp) | ![Practice mode with Easy, Medium and Hard choices](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-practice.webp) |

| Settings (desktop) |
| --- |
| ![Settings panel with graphics, environment, weather and audio options](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/desktop-settings.webp) |

| Mobile community | Mobile profile | Mobile settings |
| --- | --- | --- |
| ![Community restoration panel on a phone](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/mobile-portrait-community.webp) | ![Profile and achievements on a phone](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/mobile-portrait-achievements.webp) | ![Settings on a phone](https://raw.githubusercontent.com/ematty246/worldshift-daily/main/docs/screenshots/mobile-portrait-settings.webp) |

</details>

---

## Suggested judge walkthrough

About three to five minutes:

1. **Open the post and press Play.** Choose **Quick Start** to learn the essentials, or select **Full Tutorial** for all 20 interactive steps.
2. **Try Easy Practice** from the menu and restore the sample world. See the successful restoration cinematic, then press **Explore island** to walk around in first person before attempting the daily challenge.
3. **Start today's puzzle.** Select Haven and read the inspector to see the resources the village needs.
4. **Try a slide and a turn.** Watch the bridges, restoration percentage and move counter. Use **Undo** to see the move refunded.
5. **Try a Puzzle Clue.** On an unfinished board, wait eight seconds without making a move, click Clue and observe the partial guidance and golden highlights. Dismiss it or continue playing independently.
6. **Try Focus Camera** (`F` on desktop, the focus button in the radial ring on mobile), then exit it.
7. **Open Settings** and change the time of day and weather.
8. **Open the Leaderboard, Community and Profile panels** to see how verified results are counted for the subreddit.
9. **Open the menu** and try the **Puzzle Archive**.

---

## How WorldShift Daily addresses the judging criteria

**Delightful UX.** First-time players can choose concise interactive onboarding or the comprehensive original 20-step tutorial. Short instructions, visual highlights and little upfront reading help players learn at their own pace; both tutorials can be skipped and replayed from Help on isolated boards. Contextual Helpful Hints explain the mechanics, and optional solution-aware Puzzle Clues guide players towards a verified solution without revealing the exact next move. The inspector tells you what each island is missing, the ten-button radial ring puts every action under your thumb, and undo and reset are free. The reward for finishing is a world you can walk through.

**Polish.** Every island is a hand-designed miniature district with animated water, smoke, lights, residents and vehicles. There is a full day-night cycle and seven weather states, layered adaptive audio, a restoration cinematic, and consistent loading, empty and error states. Settings persist on the server, graphics quality adapts to the device, and a large automated test suite guards the rules.

**Reddity.** The game lives in a Reddit post, uses your Reddit identity, ranks players on daily and weekly boards, and counts everyone's restorations toward a shared community total for the subreddit. Sharing is a deliberate action, and results are kept separate for each community.

**Daily content.** A new, always-solvable puzzle arrives every UTC day with a weekly difficulty rhythm, a countdown, a permanent archive for catching up, streaks and achievements, and unlimited practice puzzles for players who want more.

---

## Technical architecture

```
Reddit post (iframe)
 ├─ splash.html   inline entry: tiny, loads in the feed
 └─ game.html     expanded entry: Three.js scene, HUD, audio
        │   fetch /api/*
        ▼
Devvit server (Node, Hono routes)
 ├─ daily / modes / progress / leaderboard / community / stats / player / settings / onboarding / clue
 ├─ shared logic (pure TypeScript, also run by the client): puzzle engine, resource engine,
 │  medals, leaderboard and community rules, settings
 ├─ server-only daily generation and verified clue solver
 └─ Devvit Redis (one store per app installation) + trusted Reddit request context
```

- **Client:** TypeScript, Three.js and Vite. The client never receives a Reddit user id.
- **Server:** TypeScript on Node 24 with Hono routes, run by the Devvit serverless runtime. Identity comes only from Devvit's trusted request context; the browser cannot claim to be someone else.
- **Shared code:** the puzzle and resource engines are plain TypeScript used by both sides, so the server can replay exactly what the client simulated.
- **Verification:** daily results are accepted only after the server replays the submitted actions against the puzzle it generated itself and confirms a genuinely complete restoration within the move budget and the UTC day. This checks that the play was *legal*; it is not a guarantee against every possible kind of cheating (for example, someone solving the puzzle with outside help is indistinguishable from honest play).
- **Daily solutions stay on the server.** The client receives the public puzzle and the medal thresholds, never the complete solution or private generation seed.

### Solution-aware clue architecture

The protected `POST /api/clue` route retrieves the canonical puzzle for the requested mode and validates and replays the submitted legal action history. It reconstructs the current board and remaining move budget rather than trusting client-supplied board state.

The solver first checks whether the generator's verified solution provides a valid path from the current arrangement. Otherwise it reuses the cached depth-four distance table and searches the legal board graph within the remaining move budget. Every candidate solution is replayed through the puzzle engine and resource simulator before a clue is derived. Fallback search is bounded by 300 ms and 180,000 forward states; a timeout is distinct from a proven lack of a solution.

Requests use `accountFetch` and the existing privacy-session middleware, with caching, deduplication and rate limiting. The client discards stale responses after board or mode changes. Only partial clue text, relevant island IDs and an optional resource type are returned; the complete path, private seed, exact destination and rotation direction remain server-side.

---

## Performance

Only optimisations present in the code are listed here, and no frame-rate figures are claimed.

- **Clue computation.** Local focused tests observed approximately 5 ms for a warmed solver sample and approximately 200 ms for initial distance-table construction, normally warmed during puzzle generation. These are sample measurements, not guaranteed production response times.

- **Lightweight entry.** The inline splash page is a few kilobytes of HTML, CSS and script and loads none of the 3D code. The heavy game bundle loads only when Play is pressed.
- **Instanced rendering** for bridges, resource connections, atmosphere and civilisation props.
- **Shared geometry and material pools**, with explicit disposal when scenes change.
- **Level of detail** for animated models by camera distance, plus per-quality-tier animation budgets.
- **Adaptive resolution.** In Auto graphics the renderer lowers and raises its internal resolution against measured frame time, with a sharpness floor and hysteresis to avoid visible flicker.
- **Motion preference.** The game follows the system reduced-motion setting, and lightning is always off when reduced motion is on.
- **Compact audio.** 34 short mono MP3 clips (about 1.3 MB in total); music and interface sounds are synthesised at runtime.
- **Built size (uncompressed):** game script about 1.4 MB, 21 glTF models about 5.4 MB, audio about 1.3 MB.

---

## Data handling, privacy and Devvit compliance

**Identity.** The app reads the signed-in player's Reddit user id, username and avatar from Devvit's trusted server context. The user id is used only on the server, as a storage key, and is never sent to the browser. Logged-out guests can play, but their progress is not saved and they cannot earn verified or ranked results.

**What is stored (Devvit Redis, per app installation):**

| Data | Contents | Expiry set in code |
| --- | --- | --- |
| Profile | First-seen date | None |
| Daily and archive progress | The player's saved actions for one puzzle | 400 days after last save |
| Practice progress and results | Saved actions and result | 30 days after last save |
| Completed daily results and ranked entry | Moves, medal, timestamps | None |
| Statistics, streak and achievements | Best result per day and unlocks | None |
| Weekly contributions | One best result per date | 400 days |
| Settings and onboarding | Audio, graphics, motion, time of day, weather; selected tutorial mode, in-progress status, and completed or skipped outcome | None |
| Leaderboards and community totals | Ranked scores, medal counts, participant counts | None |
| Display names | Reddit username and avatar URL, so leaderboards can show them | None |

**External services.** The server makes no outbound HTTP requests, `devvit.json` requests no HTTP-fetch permission, and the app uses no payments, advertising, analytics or language-model services. All assets are bundled and served with the app.

**Sharing.** Sharing is initiated by the player. The app never posts or comments on a player's behalf. Moderators can create the game post from the subreddit menu, and a post is created when the app is installed.

### Erasing player data

Use **Erase my WorldShift data** in the subreddit menu and type **ERASE**. The app uses the requesting Reddit account. Erasure ends its game sessions immediately and queues cleanup in that installation. An existing tab cannot submit an old save or rebuild statistics after erasure. A player who still has a Reddit account can reopen the game after cleanup to start fresh.

For a verified Reddit account deletion, a moderator can use **Process a confirmed Reddit account deletion**, enter the supplied account ID and confirm the request. Verify the deletion independently first. The handler rechecks the moderator’s identity and refuses a target that Reddit can still resolve. Process verified requests in each installation that stored the account.

The Devvit Web 0.15.6 configuration schema supports post and comment deletion triggers. It has no account-deletion trigger. WorldShift uses Devvit Scheduler, Redis transactions and Reddit account lookups. A minute-based task processes bounded batches of due work. Active accounts are due for a lookup daily. An unavailable account is checked again over 30 days. A successful lookup restores eligibility. An exception leaves the record for retry. Reddit can also return an unavailable result for suspension, so a suspension lasting through the retention window can result in data removal. A service outage or a processing backlog can delay cleanup. [Devvit Rules](https://developers.reddit.com/docs/devvit_rules#enable-and-respect-user-deletions) · [Devvit Scheduler](https://developers.reddit.com/docs/capabilities/server/scheduler)

The worker removes account-owned profiles, preferences, tutorial state, session and practice indexes, daily/archive/practice attempts and results, competitive entries, weekly contributions, statistics, streaks and achievements. It removes the member from daily and weekly rankings, medal fields and the username/avatar directory. It subtracts each recorded community contribution once. Cleanup and cursor advancement commit together. Erasure also removes its own account state and work-queue entry. Anonymous community counters may remain temporarily cached in server memory.

**Migration limits.** The worker discovers returning players and scans the older display, daily, weekly and medal indexes. Devvit Redis has no supported keyspace scan. A pre-upgrade account with only private keys and no discoverable index entry requires its ID from a verified request, a returning session or Reddit-assisted inventory. Pre-upgrade practice records orphaned by an interrupted index write expire under their original 30-day TTL. New practice writes index the puzzle in the same transaction. Confirm the sweep and both menu flows in a private Devvit installation before release. [Devvit Redis](https://developers.reddit.com/docs/capabilities/server/redis)

---

## Installation, configuration and deployment

**Requirements:** Node.js 24 or newer (`.nvmrc` pins 24.18.0), npm, and a Reddit account with the Devvit CLI logged in.

```bash
npm install            # install dependencies
npm run login          # devvit login (one time)
npm run dev            # devvit playtest: run the app in a test subreddit
npm run build          # production build into dist/
npm run check:production   # confirms the developer preview is not in the bundle
npm run test:types     # TypeScript type-check
npm run lint           # ESLint
npm run test:unit      # unit tests
npm run deploy         # type-check + lint, then devvit upload
npm run launch         # deploy + production check, then devvit publish
```

**Upload, install and publish are different steps:**

- **Upload** (`devvit upload`, run by `deploy`) sends a new app version to your Reddit developer account. It does not make the app public.
- **Install** adds an uploaded version to a specific subreddit, for example a test subreddit. Installing creates the game post.
- **Publish** (`devvit publish`, run by `launch`) submits the app for review to appear in the public Reddit App Directory.

### Configure daily generation before rollout

1. Confirm the production rollout date in UTC. The current `FIRST_SECURE_DAY` in `src/server/core/daily-seed.ts` is **2026-12-07**. Upgrade all live installations before that day starts. If the old build has already served that day, move the boundary to the next unreleased UTC day and extend the legacy regression fixture before the first rollout. Once a keyed board has been released, keep the boundary fixed.
2. In the repository root, run `npm run login`, `npm run build` and `npm run check:production`. Register the new settings declaration with `npx devvit upload`. If Devvit requires an installation to list the setting, install the uploaded build in the private test subreddit first.
3. Run `npx devvit settings list`. Confirm that the app lists `dailySeedKeyV1` as a secret of type `STRING`.
4. Generate 32 cryptographically random bytes and retain their 64-character hexadecimal encoding in a password manager. For example, in a local PowerShell session with clipboard history and sync disabled, run `node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))" | Set-Clipboard` and save the value in the vault.
5. In a private terminal with recording, transcription and debug logging disabled, run `npx devvit settings set dailySeedKeyV1`. Paste the value at the interactive prompt. The pinned CLI echoes input. Wait for its success message, clear the clipboard with `Set-Clipboard -Value ''`, and close the private terminal. Keep the value out of command arguments, files and issue reports.
6. Upgrade the live installations to this version before the cutoff. The first keyed daily should load and, after UTC rollover, its archive entry should show the same board and medal thresholds. A missing or invalid key causes a generation error. Restore the original vault value if configuration is lost.

The existing public `puzzle.seed` remains the renderer and replay identifier. The server derives separate HMAC-SHA-256 inputs for target scheduling and scrambling. Replacing the v1 key would change released boards. A future rotation requires a new secret setting and a second date boundary, with v1 retained for archive and saved-game replay. [Devvit settings and secrets](https://developers.reddit.com/docs/capabilities/server/settings-and-secrets)

The developer confirmed that the first keyed daily puzzle loaded successfully on 7 December 2026 after UTC rollover. The rollout instructions above are retained for reference; the released date boundary and original key must remain fixed.

The optional `WORLDSHIFT_LAUNCH_DATE` controls challenge numbering and defaults to 2026-12-02.

---

## Testing and quality assurance

The following results are from reported validation runs. The full regression suite was not rerun after the latest onboarding, hint and clue changes; focused runs may overlap and are not added to the full-suite total.

| Check | Command | Result |
| --- | --- | --- |
| Previous full regression run | `npm run test:unit` | 1,064 tests in 223 suites: 1,064 passed, 0 failed, 0 skipped |
| Latest targeted onboarding/tutorial run | `node --experimental-strip-types --no-warnings=ExperimentalWarning --test src/shared/onboarding/onboarding.test.ts src/shared/tutorial-radial.test.ts` | 26 tests passed, 0 failed (15 onboarding and 11 tutorial tests) |
| Contextual hint and resource tests | Focused run | 21 passed |
| Restored-board hint regression | Focused run | 2 passed |
| Initial Clue system tests | Focused run | 9 passed |
| Clue authentication and solver regression | Focused run | 12 passed |
| Type-check | `npm run test:types` | Passed with no errors |
| Lint | `npm run lint` | Passed with no errors |
| Production build | `npm run build` | Succeeded (with the standard large-bundle notice for the Three.js game chunk) |
| Production validation | `npm run check:production` | Passed: "developer preview is not in the bundle" |

What each kind of test covers:

- **Automated:** the puzzle engine, resource simulation, daily generator (including solvability and difficulty bands), medals, competitive verification, leaderboards, community totals, statistics, settings persistence, the radial layout, Focus Camera framing, camera and weather controllers, and guard tests that keep developer-only code out of the production bundle.
- **Browser-emulated:** the screenshots in this README were driven through the real interface in headless Chrome at 1440 × 900 and at 390 × 844 with touch emulation, including a complete local playthrough.
- **Latest UI fixes:** type checking, lint and production build passed; no focused HUD test or browser automation was run for the final placement and dismissal fixes.
- **Live Reddit verification:** the developer confirmed the Clue functionality, its UI fixes and successful loading of the first secure daily puzzle on 7 December 2026.
- **Further manual coverage:** playtesting in the installed Reddit post with a fresh signed-in account and as a logged-out guest; real phones in portrait (iOS Safari and Android Chrome); and verifying the links at the top of this README.

---

## Asset credits and licensing

The project's own code is BSD-3-Clause (see `LICENSE`). Island terrain, buildings, bridges, resource connectors, weather and effects are built procedurally in code. Music and interface sounds are synthesised at runtime (`src/client/audio/Synth.ts`, `MusicEngine.ts`). No web fonts or remote assets are loaded.

The asset audit recovered the original source records for all 21 bundled models and 34 sound clips. The notices identify each creator, source page, licence and modification. They include the upstream recording for the wind loop and the creator credits requested on individual audio pages. [Third-party asset notices](THIRD_PARTY_NOTICES.md)

---

## Feedback and support

Questions, bug reports and suggestions are welcome. The quickest route is to message **u/Honest_Teach_205** on Reddit or comment on the game post in [r/worldshift_daily_dev](https://www.reddit.com/r/worldshift_daily_dev/). When reporting a problem, please include your device and browser or the Reddit app, whether you were in portrait or landscape, and what you were doing.

### Community-driven improvements

Community feedback raised settings resetting after reopening, a first-time **Save failed** notification, and the initial tutorial's length and learning curve. Redis-backed settings persistence and initialization fixes addressed the settings and startup issues. The onboarding now offers **Quick Start**, the comprehensive **Full Tutorial**, and **Skip & Play**. Thanks to **u/Same_Wave_2593** for genuine technical assistance, and **u/drmabry**, **u/SolariaHues**, **u/Simply_pheyie** **u/quiqeu** and **u/MichaelBenko** for gameplay feedback. Further feedback about the transition from onboarding to independent play, particularly on mobile, led to contextual Helpful Hints and optional solution-aware Puzzle Clues. See the [public feedback thread](https://www.reddit.com/r/Devvit/comments/1ydguoe/).

---

## Current development status

**Mobile landscape.** WorldShift Daily is designed for desktop and mobile portrait gameplay. Mobile landscape mode is currently under active development, with ongoing improvements to camera framing, interface layout and rendering performance.

Other known limitations:

- Leaderboards and community totals are per subreddit installation, not global.

---

*Restore a world today. Then see what tomorrow brings.*

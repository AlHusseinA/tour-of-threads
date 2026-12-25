# Tour of Threads

By Al-Hussein Abutaleb, with Claude.

A focus app for people who start too many things. Every open thread of work and life sits in one of four lanes, only one thread may be live per lane, and finishing a thread wins a stage on a 3D space voyage in which each solar system is a cycling grand tour.

![The horizon ship: armoured and shielded, waiting at the sixth planet in front of the black hole](screenshots/horizon-ship.jpg)

## What is a thread?

Any unfinished line of effort in your life: a run of tasks that stays open in your head until you finish it or let it go. A job application, a course, a tax return, a difficult conversation. Not a single task, and not a wish with no end.

## Why it exists

The problem it targets is dispersion: opening a new thread before the current one is finished, until nothing gets finished at all. The app does three things about that.

1. It holds every open thread, so nothing has to be kept in your head.
2. It ranks them and lets only one be live in each lane.
3. It makes finishing the only thing that moves the game forward.

The number on the home screen is **threads finished this week**. That is the measure of whether it works.

## What it looks like

| The bridge | A focus session |
|---|---|
| ![The bridge: the solar system, the stats and the four lanes](screenshots/bridge.jpg) | ![A focus session: a calm chase shot with the clock](screenshots/session.jpg) |

![Through the event horizon: the horizon ship, shield up, on its way to the next system](screenshots/jump.jpg)

The screenshots use invented sample threads.

## The rules

- **Four lanes:** Work, Career, Learning & projects, Life. One live thread per lane; everything else is parked and ranked.
- **Ranking:** score = (importance × 2 + deadline pressure + finish-line bonus) ÷ size weight. The app shows the working for every score.
- **Parking needs a resume note:** one line on where you stopped and what comes next.
- **New ideas wait:** anything new goes into the idea bay and is locked for 3 days. An external demand skips the lock only if it has a real deadline.
- **Focus sessions:** any length from 20 minutes on a live thread, after naming one concrete step. A "stuck" button shrinks the step to a 10-minute version.
- **Rewards follow real progress:** 1 XP per focused minute, a larger award for finishing. Nothing is earned by opening the app, capturing ideas or parking.
- **Streak with slack:** planned rest days never break it, and a "puncture kit" earned every 7 days absorbs one missed day.
- **The voyage:** one finished thread, from any lane, moves the rider one planet. Six planets make a solar system, because at one or two finished threads a week six is about a month. The size of the finished thread sets the stage type (S sprint, M hilly, L mountain). At the sixth planet a horizon ship, a different craft from the one that brought the rider and built for the crossing, takes the rider through a black hole into the next system. There are four systems (rocky worlds, gas giants, ice worlds, molten worlds), then a new voyage begins.

## The evidence behind the design

| Design choice | Finding it rests on |
|---|---|
| A small cap on work in progress | More simultaneous projects help output up to a point, then hurt it (Aral, Brynjolfsson & Van Alstyne 2007; Coviello, Ichino & Persico 2010) |
| Resume note before parking | Switching leaves "attention residue"; a brief plan for returning reduces it (Leroy 2009; Leroy & Glomb 2018) |
| Every parked thread keeps a next step | A specific plan stops an unfinished goal from intruding on other work (Masicampo & Baumeister 2011) |
| A when-and-what plan for the thread in focus only | If-then plans help with one goal; the benefit did not extend to several at once (Gollwitzer & Sheeran 2006; Dalton & Spiller 2012) |
| Session length is your choice, breaks are offered | Micro-breaks lift energy slightly with no reliable gain in output (Albulescu et al. 2022); fixed intervals have not clearly beaten self-chosen breaks (Biwer et al. 2023; Smits, Wenzel & de Bruin 2025) |
| The voyage moves only on real progress | Progress in meaningful work is the strongest driver of a good working day (Amabile & Kramer 2011) |
| Points and film moments are a garnish | Gamification effects are small to medium and fade (Sailer & Homner 2020; Mazeas et al. 2022) |
| Sound is optional and has no lyrics | Background music mostly makes no difference; lyrics get in the way (Cheah et al. 2022; Vasilev et al. 2018) |

The 3-day idea lock is a design choice, not a research finding.

## Run it

You need Python 3 (any recent version) and an internet connection, because three.js and the fonts load from a CDN.

Open a terminal **in this folder** (the one that contains `app/`), then:

```
python3 -m http.server 8000 --directory app
```

and open <http://localhost:8000>. On Windows use `py -m http.server 8000 --directory app`. If you have Node, `npm start` does the same.

If the browser shows **Error 404, File not found**, the command was run from a different folder. `cd` into this one first.

It needs a web server because browsers do not load JavaScript modules from a double-clicked file. Run this way, your threads are saved in that browser only.

## Test

```
npm test
```

or `node --test test/core.test.js`. Needs Node 20 or later; nothing to install.

## How it is put together

No framework and no build step: plain ES modules that the browser loads as they are.

| Path | What it is |
|---|---|
| `app/core.js` | The rules: ranking, lane limit, idea lock, sessions, XP, streak, voyage. Pure functions with no browser dependency, covered by the tests |
| `app/store.js` | Saving. Keeps a copy in the browser; when hosted as a Claude artifact it also syncs to a private per-person store |
| `app/app.js` | Screens, dialogs and the direction of the film moments |
| `app/scene3d.js` | The 3D scene and its shots (three.js r160): the rider, the ships, four themed systems, the black hole and free orbit, zoom and pan |
| `app/visuals.js` | A 2D canvas map, used when WebGL is unavailable or 3D is switched off |
| `app/audio.js` | All sound, synthesised with Web Audio: cues, white and pink noise, a deep hum, a slow Bach prelude and more. There are no audio files |
| `test/core.test.js` | 39 behaviour tests for the rules |
| `app/assets/` | Models (and unused sky panoramas) built by the Blender scripts |
| `blender/` | Python scripts that rebuild every asset, and comparison stills |

Settings include scene quality (automatic, high, medium, low, or the flat 2D map), a switch for the film moments, and a dim mode for sessions.

## This branch: `blender-exp`

An experiment, not yet merged into `main`. The rider and both ships are modelled in Blender by script and loaded as `.glb` files; `main` draws them in code.

| Item | Against `main` | In use here |
|---|---|---|
| Rider and bike | Clearly better: believable body, a real-looking road bike, a jersey that follows the trail colour | Yes |
| Horizon ship | Clearly better: tiled heat shield, plating, engine bells | Yes |
| Arrival ship | Better, by less | Yes |
| Sky panoramas | About the same, and duller in the fourth system | No (files are included; set `PANORAMAS` near the top of `app/scene3d.js` to try them) |

Side-by-side stills are in `blender/compare/` (`main` on the left). The difference is small at the default zoom and shows most when zoomed in, at launch and in the jump.

- **Assets:** `app/assets/`, about 8 MB of models. If a file is missing or fails to load, the scene keeps the drawn version of that item. The low quality tier always uses the drawn versions.
- **Rebuild:** with Python 3.13, `pip install bpy numpy scipy scikit-image pillow`, then `python3 blender/build.py`. It needs no Blender install and no GPU; it took about half an hour on two CPU cores.
- **Not yet checked:** frame rate and heat on a real GPU. The models' shading does more work per pixel than `main`.

## Status

A personal project, built in an evening. Known gaps: no phone-first layout, no reminders when the app is closed, and the 3D scene has not been profiled on a range of hardware.

## How it was built

Designed and directed by Al-Hussein Abutaleb and built with Claude: a structured interview to settle the design, a written spec, the rules test-first, then the interface. The 3D scene module was written to a brief by a second model and tested before use.

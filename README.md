# Tour of Threads

By Al-Hussein Abutaleb, with Claude.

**A focus app for people who start too many things and finish too few.** It holds every open thread of your work and life, lets only one be live in each of four lanes, and makes finishing a thread the only thing that moves the game forward: each finish wins a stage on a 3D space voyage in which every solar system is a cycling grand tour.

It runs in a desktop browser on Mac or Windows. All you need installed is Python.

![The bridge: the solar system you are riding through, this week's finished threads, and the four lanes](screenshots/bridge.jpg)

## Is this for you?

It is if this sounds familiar:

- You have a dozen things in progress and cannot say which one you finished last.
- A to-do list does not help, because the problem is not remembering what to do. It is switching away before anything is done.
- You want a tool that pushes back when you try to start one more thing.

A **thread** here means any unfinished line of effort in your life: a run of tasks that stays open in your head until you finish it or let it go. A job application, a course, a tax return, a difficult conversation. Not a single task, and not a wish with no end.

## What it does about it

| What pulls you off course | What the app does |
|---|---|
| A new idea feels more exciting than the thread you are on | New ideas go into the **idea bay** and are locked for 3 days. If one still matters then, it can join a lane |
| The current thread gets hard or dull, so you switch | Only **one live thread per lane**. Switching costs a one-line resume note, and a **Stuck** button shrinks the next step to a 10-minute version |
| Something lands from someone else | An outside demand skips the lock only if it has a real deadline |
| You worry about everything you are not doing | Every parked thread keeps its next step and a **visible score**, so you can see it is held and where it ranks |
| Being busy feels like progress | Opening the app, capturing ideas and parking earn nothing. Focused minutes earn a little; **finishing** earns the most and is the only thing that moves you to the next planet |

The number on the home screen is **threads finished this week**. That is the measure of whether it is working for you.

## A day with it

1. **Empty your head (first time only).** Type every open thread into its lane: Work, Career, Learning & projects, Life. Give each an importance and a size.
2. **Start the tour.** From then on, anything new has to wait in the idea bay.
3. **Choose one live thread per lane.** The app ranks the parked ones and shows its working, so the top one is usually the right pick.
4. **Ride a focus session.** Name one concrete step, choose a length from 20 minutes up, and go. The rider sets off and the clock runs over a calm view of the road.
5. **Finish.** When a thread is truly done, the planet lights up in its lane colour, the lane is free, and the ranking tells you what to pick up next.

Six finished threads complete a solar system, which is about a month at one or two a week. Then a horizon ship carries you through a black hole to the next.

## What it looks like

| A focus session | Winning a tour |
|---|---|
| ![A focus session: the rider on the road with the clock, the thread and its next step](screenshots/session.jpg) | ![The horizon ship, shield up, diving into the black hole](screenshots/jump.jpg) |

![Arriving in the next system after the crossing](screenshots/new-system.jpg)

The screenshots use invented sample threads.

## Try it

You need Python 3 (any recent version) and an internet connection, because three.js and the fonts load from a CDN.

```
git clone https://github.com/AlHusseinA/tour-of-threads.git
cd tour-of-threads
python3 -m http.server 8000 --directory app
```

Then open <http://localhost:8000>. The server has to be started from the project folder (the one that contains `app/`). On Windows use `py -m http.server 8000 --directory app`. If you have Node, `npm start` does the same.

If the browser shows **Error 404, File not found**, the command was run from a different folder. `cd` into the project folder first.

It needs a web server because browsers do not load JavaScript modules from a double-clicked file.

Use a desktop browser with a reasonably recent graphics card. It was built and tested in Chrome on macOS and Linux; Windows and other browsers should work but have not been checked. If 3D is unavailable or too heavy, Settings has lighter quality levels and a flat 2D map.

### Where your data lives

Run this way, everything is saved in that browser on that computer, and none of your threads leave it. The only network requests are for three.js and the fonts. Clearing the browser's site data erases your threads, so use **Settings → Copy a backup of my data** now and then. There is no restore button yet; the backup is plain text you can keep.

## The rules in full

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

## The Blender models

The rider and both ships are modelled in Blender by script and loaded as `.glb` files. They started as an experiment on the `blender-exp` branch and were merged after a side-by-side comparison with the versions drawn in code; the stills are in `blender/compare/` (drawn on the left, Blender on the right).

- **Assets:** `app/assets/`, about 8 MB of models. If a file is missing or fails to load, the scene falls back to the version of that item drawn in code. The low quality tier always uses the drawn versions.
- **Skies:** four sky panoramas were rendered too, but they were no better than the painted sky and are not in use. The files are included; set `PANORAMAS` near the top of `app/scene3d.js` to try them.
- **Rebuild:** with Python 3.13, `pip install bpy numpy scipy scikit-image pillow`, then `python3 blender/build.py`. It needs no Blender install and no GPU; it took about half an hour on two CPU cores.

## Status

A personal project, built over two days. Known gaps: no phone-first layout, no reminders when the app is closed, no way yet to restore a backup, and the 3D scene has not been profiled on a range of hardware, or tested on Windows or outside Chrome.

## How it was built

Designed and directed by Al-Hussein Abutaleb and built with Claude: a structured interview to settle the design, a written spec, the rules test-first, then the interface. The 3D scene module and the Blender scripts were written to a brief by a second model and tested before use.

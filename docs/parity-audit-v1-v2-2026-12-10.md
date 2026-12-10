# Parity audit — v1 (`turbo-game`) vs v2 (`turbo-game-v2`)

Audit unit: "list what v1 has that v2 lacks and rank the gaps as units."
Method: module-by-module comparison of v1 `turbo-web/src` (last push 2026-08-08,
`c57eeb4`) against v2 `turbo-web/src` @ `f22c85d`, plus v1's root legacy shell
(`index.html`, `js/data.js`) and its QA harness scripts. No gameplay changes.
World data is **not** a gap: v2 `data.ts` carries the full v1 port
(19 zones, 15 companions, 69 items, 45 threats).

## Ranked gaps (v1 has → v2 lacks)

Rank = player value × risk-to-ship ÷ effort. Each gap names its v1 origin.

| # | Gap | v1 origin (file/feature) | v2 state today | Effort |
|---|-----|--------------------------|----------------|--------|
| 1 | **Save / load** — mid-game persistence: `saveGame()`/`loadGame()`, `saveVersion` schema validation, deep-clone serialization, `localStorage['turbo-save']`, save/load roundtrip test | `turbo-web/src/engine/state.ts` (save block + `SAVE_SCHEMA_VERSION` + `validateSave()`); `playthrough.test.ts` flow 8 "Save/Load Roundtrip" | **Nothing.** Only onboarding dismissal is persisted (`onboarding.ts`). A refresh loses the run. | M |
| 2 | **End-to-end test suite** — playthrough simulation (10 flows: speedrun, full exploration, threat gauntlet, per-dog intros, happiness mgmt, inventory overflow, route progression, save roundtrip, game-over recovery, win score) + zone-graph connectivity (every zone reachable from start **and** a return path) + data validation + main integration | `turbo-web/src/playthrough.test.ts`, `connectivity.test.ts`, `data-validation.test.ts`, `main-integration.test.ts` | v2 has `coverage.test.ts` (content reachability) + 11 unit files, but **no** zone-graph connectivity test, **no** full-flow simulation, **no** save roundtrip. The flows that prove "the game is playable" are gone. | L–M |
| 3 | **Companion follow + stat bonuses** — active companion follows the player in the world (`updatePosition(playerX, playerZ, playerAngle)`), `isNearby()`, and grants `getBonus()` on happiness/speed/detection/courage | `turbo-web/src/engine/companions.ts` (`CompanionManager`) | v2 has the panel (`companion-panel.ts`), reactions (`companion-reactions.ts`), meet/activate in `state.ts`, and NPC wander AI in `tp-engine.ts` — but the active companion **does not follow** and grants **no bonuses**. Companions are cosmetic. | M |
| 4 | **Difficulty presets** — global presets (`DIFFICULTY_PRESETS`), difficulty-scaled happiness decay on room entry, difficulty-scaled comfort-item bonus, `difficulty-changed` event, persisted in state | `turbo-web/src/engine/state.ts` (`setDifficulty`, `getDifficulty`, decay/bonus scaling) | v2 has per-threat minigame parameters in `data.ts` only; no global difficulty, no scaling of decay/bonuses. | L–M |
| 5 | **Item combine + stacking** — combine mechanic (recipes), `MAX_STACK` slot counts in the 4×4 grid | `turbo-web/src/engine/inventory.ts` ("pickup, use, and combine mechanics", `MAX_STACK`) | v2 `inventory.ts` renders the grid and uses items on click; **no combine, no stack counts**. | M |
| 6 | **Screen shake + lighting effects** — camera shake (intensity/duration) and light-pulse atmosphere on top of particles | `turbo-web/src/engine/effects.ts` (`ShakeState`, `LightPulse`, `VisualEffectsRenderer`) | v2 `render/particles.ts` is particles only; no shake, no lighting. Threat beats land flatter. | L–M |
| 7 | **Typewriter dialogue + multi-line auto-advance** — per-character typewriter, `lines[]` sequences, auto-advance timer, speaker names | `turbo-web/src/engine/dialogue.ts` (`TYPEWRITER_SPEED`, `AUTO_ADVANCE_DELAY`, `currentLineIndex`) | v2 `dialogue-overlay.ts` shows one line, auto-dismisses; no typewriter, no multi-line conversation. | L |
| 8 | **Dog portrait on select** — canvas-drawn dog portrait on each selection card | `turbo-web/src/main.ts` (`drawDogPortrait(canvas, dog)` in `renderDogSelect`) | v2 select cards show trait text only (`main.ts:384`); no portrait. | L |
| 9 | **Human search interlude** — top-down "searching for home" minigame: compass heading, scent-trail decay, proximity indicator, player walk | `turbo-web/src/engine/render/search-renderer.ts` (`SearchRenderer`, `ScentPoint`, `PROXIMITY_THRESHOLD`); root `index.html` `#human-view` screen | v2 has **no** human-view mode at all. Biggest missing feature; also the biggest build. | L |
| 10 | **Scripted visual-QA harness** — Playwright play-through + screenshot deep-analysis reports | repo root `test-playthrough.mjs`, `test-play-v2.mjs`, `test-debug.mjs`, `deep-analysis-report.md`, `playthrough-report.md` | v2's 24 Playwright specs (`tests/*.spec.ts`) cover most of this ground. Low value to port as-is. | L (skip) |

## Suggested unit sequencing

1. **Save/load** (gap 1) + its roundtrip test — highest player pain, self-contained in `state.ts`.
2. **Playthrough + connectivity suite** (gap 2) — cheap, and it gates every unit after it (the v1 suite is what proved the game playable).
3. **Companion follow + bonuses** (gap 3) — makes the companion system matter.
4. **Difficulty presets** (gap 4) then **combine/stack** (gap 5).
5. **Shake/lighting** (gap 6) + **typewriter dialogue** (gap 7) + **portrait** (gap 8) — polish bundle.
6. **Human search interlude** (gap 9) — schedule as its own feature project, not a night unit.

## Where v2 is ahead of v1 (not gaps — context for the ranking)

Procedural per-zone music beds + SFX ducking (`music.ts`, `audio.ts`), story
journal (`story-panel.ts`, `storyLog`), 1,831-line authored threat scenes
(`threat-scenes.ts`), map panel + minimap (`map-panel.ts`, `map-store.ts`),
onboarding (`onboarding.ts`), perf budget tests (`perf.ts`), and a 24-spec
Playwright suite. v1 has none of these.

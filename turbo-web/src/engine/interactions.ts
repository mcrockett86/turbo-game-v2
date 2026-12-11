/**
 * Indoor interaction policy — the rules behind "examine/use is coherent".
 *
 * Before this module, indoor features were a coin flip of behaviors: items
 * auto-pickup on touch, non-items fired once on E and were then silently dead
 * (the TV could never be re-watched), pressing E with nothing near did
 * NOTHING at all, and a feature with no item/examine/readable answered with
 * a bare click sound and no words. The player could not tell what was
 * interactive, what they could DO to it, or whether the game heard them.
 *
 * This module makes the policy pure data + math so it is testable:
 *  - `affordanceFor()` — every feature type gets a VERB ("Watch", "Sniff",
 *    "Drink") and a repeatable flag: features you examine (tv, water bowl,
 *    hint) can be used again; features you consume (treasure, food, friend)
 *    are one-shot.
 *  - `nearestInteractable()` — one selection rule for "what am I at?":
 *    active, non-item, within radius, closest wins. The prompt, the
 *    highlight, and the E-key all read from this ONE answer, so what you
 *    see is what fires.
 *  - `interactionReply()` — the fallback line when a feature carries no
 *    examine text: every interaction gets words, never a silent shrug.
 */

import type { RoomFeature } from '@/types';

export interface Affordance {
  /** verb shown in the [E] prompt, e.g. "Watch" */
  verb: string;
  /** usable again after firing (examine-style), vs consumed once */
  repeatable: boolean;
}

const AFFORDANCE_BY_TYPE: Record<string, Affordance> = {
  tv:            { verb: 'Watch',  repeatable: true },
  water_bowl:    { verb: 'Drink',  repeatable: true },
  hint:          { verb: 'Sniff',  repeatable: true },
  note:          { verb: 'Read',   repeatable: true },
  poster:        { verb: 'Read',   repeatable: true },
  door_locked:   { verb: 'Push',   repeatable: true },
  locked_door:   { verb: 'Push',   repeatable: true },
  food:          { verb: 'Snack',  repeatable: false },
  treasure:      { verb: 'Grab',   repeatable: false },
  item:          { verb: 'Grab',   repeatable: false },
  dog_friend:    { verb: 'Hello',  repeatable: false },
  new_friend:    { verb: 'Hello',  repeatable: false },
  companion:     { verb: 'Hello',  repeatable: false },
};

const DEFAULT_AFFORDANCE: Affordance = { verb: 'Sniff', repeatable: true };

/** The verb + repeatability for a feature (unknown types are sniffable, not consumable). */
export function affordanceFor(feature: RoomFeature): Affordance {
  return AFFORDANCE_BY_TYPE[feature.type] ?? DEFAULT_AFFORDANCE;
}

export interface FeatureEntry {
  id: string;
  feature: RoomFeature;
  state: 'active' | 'locked' | 'completed';
}

/**
 * The single answer to "what am I standing at?": active, non-item features
 * within `radius` (center distance), closest wins. The affordance prompt,
 * the highlight ring and the E-key all use this, so the visible target and
 * the fired target can never diverge.
 */
export function nearestInteractable(
  entries: Iterable<FeatureEntry>,
  px: number,
  py: number,
  radius: number,
): FeatureEntry | null {
  let best: FeatureEntry | null = null;
  let bestDist = Infinity;
  for (const e of entries) {
    if (e.state !== 'active') continue;
    if (e.feature.type === 'item') continue; // items auto-pickup on touch
    const d = Math.hypot(e.feature.x - px, e.feature.y - py);
    if (d <= radius && d < bestDist) {
      best = e;
      bestDist = d;
    }
  }
  return best;
}

/**
 * Words for every interaction. A feature with no examine text still gets a
 * type-flavored reply — feedback on EVERY interaction, never a silent click.
 */
const REPLY_BY_TYPE: Record<string, string> = {
  tv: 'Static and a paused show. The couch cushion is still warm.',
  water_bowl: 'Fresh water. Someone filled this today.',
  hint: 'You sniff. It smells like home — and like the day you left it.',
  note: 'Words on paper. You can almost read them.',
  poster: 'A poster on the wall. A dog is on it, smiling.',
  door_locked: 'Locked. You rattle the handle with a paw.',
  food: 'The bowl is full. You take a good dog bite.',
  treasure: 'Yours now. You guard it with a paw.',
  dog_friend: 'A friendly wag. You sniff hellos.',
};

const DEFAULT_REPLY = 'You investigate. Nothing moves. You keep sniffing.';

export function interactionReply(feature: RoomFeature): string {
  return REPLY_BY_TYPE[feature.type] ?? DEFAULT_REPLY;
}

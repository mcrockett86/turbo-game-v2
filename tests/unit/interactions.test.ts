/**
 * Unit tests — engine/interactions.ts
 *
 * The coherence rules for indoor features: every feature has a visible verb,
 * examine-style features are repeatable, consumed features are not, the
 * prompt/highlight/firing share ONE selection answer, and every interaction
 * gets words. Includes a sweep over the real apartment zone: every feature
 * has a verb and a reply.
 */

import { describe, it, expect } from 'vitest';
import {
  affordanceFor,
  nearestInteractable,
  interactionReply,
  type FeatureEntry,
} from '@/engine/interactions';
import type { RoomFeature } from '@/types';
import { ZONES } from '@/data';

const feat = (type: string, x = 0, y = 0, extra: Partial<RoomFeature> = {}): RoomFeature =>
  ({ type, x, y, w: 40, h: 30, label: `${type}!`, ...extra }) as RoomFeature;

const entry = (id: string, feature: RoomFeature, state: FeatureEntry['state'] = 'active'): FeatureEntry =>
  ({ id, feature, state });

describe('affordances — every feature has a visible verb', () => {
  it('known types get their verb', () => {
    expect(affordanceFor(feat('tv')).verb).toBe('Watch');
    expect(affordanceFor(feat('water_bowl')).verb).toBe('Drink');
    expect(affordanceFor(feat('hint')).verb).toBe('Sniff');
    expect(affordanceFor(feat('treasure')).verb).toBe('Grab');
    expect(affordanceFor(feat('food')).verb).toBe('Snack');
    expect(affordanceFor(feat('dog_friend')).verb).toBe('Hello');
  });

  it('unknown types are sniffable, not consumable', () => {
    const a = affordanceFor(feat('mystery_box'));
    expect(a.verb).toBe('Sniff');
    expect(a.repeatable).toBe(true);
  });

  it('examine-style features are repeatable; consumed ones are one-shot', () => {
    expect(affordanceFor(feat('tv')).repeatable).toBe(true);
    expect(affordanceFor(feat('water_bowl')).repeatable).toBe(true);
    expect(affordanceFor(feat('treasure')).repeatable).toBe(false);
    expect(affordanceFor(feat('food')).repeatable).toBe(false);
    expect(affordanceFor(feat('dog_friend')).repeatable).toBe(false);
  });
});

describe('nearestInteractable — one answer for prompt, highlight and firing', () => {
  const tv = entry('r_tv', feat('tv', 100, 100));
  const bowl = entry('r_bowl', feat('water_bowl', 160, 100));
  const item = entry('r_item', feat('item', 102, 100));
  const done = entry('r_done', feat('treasure', 101, 100), 'completed');
  const locked = entry('r_locked', feat('door_locked', 101, 100), 'locked');

  it('picks the closest in-radius feature', () => {
    const all = [tv, bowl];
    expect(nearestInteractable(all, 110, 100, 24)?.id).toBe('r_tv');
    expect(nearestInteractable(all, 165, 100, 24)?.id).toBe('r_bowl');
  });

  it('returns null when nothing is in radius', () => {
    expect(nearestInteractable([tv, bowl], 0, 0, 24)).toBeNull();
  });

  it('excludes items (auto-pickup), completed and locked features', () => {
    expect(nearestInteractable([item], 102, 100, 24)).toBeNull();
    expect(nearestInteractable([done], 101, 100, 24)).toBeNull();
    expect(nearestInteractable([locked], 101, 100, 24)).toBeNull();
  });

  it('radius boundary is inclusive', () => {
    expect(nearestInteractable([tv], 124, 100, 24)?.id).toBe('r_tv');
  });
});

describe('interactionReply — feedback on EVERY interaction', () => {
  it('a feature with no examine text still gets words', () => {
    const bare = feat('tv', 0, 0); // no examine field
    const reply = interactionReply(bare);
    expect(reply.length).toBeGreaterThan(10);
  });

  it('every feature type in the real apartment data has a non-empty reply', () => {
    const apartment = (ZONES['apartment'] as unknown as { rooms: { features?: RoomFeature[] }[] }).rooms;
    const types = new Set<string>();
    for (const room of apartment) {
      for (const f of room.features ?? []) types.add(f.type);
    }
    expect(types.size).toBeGreaterThan(0);
    for (const t of types) {
      expect(interactionReply(feat(t)).length, `reply for ${t}`).toBeGreaterThan(10);
      expect(affordanceFor(feat(t)).verb.length, `verb for ${t}`).toBeGreaterThan(0);
    }
  });

  it('replies are type-flavored, not one generic string', () => {
    expect(interactionReply(feat('tv'))).not.toBe(interactionReply(feat('water_bowl')));
  });
});

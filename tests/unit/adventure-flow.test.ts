/**
 * Unit tests — engine/adventure-flow.ts
 *
 * The connected-storyline layer for the apartment slice:
 *  - beat gating (prior beats + real inventory), grants, completion;
 *  - the study door listening to exactly one fact (arc complete);
 *  - the chain is ONE story (every beat follows the previous, notes carry
 *    journal lines, data placement pins against the real ZONES);
 *  - the map invariant: screens link both ways, no dead ends — audited
 *    over EVERY floor-plan zone, sealed (revealedBy) rooms exempt.
 */

import { describe, it, expect } from 'vitest';
import {
  APARTMENT_ARC,
  arcForZone,
  arcComplete,
  beatById,
  beatReadiness,
  readableBeats,
  readBeat,
  studyUnlocked,
  mapAudit,
} from '@/engine/adventure-flow';
import { affordanceFor, nearestInteractable } from '@/engine/interactions';
import { ZONES, COMPANIONS, ITEMS } from '@/data';
import type { Room, Zone } from '@/types';

const ALL_BEATS = APARTMENT_ARC.beats.map(b => b.id);
const apt = ZONES.apartment;

describe('adventure arc — chain integrity (one connected storyline)', () => {
  it('every beat follows a real beat (the chain start is exactly one)', () => {
    const starts = APARTMENT_ARC.beats.filter(b => b.follows === '');
    expect(starts).toHaveLength(1);
    for (const b of APARTMENT_ARC.beats) {
      if (b.follows === '') continue;
      expect(beatById(APARTMENT_ARC, b.follows)).not.toBeNull();
    }
  });

  it('requiresBeats always includes the beat it follows', () => {
    for (const b of APARTMENT_ARC.beats) {
      if (b.follows) expect(b.requiresBeats ?? []).toContain(b.follows);
    }
  });

  it('the follows-links form a single unbroken chain (topological walk)', () => {
    let current = APARTMENT_ARC.beats.filter(b => b.follows === '');
    const visited = new Set<string>();
    while (current.length) {
      const next: typeof APARTMENT_ARC.beats = [];
      for (const b of current) {
        expect(visited.has(b.id)).toBe(false);
        visited.add(b.id);
        next.push(...APARTMENT_ARC.beats.filter(x => x.follows === b.id));
      }
      current = next;
    }
    expect(visited.size).toBe(APARTMENT_ARC.beats.length);
  });

  it('every beat has note words, a journal line, a room, and a next-step', () => {
    for (const b of APARTMENT_ARC.beats) {
      expect(b.note.length).toBeGreaterThan(10);
      expect(b.journal.length).toBeGreaterThan(10);
      expect(b.room.length).toBeGreaterThan(0);
      expect(b.next && b.next.length > 0).toBe(true);
    }
  });

  it('beats name their zone and the arc is hosted by the apartment', () => {
    expect(APARTMENT_ARC.zone).toBe('apartment');
    expect(arcForZone('apartment')).toBe(APARTMENT_ARC);
    expect(arcForZone('dog_park')).toBeNull();
    for (const b of APARTMENT_ARC.beats) expect(b.zone).toBe('apartment');
  });

  it('the story reads as one arc: each journal beat builds on the last', () => {
    const byId = (id: string) => beatById(APARTMENT_ARC, id)!.journal;
    // couch note is about the storm/TV the mat pointed toward
    expect(byId('apt_note_couch')).toMatch(/storm|TV/i);
    // pillow beat pays off the red ball; balcony names the warned cat;
    // study flips 'random apartment' into 'home'.
    expect(byId('apt_note_pillow')).toMatch(/ball/i);
    expect(byId('apt_note_balcony')).toMatch(/cat/i);
    expect(byId('apt_note_study')).toMatch(/home/i);
    expect(APARTMENT_ARC.finale.journal).toMatch(/home/i);
  });
});

describe('adventure arc — beat gating and grants', () => {
  it('a cold start reads exactly one note (the doormat)', () => {
    const open = readableBeats(APARTMENT_ARC, [], []);
    expect(open.map(b => b.id)).toEqual(['apt_note_mat']);
  });

  it('a chained beat is refused until its predecessor is read, naming the gap', () => {
    const r = beatReadiness(APARTMENT_ARC, 'apt_note_couch', [], []);
    expect(r.ok).toBe(false);
    expect(r.missingBeats).toEqual(['apt_note_mat']);
  });

  it('the pillow note gates on the red ball as a REAL inventory item', () => {
    const three = ['apt_note_mat', 'apt_note_couch', 'apt_note_fridge'];
    const noBall = beatReadiness(APARTMENT_ARC, 'apt_note_pillow', [], three);
    expect(noBall.ok).toBe(false);
    expect(noBall.missingItems).toEqual(['toy']);
    // the gated item must be a real, collectable item id
    expect(ITEMS.toy).toBeTruthy();
    const withBall = beatReadiness(APARTMENT_ARC, 'apt_note_pillow', ['toy'], three);
    expect(withBall.ok).toBe(true);
  });

  it('readBeat completes the arc only on the last unread beat', () => {
    const d1 = readBeat(APARTMENT_ARC, 'apt_note_mat', [], []);
    expect(d1.ok && d1.completes).toBe(false);
    const allButStudy = ALL_BEATS.filter(id => id !== 'apt_note_study');
    const dLast = readBeat(APARTMENT_ARC, 'apt_note_study', ['toy'], allButStudy);
    expect(dLast.ok).toBe(true);
    expect(dLast.completes).toBe(true);
  });

  it('an unknown beat id never throws and refuses', () => {
    const d = readBeat(APARTMENT_ARC, 'nope', [], []);
    expect(d.beat).toBeNull();
    expect(d.ok).toBe(false);
  });

  it('the study-beat grants the cat, and the cat is a real companion', () => {
    const study = beatById(APARTMENT_ARC, 'apt_note_study')!;
    expect(study.grants?.companion).toBe('apartment_cat');
    expect(COMPANIONS.apartment_cat).toBeTruthy();
    expect(COMPANIONS.apartment_cat.name.length).toBeGreaterThan(0);
    // The cat pays off Luna's foreshadowing line in the park dialogue.
    expect(COMPANIONS.park_stray.dialogue.join(' ')).toMatch(/cat/i);
  });

  it('arcComplete and studyUnlocked answer their facts, no drift', () => {
    expect(arcComplete(APARTMENT_ARC, ALL_BEATS)).toBe(true);
    // The door listens to the five OUTER beats only — the payoff note lives
    // inside the study; requiring it at the door would deadlock the arc.
    expect(studyUnlocked(APARTMENT_ARC, ALL_BEATS.slice(0, 4))).toEqual({
      open: false, remaining: 1,
    });
    expect(studyUnlocked(APARTMENT_ARC, ALL_BEATS.slice(0, 5)).open).toBe(true);
    // The finale id in the journal (kind beat, refId = finale id) is harmless.
    expect(arcComplete(APARTMENT_ARC, [...ALL_BEATS, APARTMENT_ARC.finale.id])).toBe(true);
  });
});

describe('adventure arc — data placement (the notes lie in the real rooms)', () => {
  it('every beat has a note feature, in its declared room, carrying its id', () => {
    for (const beat of APARTMENT_ARC.beats) {
      const room = apt.rooms?.find(r => r.id === beat.room);
      expect(room, `room ${beat.room} exists`).toBeTruthy();
      const note = room!.features?.find(f => f.beat === beat.id);
      expect(note, `note for ${beat.id} in ${beat.room}`).toBeTruthy();
      expect(note!.type).toBe('note');
      expect((note!.examine ?? '').length).toBeGreaterThan(10);
    }
  });

  it('the study door feature lives in the arc-locked room and names the reveal', () => {
    const living = apt.rooms?.find(r => r.id === APARTMENT_ARC.lockedDoor.room);
    const door = living?.features?.find(f => f.type === 'locked_door' && f.unlockRoom);
    expect(door).toBeTruthy();
    expect(door!.unlockRoom).toBe(APARTMENT_ARC.lockedDoor.unlockRoom);
    expect(apt.rooms?.find(r => r.id === door!.unlockRoom)?.revealedBy)
      .toBe(APARTMENT_ARC.id);
  });

  it('the sealed study is not walkable before the arc (parent must not list it)', () => {
    const living = apt.rooms?.find(r => r.id === 'apt_living')!;
    expect(living.exits).not.toContain('apt_study');
    // ...and the study walks back out once you are inside.
    expect(apt.rooms?.find(r => r.id === 'apt_study')?.exits).toContain('apt_living');
  });

  it('the study pays off with the cat as an interactive friend feature', () => {
    const study = apt.rooms?.find(r => r.id === 'apt_study')!;
    const friend = study.features?.find(f => f.type === 'dog_friend');
    expect(friend?.companion).toBe('apartment_cat');
    expect(affordanceFor(friend!)).toEqual({ verb: 'Hello', repeatable: false });
  });

  it('notes get the Read verb, are repeatable, and win the proximity pick', () => {
    const living = apt.rooms!.find(r => r.id === 'apt_living')!;
    const note = living.features!.find(f => f.beat === 'apt_note_couch')!;
    expect(affordanceFor(note)).toEqual({ verb: 'Read', repeatable: true });
    const pick = nearestInteractable(
      [{ id: 'l_5', feature: note, state: 'active' }],
      note.x, note.y, 40,
    );
    expect(pick?.feature.beat).toBe('apt_note_couch');
  });
});

describe('map audit — screens link both ways, no dead ends', () => {
  const fpZones = Object.values(ZONES).filter(z => z.rooms && z.rooms.length > 0);

  it('audits EVERY floor-plan zone: connected, mutual doors, no dead ends', () => {
    for (const z of fpZones) {
      const audit = mapAudit(z);
      expect(audit.deadEnds, `${z.id} dead ends`).toEqual([]);
      expect(audit.oneway, `${z.id} one-way doors: ${audit.oneway.join(', ')}`).toEqual([]);
      expect(audit.isolated, `${z.id} isolated rooms`).toEqual([]);
      expect(audit.ok, `${z.id} passes the connected-map rule`).toBe(true);
    }
  });

  it('catches one-way links, dead ends, missing targets and isolated rooms', () => {
    const broken: Zone = {
      id: 'broken', name: 'Broken', type: 'fp',
      rooms: [
        { id: 'a', name: 'A', w: 10, h: 10, d: 10, color: '#fff', exits: ['b', 'ghost'], isEntrance: true },
        { id: 'b', name: 'B', w: 10, h: 10, d: 10, color: '#fff', exits: [] },
        { id: 'c', name: 'C', w: 10, h: 10, d: 10, color: '#fff', exits: ['d'] },
        { id: 'd', name: 'D', w: 10, h: 10, d: 10, color: '#fff', exits: ['c'] },
      ],
    } as unknown as Zone;
    const audit = mapAudit(broken);
    expect(audit.deadEnds).toEqual(['b']);
    expect(audit.oneway).toContain('a->b');
    expect(audit.oneway).toContain('a->ghost(missing)');
    expect(audit.isolated).toEqual(['c', 'd']);
    expect(audit.ok).toBe(false);
  });

  it('a sealed (revealedBy) room is exempt until the reveal, then audits clean', () => {
    const rooms: Room[] = [
      { id: 'p', name: 'Parent', w: 10, h: 10, d: 10, color: '#fff', exits: [], isEntrance: true },
      { id: 's', name: 'Sealed', w: 10, h: 10, d: 10, color: '#fff', exits: ['p'], revealedBy: 'arc1' },
    ];
    const sealed = mapAudit({ id: 'z', name: 'z', type: 'fp', rooms } as unknown as Zone);
    expect(sealed.oneway).toEqual([]);
    expect(sealed.isolated).toEqual([]);
    // The reveal (main.ts): parent gains the exit — pair walks both ways.
    rooms[0].exits.push('s');
    const revealed = mapAudit({ id: 'z', name: 'z', type: 'fp', rooms } as unknown as Zone);
    expect(revealed.ok).toBe(true);
  });

  it('the apartment with the study revealed also audits clean (reveal is legal)', () => {
    const clone: Zone = JSON.parse(JSON.stringify({ ...apt, rooms: apt.rooms }));
    const living = clone.rooms!.find(r => r.id === 'apt_living')!;
    living.exits.push('apt_study');
    expect(mapAudit(clone).ok).toBe(true);
  });
});

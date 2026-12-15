/**
 * Adventure flow — the connected-storyline layer for the apartment slice.
 *
 * The owner's brief: make it play like a real adventure / discovery game
 * (Resident Evil style) with a CONNECTED storyline, a connected map between
 * rooms (screens link both ways, no dead ends), and connected pets, notes
 * and other gameplay — notes advance the story, pets tie into it.
 *
 * The slice is the apartment zone: a chain of six notes, each in its own
 * room, each journaling a beat of one story (the apartment the lost dog
 * wandered into IS the home he forgot). Beats gate on PRIOR beats and on
 * real inventory items (the red ball), so the story cannot be skipped, and
 * the finale opens a locked study where the cat from Luna's warning
 * ("Watch for the cat") is waiting to be befriended — the pet pays off the
 * foreshadowing, and the study note closes the arc.
 *
 * This module is pure data + math (the house pattern for testable policy):
 *  - `beatById / readableBeats / readBeat` — gating, grants, completion.
 *  - `studyUnlocked` — the locked-door answer (all beats read).
 *  - `mapAudit` — the "screens link both ways, no dead ends" invariant,
 *    run over every fp zone by the suite.
 * All side effects (journal, inventory, companion, dialogue) live in the
 * main.ts wiring, which calls exactly these functions.
 */

import type { Zone } from '@/types';

export interface ArcBeat {
  /** stable id carried by the note feature (`beat:` field) and the journal */
  id: string;
  /** zone that hosts the beat */
  zone: string;
  /** room the note lies in — pinned against the zone data by tests */
  room: string;
  /** journal title */
  title: string;
  /** the note's own words (shown in the dialogue bubble on Read) */
  note: string;
  /** journal line appended when the beat is read (the story thread) */
  journal: string;
  /** the beat whose discovery this one follows ('' = chain start) */
  follows: string;
  /** beats that must be read first */
  requiresBeats?: string[];
  /** item ids that must be in the inventory (the red-ball gate, etc.) */
  requiresItems?: string[];
  /** awarded when the beat is read */
  grants?: { items?: string[]; companion?: string };
  /** the dog's next-step line after reading ("The study door…") */
  next?: string;
}

export interface AdventureArc {
  id: string;
  zone: string;
  name: string;
  beats: ArcBeat[];
  /** journal entry appended when the LAST beat is read (arc completion) */
  finale: { id: string; title: string; journal: string; line: string };
  /** the locked door that arc completion opens, and the room behind it */
  lockedDoor: { room: string; unlockRoom: string };
}

/** Readiness answer for a beat: ok, plus what is missing when not. */
export interface BeatReadiness {
  ok: boolean;
  missingBeats: string[];
  missingItems: string[];
}

export interface BeatDecision extends BeatReadiness {
  beat: ArcBeat | null;
  /** true when this read completes the arc (all beats read) */
  completes: boolean;
}

function beatIndex(arc: AdventureArc): Map<string, ArcBeat> {
  return new Map(arc.beats.map(b => [b.id, b]));
}

/** The beat with this id, or null (unknown ids never throw at the caller). */
export function beatById(arc: AdventureArc, id: string): ArcBeat | null {
  return beatIndex(arc).get(id) ?? null;
}

/** Is the beat readable now, given what the player has read and carries? */
export function beatReadiness(
  arc: AdventureArc,
  beatId: string,
  inventory: readonly string[],
  readBeatIds: readonly string[],
): BeatReadiness {
  const beat = beatById(arc, beatId);
  if (!beat) return { ok: false, missingBeats: [], missingItems: [] };
  const have = new Set(readBeatIds);
  const carries = new Set(inventory);
  const missingBeats = (beat.requiresBeats ?? []).filter(b => !have.has(b));
  const missingItems = (beat.requiresItems ?? []).filter(i => !carries.has(i));
  return { ok: missingBeats.length === 0 && missingItems.length === 0, missingBeats, missingItems };
}

/** Notes readable right now (drives the hint line when a note is refused). */
export function readableBeats(
  arc: AdventureArc,
  inventory: readonly string[],
  readBeatIds: readonly string[],
): ArcBeat[] {
  return arc.beats.filter(b => beatReadiness(arc, b.id, inventory, readBeatIds).ok);
}

/**
 * The full decision for "I press E on this note". Pure: the caller applies
 * the grants and journaling. `completes` is true when reading this beat is
 * the last unread one.
 */
export function readBeat(
  arc: AdventureArc,
  beatId: string,
  inventory: readonly string[],
  readBeatIds: readonly string[],
): BeatDecision {
  const beat = beatById(arc, beatId);
  if (!beat) {
    return { beat: null, ok: false, missingBeats: [], missingItems: [], completes: false };
  }
  const ready = beatReadiness(arc, beatId, inventory, readBeatIds);
  const read = new Set(readBeatIds);
  read.add(beatId);
  const completes = arc.beats.every(b => read.has(b.id));
  return { beat, ...ready, completes };
}

/** Every beat read? The study door listens to exactly this. */
export function arcComplete(arc: AdventureArc, readBeatIds: readonly string[]): boolean {
  const read = new Set(readBeatIds);
  return arc.beats.every(b => read.has(b.id));
}

/**
 * The answer at the locked door: open, or say what is still owed.
 *
 * The door listens to the beats OUTSIDE the locked room — the payoff note
 * lives inside, so requiring it here would deadlock the arc.
 */
export function studyUnlocked(
  arc: AdventureArc,
  readBeatIds: readonly string[],
): { open: boolean; remaining: number } {
  const read = new Set(readBeatIds);
  const doorBeats = arc.beats.filter(b => b.room !== arc.lockedDoor.unlockRoom);
  const remaining = doorBeats.filter(b => !read.has(b.id)).length;
  return { open: remaining === 0, remaining };
}

// ===== The apartment slice (the owner's vertical slice) =====
//
// One story, six beats, each in its own room, each following the last:
// a lost dog in a strange apartment discovers, note by note, that it is
// his own home. Items gate beats (the red ball), and the finale opens
// the study where the warned-about cat turns out to be a friend.

export const APARTMENT_ARC: AdventureArc = {
  id: 'apartment_homecoming',
  zone: 'apartment',
  name: 'The Apartment That Knew You',
  beats: [
    {
      id: 'apt_note_mat',
      zone: 'apartment',
      room: 'apt_entrance',
      title: 'Postcard on the Doormat',
      follows: '',
      note: 'A postcard face-down by the door. The stamp is a dog. YOUR breed. The address is this building.',
      journal: 'A postcard addressed to this apartment — stamped with a dog who looks like me. Someone here was expecting a dog.',
      next: 'The living room smells like the same paper. Sniff around the couch.',
    },
    {
      id: 'apt_note_couch',
      zone: 'apartment',
      room: 'apt_living',
      title: 'Note Under the Couch Cushion',
      follows: 'apt_note_mat',
      requiresBeats: ['apt_note_mat'],
      note: '"He takes the couch after the storm. Leave the TV on — the barking channel calms him." It is addressed to no name. It is addressed to a dog.',
      journal: 'The note on the couch is care instructions — for ME. After the storm. The TV left on. They know I come here.',
      next: 'The kitchen fridge has paper on it. Paper talks. Go read.',
    },
    {
      id: 'apt_note_fridge',
      zone: 'apartment',
      room: 'apt_kitchen',
      title: 'Fridge Shopping List',
      follows: 'apt_note_couch',
      requiresBeats: ['apt_note_couch'],
      note: 'Milk. Eggs. Bread. "Treats — the salmon ones, he only eats the salmon ones." The pen stops at a pressed paw print in the corner.',
      journal: 'The shopping list has my treats on it. Salmon ones. There is a paw print pressed into the paper — mine?',
      next: 'The bedroom door is ajar. The red ball is under the bed. Bring it to the note on the pillow.',
    },
    {
      id: 'apt_note_pillow',
      zone: 'apartment',
      room: 'apt_bedroom',
      title: 'Note Under the Red Ball',
      follows: 'apt_note_fridge',
      requiresBeats: ['apt_note_fridge'],
      requiresItems: ['toy'],
      note: '"If you found the ball, you are ready for the balcony. I left the door open the way you like. — M."',
      journal: 'The note under the red ball knows about the ball. It knows how I like doors. Someone signs it "M." — the hand that used to throw it.',
      grants: { items: [] },
      next: 'Balcony. The note says the door is open the way I like. Take the elevator of paws.',
    },
    {
      id: 'apt_note_balcony',
      zone: 'apartment',
      room: 'apt_balcony',
      title: 'Postcard on the Railing',
      follows: 'apt_note_pillow',
      requiresBeats: ['apt_note_pillow'],
      note: 'Same stamp, same paw. "The cat on the railing watches the study. She lets in dogs who know home. Knock five times."',
      journal: 'The balcony postcard names the cat from Luna\'s warning — and points at the study door. Five notes read. The door knows me now.',
      next: 'The study door in the living room. Five notes read. Push it.',
    },
    {
      id: 'apt_note_study',
      zone: 'apartment',
      room: 'apt_study',
      title: 'The Last Note',
      follows: 'apt_note_balcony',
      requiresBeats: ['apt_note_balcony'],
      note: 'The study wall is a map of every street, pinned with flyers: LOST DOG. PHOTO: YOU. REWARD: EVERYTHING. Beneath: "He comes home through the apartment that remembers him. — M."',
      journal: 'The study is a shrine to finding me. Flyers with my face. The apartment was hers, and mine. It was never random. It is home.',
      next: 'The cat on the shelf has watched the whole arc. Say hello, properly.',
      grants: { companion: 'apartment_cat' },
    },
  ],
  finale: {
    id: 'apartment_homecoming',
    title: 'The Apartment That Knew You',
    journal: 'Six notes, one story: the random apartment is the home I forgot. The cat guards it. The ball was always mine.',
    line: 'The last note pins the map: LOST DOG — PHOTO: YOU. This was never a random door. The door was open because it was MY door.',
  },
  lockedDoor: { room: 'apt_living', unlockRoom: 'apt_study' },
};

const ARCS_BY_ZONE: Record<string, AdventureArc> = { [APARTMENT_ARC.zone]: APARTMENT_ARC };

/** The slice arc hosted by a zone, if any (main.ts asks per zone). */
export function arcForZone(zoneId: string): AdventureArc | null {
  return ARCS_BY_ZONE[zoneId] ?? null;
}

// ===== Map invariant: screens link both ways, no dead ends =====

export interface MapAudit {
  /** rooms with no exits at all (you walk in and stop existing) */
  deadEnds: string[];
  /** links named by one room but not answered by the other (one-way doors) */
  oneway: string[];
  /** rooms unreachable from the entrance (or from anywhere, if none) */
  isolated: string[];
  /** true when the zone passes the connected-map rule */
  ok: boolean;
}

/**
 * Audit a floor-plan zone's room graph: every exit pair must be mutual
 * (a screen that links A→B must link B→A — Resident Evil doors walk back),
 * no room may lack exits, and every room must be reachable over the
 * undirected graph. Pure — the suite runs it against the real ZONES data.
 */
export function mapAudit(zone: Zone): MapAudit {
  const rooms = zone.rooms ?? [];
  const byId = new Map(rooms.map(r => [r.id, r]));
  const deadEnds: string[] = [];
  const oneway: string[] = [];
  const adjacency = new Map<string, Set<string>>();
  // Seed every room's adjacency BEFORE walking links — an exit may name a
  // room that appears later in the list.
  for (const room of rooms) adjacency.set(room.id, new Set());

  for (const room of rooms) {
    if (!room.exits || room.exits.length === 0) deadEnds.push(room.id);
    for (const target of room.exits ?? []) {
      const peer = byId.get(target);
      if (!peer) { oneway.push(`${room.id}->${target}(missing)`); continue; }
      adjacency.get(room.id)!.add(target);
      // A room sealed by an arc (revealedBy) has no parent-side door until
      // the story opens it — the missing reciprocal link is the LOCK, not a
      // broken map. The reveal (main.ts) adds the parent-side exit.
      if (room.revealedBy || peer.revealedBy) continue;
      if (!(peer.exits ?? []).includes(room.id)) {
        oneway.push(`${room.id}->${target}`);
      } else {
        adjacency.get(target)!.add(room.id);
      }
    }
  }

  // Reachability over MUTUAL links only — a one-way name is a rendering
  // door, not a contract; the graph the player can walk is the symmetric one.
  const start = rooms.find(r => r.isEntrance)?.id ?? rooms[0]?.id;
  const seen = new Set<string>();
  if (start) {
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const id = queue.shift()!;
      for (const nb of adjacency.get(id) ?? []) {
        if (!seen.has(nb)) { seen.add(nb); queue.push(nb); }
      }
    }
  }
  const isolated = rooms.filter(r => !seen.has(r.id) && !r.revealedBy).map(r => r.id);

  return {
    deadEnds,
    oneway,
    isolated,
    ok: deadEnds.length === 0 && oneway.length === 0 && isolated.length === 0,
  };
}

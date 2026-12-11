/**
 * Interior layout — turns a zone's doorway GRAPH into a proportioned floor plan.
 *
 * The FP renderer used to place every exit by exit-index (north, east, south,
 * west, cycling), so rooms were disconnected rectangles: a two-exit room got
 * doors on adjacent walls, walking east through a door and back west landed
 * you on a random wall, and each room was scaled to the canvas independently
 * (a 60-unit side gate felt the same size as a 350-unit street).
 *
 * This module computes, purely from `Room[]` (ids, sizes, exits — nothing is
 * stored back, so saves are untouched):
 *  - a placement for every room on one shared plane (BFS across the doorway
 *    graph, axis-aligned, no overlaps),
 *  - a door for every exit PAIR, on the wall the two rooms share, at the same
 *    absolute position on both sides (walk east out of A, you are at the west
 *    door of B; walk back, you are where you started),
 *  - the plan bounding box, so the renderer can use ONE world scale for the
 *    whole zone (consistent scale: the balcony is visibly smaller than the
 *    living room).
 *
 * Doors on a shared wall are sightlines: the renderer cuts the wall gap and
 * shows the neighbour's floor through it.
 *
 * Deterministic: same rooms in → same plan out (fixed wall-probe order, BFS
 * in data order). Rooms whose graph leaves no axis-adjacent slot fall back to
 * facing-wall doors (no sightline) — placement never fails.
 */

import type { Room } from '@/types';

export type WallSide = 'north' | 'south' | 'east' | 'west';

export interface PlacedRoom {
  id: string;
  /** zone-plane origin (world units) */
  x: number;
  y: number;
  w: number;
  d: number;
}

export interface Door {
  roomId: string;
  toRoomId: string;
  wall: WallSide;
  /** door center in ZONE coordinates */
  x: number;
  y: number;
  /** opening width (world units) */
  width: number;
  /** true when the two rooms share this wall — the gap is a real sightline */
  sharedWall: boolean;
}

export interface InteriorLayout {
  rooms: Map<string, PlacedRoom>;
  /** all doors, in placement order */
  doors: Door[];
  /** doors by owning room */
  doorsByRoom: Map<string, Door[]>;
  /** plan bounding-box size (world units) — the basis for one shared scale */
  planW: number;
  planD: number;
}

/** Wall thickness between adjacent rooms (world units). */
export const WALL = 8;
/** Nominal door opening (world units). */
export const DOOR_WIDTH = 26;
/** Minimum clear gap between two doors on the same wall. */
const DOOR_GAP = 6;

const overlaps = (p: PlacedRoom, q: PlacedRoom): boolean =>
  p.x < q.x + q.w && p.x + p.w > q.x && p.y < q.y + q.d && p.y + p.d > q.y;

/** Candidate position for B placed across wall `wall` of A, door centers aligned. */
function candidate(a: PlacedRoom, b: Room, wall: WallSide): PlacedRoom {
  switch (wall) {
    case 'east':  return { id: b.id, x: a.x + a.w + WALL, y: a.y + a.d / 2 - b.d / 2, w: b.w, d: b.d };
    case 'west':  return { id: b.id, x: a.x - WALL - b.w, y: a.y + a.d / 2 - b.d / 2, w: b.w, d: b.d };
    case 'south': return { id: b.id, x: a.x + a.w / 2 - b.w / 2, y: a.y + a.d + WALL, w: b.w, d: b.d };
    case 'north': return { id: b.id, x: a.x + a.w / 2 - b.w / 2, y: a.y - WALL - b.d, w: b.w, d: b.d };
  }
}

/**
 * Lay out a zone's rooms. Never throws, never mutates the input, and places
 * every room (worst case: a detached fallback slot).
 */
export function layoutInterior(rooms: Room[]): InteriorLayout {
  const byId = new Map<string, Room>();
  for (const r of rooms) byId.set(r.id, r);

  const placed = new Map<string, PlacedRoom>();

  if (rooms.length === 0) {
    return { rooms: placed, doors: [], doorsByRoom: new Map(), planW: 1, planD: 1 };
  }

  const entrance = rooms.find(r => r.isEntrance) ?? rooms[0];
  placed.set(entrance.id, { id: entrance.id, x: 0, y: 0, w: entrance.w, d: entrance.d });

  // BFS across the doorway graph, placing each new room across a free wall.
  // The graph is treated as UNDIRECTED: a room that only names its neighbour
  // (balcony -> living) is still reachable, so every connected room is placed.
  const adj = new Map<string, string[]>();
  const link = (from: string, to: string) => {
    const list = adj.get(from) ?? [];
    if (!list.includes(to)) list.push(to);
    adj.set(from, list);
  };
  for (const r of rooms) {
    for (const e of r.exits ?? []) {
      if (byId.has(e)) { link(r.id, e); link(e, r.id); }
    }
  }

  const queue: string[] = [entrance.id];
  const seen = new Set<string>([entrance.id]);
  const probeOrder: WallSide[] = ['east', 'south', 'west', 'north'];

  while (queue.length > 0) {
    const id = queue.shift()!;
    const a = placed.get(id)!;
    for (const exitId of adj.get(id) ?? []) {
      const b = byId.get(exitId);
      if (!b || seen.has(exitId)) continue;
      let spot: PlacedRoom | null = null;
      for (const wall of probeOrder) {
        const c = candidate(a, b, wall);
        const collides = [...placed.values()].some(p => overlaps(p, c));
        if (!collides) { spot = c; break; }
      }
      if (!spot) {
        // Every wall collides: park it beyond the current bbox (detached).
        const xs = [...placed.values()];
        const farX = Math.max(...xs.map(p => p.x + p.w)) + WALL * 4;
        const farY = Math.min(...xs.map(p => p.y));
        spot = { id: b.id, x: farX, y: farY, w: b.w, d: b.d };
      }
      placed.set(b.id, spot);
      seen.add(exitId);
      queue.push(exitId);
    }
  }

  // Any room the BFS never reached (disconnected from the entrance) gets a
  // detached slot so the plan is total — placement never fails, never crashes.
  for (const r of rooms) {
    if (placed.has(r.id)) continue;
    const xs = [...placed.values()];
    const farX = Math.max(...xs.map(p => p.x + p.w)) + WALL * 4;
    const farY = Math.min(...xs.map(p => p.y));
    placed.set(r.id, { id: r.id, x: farX, y: farY, w: r.w, d: r.d });
  }

  // Doors for every exit pair (both sides), then zone gates.
  const doors: Door[] = [];
  const doorsByRoom = new Map<string, Door[]>();
  const pushDoor = (d: Door) => {
    doors.push(d);
    const list = doorsByRoom.get(d.roomId) ?? [];
    list.push(d);
    doorsByRoom.set(d.roomId, list);
  };

  for (const room of rooms) {
    const a = placed.get(room.id)!;
    for (const exitId of room.exits ?? []) {
      const bPlaced = placed.get(exitId);
      if (!bPlaced) continue; // zone gate — handled below
      const pair = sharedWallBetween(a, bPlaced);
      if (pair) {
        const [wallA, wallB] = pair;
        const span = overlapSpan(a, bPlaced, wallA);
        const center = (span[0] + span[1]) / 2;
        const width = Math.min(DOOR_WIDTH, Math.max(12, (span[1] - span[0]) * 0.8));
        const pos = wallPoint(a, wallA, center);
        const posB = wallPoint(bPlaced, wallB, center);
        pushDoor({ roomId: room.id, toRoomId: exitId, wall: wallA, x: pos.x, y: pos.y, width, sharedWall: true });
        // B's matching door is created when B's exits name A; if they don't
        // (one-way exit), add it now so the return door exists.
        const bRoom = byId.get(exitId)!;
        if (!(bRoom.exits ?? []).includes(room.id)) {
          pushDoor({ roomId: exitId, toRoomId: room.id, wall: wallB, x: posB.x, y: posB.y, width, sharedWall: true });
        }
      } else {
        // Not axis-adjacent: facing-wall fallback doors (no sightline).
        const wallA = facingWall(a, bPlaced);
        const wallB = facingWall(bPlaced, a);
        const cA = wallPoint(a, wallA, facingCenter(a, wallA, bPlaced));
        const cB = wallPoint(bPlaced, wallB, facingCenter(bPlaced, wallB, a));
        pushDoor({ roomId: room.id, toRoomId: exitId, wall: wallA, x: cA.x, y: cA.y, width: DOOR_WIDTH, sharedWall: false });
        const bRoom = byId.get(exitId)!;
        if (!(bRoom.exits ?? []).includes(room.id)) {
          pushDoor({ roomId: exitId, toRoomId: room.id, wall: wallB, x: cB.x, y: cB.y, width: DOOR_WIDTH, sharedWall: false });
        }
      }
    }
  }

  // Zone gates: exits naming rooms outside this zone (inter-zone portals).
  for (const room of rooms) {
    const a = placed.get(room.id)!;
    const gates = (room.exits ?? []).filter(id => !byId.has(id));
    if (gates.length === 0) continue;
    const usedWalls = new Set((doorsByRoom.get(room.id) ?? []).map(d => d.wall));
    const free: WallSide[] = (['north', 'east', 'south', 'west'] as WallSide[])
      .filter(w => !usedWalls.has(w));
    gates.forEach((gateId, i) => {
      const wall = free.length > 0 ? free[i % free.length] : (['north', 'east', 'south', 'west'] as WallSide[])[i % 4];
      const center = wall === 'north' || wall === 'south' ? a.x + a.w / 2 : a.y + a.d / 2;
      const p = wallPoint(a, wall, center);
      pushDoor({ roomId: room.id, toRoomId: gateId, wall, x: p.x, y: p.y, width: DOOR_WIDTH, sharedWall: false });
    });
  }

  spreadDoors(doorsByRoom, placed);

  const xs = [...placed.values()];
  const minX = Math.min(...xs.map(p => p.x));
  const minY = Math.min(...xs.map(p => p.y));
  const maxX = Math.max(...xs.map(p => p.x + p.w));
  const maxY = Math.max(...xs.map(p => p.y + p.d));

  return {
    rooms: placed,
    doors,
    doorsByRoom,
    planW: Math.max(1, maxX - minX),
    planD: Math.max(1, maxY - minY),
  };
}

/** Which pair of walls do a and b share (axis-adjacent with span overlap)? */
function sharedWallBetween(a: PlacedRoom, b: PlacedRoom): [WallSide, WallSide] | null {
  const eps = 1;
  const vOverlap = Math.min(a.y + a.d, b.y + b.d) - Math.max(a.y, b.y);
  const hOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  // b east of a, gap ~ WALL
  if (Math.abs(b.x - (a.x + a.w + WALL)) < eps && vOverlap > DOOR_WIDTH) return ['east', 'west'];
  if (Math.abs(a.x - (b.x + b.w + WALL)) < eps && vOverlap > DOOR_WIDTH) return ['west', 'east'];
  if (Math.abs(b.y - (a.y + a.d + WALL)) < eps && hOverlap > DOOR_WIDTH) return ['south', 'north'];
  if (Math.abs(a.y - (b.y + b.d + WALL)) < eps && hOverlap > DOOR_WIDTH) return ['north', 'south'];
  return null;
}

/** The span (along the shared axis) where the two rooms overlap. */
function overlapSpan(a: PlacedRoom, b: PlacedRoom, wall: WallSide): [number, number] {
  if (wall === 'east' || wall === 'west') return [Math.max(a.y, b.y), Math.min(a.y + a.d, b.y + b.d)];
  return [Math.max(a.x, b.x), Math.min(a.x + a.w, b.x + b.w)];
}

/** A point on room p's `wall` at the along-wall coordinate `center`. */
function wallPoint(p: PlacedRoom, wall: WallSide, center: number): { x: number; y: number } {
  switch (wall) {
    case 'north': return { x: center, y: p.y };
    case 'south': return { x: center, y: p.y + p.d };
    case 'west':  return { x: p.x, y: center };
    case 'east':  return { x: p.x + p.w, y: center };
  }
}

/** The wall of `a` that faces `b`'s center (dominant axis). */
function facingWall(a: PlacedRoom, b: PlacedRoom): WallSide {
  const dx = (b.x + b.w / 2) - (a.x + a.w / 2);
  const dy = (b.y + b.d / 2) - (a.y + a.d / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'east' : 'west';
  return dy >= 0 ? 'south' : 'north';
}

/** Along-wall coordinate for a facing-wall door: toward b, clamped inside. */
function facingCenter(a: PlacedRoom, wall: WallSide, b: PlacedRoom): number {
  const bc = wall === 'east' || wall === 'west' ? b.y + b.d / 2 : b.x + b.w / 2;
  const lo = wall === 'east' || wall === 'west' ? a.y + DOOR_WIDTH / 2 : a.x + DOOR_WIDTH / 2;
  const hi = wall === 'east' || wall === 'west' ? a.y + a.d - DOOR_WIDTH / 2 : a.x + a.w - DOOR_WIDTH / 2;
  return Math.max(lo, Math.min(hi, bc));
}

/**
 * Doors on the same wall closer than DOOR_WIDTH + DOOR_GAP get spread apart
 * so openings never overlap. Shared-wall doors are PINNED (moving one side
 * breaks the pair's symmetry), so only fallback/gate doors move — pushed out
 * of shared openings and out of each other, clamped inside the wall.
 */
function spreadDoors(doorsByRoom: Map<string, Door[]>, placed: Map<string, PlacedRoom>): void {
  for (const [roomId, list] of doorsByRoom) {
    const p = placed.get(roomId)!;
    for (const wall of ['north', 'south', 'east', 'west'] as WallSide[]) {
      const onWall = list.filter(d => d.wall === wall);
      if (onWall.length < 2) continue;
      const along = (d: Door) => (wall === 'east' || wall === 'west' ? d.y : d.x);
      const setAlong = (d: Door, c: number) => {
        if (wall === 'east' || wall === 'west') d.y = c; else d.x = c;
      };
      const lo = wall === 'east' || wall === 'west' ? p.y + DOOR_WIDTH / 2 : p.x + DOOR_WIDTH / 2;
      const hi = wall === 'east' || wall === 'west' ? p.y + p.d - DOOR_WIDTH / 2 : p.x + p.w - DOOR_WIDTH / 2;

      const fixed = onWall.filter(d => d.sharedWall).map(d => ({ lo: along(d) - d.width / 2, hi: along(d) + d.width / 2 }));
      const movable = onWall.filter(d => !d.sharedWall).sort((d1, d2) => along(d1) - along(d2));

      for (const d of movable) {
        for (let pass = 0; pass < 4; pass++) {
          const c = along(d);
          const half = DOOR_WIDTH / 2;
          const blockers = [...fixed, ...movable.filter(m => m !== d).map(m => ({ lo: along(m) - DOOR_WIDTH / 2 - DOOR_GAP, hi: along(m) + DOOR_WIDTH / 2 + DOOR_GAP }))];
          for (const b of blockers) {
            if (c + half > b.lo && c - half < b.hi) {
              const left = b.lo - half - DOOR_GAP;
              const right = b.hi + half + DOOR_GAP;
              const pick = Math.abs(left - c) <= Math.abs(right - c) ? left : right;
              setAlong(d, Math.max(lo, Math.min(hi, pick)));
            }
          }
        }
      }
    }
  }
}

/**
 * Unit tests — engine/interior-layout.ts
 *
 * The floor-plan builder turns the doorway GRAPH into geometry. These pin the
 * properties the player actually feels:
 *  - door symmetry: leaving A through a door and coming back lands you at the
 *    same spot (every A→B door has a B→A door at the same absolute position),
 *  - doors sit on the wall the two rooms SHARE (shared-wall doors only),
 *  - rooms never overlap and keep their data sizes (proportions survive),
 *  - one shared scale: the plan bbox reflects real relative sizes,
 *  - zone gates get walls free of interior doors,
 *  - determinism, and the real apartment data lays out completely.
 */

import { describe, it, expect } from 'vitest';
import {
  layoutInterior,
  WALL,
  DOOR_WIDTH,
} from '@/engine/interior-layout';
import type { Room } from '@/types';
import { ZONES } from '@/data';

const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' } as const;

const room = (id: string, w: number, d: number, exits: string[], extra: Partial<Room> = {}): Room =>
  ({ id, name: id, w, h: d, d, color: '#888888', exits, ...extra }) as Room;

const roomsOf = (zoneId: string): Room[] =>
  (ZONES[zoneId] as unknown as { rooms?: Room[] }).rooms ?? [];

describe('interior layout — door symmetry', () => {
  const apartment = roomsOf('apartment');

  it('every shared-wall door has a matching return door at the same wall position', () => {
    const layout = layoutInterior(apartment);
    for (const door of layout.doors) {
      if (!door.sharedWall) continue; // facing-wall fallbacks can't be position-symmetric
      const back = layout.doorsByRoom.get(door.toRoomId)?.find(d => d.toRoomId === door.roomId);
      expect(back, `return door for ${door.roomId} -> ${door.toRoomId}`).toBeTruthy();
      expect(back!.wall).toBe(OPPOSITE[door.wall]);
      // Same along-wall position: walk through and back, you are exactly where
      // you started (the walls themselves are WALL units apart, by design).
      if (door.wall === 'north' || door.wall === 'south') {
        expect(back!.x).toBeCloseTo(door.x, 6);
      } else {
        expect(back!.y).toBeCloseTo(door.y, 6);
      }
    }
  });

  it('shared-wall doors sit on the room boundary and inside the shared span', () => {
    const layout = layoutInterior(apartment);
    for (const door of layout.doors) {
      if (!door.sharedWall) continue;
      const p = layout.rooms.get(door.roomId)!;
      const onWall =
        (door.wall === 'north' && Math.abs(door.y - p.y) < 1e-6) ||
        (door.wall === 'south' && Math.abs(door.y - (p.y + p.d)) < 1e-6) ||
        (door.wall === 'west' && Math.abs(door.x - p.x) < 1e-6) ||
        (door.wall === 'east' && Math.abs(door.x - (p.x + p.w)) < 1e-6);
      expect(onWall, `door of ${door.roomId} on ${door.wall}`).toBe(true);
      const along = door.wall === 'north' || door.wall === 'south'
        ? { c: door.x, lo: p.x, hi: p.x + p.w }
        : { c: door.y, lo: p.y, hi: p.y + p.d };
      expect(along.c - door.width / 2).toBeGreaterThanOrEqual(along.lo - 1e-6);
      expect(along.c + door.width / 2).toBeLessThanOrEqual(along.hi + 1e-6);
    }
  });

  it('the two sides of a shared-wall door face each other across the wall gap', () => {
    const layout = layoutInterior(apartment);
    for (const door of layout.doors) {
      if (!door.sharedWall) continue;
      const a = layout.rooms.get(door.roomId)!;
      const b = layout.rooms.get(door.toRoomId)!;
      if (door.wall === 'east') {
        expect(b.x).toBeCloseTo(a.x + a.w + WALL, 6);
      } else if (door.wall === 'west') {
        expect(b.x + b.w).toBeCloseTo(a.x - WALL, 6);
      } else if (door.wall === 'south') {
        expect(b.y).toBeCloseTo(a.y + a.d + WALL, 6);
      } else {
        expect(b.y + b.d).toBeCloseTo(a.y - WALL, 6);
      }
    }
  });
});

describe('interior layout — geometry', () => {
  const apartment = roomsOf('apartment');

  it('places every room, keeping its data size (proportions survive)', () => {
    const layout = layoutInterior(apartment);
    for (const r of apartment) {
      const p = layout.rooms.get(r.id);
      expect(p, `room ${r.id} placed`).toBeTruthy();
      expect(p!.w).toBe(r.w);
      expect(p!.d).toBe(r.d);
    }
  });

  it('no two rooms overlap', () => {
    const layout = layoutInterior(apartment);
    const list = [...layout.rooms.values()];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const p = list[i], q = list[j];
        const overlap =
          p.x < q.x + q.w && p.x + p.w > q.x && p.y < q.y + q.d && p.y + p.d > q.y;
        expect(overlap, `${p.id} overlaps ${q.id}`).toBe(false);
      }
    }
  });

  it('the plan bbox encodes relative size: the balcony is visibly smaller than the living room', () => {
    const layout = layoutInterior(apartment);
    const living = layout.rooms.get('apt_living')!;
    const balcony = layout.rooms.get('apt_balcony')!;
    expect(living.w * living.d).toBeGreaterThan(balcony.w * balcony.d * 3);
    // The plan spans the whole zone, not one room: bigger than any single room.
    expect(layout.planW).toBeGreaterThan(living.w);
    expect(layout.planD).toBeGreaterThan(living.d);
  });

  it('every exit of every room gets a door (interior exits and zone gates)', () => {
    const layout = layoutInterior(apartment);
    for (const r of apartment) {
      const doors = layout.doorsByRoom.get(r.id) ?? [];
      for (const exitId of r.exits) {
        expect(doors.some(d => d.toRoomId === exitId), `${r.id} door to ${exitId}`).toBe(true);
      }
    }
  });

  it('doors on the same wall never overlap', () => {
    const layout = layoutInterior(apartment);
    for (const [roomId, list] of layout.doorsByRoom) {
      for (const wall of ['north', 'south', 'east', 'west'] as const) {
        const onWall = list.filter(d => d.wall === wall)
          .map(d => (wall === 'east' || wall === 'west' ? d.y : d.x))
          .sort((a, b) => a - b);
        for (let i = 1; i < onWall.length; i++) {
          expect(onWall[i] - onWall[i - 1]).toBeGreaterThanOrEqual(DOOR_WIDTH);
        }
      }
      void roomId;
    }
  });
});

describe('interior layout — zone gates', () => {
  it('exits to rooms outside the zone get doors on walls free of interior doors', () => {
    // A 2-room zone whose entrance also gates to another zone.
    const rooms = [
      room('gate_room', 120, 100, ['inner', 'other_zone'], { isEntrance: true }),
      room('inner', 200, 160, ['gate_room']),
    ];
    const layout = layoutInterior(rooms);
    const doors = layout.doorsByRoom.get('gate_room')!;
    const gate = doors.find(d => d.toRoomId === 'other_zone');
    expect(gate).toBeTruthy();
    const interiorWalls = doors.filter(d => d.toRoomId === 'inner').map(d => d.wall);
    expect(interiorWalls).not.toContain(gate!.wall);
  });
});

describe('interior layout — robustness', () => {
  it('is deterministic: same rooms in, same plan out', () => {
    const a = layoutInterior(roomsOf('apartment'));
    const b = layoutInterior(roomsOf('apartment'));
    expect([...b.rooms.entries()].map(([k, v]) => [k, v.x, v.y])).toEqual(
      [...a.rooms.entries()].map(([k, v]) => [k, v.x, v.y]),
    );
    expect(b.doors).toEqual(a.doors);
  });

  it('a ring of rooms all gets placed, with doors, even when the last wall collides', () => {
    // 5-room ring: the last room's natural slot collides; it must still land
    // with doors on both neighbours (facing-wall fallback is allowed).
    const ring = [
      room('r1', 100, 100, ['r2', 'r5']),
      room('r2', 100, 100, ['r1', 'r3']),
      room('r3', 100, 100, ['r2', 'r4']),
      room('r4', 100, 100, ['r3', 'r5']),
      room('r5', 100, 100, ['r4', 'r1']),
    ];
    const layout = layoutInterior(ring);
    expect(layout.rooms.size).toBe(5);
    for (const r of ring) {
      const doors = layout.doorsByRoom.get(r.id) ?? [];
      for (const exitId of r.exits) {
        expect(doors.some(d => d.toRoomId === exitId), `${r.id} -> ${exitId}`).toBe(true);
      }
    }
  });

  it('handles an empty zone and a single room without throwing', () => {
    const empty = layoutInterior([]);
    expect(empty.rooms.size).toBe(0);
    expect(empty.planW).toBeGreaterThan(0);
    const single = layoutInterior([room('solo', 100, 80, [])]);
    expect(single.rooms.size).toBe(1);
    expect(single.doors.length).toBe(0);
  });

  it('one-way exits still get a return door on the far room', () => {
    const rooms = [
      room('a', 100, 100, ['b']),
      room('b', 100, 100, []), // b never names a
    ];
    const layout = layoutInterior(rooms);
    const back = layout.doorsByRoom.get('b')?.find(d => d.toRoomId === 'a');
    expect(back).toBeTruthy();
  });
});

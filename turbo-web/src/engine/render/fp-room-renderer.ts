/**
 * FP Room Renderer — First-Person room navigation in top-down Canvas 2D
 * 
 * Renders rooms as flat maps with:
 * - Floor/walls as rectangles
 * - Features (interactive objects) as labeled shapes
 * - Exits as door markers with arrows
 * - Player position tracking
 * - WASD movement within room bounds
 */

import { BaseRenderer } from './base-renderer';
import { drawFittedCenter } from '../text-fit';
import type { Room, RoomFeature } from '@/types';
import { layoutInterior, type InteriorLayout, type WallSide } from '@/engine/interior-layout';
import { affordanceFor, nearestInteractable, type FeatureEntry } from '@/engine/interactions';

interface ExitMarker {
  roomId: string;
  roomName: string;
  wallSide: 'north' | 'south' | 'east' | 'west';
  x: number;
  y: number;
  // true when this exit is an entrance/portal into another zone
  isZoneGate: boolean;
}

/** A piece of non-interactive furniture (axis-aligned, world units). */
interface ClutterObj {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  label: string;
}

export class FpRoomRenderer extends BaseRenderer {
  private room: Room | null = null;
  private zoneRooms: Room[] | null = null; // all rooms in the zone (for name lookup + geometry)
  /**
   * Floor-plan layout for the whole zone (room placements + shared-wall doors),
   * computed once from the zone's doorway graph. Null when the zone has no
   * rooms (TP zones) — then exits fall back to the legacy perimeter placement.
   */
  private layout: InteriorLayout | null = null;
  private playerX = 0;
  private playerY = 0;
  private features: Map<string, { feature: RoomFeature; state: 'active' | 'locked' | 'completed' }> = new Map();
  private exits: ExitMarker[] = [];
  /**
   * Non-interactive furniture in the current room (collision + art).
   *
   * Declared here because it is written by generateClutter() and read by the
   * collision pass and renderClutter(). It was previously undeclared, so
   * `this.clutter.push(...)` threw "Cannot read properties of undefined
   * (reading 'push')" inside onInit() — which aborted room setup BEFORE the
   * key/mouse listeners were attached, leaving the player standing in a room
   * they could not move in or leave.
   */
  private clutter: ClutterObj[] = [];

  // Movement
  private keysPressed: Set<string> = new Set();
  private moveSpeed = 90; // world-units per second (tuned to cross a ~150u room in ~1.5s)

  // Door interaction (walk-into-wall + E/Space) state
  private doorTouchExit: ExitMarker | null = null;
  private doorTouchTime = 0; // seconds of continuous contact with the same door
  private interactQueued = false; // E/Space pressed while at a door
  private readonly DOOR_HOVER_RADIUS = 40; // world units
  private readonly DOOR_TOUCH_HOLD_S = 0.4; // hold-to-enter time at a wall

  // Zone-specific threat that fires when confirming (E/Space) at the zone's exit door
  private doorThreatId: string | null = null;
  setDoorThreat(threatId: string | null): void {
    this.doorThreatId = threatId;
  }

  // Callbacks
  onFeatureClick?: (featureId: string) => void;
  onFeatureInteract?: (feature: RoomFeature) => void;
  /** E/Space pressed with nothing in reach — the miss must speak too. */
  onInteractMiss?: () => void;
  onExitClick?: (roomId: string) => void;
  onExitInteract?: (roomId: string) => void;
  onDoorThreat?: (threatId: string) => void;

  private readonly FEATURE_HOVER_RADIUS = 24; // world units to be "at" a feature
  private featureInteractQueued = false; // E/Space tapped while at a feature
  
  // Setup listeners for keyboard input + mouse clicks
  private boundKeyDown = this.onKeyDown.bind(this);
  private boundKeyUp = this.onKeyUp.bind(this);
  private boundMouseDown = this.onMouseDown.bind(this);

  /** Expose the zone's rooms so exits can be named + geometry-mapped. */
  setZoneRooms(rooms: Room[] | null): void {
    this.zoneRooms = rooms;
    // One shared floor plan for the zone: rooms get real positions and every
    // exit pair gets a door on the wall they share (see interior-layout.ts).
    this.layout = rooms && rooms.length > 0 ? layoutInterior(rooms) : null;
  }

  protected onInit(data?: unknown): void {
    if (!data || !this.canvas || !this.ctx) return;

    const roomData = data as Room;
    this.room = roomData;

    // Initialize player position to center of room
    this.playerX = roomData.w / 2;
    this.playerY = roomData.d / 2;

    // Parse features from room data
    if (roomData.features) {
      roomData.features.forEach((feature, index) => {
        const featureId = `${roomData.id}_${index}`;
        this.features.set(featureId, { feature, state: 'active' });
      });
    }

    // Parse exits from room data
    if (roomData.exits) {
      this.parseExits(roomData);
    }

    // Reset door-interaction state for this room
    this.doorTouchExit = null;
    this.doorTouchTime = 0;
    this.interactQueued = false;
    
    // Populate non-interactive clutter (furniture, boxes, rugs)
    this.generateClutter();


    // Setup keyboard + mouse listeners
    window.addEventListener('keydown', this.boundKeyDown);
    window.addEventListener('keyup', this.boundKeyUp);
    this.canvas.addEventListener('mousedown', this.boundMouseDown);
  }
  
  private parseExits(room: Room): void {
    // Preferred path: the zone floor plan. Each exit lands on the wall the
    // two rooms share, at the same absolute spot as the neighbour's return
    // door — walk east out of A, you stand at B's west door.
    const placed = this.layout?.rooms.get(room.id);
    const doors = this.layout?.doorsByRoom.get(room.id);
    if (placed && doors && doors.length > 0) {
      room.exits.forEach((exitId) => {
        const door = doors.find(d => d.toRoomId === exitId);
        if (!door) return;
        const adjacent = this.zoneRooms?.find(r => r.id === exitId);
        this.exits.push({
          roomId: exitId,
          roomName: this.roomName(exitId),
          wallSide: door.wall,
          x: door.x - placed.x,
          y: door.y - placed.y,
          isZoneGate: !adjacent,
        });
      });
      if (this.exits.length > 0) return;
    }

    // Fallback (no layout for this room): perimeter placement by index.
    const roomWidth = room.w;
    const roomDepth = room.d;

    // Place exits around the perimeter in order (clockwise from north) so each
    // exit lands on a distinct, predictable wall. Rooms have no stored positions,
    // so this is the most reliable way to spread multiple exits apart.
    const sideForIndex = (i: number): 'north' | 'east' | 'south' | 'west' => {
      const mod = ((i % 4) + 4) % 4;
      if (mod === 0) return 'north';
      if (mod === 1) return 'east';
      if (mod === 2) return 'south';
      return 'west';
    };

    room.exits.forEach((exitId, index) => {
      const wallSide = sideForIndex(index);
      const x = wallSide === 'east' ? roomWidth : wallSide === 'west' ? 0 : roomWidth / 2;
      const y = wallSide === 'south' ? roomDepth : wallSide === 'north' ? 0 : roomDepth / 2;

      // If a real adjacent room exists in the zone, this is a normal room exit.
      const adjacent = this.zoneRooms?.find(r => r.id === exitId);
      const isZoneGate = !adjacent;

      this.exits.push({
        roomId: exitId,
        roomName: this.roomName(exitId),
        wallSide,
        x,
        y,
        isZoneGate,
      });
    });
  }
  

  private generateClutter(): void {
    if (!this.room) return;
    const { w, d } = this.room;
    const base = this.room.color;
    // Rebuilt per room: this runs from onInit(), and a stale array would
    // accumulate furniture across rooms (and leak collision boxes into a room
    // whose furniture they were never placed in).
    this.clutter = [];
    // Add some random realistic obstacles a dog would navigate around
    const types = [
        { w: 40, h: 20, color: this.shadeColor(base, -0.2), label: 'Rug' },
        { w: 20, h: 40, color: this.shadeColor(base, -0.4), label: 'Leg' },
        { w: 60, h: 30, color: this.shadeColor(base, -0.3), label: 'Crate' },
        { w: 30, h: 30, color: this.shadeColor(base, -0.1), label: 'Pillow' },
    ];

    // The player spawns at the room centre and furniture is solid, so a piece
    // landing there would wedge them (both axes blocked, no way out) — the
    // "stuck in a room" symptom. Rooms are small (some are 120x150 world
    // units), so a fixed clearance is often geometrically impossible: scale
    // it to the room and SKIP the item when no legal spot exists rather than
    // force-placing it on top of the spawn.
    const spawnX = w / 2;
    const spawnY = d / 2;
    const SPAWN_CLEAR = Math.min(40, Math.max(0, Math.min(w, d) / 4));

    for(let i=0; i<3; i++) {
        const t = types[Math.floor(Math.random() * types.length)];
        let placed = false;
        let x = 0;
        let y = 0;
        for (let attempt = 0; attempt < 12 && !placed; attempt++) {
            x = 40 + Math.random() * Math.max(1, w - 80);
            y = 40 + Math.random() * Math.max(1, d - 80);
            const cx = Math.max(x, Math.min(spawnX, x + t.w));
            const cy = Math.max(y, Math.min(spawnY, y + t.h));
            if (Math.hypot(spawnX - cx, spawnY - cy) > SPAWN_CLEAR) placed = true;
        }
        if (!placed) continue; // no legal spot in this room — drop the item
        this.clutter.push({
            x,
            y,
            w: t.w,
            h: t.h,
            color: t.color,
            label: t.label
        });
    }
  }


  private roomName(roomId: string): string {
    const match = this.zoneRooms?.find(r => r.id === roomId);
    return match?.name ?? roomId;
  }
  
  protected onUpdate(delta: number, _time: number): void {
    if (!this.room || !this.canvas) return;

    this.updateMovement(delta);
    this.updateDoorInteraction(delta);
    this.checkFeatureClicks();
  }

  /**
   * Door interaction: if the player is standing at (or touching) a wall that
   * has an exit, they can enter it two ways:
   *  - Hold position at the wall for DOOR_TOUCH_HOLD_S (walk-into-wall), or
   *  - Press E / Space while within the door's hover radius.
   * Fires onExitInteract with the exit's room id.
   */
  private updateDoorInteraction(delta: number): void {
    if (!this.room || this.exits.length === 0) {
      this.doorTouchExit = null;
      this.doorTouchTime = 0;
      return;
    }

    // Find the nearest exit within hover range
    let nearest: ExitMarker | null = null;
    let nearestDist = Infinity;
    for (const exit of this.exits) {
      const dx = this.playerX - exit.x;
      const dy = this.playerY - exit.y;
      const dist = Math.hypot(dx, dy);
      if (dist < this.DOOR_HOVER_RADIUS && dist < nearestDist) {
        nearest = exit;
        nearestDist = dist;
      }
    }

    // Also count "touching the wall" (player clamped against a boundary that
    // has an exit) as being at that door. The movement clamp keeps the player
    // ~15 units off the boundary, so treat anything within that pad as touching.
    if (!nearest) {
      const pad = 18; // just inside the clamped boundary
      for (const exit of this.exits) {
        let touching = false;
        if (exit.wallSide === 'north' && this.playerY <= pad) touching = true;
        if (exit.wallSide === 'south' && this.playerY >= this.room.d - pad) touching = true;
        if (exit.wallSide === 'west' && this.playerX <= pad) touching = true;
        if (exit.wallSide === 'east' && this.playerX >= this.room.w - pad) touching = true;
        if (touching) {
          nearest = exit;
          break;
        }
      }
    }

    if (!nearest) {
      this.doorTouchExit = null;
      this.doorTouchTime = 0;
      return;
    }

    // Accumulate hold time only for the same door
    if (this.doorTouchExit === nearest) {
      this.doorTouchTime += delta;
    } else {
      this.doorTouchExit = nearest;
      this.doorTouchTime = 0;
    }

    const shouldEnter = this.interactKeyHeld() || this.interactQueued || this.doorTouchTime >= this.DOOR_TOUCH_HOLD_S;
    if (shouldEnter) {
      this.doorTouchTime = 0;
      this.doorTouchExit = null;
      // E/Space while a door-threat is active -> trigger the threat (stay in this room)
      if (this.interactKeyHeld() && this.doorThreatId) {
        this.interactQueued = false;
        this.onDoorThreat?.(this.doorThreatId);
        this.doorThreatId = null; // one-shot
        return;
      }
      this.interactQueued = false;

      const exitId = nearest.roomId;
      this.onExitInteract?.(exitId);
    }
  }

  /** True when E or Space is currently held. */
  private interactKeyHeld(): boolean {
    return this.keysPressed.has('e') || this.keysPressed.has(' ');
  }
  
  private updateMovement(delta: number): void {
    if (!this.room || !this.canvas) return;
    
    const moveAmount = this.moveSpeed * delta;
    let newX = this.playerX;
    let newY = this.playerY;
    
    // Apply keyboard input
    if (this.keysPressed.has('w') || this.keysPressed.has('arrowup')) {
      newY -= moveAmount;
    }
    if (this.keysPressed.has('s') || this.keysPressed.has('arrowdown')) {
      newY += moveAmount;
    }
    if (this.keysPressed.has('a') || this.keysPressed.has('arrowleft')) {
      newX -= moveAmount;
    }
    if (this.keysPressed.has('d') || this.keysPressed.has('arrowright')) {
      newX += moveAmount;
    }
    
    // Clamp to room bounds with padding for player size
    const playerRadius = 15; // Visual radius of player
    const padding = playerRadius;
    
    // Clamp to room bounds
    newX = Math.max(padding, Math.min(this.room.w - padding, newX));
    newY = Math.max(padding, Math.min(this.room.d - padding, newY));

    // Collision with furniture. Axes are resolved independently so the player
    // slides along a piece of furniture instead of sticking to it. (The
    // previous version did `newX = this.playerX` inside the hit branch — a
    // self-assignment no-op — so furniture never actually blocked anything.)
    //
    // An object that ALREADY contains the player is ignored: without that
    // exemption, spawning (or being teleported) inside a piece of furniture
    // blocks both axes permanently and the player can never move again —
    // precisely the "stuck, can't get back to the play area" failure mode.
    const inside = (px: number, py: number, o: ClutterObj): boolean =>
      px >= o.x && px <= o.x + o.w && py >= o.y && py <= o.y + o.h;
    const blocked = (px: number, py: number): boolean => {
      for (const obj of this.clutter) {
        if (inside(this.playerX, this.playerY, obj)) continue;
        const closestX = Math.max(obj.x, Math.min(px, obj.x + obj.w));
        const closestY = Math.max(obj.y, Math.min(py, obj.y + obj.h));
        if (Math.hypot(px - closestX, py - closestY) < padding) return true;
      }
      return false;
    };
    if (blocked(newX, this.playerY)) newX = this.playerX;
    if (blocked(this.playerX, newY)) newY = this.playerY;
    // Corner case: both axes individually clear but the diagonal collides.
    if (blocked(newX, newY)) { newX = this.playerX; newY = this.playerY; }
    
    this.playerX = newX;
    this.playerY = newY;
  }
  
  private checkFeatureClicks(): void {
    // Proximity E/Space interaction for non-item features (e.g. "New Friend" in
    // the kennels, locked doors). Items are still auto-pickup on touch, and
    // clicking any feature works as before.
    if (this.featureInteractQueued) {
      this.featureInteractQueued = false;
      this.triggerNearestFeature();
    }
  }

  /**
   * E/Space at a feature: fire the ONE target the prompt is highlighting
   * (nearestInteractable — prompt, highlight and firing share one answer).
   * Examine-style features stay usable (repeatable); consumed features go
   * completed. A press with nothing in reach answers, never silence.
   */
  private triggerNearestFeature(): void {
    if (!this.interactKeyHeld()) return;
    const best = nearestInteractable(this.featureEntries(), this.playerX, this.playerY, this.FEATURE_HOVER_RADIUS);
    if (!best) {
      this.onInteractMiss?.();
      return;
    }
    this.onFeatureInteract?.(best.feature);
    if (!affordanceFor(best.feature).repeatable) {
      this.features.get(best.id)!.state = 'completed';
    }
  }

  /** The features map as plain entries (shared selection rule input). */
  private featureEntries(): FeatureEntry[] {
    const out: FeatureEntry[] = [];
    this.features.forEach((data, id) => out.push({ id, feature: data.feature, state: data.state }));
    return out;
  }
  
  protected onRender(): void {
    if (!this.ctx || !this.room || !this.canvas) return;

    this.renderRoom();
    this.renderFeatures();
    this.renderClutter();
  this.renderExits();
    this.renderPlayer();
    this.renderVignette();
  }

  private renderRoom(): void {
    if (!this.ctx || !this.room || !this.canvas) return;
    const ctx = this.ctx;
    const room = this.room;

    const scale = this.roomScale();
    const offsetX = (this.cssWidth - room.w * scale) / 2;
    const offsetY = (this.cssHeight - room.d * scale) / 2;
    const rw = room.w * scale;
    const rh = room.d * scale;
    const wall = 10; // wall thickness (px)
    const x = offsetX, y = offsetY;

    // Floor: Warmer, grittier dog-perspective floor
    const base = room.color;
    ctx.fillStyle = base;
    ctx.fillRect(x, y, rw, rh);

    // Add soft 'grit' and texture spots
    ctx.fillStyle = this.shadeColor(base, -0.05);
    for(let i=0; i<20; i++) {
        const sx = x + Math.random() * rw;
        const sy = y + Math.random() * rh;
        const sr = 2 + Math.random() * 8;
        ctx.beginPath();
        ctx.arc(sx, sy, sr, 0, Math.PI*2);
        ctx.fill();
    }
    
    // Add low-perspective 'dust' streaks
    ctx.strokeStyle = this.shadeColor(base, 0.1);
    ctx.lineWidth = 2;
    for(let i=0; i<5; i++) {
        const sx = x + Math.random() * rw;
        const sy = y + Math.random() * rh;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + (Math.random()-0.5)*20, sy + (Math.random()-0.5)*20);
        ctx.stroke();
    }

    // Walls: thick filled rects with a 3-D top face (pseudo-extrusion).
    const face = this.shadeColor(base, -0.45);   // wall face (dark)
    const top = this.shadeColor(base, -0.25);    // wall top (lighter)
    const topH = 5;                              // top-face strip height (px)
    // North wall
    ctx.fillStyle = face; ctx.fillRect(x - wall, y - wall, rw + wall * 2, wall);
    ctx.fillStyle = top;  ctx.fillRect(x - wall, y - wall, rw + wall * 2, topH);
    // South wall
    ctx.fillStyle = face; ctx.fillRect(x - wall, y + rh, rw + wall * 2, wall);
    ctx.fillStyle = top;  ctx.fillRect(x - wall, y + rh, rw + wall * 2, topH);
    // West wall
    ctx.fillStyle = face; ctx.fillRect(x - wall, y, wall, rh);
    // East wall
    ctx.fillStyle = face; ctx.fillRect(x + rw, y, wall, rh);

    // Baseboards: light strips at the floor/wall junction (inside edges).
    ctx.fillStyle = this.shadeColor(base, 0.22);
    ctx.fillRect(x, y, rw, 2);                  // north
    ctx.fillRect(x, y + rh - 2, rw, 2);         // south
    ctx.fillRect(x, y, 2, rh);                  // west
    ctx.fillRect(x + rw - 2, y, 2, rh);         // east

    // Door openings + sightlines: cut each door's gap out of the wall and
    // show the neighbour's floor through it (shared-wall doors). A doorway
    // you can see into is the difference between a floor plan and a grid.
    this.renderDoorOpenings(x, y, rw, rh, wall, scale);

    // Room name at top
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 16px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(room.name, this.cssWidth / 2, y - wall - 8);
  }

  /**
   * Cut door gaps into the drawn walls. Shared-wall doors show the
   * neighbour's floor color through the opening (the sightline); other doors
   * (facing-wall fallbacks, zone gates) show a dark opening. A thin threshold
   * strip inside the room marks the door's floor.
   */
  private renderDoorOpenings(x: number, y: number, rw: number, rh: number, wall: number, scale: number): void {
    if (!this.ctx || !this.room || !this.layout) return;
    const ctx = this.ctx;
    const placed = this.layout.rooms.get(this.room.id);
    const doors = this.layout.doorsByRoom.get(this.room.id);
    if (!placed || !doors) return;

    for (const door of doors) {
      const gap = door.width * scale;
      const cx = this.toCanvasX(door.x - placed.x);
      const cy = this.toCanvasY(door.y - placed.y);
      const neighbour = this.zoneRooms?.find(r => r.id === door.toRoomId);
      const opening = door.sharedWall && neighbour ? this.shadeColor(neighbour.color, -0.08) : '#14141f';

      switch (door.wall as WallSide) {
        case 'north': ctx.fillStyle = opening; ctx.fillRect(cx - gap / 2, y - wall, gap, wall); break;
        case 'south': ctx.fillStyle = opening; ctx.fillRect(cx - gap / 2, y + rh, gap, wall); break;
        case 'west':  ctx.fillStyle = opening; ctx.fillRect(x - wall, cy - gap / 2, wall, gap); break;
        case 'east':  ctx.fillStyle = opening; ctx.fillRect(x + rw, cy - gap / 2, wall, gap); break;
      }

      // Threshold: a light strip of floor just inside the doorway.
      ctx.fillStyle = this.shadeColor(this.room.color, 0.16);
      const t = 3;
      switch (door.wall as WallSide) {
        case 'north': ctx.fillRect(cx - gap / 2, y, gap, t); break;
        case 'south': ctx.fillRect(cx - gap / 2, y + rh - t, gap, t); break;
        case 'west':  ctx.fillRect(x, cy - gap / 2, t, gap); break;
        case 'east':  ctx.fillRect(x + rw - t, cy - gap / 2, t, gap); break;
      }
    }
  }

  /** Radial vignette for depth (replaces the removed full-screen fog). */
  private renderVignette(): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const W = this.cssWidth, H = this.cssHeight;
    const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.25, W / 2, H / 2, H * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.14)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  /** Mix a hex color toward white (amt>0) or black (amt<0). amt in -1..1. */
  private shadeColor(hex: string, amt: number): string {
    const m = (hex || '#888888').replace('#', '');
    const full = m.length === 3 ? m.split('').map((c) => c + c).join('') : m.padEnd(6, '0');
    const r = parseInt(full.slice(0, 2), 16) || 0;
    const g = parseInt(full.slice(2, 4), 16) || 0;
    const b = parseInt(full.slice(4, 6), 16) || 0;
    const t = amt < 0 ? 0 : 255;
    const a = Math.abs(amt);
    const f = (v: number) => Math.max(0, Math.min(255, Math.round(v + (t - v) * a)));
    return `rgb(${f(r)}, ${f(g)}, ${f(b)})`;
  }

  /**
   * One world scale for the whole zone: the scale at which the zone's entire
   * floor plan fits ~80% of the canvas. A 60-unit side gate therefore renders
   * half the size of a 120-unit entryway — rooms share a scale, so the world
   * reads as proportioned places, not equal-sized blocks.
   */
  private roomScale(): number {
    if (!this.canvas) return 1;
    const maxW = this.cssWidth * 0.8;
    const maxH = this.cssHeight * 0.8;
    if (this.layout && this.room && this.layout.rooms.has(this.room.id)) {
      return Math.min(maxW / this.layout.planW, maxH / this.layout.planD);
    }
    if (!this.room) return 1;
    return Math.min(maxW / this.room.w, maxH / this.room.d);
  }

  /** Convert a world (room) coordinate to canvas pixel coordinate. */
  private toCanvasX(wx: number): number {
    if (!this.canvas || !this.room) return wx;
    const scale = this.roomScale();
    const offsetX = (this.cssWidth - this.room.w * scale) / 2;
    return offsetX + wx * scale;
  }

  private toCanvasY(wy: number): number {
    if (!this.canvas || !this.room) return wy;
    const scale = this.roomScale();
    const offsetY = (this.cssHeight - this.room.d * scale) / 2;
    return offsetY + wy * scale;
  }

  /** Convert a canvas CSS-pixel coordinate to world (room) coordinate. */
  private toWorldX(cx: number): number {
    if (!this.canvas || !this.room) return cx;
    const scale = this.roomScale();
    const offsetX = (this.cssWidth - this.room.w * scale) / 2;
    return (cx - offsetX) / scale;
  }

  private toWorldY(cy: number): number {
    if (!this.canvas || !this.room) return cy;
    const scale = this.roomScale();
    const offsetY = (this.cssHeight - this.room.d * scale) / 2;
    return (cy - offsetY) / scale;
  }
  
  private renderFeatures(): void {
    if (!this.ctx || !this.room) return;
    const ctx = this.ctx;
    const scale = this.roomScale();
    // The ONE target the player is "at" — highlight + prompt + firing all
    // read from this answer, so the visible affordance is the real target.
    const target = nearestInteractable(this.featureEntries(), this.playerX, this.playerY, this.FEATURE_HOVER_RADIUS);

    this.features.forEach((data, featureId) => {
      const { feature } = data;
      const x = this.toCanvasX(feature.x);
      const y = this.toCanvasY(feature.y);
      const base = Math.max(feature.w || 30, feature.h || 30) * scale; // footprint (px)

      // Soft shadow grounds the object
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.beginPath();
      ctx.ellipse(x, y + base * 0.35, base * 0.5, base * 0.22, 0, 0, Math.PI * 2);
      ctx.fill();

      // Affordance ring: the in-reach target pulses a soft gold circle so
      // "what can I DO to this" is visible before any key is pressed.
      if (target && target.id === featureId) {
        const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 260);
        ctx.strokeStyle = `rgba(255, 215, 0, ${0.35 + 0.35 * pulse})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(x, y + base * 0.30, base * (0.55 + 0.06 * pulse), base * (0.26 + 0.03 * pulse), 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      this.renderFeatureSprite(ctx, feature, x, y, base, scale);

      // Label pill above the object
      if (feature.label) {
        ctx.font = '11px sans-serif';
        const lw = ctx.measureText(feature.label).width;
        const pw = lw + 10, ph = 15, px = x - pw / 2, py = y - base * 0.5 - ph - 4;
        ctx.fillStyle = 'rgba(10,10,25,0.8)';
        ctx.beginPath();
        (ctx as any).roundRect ? (ctx as any).roundRect(px, py, pw, ph, 5) : ctx.rect(px, py, pw, ph);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(feature.label, x, py + ph / 2);
        ctx.textBaseline = 'alphabetic';
      }

      // Prompt pill under the object: the explicit verb for the target.
      if (target && target.id === featureId) {
        const verb = affordanceFor(feature).verb;
        const text = `[E] ${verb}`;
        ctx.font = 'bold 11px sans-serif';
        const lw = ctx.measureText(text).width;
        const pw = lw + 12, ph = 16, px = x - pw / 2, py = y + base * 0.5 + 6;
        ctx.fillStyle = 'rgba(212, 175, 46, 0.92)';
        ctx.beginPath();
        (ctx as any).roundRect ? (ctx as any).roundRect(px, py, pw, ph, 6) : ctx.rect(px, py, pw, ph);
        ctx.fill();
        ctx.fillStyle = '#14141f';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, x, py + ph / 2);
        ctx.textBaseline = 'alphabetic';
      }
    });
  }

  /**
   * 7.3 per-type feature sprite. `x,y` is the screen center, `base` is the
   * footprint in px, `scale` is the room scale. Drawn to read as a distinct
   * object rather than a flat colored rect.
   */

  private renderLayeredCircle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
    // Base
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    // Shadow
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.beginPath();
    ctx.arc(x, y + r * 0.2, r * 0.8, 0, Math.PI);
    ctx.fill();
    // Highlight
    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    ctx.beginPath();
    ctx.arc(x - r * 0.3, y - r * 0.3, r * 0.3, 0, Math.PI * 2);
    ctx.fill();
  }


  private renderFeatureSprite(ctx: CanvasRenderingContext2D, f: RoomFeature, x: number, y: number, base: number, scale: number): void {
    const c = this.getFeatureColor(f.type);
    const u = base / 30; // normalize a 30px reference footprint
    const now = performance.now();

    switch (f.type) {
      case 'food': {
        ctx.fillStyle = '#f5f5f5';
        ctx.beginPath(); ctx.ellipse(x, y + 2 * u, 15 * u, 10 * u, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(0,0,0,0.1)';
        ctx.beginPath(); ctx.ellipse(x, y + 3 * u, 12 * u, 5 * u, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = this.shadeColor(c, -0.1);
        for (const [dx, dy, r] of [[-4, -1, 3], [3, -3, 2.5], [1, 3, 2.5], [-2, 4, 2]] as const) {
          ctx.beginPath(); ctx.arc(x + dx * u, y + dy * u, r * u, 0, Math.PI * 2); ctx.fill();
        }
        break;
      }
      case 'hint': {
        // Open book (two trapezoids) with a ribbon
        ctx.fillStyle = '#fff8e1';
        ctx.beginPath();
        ctx.moveTo(x, y); ctx.lineTo(x - 12 * u, y - 8 * u); ctx.lineTo(x - 12 * u, y + 8 * u); ctx.closePath(); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(x, y); ctx.lineTo(x + 12 * u, y - 8 * u); ctx.lineTo(x + 12 * u, y + 8 * u); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = this.shadeColor(c, -0.2); ctx.lineWidth = 1.5 * u;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + 8 * u); ctx.stroke();
        ctx.strokeStyle = '#c62828'; ctx.lineWidth = 2 * u;
        ctx.beginPath(); ctx.moveTo(x, y - 2 * u); ctx.lineTo(x, y + 12 * u); ctx.stroke();
        break;
      }
      case 'tv': {
        // Rounded screen + glow + speakers + stand
        ctx.fillStyle = '#263238';
        const w = 22 * u, h = 15 * u;
        ctx.beginPath(); (ctx as any).roundRect ? (ctx as any).roundRect(x - w / 2, y - h / 2, w, h, 2 * u) : ctx.rect(x - w / 2, y - h / 2, w, h); ctx.fill();
        const glow = ctx.createLinearGradient(x - w / 2, 0, x + w / 2, 0);
        glow.addColorStop(0, this.shadeColor(c, 0.4)); glow.addColorStop(1, this.shadeColor(c, -0.1));
        ctx.fillStyle = glow;
        ctx.fillRect(x - w / 2 + 2 * u, y - h / 2 + 2 * u, w - 4 * u, h - 4 * u);
        ctx.fillStyle = '#90a4ae';
        ctx.fillRect(x - 3 * u, y + h / 2, 6 * u, 3 * u); // stand
        break;
      }
      case 'fountain':
      case 'water': {
        // Circular basin (concentric) + water + droplet arcs
        ctx.fillStyle = '#b0bec5'; ctx.beginPath(); ctx.arc(x, y, 15 * u, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = this.shadeColor(c, 0.25); ctx.beginPath(); ctx.arc(x, y, 12 * u, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 1.5 * u;
        for (let a = 0; a < Math.PI * 2; a += Math.PI / 2) {
          ctx.beginPath(); ctx.arc(x + Math.cos(a) * 7 * u, y + Math.sin(a) * 7 * u, 2 * u, a, a + Math.PI); ctx.stroke();
        }
        ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, 3 * u, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'water_bowl': {
        // Half-circle bowl + water ellipse inside
        ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, 13 * u, 0, Math.PI); ctx.fill();
        ctx.fillStyle = this.shadeColor(c, 0.3); ctx.beginPath(); ctx.ellipse(x, y, 11 * u, 4 * u, 0, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'fire_hydrant': {
        // Rounded body + dome cap + 2 side nozzles
        ctx.fillStyle = c;
        ctx.beginPath(); (ctx as any).roundRect ? (ctx as any).roundRect(x - 6 * u, y - 8 * u, 12 * u, 16 * u, 4 * u) : ctx.rect(x - 6 * u, y - 8 * u, 12 * u, 16 * u); ctx.fill();
        ctx.beginPath(); ctx.arc(x, y - 8 * u, 6 * u, Math.PI, 0); ctx.fill();
        ctx.beginPath(); ctx.arc(x - 9 * u, y, 3 * u, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(x + 9 * u, y, 3 * u, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = this.shadeColor(c, -0.2); ctx.beginPath(); ctx.arc(x, y - 12 * u, 2.5 * u, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'scent_post': {
        // Wooden post + flag
        ctx.fillStyle = '#8d6e63'; ctx.fillRect(x - 2 * u, y - 14 * u, 4 * u, 20 * u);
        ctx.fillStyle = c;
        ctx.beginPath(); ctx.moveTo(x + 2 * u, y - 14 * u); ctx.lineTo(x + 12 * u, y - 10 * u); ctx.lineTo(x + 2 * u, y - 6 * u); ctx.closePath(); ctx.fill();
        break;
      }
      case 'treasure': {
        // Chest (rounded rect + lid) + pulsing gold shimmer
        ctx.fillStyle = this.shadeColor(c, -0.3);
        ctx.beginPath(); (ctx as any).roundRect ? (ctx as any).roundRect(x - 12 * u, y - 6 * u, 24 * u, 14 * u, 3 * u) : ctx.rect(x - 12 * u, y - 6 * u, 24 * u, 14 * u); ctx.fill();
        ctx.fillStyle = c;
        ctx.beginPath(); (ctx as any).roundRect ? (ctx as any).roundRect(x - 12 * u, y - 12 * u, 24 * u, 8 * u, 3 * u) : ctx.rect(x - 12 * u, y - 12 * u, 24 * u, 8 * u); ctx.fill();
        ctx.fillStyle = this.shadeColor(c, -0.4); ctx.fillRect(x - 2 * u, y - 4 * u, 4 * u, 6 * u); // lock
        const shim = 0.5 + 0.5 * Math.sin(now / 250);
        ctx.globalAlpha = 0.3 + 0.4 * shim;
        ctx.fillStyle = '#fff59d';
        ctx.beginPath(); ctx.arc(x, y - 14 * u, 2.5 * u, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
        break;
      }
      case 'person': {
        // Head circle + shoulders trapezoid (bust)
        ctx.fillStyle = c;
        ctx.beginPath(); ctx.moveTo(x - 12 * u, y + 10 * u); ctx.lineTo(x - 6 * u, y); ctx.lineTo(x + 6 * u, y); ctx.lineTo(x + 12 * u, y + 10 * u); ctx.closePath(); ctx.fill();
        ctx.fillStyle = this.shadeColor(c, 0.15); ctx.beginPath(); ctx.arc(x, y - 6 * u, 7 * u, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'dog_friend': {
        // Small dog silhouette + a heart
        ctx.fillStyle = c;
        ctx.beginPath(); ctx.ellipse(x, y, 11 * u, 7 * u, 0, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(x + 8 * u, y - 5 * u, 5 * u, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = this.shadeColor(c, -0.15);
        ctx.beginPath(); ctx.arc(x + 5 * u, y - 8 * u, 2 * u, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(x + 11 * u, y - 8 * u, 2 * u, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ff5252';
        ctx.beginPath();
        const hx = x, hy = y - 16 * u, hr = 3 * u;
        ctx.moveTo(hx, hy + hr); ctx.bezierCurveTo(hx - hr * 2, hy - hr, hx - hr, hy - hr * 2, hx, hy - hr * 0.5);
        ctx.bezierCurveTo(hx + hr, hy - hr * 2, hx + hr * 2, hy - hr, hx, hy + hr); ctx.fill();
        break;
      }
      case 'door':
      case 'locked_door': {
        // Rect door + doorknob; locked adds a chain
        ctx.fillStyle = this.shadeColor(c, -0.15);
        ctx.beginPath(); (ctx as any).roundRect ? (ctx as any).roundRect(x - 9 * u, y - 14 * u, 18 * u, 26 * u, 2 * u) : ctx.rect(x - 9 * u, y - 14 * u, 18 * u, 26 * u); ctx.fill();
        ctx.fillStyle = '#ffe082'; ctx.beginPath(); ctx.arc(x + 5 * u, y + 1 * u, 1.8 * u, 0, Math.PI * 2); ctx.fill();
        if (f.type === 'locked_door') {
          ctx.strokeStyle = '#78909c'; ctx.lineWidth = 2 * u; ctx.setLineDash([3 * u, 2 * u]);
          ctx.beginPath(); ctx.moveTo(x - 9 * u, y); ctx.lineTo(x + 9 * u, y); ctx.stroke();
          ctx.setLineDash([]);
        }
        break;
      }
      case 'secret_passage': {
        // Dark rect with a glowing crack
        ctx.fillStyle = '#1a1a2e';
        ctx.beginPath(); (ctx as any).roundRect ? (ctx as any).roundRect(x - 12 * u, y - 14 * u, 24 * u, 26 * u, 3 * u) : ctx.rect(x - 12 * u, y - 14 * u, 24 * u, 26 * u); ctx.fill();
        ctx.strokeStyle = '#7c4dff'; ctx.lineWidth = 2 * u; ctx.shadowColor = '#7c4dff'; ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.moveTo(x - 2 * u, y - 12 * u); ctx.lineTo(x + 2 * u, y - 5 * u); ctx.lineTo(x - 1 * u, y + 1 * u); ctx.lineTo(x + 3 * u, y + 8 * u);
        ctx.stroke(); ctx.shadowBlur = 0;
        break;
      }
      case 'gate':
      case 'return_gate': {
        // Two posts + arch
        ctx.fillStyle = '#6a4a2a';
        ctx.fillRect(x - 12 * u, y - 10 * u, 4 * u, 20 * u);
        ctx.fillRect(x + 8 * u, y - 10 * u, 4 * u, 20 * u);
        ctx.strokeStyle = this.shadeColor(c, 0.2); ctx.lineWidth = 4 * u;
        ctx.beginPath(); ctx.arc(x, y - 8 * u, 10 * u, Math.PI, 0); ctx.stroke();
        break;
      }
      case 'cave_entrance': {
        // Dark archway
        ctx.fillStyle = '#0d0d1a';
        ctx.beginPath(); ctx.arc(x, y, 14 * u, Math.PI, 0); ctx.lineTo(x + 14 * u, y + 10 * u); ctx.lineTo(x - 14 * u, y + 10 * u); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#4a4a4a'; ctx.lineWidth = 3 * u;
        ctx.beginPath(); ctx.arc(x, y, 14 * u, Math.PI, 0); ctx.stroke();
        break;
      }
      case 'celebration':
      case 'home': {
        // Warm house / celebration arch
        ctx.fillStyle = this.shadeColor(c, -0.1);
        ctx.beginPath(); (ctx as any).roundRect ? (ctx as any).roundRect(x - 12 * u, y - 4 * u, 24 * u, 16 * u, 2 * u) : ctx.rect(x - 12 * u, y - 4 * u, 24 * u, 16 * u); ctx.fill();
        ctx.fillStyle = this.shadeColor(c, -0.3);
        ctx.beginPath(); ctx.moveTo(x - 14 * u, y - 4 * u); ctx.lineTo(x, y - 16 * u); ctx.lineTo(x + 14 * u, y - 4 * u); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#ffe082'; ctx.fillRect(x - 3 * u, y + 2 * u, 6 * u, 8 * u); // door
        break;
      }
      case 'mailbox':
      case 'trap': {
        // Mailbox post + box
        ctx.fillStyle = '#6d4c41'; ctx.fillRect(x - 2 * u, y - 6 * u, 4 * u, 14 * u);
        ctx.fillStyle = this.shadeColor(c, -0.1);
        ctx.beginPath(); (ctx as any).roundRect ? (ctx as any).roundRect(x - 10 * u, y - 14 * u, 20 * u, 9 * u, 4 * u) : ctx.rect(x - 10 * u, y - 14 * u, 20 * u, 9 * u); ctx.fill();
        break;
      }
      case 'pet_shop': {
        // Shopfront: awning + window
        ctx.fillStyle = this.shadeColor(c, -0.2);
        ctx.fillRect(x - 12 * u, y - 8 * u, 24 * u, 18 * u);
        for (let i = 0; i < 4; i++) { ctx.fillStyle = i % 2 ? '#ffffff' : c; ctx.fillRect(x - 12 * u + i * 6 * u, y - 12 * u, 6 * u, 5 * u); }
        ctx.fillStyle = this.shadeColor(c, 0.3); ctx.fillRect(x - 7 * u, y - 2 * u, 14 * u, 8 * u);
        break;
      }
      case 'lure': {
        // Fishing lure: hook + shiny ball
        ctx.fillStyle = this.shadeColor(c, 0.3); ctx.beginPath(); ctx.arc(x, y - 2 * u, 6 * u, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#90a4ae'; ctx.lineWidth = 2 * u;
        ctx.beginPath(); ctx.arc(x, y + 6 * u, 4 * u, 0, Math.PI * 1.4); ctx.stroke();
        break;
      }
      case 'dog_show': {
        // Podium + star
        ctx.fillStyle = this.shadeColor(c, -0.15);
        ctx.beginPath(); (ctx as any).roundRect ? (ctx as any).roundRect(x - 12 * u, y, 24 * u, 10 * u, 2 * u) : ctx.rect(x - 12 * u, y, 24 * u, 10 * u); ctx.fill();
        ctx.fillStyle = '#ffd700';
        this.star(ctx, x, y - 8 * u, 6 * u);
        break;
      }
      case 'here': {
        // "You are here" pin
        ctx.fillStyle = '#ff9f43';
        ctx.beginPath(); ctx.arc(x, y - 4 * u, 8 * u, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.moveTo(x - 5 * u, y); ctx.lineTo(x + 5 * u, y); ctx.lineTo(x, y + 12 * u); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y - 4 * u, 3 * u, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'traffic':
      case 'cat':
      case 'bully': {
        // Threat glyph on a soft chip (cheap + readable)
        const glyph = f.type === 'traffic' ? '🚦' : f.type === 'cat' ? '🐱' : '😾';
        ctx.fillStyle = 'rgba(10,10,25,0.85)';
        ctx.beginPath(); (ctx as any).roundRect ? (ctx as any).roundRect(x - 13 * u, y - 13 * u, 26 * u, 26 * u, 5 * u) : ctx.rect(x - 13 * u, y - 13 * u, 26 * u, 26 * u); ctx.fill();
        ctx.font = `${16 * u}px serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(glyph, x, y + 1 * u); ctx.textBaseline = 'alphabetic';
        break;
      }
      default: {
        // Fallback: a clean rounded chip in the feature color
        ctx.fillStyle = c;
        ctx.beginPath(); (ctx as any).roundRect ? (ctx as any).roundRect(x - 10 * u, y - 10 * u, 20 * u, 20 * u, 4 * u) : ctx.rect(x - 10 * u, y - 10 * u, 20 * u, 20 * u); ctx.fill();
        ctx.fillStyle = this.shadeColor(c, 0.3);
        ctx.beginPath(); ctx.arc(x, y, 4 * u, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  private star(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const ang = (Math.PI / 5) * i - Math.PI / 2;
      const rad = i % 2 === 0 ? r : r * 0.45;
      const px = cx + Math.cos(ang) * rad;
      const py = cy + Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  }

  private renderExits(): void {
    if (!this.ctx || !this.room) return;
    const ctx = this.ctx;

    this.exits.forEach(exit => {
      const x = this.toCanvasX(exit.x);
      const y = this.toCanvasY(exit.y);
      const scale = this.roomScale();
      const r = 12 * scale;

      // Draw door marker
      ctx.fillStyle = '#d4a017'; // Gold color for exits
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();

      // Draw arrow pointing to exit direction
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.beginPath();

      switch (exit.wallSide) {
        case 'north':
          ctx.moveTo(x, y + 8 * scale);
          ctx.lineTo(x, y - 8 * scale);
          ctx.lineTo(x - 5 * scale, y - 2 * scale);
          break;
        case 'south':
          ctx.moveTo(x, y - 8 * scale);
          ctx.lineTo(x, y + 8 * scale);
          ctx.lineTo(x + 5 * scale, y + 2 * scale);
          break;
        case 'east':
          ctx.moveTo(x - 8 * scale, y);
          ctx.lineTo(x + 8 * scale, y);
          ctx.lineTo(x + 2 * scale, y - 5 * scale);
          break;
        case 'west':
          ctx.moveTo(x + 8 * scale, y);
          ctx.lineTo(x - 8 * scale, y);
          ctx.lineTo(x - 2 * scale, y + 5 * scale);
          break;
      }

      ctx.stroke();

      // Draw exit room name below arrow (fit to the exit's frame width)
      ctx.fillStyle = '#ffffff';
      ctx.font = '10px sans-serif';
      ctx.textAlign = 'center';
      const label = exit.isZoneGate ? `${exit.roomName} →` : exit.roomName;
      drawFittedCenter(ctx, label, x, y + 25 * scale + 4, 120, { basePx: 10, minPx: 7 });
    });
  }


  private renderClutter(): void {
    if (!this.ctx || !this.room) return;
    const ctx = this.ctx;
    const scale = this.roomScale();
    
    this.clutter.forEach(obj => {
        const x = this.toCanvasX(obj.x);
        const y = this.toCanvasY(obj.y);
        const w = obj.w * scale;
        const h = obj.h * scale;
        
        ctx.fillStyle = obj.color;
        ctx.beginPath();
        (ctx as any).roundRect ? (ctx as any).roundRect(x, y, w, h, 4 * scale) : ctx.rect(x, y, w, h);
        ctx.fill();
        
        // Soft shadow
        ctx.fillStyle = 'rgba(0,0,0,0.1)';
        ctx.fillRect(x, y + h - 2, w, 2);
    });
  }


  private renderPlayer(): void {
    if (!this.ctx || !this.room) return;
    const ctx = this.ctx;

    const playerScreenX = this.toCanvasX(this.playerX);
    const playerScreenY = this.toCanvasY(this.playerY);
    const scale = this.roomScale();

    // Player body
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(playerScreenX, playerScreenY, 10 * scale, 0, Math.PI * 2);
    ctx.fill();

    // Direction indicator (small triangle pointing up)
    ctx.fillStyle = '#4a9eff';
    ctx.beginPath();
    ctx.moveTo(playerScreenX, playerScreenY - 15 * scale);
    ctx.lineTo(playerScreenX - 6 * scale, playerScreenY - 5 * scale);
    ctx.lineTo(playerScreenX + 6 * scale, playerScreenY - 5 * scale);
    ctx.closePath();
    ctx.fill();

    // Player name label
    ctx.fillStyle = '#ffffff';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('You', playerScreenX, playerScreenY + 25 * scale);
  }
  
  private getFeatureColor(featureType: string): string {
    // Map feature types to colors for visual distinction
    const colorMap: Record<string, string> = {
      'food': '#ff6b35',
      'hint': '#4a9eff',
      'door': '#d4a017',
      'cat': '#8B4513',
      'dog_friend': '#DAA520',
      'home': '#ff9f43',
      'water_bowl': '#00bcd4',
      'fire_hydrant': '#f44336',
      'scent_post': '#8bc34a',
      'treasure': '#ffd700',
      'return_gate': '#9e9e9e',
      'tv': '#607d8b',
      'person': '#ff9800',
    };
    
    return colorMap[featureType] || '#cccccc'; // Default gray for unknown types
  }
  
  private darkenColor(hex: string, factor: number): string {
    return this.shadeColor(hex, -factor);
  }
  
  // Keyboard handlers
  private onKeyDown(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    this.keysPressed.add(key);

    // Queue an immediate interact when E/Space is pressed at a door or a feature
    if (key === 'e' || key === ' ') {
      this.interactQueued = true;
      this.featureInteractQueued = true;
      event.preventDefault();
    }
  }

  private onKeyUp(event: KeyboardEvent): void {
    this.keysPressed.delete(event.key.toLowerCase());
  }

  // Mouse click handler — detect clicks on features and exits
  private onMouseDown(event: MouseEvent): void {
    if (!this.canvas || !this.room) return;

    // Convert screen coordinates to canvas CSS-pixel coordinates.
    // (The backing store may be dpr-scaled, but drawing math is in CSS px,
    // so the mapping is 1:1 between the rect and the CSS-pixel space.)
    const rect = this.canvas.getBoundingClientRect();
    const canvasX = event.clientX - rect.left;
    const canvasY = event.clientY - rect.top;

    // Convert canvas coordinates to world (room) coordinates
    const roomX = this.toWorldX(canvasX);
    const roomY = this.toWorldY(canvasY);

    // Check feature clicks (radius-based hit detection in world units)
    for (const [featureId, data] of this.features) {
      if (data.state !== 'active') continue;
      const { feature } = data;
      const dx = roomX - feature.x;
      const dy = roomY - feature.y;
      const hitRadius = Math.max(feature.w, feature.h, 20) / 2 + 10;
      if (dx * dx + dy * dy <= hitRadius * hitRadius) {
        this.onFeatureClick?.(featureId);
        data.state = 'completed';
        return;
      }
    }

    // Check exit clicks
    for (const exit of this.exits) {
      const dx = roomX - exit.x;
      const dy = roomY - exit.y;
      const hitRadius = 30;
      if (dx * dx + dy * dy <= hitRadius * hitRadius) {
        this.onExitClick?.(exit.roomId);
        return;
      }
    }
  }

  protected onDestroy(): void {
    window.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('keyup', this.boundKeyUp);
    this.canvas?.removeEventListener('mousedown', this.boundMouseDown);

    this.room = null;
    this.features.clear();
    this.exits = [];
    this.keysPressed.clear();
    this.layout = null;
  }
}

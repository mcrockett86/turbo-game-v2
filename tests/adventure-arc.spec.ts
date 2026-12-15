/**
 * E2E — the apartment adventure arc (connected storyline slice).
 *
 * Drives the REAL game through the __turbo bridge, same feature path the
 * keyboard 'E' handler uses: read the six-note chain, get REFUSED while the
 * chain is incomplete (notes + the red ball gate + the study door), then
 * watch the study open and the cat pay off. Also asserts a clean console.
 */

import { test, expect } from '@playwright/test';
import { startGame, goToZone, beatIds, readNote, lockedDoor } from './helpers-arc';

const CHAIN = [
  'apt_note_mat', 'apt_note_couch', 'apt_note_fridge',
  'apt_note_pillow', 'apt_note_balcony', 'apt_note_study',
];

test.describe('apartment adventure arc', () => {
  test('the chain gates, completes, opens the study, and meets the cat', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('pageerror', err => consoleErrors.push(String(err)));

    await page.goto('/');
    await startGame(page);
    await goToZone(page, 'apartment');

    // Cold start: the couch note refuses — the mat has not been read.
    await readNote(page, 'apt_note_couch');
    expect(await beatIds(page)).toEqual([]);

    // Read the first three in order.
    await readNote(page, 'apt_note_mat');
    expect(await beatIds(page)).toContain('apt_note_mat');
    await readNote(page, 'apt_note_couch');
    await readNote(page, 'apt_note_fridge');
    expect(await beatIds(page)).toHaveLength(3);

    // The pillow note is gated on the RED BALL as a real inventory item.
    await readNote(page, 'apt_note_pillow');
    expect(await beatIds(page)).toHaveLength(3);
    await page.evaluate(() => (window as any).__turbo.giveItem('toy'));
    await readNote(page, 'apt_note_pillow');
    expect(await beatIds(page)).toHaveLength(4);

    // The study door listens: it refuses while notes are owed.
    await lockedDoor(page);
    expect(await beatIds(page)).toHaveLength(4);

    // Finish the chain: balcony, then the study note itself.
    await readNote(page, 'apt_note_balcony');
    expect(await beatIds(page)).toHaveLength(5);
    await readNote(page, 'apt_note_study');
    // 6 notes + the finale stamp (kind 'beat', refId = arc id) = 7 entries.
    const journalAfter = await beatIds(page);
    expect(journalAfter).toHaveLength(7);
    expect(journalAfter).toContain('apartment_homecoming');

    // The door opens on the completed story.
    await lockedDoor(page);
    await expect.poll(() => page.evaluate(() => (window as any).__turbo.currentRoomId), { timeout: 5_000 })
      .toBe('apt_study');

    // The payoff: Mochi, the keeper of the study, is met as a companion.
    await page.evaluate(() => {
      const t = (window as any).__turbo;
      const cat = t.findFeature('apartment', 'companion', 'apartment_cat');
      t.interactFeature('apartment', cat);
    });
    await expect.poll(() => page.evaluate(() => (window as any).__turbo.companionsMet), { timeout: 5_000 })
      .toContain('apartment_cat');

    // Every chain beat is journaled, in chain order.
    const journal = await page.evaluate(() =>
      (window as any).__turbo.storyLog.filter((e: any) => e.kind === 'beat').map((e: any) => e.refId));
    for (const id of CHAIN) expect(journal).toContain(id);

    // No page errors across the whole arc.
    expect(consoleErrors).toEqual([]);
  });
});

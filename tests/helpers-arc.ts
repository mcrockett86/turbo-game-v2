// Arc-specific E2E helpers (bridge-driven, deterministic).
import type { Page } from '@playwright/test';
import { startGame, goToZone } from './helpers';

const t = (page: Page) => page.evaluate(() => (window as any).__turbo);

/** Beat ids journaled so far (storyLog entries of kind 'beat'). */
async function beatIds(page: Page): Promise<string[]> {
  const log = await page.evaluate(() => (window as any).__turbo.storyLog);
  return (log as any[]).filter(e => e.kind === 'beat').map(e => e.refId);
}

/** Interact with a story-note feature via the shared game path (as key E). */
async function readNote(page: Page, beatId: string): Promise<void> {
  await page.evaluate((id) => {
    const bridge = (window as any).__turbo;
    const note = bridge.findFeature('apartment', 'beat', id);
    bridge.interactFeature('apartment', note);
  }, beatId);
  await page.waitForTimeout(150);
}

/** Interact with the arc's locked study door. */
async function lockedDoor(page: Page): Promise<void> {
  await page.evaluate(() => {
    const bridge = (window as any).__turbo;
    const door = bridge.findFeature('apartment', 'unlockRoom', 'apt_study');
    bridge.interactFeature('apartment', door);
  });
  await page.waitForTimeout(300);
}

export { startGame, goToZone, beatIds, readNote, lockedDoor };

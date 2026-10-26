import { describe, expect, it } from 'vitest';

import {
  PLANS,
  PRICES,
  entitlementsFor,
  historyCutoff,
  huddleHasRoom,
  isPlanId,
  monthlyEquivalent,
  priceFor,
  storageLimit,
  withinLimit,
} from './plans.js';

const NOW = new Date('2026-10-26T12:00:00Z');
const GB = 1024 ** 3;

describe('plans', () => {
  it('limits free history to 90 days and leaves paid plans unlimited', () => {
    expect(historyCutoff(entitlementsFor('free', 'cloud'), NOW)?.toISOString()).toBe(
      '2026-07-28T12:00:00.000Z',
    );
    expect(historyCutoff(entitlementsFor('pro', 'cloud'), NOW)).toBeNull();
    expect(historyCutoff(entitlementsFor('business', 'cloud'), NOW)).toBeNull();
  });

  it('allows 1:1 huddles on Free and up to six on paid plans', () => {
    const free = entitlementsFor('free', 'cloud');
    expect(huddleHasRoom(free, 1)).toBe(true);
    expect(huddleHasRoom(free, 2)).toBe(false);
    const pro = entitlementsFor('pro', 'cloud');
    expect(huddleHasRoom(pro, 5)).toBe(true);
    expect(huddleHasRoom(pro, 6)).toBe(false);
  });

  it('gives Free a flat 5 GB and paid plans storage per person', () => {
    expect(storageLimit(entitlementsFor('free', 'cloud'), 40)).toBe(5 * GB);
    expect(storageLimit(entitlementsFor('pro', 'cloud'), 3)).toBe(30 * GB);
    expect(storageLimit(entitlementsFor('business', 'cloud'), 3)).toBe(60 * GB);
    expect(storageLimit(entitlementsFor('pro', 'cloud'), 0)).toBe(10 * GB);
  });

  it('counts workflows and docs on Free, and nothing on paid plans', () => {
    const free = entitlementsFor('free', 'cloud');
    expect(withinLimit(free, 'maxWorkflows', 2)).toBe(true);
    expect(withinLimit(free, 'maxWorkflows', 3)).toBe(false);
    expect(withinLimit(free, 'maxDocs', 10)).toBe(false);
    expect(withinLimit(entitlementsFor('pro', 'cloud'), 'maxDocs', 10_000)).toBe(true);
  });

  it('lifts every limit in the self-hosted edition, whatever plan is named', () => {
    const selfHost = entitlementsFor('free', 'self-host');
    expect(selfHost.historyDays).toBeNull();
    expect(huddleHasRoom(selfHost, 5)).toBe(true);
    expect(withinLimit(selfHost, 'maxWorkflows', 999)).toBe(true);
    expect(storageLimit(selfHost, 1)).toBe(Number.POSITIVE_INFINITY);
    expect(selfHost.scheduledAgents && selfHost.auditLog && selfHost.guests).toBe(true);
  });

  it('keeps business features off Pro', () => {
    const pro = PLANS.pro.entitlements;
    expect([pro.auditLog, pro.dataExport, pro.scheduledAgents, pro.customRoles]).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it('prices yearly at 20% off monthly, within rounding', () => {
    for (const plan of ['pro', 'business'] as const) {
      for (const currency of ['INR', 'USD'] as const) {
        const { monthly, yearly } = PRICES[plan][currency];
        expect(Math.abs(yearly - monthly * 12 * 0.8)).toBeLessThan(100);
      }
    }
    expect(monthlyEquivalent('pro', 'monthly', 'USD')).toBe(400);
    expect(monthlyEquivalent('pro', 'yearly', 'USD')).toBe(320);
  });

  it('charges per seat, never less than one, and nothing for Free', () => {
    expect(priceFor('pro', 'monthly', 'INR', 5)).toBe(5 * 349_00);
    expect(priceFor('business', 'yearly', 'USD', 0)).toBe(76_80);
    expect(priceFor('free', 'monthly', 'USD', 50)).toBe(0);
  });

  it('recognises plan ids', () => {
    expect(isPlanId('pro')).toBe(true);
    expect(isPlanId('enterprise')).toBe(false);
    expect(isPlanId(undefined)).toBe(false);
  });
});

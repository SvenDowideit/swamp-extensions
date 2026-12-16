/**
 * Tests for the pure classification module: no host access, every input is a
 * literal, so these run on any machine.
 *
 * @module
 */
import { assertEquals } from 'jsr:@std/assert@1';
import {
  classifyBoot,
  clockCapFor,
  countOrder9Plus,
  evaluatePosture,
  parsePressureFullAvg10,
  type Evidence,
  type Posture,
} from './gb10_signatures.ts';

/** Baseline evidence for a boot that ended cleanly. */
const CLEAN: Evidence = {
  nvrmOutOfMemory: 0,
  xids: [],
  oomKills: 0,
  rcuStall: false,
  hungTask: false,
  panic: false,
  journalStops: false,
  journalRead: true,
  pressureFullAvg10: 0,
  pressureSustainedSec: 0,
};

Deno.test('a clean boot classifies as none', () => {
  assertEquals(classifyBoot(CLEAN), 'none');
});

Deno.test('an unreadable journal is unknown, not clean', () => {
  assertEquals(classifyBoot({ ...CLEAN, journalRead: false }), 'unknown');
  // Live PSI evidence still names its class without the journal.
  assertEquals(
    classifyBoot({
      ...CLEAN,
      journalRead: false,
      pressureFullAvg10: 40,
      pressureSustainedSec: 300,
    }),
    'reclaim-livelock',
  );
});

Deno.test('a silent wedge needs the NVRM line and a journal that stops', () => {
  assertEquals(
    classifyBoot({ ...CLEAN, nvrmOutOfMemory: 3, journalStops: true }),
    'silent-wedge',
  );
  assertEquals(classifyBoot({ ...CLEAN, nvrmOutOfMemory: 3 }), 'none');
});

Deno.test('the OOM sweep outranks the wedge, being the recoverable one', () => {
  assertEquals(
    classifyBoot({
      ...CLEAN,
      nvrmOutOfMemory: 3,
      journalStops: true,
      oomKills: 12,
    }),
    'global-oom-sweep',
  );
});

Deno.test('Xid 120 and 154 are their own class, ahead of everything', () => {
  for (const xid of [120, 154]) {
    assertEquals(
      classifyBoot({ ...CLEAN, xids: [xid], oomKills: 4, journalStops: true }),
      'gsp-reset',
    );
  }
});

Deno.test('an RCU stall outranks the sweep', () => {
  assertEquals(
    classifyBoot({ ...CLEAN, rcuStall: true, oomKills: 2 }),
    'rcu-stall',
  );
});

Deno.test('a stop with no other evidence is a power-path event', () => {
  assertEquals(classifyBoot({ ...CLEAN, journalStops: true }), 'power-path');
});

Deno.test('PSI must be both high and sustained to mean a livelock', () => {
  const high = { ...CLEAN, pressureFullAvg10: 98 };
  assertEquals(classifyBoot(high), 'none');
  assertEquals(
    classifyBoot({ ...high, pressureSustainedSec: 300 }),
    'reclaim-livelock',
  );
  assertEquals(classifyBoot({ ...high, pressureSustainedSec: 299 }), 'none');
});

/** Posture for a host with every protection missing. */
const BARE: Posture = {
  smClockMax: 3003,
  clockCapMhz: null,
  earlyoomInstalled: false,
  psiAvailable: true,
  runtimeWatchdogSec: 0,
  kernelPanic: 0,
  hungTaskPanic: 0,
  transparentHugepage: 'madvise',
  order9PlusFree: 500,
};

Deno.test('the clock cap targets 70 percent of max, rounded down', () => {
  assertEquals(clockCapFor(3003), 2100);
  assertEquals(clockCapFor(2000), 1400);
  assertEquals(clockCapFor(0), 2100);
});

Deno.test('a bare host reports the two high gaps first', () => {
  const gaps = evaluatePosture(BARE);
  assertEquals(gaps[0].id, 'no-clock-cap');
  assertEquals(gaps[1].id, 'no-earlyoom');
  assertEquals(gaps.filter((g) => g.severity === 'high').length, 2);
});

Deno.test('an armed watchdog is still reported as unproven', () => {
  const ids = evaluatePosture({ ...BARE, runtimeWatchdogSec: 60 }).map(
    (g) => g.id,
  );
  assertEquals(ids.includes('watchdog-unproven'), true);
  assertEquals(ids.includes('no-watchdog'), false);
});

Deno.test('a protected host has only the unproven-watchdog note', () => {
  const ids = evaluatePosture({
    ...BARE,
    clockCapMhz: 2100,
    earlyoomInstalled: true,
    runtimeWatchdogSec: 60,
    transparentHugepage: 'never',
  }).map((g) => g.id);
  assertEquals(ids, ['watchdog-unproven']);
});

Deno.test('the pressure parser reads full avg10 and tolerates junk', () => {
  assertEquals(
    parsePressureFullAvg10('some avg10=0.00 total=1\nfull avg10=98.70 total=9'),
    98.7,
  );
  assertEquals(parsePressureFullAvg10(''), 0);
});

Deno.test('the buddyinfo parser sums order 9 and above', () => {
  const line = 'Node 0, zone  Normal  100 200 300 400 500 60 7 8 9 10 11';
  assertEquals(countOrder9Plus(line), 21);
  assertEquals(countOrder9Plus(line, 'DMA'), 0);
});

Deno.test('a host with no GPU is not told its clock is uncapped', () => {
  const ids = evaluatePosture({ ...BARE, smClockMax: 0 }).map((g) => g.id);
  assertEquals(ids.includes('no-clock-cap'), false);
});


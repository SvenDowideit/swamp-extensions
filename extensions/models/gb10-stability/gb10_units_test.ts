/**
 * Tests for the unit rendering: pure text, no host access.
 *
 * @module
 */
import { assertEquals } from 'jsr:@std/assert@1';
import {
  clockCapUnitText,
  installSteps,
  psiScriptText,
  psiUnitText,
  renderUnits,
  SYSTEMD_DIR,
} from './gb10_units.ts';

Deno.test('the clock cap unit pins the cap, not multi-user ordering', () => {
  const t = clockCapUnitText(2100);
  assertEquals(t.includes('ExecStart=/usr/bin/nvidia-smi -lgc 0,2100'), true);
  assertEquals(t.includes('After=nvidia-persistenced.service'), true);
  assertEquals(t.includes('Type=oneshot'), true);
  assertEquals(t.includes('WantedBy=multi-user.target'), true);
});

Deno.test('the watchdog script signals ready, then heartbeats', () => {
  const s = psiScriptText();
  assertEquals(s.startsWith('#!/bin/sh'), true);
  assertEquals(s.includes('systemd-notify --ready'), true);
  assertEquals(s.includes('systemd-notify WATCHDOG=1'), true);
  assertEquals(s.includes('/proc/pressure/memory'), true);
  assertEquals(s.includes('withholding heartbeat'), true);
});

Deno.test('the psi unit wires the watchdog to a reboot', () => {
  const t = psiUnitText('/usr/local/lib/gb10-stability/psi-watchdog.sh', 10, 300, 30, 330);
  assertEquals(t.includes('Type=notify'), true);
  assertEquals(t.includes('WatchdogSec=330'), true);
  assertEquals(t.includes('FailureAction=reboot-immediate'), true);
  assertEquals(
    t.includes('/usr/local/lib/gb10-stability/psi-watchdog.sh 10 300 30'),
    true,
  );
});

Deno.test('renderUnits puts both units in the systemd dir', () => {
  const u = renderUnits({
    capMhz: 2100,
    clockCapUnit: 'gb10-clock-cap',
    psiUnit: 'gb10-psi-watchdog',
    threshold: 10,
    sustainSec: 300,
    intervalSec: 30,
  });
  assertEquals(u.clockCapUnitPath, SYSTEMD_DIR + '/gb10-clock-cap.service');
  assertEquals(u.psiUnitPath, SYSTEMD_DIR + '/gb10-psi-watchdog.service');
  assertEquals(u.psiUnit.includes('WatchdogSec=330'), true);
  assertEquals(u.clockCapUnit.includes('0,2100'), true);
});

Deno.test('installSteps installs the script and both units', () => {
  const u = renderUnits({
    capMhz: 2100,
    clockCapUnit: 'gb10-clock-cap',
    psiUnit: 'gb10-psi-watchdog',
    threshold: 10,
    sustainSec: 300,
    intervalSec: 30,
  });
  const steps = installSteps(u, '/tmp/stage');
  assertEquals(steps.length, 4);
  assertEquals(steps[0].operation, 'ensureDirectory');
  assertEquals(steps[1].operation, 'installFile');
  assertEquals(steps[1].args.dest, u.psiScriptPath);
  assertEquals(steps[1].args.mode, '0755');
  assertEquals(steps[2].args.dest, u.clockCapUnitPath);
  assertEquals(steps[3].args.dest, u.psiUnitPath);
});


/**
 * Tests for the unit rendering: pure text, no host access.
 *
 * @module
 */
import { assertEquals } from 'jsr:@std/assert@1';
import {
  clockCapUnitText,
  installSteps,
  EARLYOOM_DROPIN_DIR,
  EARLYOOM_DROPIN_PATH,
  earlyoomDropInText,
  PSI_LOG_DIR,
  PSI_LOG_PATH,
  PSI_SCRIPT_PATH,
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

Deno.test('the watchdog script records durably and survives journald', () => {
  const s = psiScriptText();
  assertEquals(s.includes(PSI_LOG_PATH), true);
  assertEquals(s.includes('>> "$LOG"'), true);
  assertEquals(s.includes('sync'), true);
  assertEquals(s.includes('WITHHOLDING heartbeat'), true);
  assertEquals(s.includes('mkdir -p "${LOG%/*}"'), true);
});

Deno.test('the watchdog script has an oom_kill fast path', () => {
  const s = psiScriptText();
  assertEquals(s.includes('/proc/vmstat'), true);
  assertEquals(s.includes('oom_kill'), true);
  assertEquals(s.includes('oom_kill rose'), true);
  assertEquals(s.includes('above=$SUSTAIN'), true);
});

Deno.test('the accumulator decays instead of hard resetting', () => {
  const s = psiScriptText();
  assertEquals(s.includes('above=$((above / 2))'), true);
  assertEquals(s.includes('    above=0\n'), false);
});

Deno.test('the psi unit wires the watchdog to a reboot', () => {
  const t = psiUnitText(PSI_SCRIPT_PATH, 10, 180, 30, 90);
  assertEquals(t.includes('Type=notify'), true);
  assertEquals(t.includes('WatchdogSec=90'), true);
  assertEquals(t.includes('FailureAction=reboot-immediate'), true);
  assertEquals(
    t.includes('/usr/local/lib/gb10-stability/psi-watchdog.sh 10 180 30 ' + PSI_LOG_PATH),
    true,
  );
});

Deno.test('renderUnits puts both units in the systemd dir', () => {
  const u = renderUnits({
    capMhz: 2100,
    clockCapUnit: 'gb10-clock-cap',
    psiUnit: 'gb10-psi-watchdog',
    threshold: 10,
    sustainSec: 180,
    intervalSec: 30,
  });
  assertEquals(u.clockCapUnitPath, SYSTEMD_DIR + '/gb10-clock-cap.service');
  assertEquals(u.psiUnitPath, SYSTEMD_DIR + '/gb10-psi-watchdog.service');
  assertEquals(u.psiUnit.includes('WatchdogSec=90'), true);
  assertEquals(u.clockCapUnit.includes('0,2100'), true);
  assertEquals(u.psiLogDir, PSI_LOG_DIR);
  assertEquals(u.psiLogPath, PSI_LOG_PATH);
});

Deno.test('renderUnits makes the watchdog timeout a liveness check', () => {
  for (const intervalSec of [10, 30, 60]) {
    const u = renderUnits({
      capMhz: 2100,
      clockCapUnit: 'gb10-clock-cap',
      psiUnit: 'gb10-psi-watchdog',
      threshold: 10,
      sustainSec: 180,
      intervalSec,
    });
    assertEquals(u.psiUnit.includes('WatchdogSec=' + String(intervalSec * 3)), true);
    assertEquals(u.psiUnit.includes('WatchdogSec=' + String(180 + intervalSec)), false);
  }
});

Deno.test('the earlyoom policy spares the session and prefers the pool', () => {
  const t = earlyoomDropInText();
  assertEquals(t.includes('/usr/bin/earlyoom'), true);
  assertEquals(t.includes('-m 5'), true);
  assertEquals(t.includes('-M 2000000'), true);
  assertEquals(t.includes('--syslog'), true);
  assertEquals(t.includes('--avoid'), true);
  assertEquals(t.includes('Xorg'), true);
  assertEquals(t.includes('gnome-shell'), true);
  assertEquals(t.includes('--prefer'), true);
  assertEquals(t.includes('tensorfold-native'), true);
  assertEquals(t.includes('llama-server'), true);
});

Deno.test('the earlyoom policy replaces the distro ExecStart', () => {
  const lines = earlyoomDropInText().split('\n');
  const reset = lines.indexOf('ExecStart=');
  assertEquals(reset >= 0, true);
  assertEquals(lines[reset + 1].startsWith('ExecStart=/usr/bin/earlyoom'), true);
});

Deno.test('renderUnits exposes the earlyoom drop-in', () => {
  const u = renderUnits({
    capMhz: 2100,
    clockCapUnit: 'gb10-clock-cap',
    psiUnit: 'gb10-psi-watchdog',
    threshold: 10,
    sustainSec: 180,
    intervalSec: 30,
  });
  assertEquals(u.earlyoomDropInDir, EARLYOOM_DROPIN_DIR);
  assertEquals(u.earlyoomDropInPath, EARLYOOM_DROPIN_PATH);
  assertEquals(u.earlyoomDropIn.includes('--prefer'), true);
});

Deno.test('installSteps installs the script, both units, the log dir and earlyoom', () => {
  const u = renderUnits({
    capMhz: 2100,
    clockCapUnit: 'gb10-clock-cap',
    psiUnit: 'gb10-psi-watchdog',
    threshold: 10,
    sustainSec: 180,
    intervalSec: 30,
  });
  const steps = installSteps(u, '/tmp/stage');
  assertEquals(steps.length, 7);
  assertEquals(steps[0].operation, 'ensureDirectory');
  assertEquals(steps[1].operation, 'ensureDirectory');
  assertEquals(steps[1].args.path, PSI_LOG_DIR);
  assertEquals(steps[2].operation, 'installFile');
  assertEquals(steps[2].args.dest, u.psiScriptPath);
  assertEquals(steps[2].args.mode, '0755');
  assertEquals(steps[3].args.dest, u.clockCapUnitPath);
  assertEquals(steps[4].args.dest, u.psiUnitPath);
  assertEquals(steps[5].operation, 'ensureDirectory');
  assertEquals(steps[5].args.path, EARLYOOM_DROPIN_DIR);
  assertEquals(steps[6].operation, 'installFile');
  assertEquals(steps[6].args.dest, u.earlyoomDropInPath);
  assertEquals(steps[6].args.mode, '0644');
});


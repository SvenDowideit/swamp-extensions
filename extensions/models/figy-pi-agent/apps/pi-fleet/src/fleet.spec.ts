import { describe, expect, test } from 'bun:test';
import {
  bestProbe,
  compactTokens,
  communications,
  emptyReason,
  formatAge,
  type HostRow,
  kindLabel,
  money,
  parseFleet,
  parseUsage,
  probeOf,
  reachability,
  replyRecords,
  summarise,
  usageByModel,
  verdictLabel,
} from './fleet.ts';

const host = (
  machine: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  specName: 'host',
  isLatest: true,
  content: {
    machine,
    kind: 'models',
    piInstalled: true,
    piVersion: '1.10.0',
    modelCount: 4,
    providerCount: 1,
    capturedAt: '2026-12-14T10:00:00.000Z',
    endpoints: [{
      provider: 'ollama',
      baseUrl: 'http://p1gen4:11434/v1',
      api: 'openai-completions',
      models: 3,
    }],
    ...overrides,
  },
});

const row = (
  machine: string,
  kind: string,
  endpoints: HostRow['endpoints'],
  over: Partial<HostRow> = {},
): HostRow => ({
  machine,
  kind,
  reachable: true,
  piInstalled: kind === 'models' || kind === 'pi-no-models',
  piVersion: '1',
  theme: '',
  selectedModel: '',
  modelCount: 0,
  providerCount: endpoints.length,
  endpoints,
  capturedAt: '',
  error: '',
  ...over,
});

const point = (baseUrl: string, provider = 'ollama') => ({
  provider,
  baseUrl,
  api: 'openai-completions',
  models: 2,
});

describe('reply shapes', () => {
  test('results, rows and a list of arrays all read the same', () => {
    expect(replyRecords({ data: { results: [{ name: 'a' }] } })).toHaveLength(1);
    expect(replyRecords({ data: { rows: [{ name: 'a' }] } })).toHaveLength(1);
    expect(
      replyRecords({ columns: ['name', 'version'], rows: [['a', 2]] }),
    ).toEqual([{ name: 'a', version: 2 }]);
  });

  test('nothing to read is an empty list, not a throw', () => {
    expect(replyRecords(null)).toEqual([]);
    expect(replyRecords({})).toEqual([]);
    expect(replyRecords({ data: { results: 'nope' } })).toEqual([]);
    expect(replyRecords({ columns: ['a', 'b'], rows: [['x']] })).toEqual([]);
  });
});

describe('fleet', () => {
  test('parseFleet keeps one row per host and the newest probes', () => {
    const fleet = parseFleet([
      host('xeon', { kind: 'pi-no-models', modelCount: 0, endpoints: [] }),
      host('eieio'),
      { specName: 'host', isLatest: false, content: { machine: 'gone' } },
      {
        specName: 'sync',
        isLatest: true,
        content: {
          capturedAt: '2026-12-14T09:00:00.000Z',
          providers: [{ provider: 'old', model: 'a', ok: false, ms: 1 }],
        },
      },
      {
        specName: 'sync',
        isLatest: true,
        content: {
          capturedAt: '2026-12-14T11:00:00.000Z',
          providers: [{ provider: 'ollama', model: 'ornith', ok: true, ms: 4500 }],
        },
      },
    ]);
    expect(fleet.hosts.map((entry) => entry.machine)).toEqual(['eieio', 'xeon']);
    expect(fleet.probes).toHaveLength(1);
    expect(fleet.probes[0].provider).toBe('ollama');
    expect(fleet.probes[0].ok).toBe(true);
    expect(fleet.capturedAt).toBe('2026-12-14T10:00:00.000Z');
    expect(fleet.probeCapturedAt).toBe('2026-12-14T11:00:00.000Z');
  });

  test('a served reply is read without unwrapping it by hand', () => {
    const fleet = parseFleet({ data: { results: [host('local'), host('xeon')] } });
    expect(fleet.hosts).toHaveLength(2);
  });

  test('local sorts first so the host you are on leads the table', () => {
    const fleet = parseFleet([host('xeon'), host('local'), host('eieio')]);
    expect(fleet.hosts.map((entry) => entry.machine)).toEqual([
      'local',
      'eieio',
      'xeon',
    ]);
  });

  test('content sent as JSON text is still read', () => {
    const fleet = parseFleet([{
      specName: 'host',
      isLatest: true,
      content: JSON.stringify({ machine: 'p1gen4', kind: 'models' }),
    }]);
    expect(fleet.hosts[0].machine).toBe('p1gen4');
  });

  test('a host that omits reachable is judged by its state', () => {
    const fleet = parseFleet([host('a'), host('b', { kind: 'unreachable' })]);
    expect(fleet.hosts.find((entry) => entry.machine === 'a')?.reachable).toBe(true);
    expect(fleet.hosts.find((entry) => entry.machine === 'b')?.reachable).toBe(false);
  });

  test('a host row with no machine is dropped', () => {
    expect(parseFleet([{ specName: 'host', content: { kind: 'models' } }]).hosts)
      .toEqual([]);
  });

  test('a probe keeps a timeout apart from an ordinary failure', () => {
    expect(probeOf({ provider: 'p', ok: false, timedOut: true }).timedOut).toBe(true);
    expect(verdictLabel(probeOf({ provider: 'p', ok: false, timedOut: true })))
      .toBe('timed out');
    expect(verdictLabel(probeOf({ provider: 'p', ok: false }))).toBe('failed');
    expect(verdictLabel(probeOf({ provider: 'p', ok: true }))).toBe('answers');
    expect(verdictLabel(null)).toBe('never checked');
  });
});

describe('communications', () => {
  test('reachability names a provider that resolves to two servers', () => {
    const rows = reachability([
      row('a', 'models', [point('http://alpha:11434/v1')]),
      row('b', 'models', [point('http://beta:11434/v1')]),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].diverged).toBe(true);
    expect(rows[0].targets.map((target) => target.hosts)).toEqual([['a'], ['b']]);
  });

  test('one address on several hosts is not called diverged', () => {
    const rows = reachability([
      row('a', 'models', [point('http://one:11434/v1')]),
      row('b', 'models', [point('http://one:11434/v1')]),
    ]);
    expect(rows[0].diverged).toBe(false);
    expect(rows[0].targets[0].hosts).toEqual(['a', 'b']);
  });

  test('the newest probe is joined to what the hosts point at', () => {
    const fleet = parseFleet([
      host('local', { endpoints: [point('http://p1gen4:11434/v1')] }),
      {
        specName: 'sync',
        isLatest: true,
        content: {
          capturedAt: '2026-12-14T11:00:00.000Z',
          providers: [{ provider: 'ollama', model: 'ornith', ok: true, ms: 4500 }],
        },
      },
    ]);
    const rows = communications(fleet);
    expect(rows).toHaveLength(1);
    expect(rows[0].hosts).toEqual(['local']);
    expect(rows[0].probe?.model).toBe('ornith');
    expect(verdictLabel(rows[0].probe)).toBe('answers');
  });

  test('a provider checked but on no host is reported, not dropped', () => {
    const fleet = parseFleet([
      host('local', { endpoints: [] }),
      {
        specName: 'sync',
        isLatest: true,
        content: { providers: [{ provider: 'ghost', ok: true }] },
      },
    ]);
    const rows = communications(fleet);
    expect(rows.map((entry) => entry.provider)).toEqual(['ghost']);
    expect(rows[0].hosts).toEqual([]);
    expect(rows[0].targets).toEqual([]);
  });

  test('a pass wins over a failure for the same provider', () => {
    const probes = [
      probeOf({ provider: 'p', ok: false, error: 'boom' }),
      probeOf({ provider: 'p', ok: true }),
    ];
    expect(bestProbe(probes, 'p')?.ok).toBe(true);
    expect(bestProbe(probes, 'other')).toBeNull();
  });
});

describe('summary', () => {
  test('counts the four host states apart', () => {
    const hosts = [
      row('local', 'models', [point('http://one:11434/v1')], { modelCount: 33 }),
      row('xeon', 'no-pi', []),
      row('eieio', 'unreachable', [], { reachable: false }),
      row('macmini', 'pi-no-models', []),
    ];
    const summary = summarise(hosts);
    expect(summary.hosts).toBe(4);
    expect(summary.installed).toBe(2);
    expect(summary.missing).toBe(1);
    expect(summary.unreachable).toBe(1);
    expect(summary.providers).toBe(1);
    expect(summary.models).toBe(33);
  });

  test('divergence is counted, so the tile can show it', () => {
    const summary = summarise([
      row('a', 'models', [point('http://alpha:11434/v1')]),
      row('b', 'models', [point('http://beta:11434/v1')]),
    ]);
    expect(summary.diverged).toBe(1);
  });

  test('an empty survey says what to run', () => {
    expect(emptyReason([])).toContain('pi-config survey');
    expect(emptyReason([row('a', 'models', [])])).toBe('');
  });

  test('labels read as a person speaks', () => {
    expect(kindLabel('pi-no-models')).toBe('pi, no models');
    expect(kindLabel('none-such')).toBe('none-such');
    const now = Date.parse('2026-12-14T12:00:00.000Z');
    expect(formatAge('2026-12-14T11:59:40.000Z', now)).toBe('just now');
    expect(formatAge('2026-12-14T11:30:00.000Z', now)).toBe('30m ago');
    expect(formatAge('2026-12-14T06:00:00.000Z', now)).toBe('6h ago');
    expect(formatAge('not a date', now)).toBe('');
  });
});

describe('usage by model', () => {
  const session = (over: Record<string, unknown>) => ({
    session: 's1',
    terminal: 't1y',
    model: '',
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    lastTurnAt: '',
    ...over,
  });

  test('two sessions on one model become one row', () => {
    const rows = usageByModel([
      session({ session: 'a', model: 'deepseek', turns: 10, totalTokens: 100, costUsd: 0.1 }),
      session({ session: 'b', model: 'deepseek', turns: 5, totalTokens: 50, costUsd: 0.05 }),
    ]);
    expect(rows.length).toBe(1);
    expect(rows[0].turns).toBe(15);
    expect(rows[0].totalTokens).toBe(150);
    expect(rows[0].sessions).toBe(2);
    expect(rows[0].costUsd).toBeCloseTo(0.15, 6);
  });

  test('rows are ordered by tokens, so the expensive model is first', () => {
    const rows = usageByModel([
      session({ session: 'a', model: 'small', totalTokens: 10 }),
      session({ session: 'b', model: 'large', totalTokens: 900 }),
    ]);
    expect(rows[0].model).toBe('large');
  });

  test('a session with no model is named, not blank', () => {
    expect(usageByModel([session({ model: '' })])[0].model).toBe('unrecorded model');
  });

  test('terminals are deduped and the last turn is the latest', () => {
    const rows = usageByModel([
      session({ session: 'a', model: 'm', terminal: 't1', lastTurnAt: '2026-12-14T08:00:00Z' }),
      session({ session: 'b', model: 'm', terminal: 't1', lastTurnAt: '2026-12-14T09:00:00Z' }),
      session({ session: 'c', model: 'm', terminal: 't2', lastTurnAt: '2026-12-14T07:00:00Z' }),
    ]);
    expect(rows[0].terminals).toEqual(['t1', 't2']);
    expect(rows[0].lastTurnAt).toBe('2026-12-14T09:00:00Z');
  });

  test('the recorded fold is read from a served reply', () => {
    const usage = parseUsage({
      data: {
        results: [{
          specName: 'usage',
          isLatest: true,
          content: {
            capturedAt: '2026-12-14T11:50:46.274Z',
            turns: 342,
            turnsWithoutUsage: 3,
            windowed: true,
            totals: { totalTokens: 69876062, costUsd: 0.5603 },
            sessions: [session({
              session: 's1',
              model: 'deepseek-v4.1-flash',
              turns: 342,
              totalTokens: 69876062,
              outputTokens: 267182,
              costUsd: 0.5603,
            })],
          },
        }],
      },
    });
    expect(usage?.turns).toBe(342);
    expect(usage?.totalTokens).toBe(69876062);
    expect(usage?.turnsWithoutUsage).toBe(3);
    expect(usage?.windowed).toBe(true);
    expect(usage?.models[0].model).toBe('deepseek-v4.1-flash');
  });

  test('a session without an id is dropped rather than counted', () => {
    const usage = parseUsage([{
      specName: 'usage',
      isLatest: true,
      content: { sessions: [{ model: 'm' }] },
    }]);
    expect(usage?.sessions).toEqual([]);
    expect(usage?.models).toEqual([]);
  });

  test('no usage record at all is null, not a zero total', () => {
    expect(parseUsage({ data: { results: [] } })).toBeNull();
  });

  test('tokens and money read without pretending precision', () => {
    expect(compactTokens(999)).toBe('999');
    expect(compactTokens(1500)).toBe('1.5k');
    expect(compactTokens(69876062)).toBe('69.9M');
    expect(compactTokens(2000000000)).toBe('2.00B');
    expect(money(0)).toBe('0.00 USD');
    expect(money(0.004)).toBe('<0.01 USD');
    expect(money(0.5603)).toBe('0.56 USD');
  });
});


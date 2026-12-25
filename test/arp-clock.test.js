/**
 * Arpeggiator playback over time: what sounds when, on the own clock, the Web Worker clock and the
 * drum machine's clock. Timers run on a virtual clock that moves the audio context's currentTime.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('vm');
const { loadScriptsWith } = require('./helpers/load-browser-script');

const round = (seconds) => Math.round(seconds * 1000) / 1000;

function createClock() {
  const audioCtx = { currentTime: 0 };
  const timers = new Map();
  let nextId = 1;
  return {
    audioCtx,
    timers,
    setTimeout(fn, ms = 0) {
      const id = nextId++;
      timers.set(id, { at: audioCtx.currentTime + ms / 1000, fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    // Runs due timers in time order up to `until` seconds
    advance(until) {
      for (;;) {
        let next = null;
        for (const [id, timer] of timers) {
          if (timer.at <= until + 1e-9 && (!next || timer.at < next.timer.at)) next = { id, timer };
        }
        if (!next) break;
        timers.delete(next.id);
        audioCtx.currentTime = Math.max(audioCtx.currentTime, next.timer.at);
        next.timer.fn();
      }
      audioCtx.currentTime = until;
    }
  };
}

/**
 * ArpEngine with a recording audio engine: `log` holds [kind, note, time], `steps` the sequencer lights
 */
function setup({ globals = {}, ctx = true } = {}) {
  const clock = createClock();
  const context = loadScriptsWith(
    { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, ...globals },
    'arp-engine.js'
  );
  const log = [];
  const steps = [];
  const tempos = [];
  const now = () => round(clock.audioCtx.currentTime);
  const audio = {
    ctx: ctx ? clock.audioCtx : null,
    initAudio() {
      this.ctx = clock.audioCtx;
      log.push(['init']);
    },
    noteOn: (note, velocity) => log.push(['on', note, now(), velocity]),
    noteOff: (note) => log.push(['off', note, now()]),
    allNotesOff: () => log.push(['all off']),
    setClockTempo: (bpm) => tempos.push(bpm)
  };
  const arp = new context.ArpEngine(audio);
  arp.onStep = (step, note) => steps.push([step, note, now()]);
  const ons = () => log.filter((e) => e[0] === 'on').map((e) => [e[1], e[2]]);
  const offs = () => log.filter((e) => e[0] === 'off').map((e) => [e[1], e[2]]);
  return { arp, audio, clock, context, log, steps, tempos, ons, offs };
}

// Arp switched on in external sync with keys held: only clock ticks make it play
function external(keys = [60, 64]) {
  const s = setup();
  s.arp.setSyncMode('external');
  s.arp.setEnabled(true);
  for (const key of keys) s.arp.handleKeyDown(key);
  return s;
}

// Arp on in internal sync, sequence filled, but no running clock: single scheduleNote calls
function idle(keys = [60, 64, 67]) {
  const s = setup();
  for (const key of keys) s.arp.handleKeyDown(key);
  s.arp.enabled = true;
  return s;
}

describe('scheduleNote', () => {
  test('plays the note at the step time for gate x step length, with velocity 0.9', () => {
    const { arp, clock, log, ons, offs } = idle([60]);
    arp.setGate(0.5);
    arp.scheduleNote(1, 0);
    clock.advance(0.999);
    assert.deepEqual(ons(), []);
    clock.advance(2);
    assert.deepEqual(ons(), [[60, 1]]);
    assert.deepEqual(offs(), [[60, round(1 + 0.125 * 0.5)]]);
    assert.equal(log[0][3], 0.9);
  });

  test('a step time in the past plays at once and keeps the gate length', () => {
    const { arp, clock, ons, offs } = idle([60]);
    clock.advance(5);
    arp.scheduleNote(1, 0);
    clock.advance(6);
    assert.deepEqual(ons(), [[60, 5]]);
    assert.deepEqual(offs(), [[60, round(5 + 0.125 * 0.75)]]);
  });

  test('swing gives even steps a longer note than odd steps', () => {
    const { arp, clock, offs } = idle([60]);
    arp.setSwing(0.5);
    arp.setGate(1);
    arp.scheduleNote(0, 0);
    arp.scheduleNote(1, 1);
    clock.advance(2);
    assert.deepEqual(offs(), [
      [60, round(0.125 * 1.225)],
      [60, round(1 + 0.125 * 0.775)]
    ]);
  });

  test('walks the sequence and wraps around', () => {
    const { arp, clock, ons } = idle([60, 64, 67]);
    for (let i = 0; i < 5; i++) arp.scheduleNote(i, i);
    clock.advance(10);
    assert.deepEqual(
      ons().map((e) => e[0]),
      [60, 64, 67, 60, 64]
    );
  });

  test('a muted step is silent, lights the step without a note, and the sequence moves on', () => {
    const { arp, clock, ons, offs, steps } = idle([60, 64, 67]);
    arp.setStep(1, false);
    for (let i = 0; i < 3; i++) arp.scheduleNote(i, i);
    clock.advance(10);
    assert.deepEqual(
      ons().map((e) => e[0]),
      [60, 67]
    );
    assert.deepEqual(
      offs().map((e) => e[0]),
      [60, 67]
    );
    assert.deepEqual(steps, [
      [0, 60, 0],
      [1, null, 1],
      [2, 67, 2]
    ]);
  });

  test('reports each triggered note to the keybed', () => {
    const { arp, clock } = idle([60, 64]);
    const triggered = [];
    arp.onNoteTrigger = (note) => triggered.push(note);
    arp.scheduleNote(0, 0);
    arp.scheduleNote(1, 1);
    clock.advance(2);
    assert.deepEqual(triggered, [60, 64]);
  });

  test('random mode picks by chance from the whole sequence', () => {
    const { arp, clock, context, ons } = idle([60, 64, 67]);
    arp.setMode('random');
    for (const [i, value] of [0.99, 0, 0.5].entries()) {
      vm.runInContext(`Math.random = () => ${value};`, context);
      arp.scheduleNote(i, i);
    }
    clock.advance(10);
    assert.deepEqual(
      ons().map((e) => e[0]),
      [67, 60, 64]
    );
  });

  test('schedules nothing without notes', () => {
    const { arp, clock } = idle([]);
    arp.scheduleNote(0, 0);
    assert.equal(clock.timers.size, 0);
  });

  test('a key released before the step time stays silent', () => {
    const { arp, clock, ons } = idle([60]);
    arp.scheduleNote(1, 0);
    arp.heldKeys = [];
    clock.advance(2);
    assert.deepEqual(ons(), []);
  });

  test('with HOLD the released chord still sounds', () => {
    const { arp, clock, ons } = idle([60]);
    arp.setLatch(true);
    arp.handleKeyUp(60);
    arp.scheduleNote(1, 0);
    clock.advance(2);
    assert.deepEqual(ons(), [[60, 1]]);
  });

  test('switching the arp off drops notes and lights already scheduled', () => {
    const { arp, clock, log, steps } = idle([60]);
    arp.scheduleNote(1, 0);
    arp.enabled = false;
    clock.advance(2);
    assert.deepEqual(log, []);
    assert.deepEqual(steps, []);
  });
});

describe('own clock', () => {
  test('holding a key plays one note per step, from the first step of the pattern', () => {
    const { arp, clock, ons, steps } = setup();
    arp.setEnabled(true);
    arp.handleKeyDown(60);
    arp.handleKeyDown(64);
    clock.advance(0.5);
    assert.deepEqual(ons(), [
      [60, 0.01],
      [64, 0.135],
      [60, 0.26],
      [64, 0.385]
    ]);
    assert.deepEqual(
      steps.map((s) => s[0]),
      [0, 1, 2, 3]
    );
  });

  test('swing shifts every second note', () => {
    const { arp, clock, ons } = setup();
    arp.setSwing(0.5);
    arp.setEnabled(true);
    arp.handleKeyDown(60);
    clock.advance(0.55);
    assert.deepEqual(
      ons().map((e) => e[1]),
      [0.01, round(0.01 + 0.153125), 0.26, round(0.26 + 0.153125), 0.51]
    );
  });

  test('the 16 step pattern repeats', () => {
    const { arp, clock, steps } = setup();
    arp.setEnabled(true);
    arp.handleKeyDown(60);
    clock.advance(2.2);
    assert.deepEqual(
      steps.slice(14, 18).map((s) => s[0]),
      [14, 15, 0, 1]
    );
  });

  test('starts the audio engine when the first key comes before it', () => {
    const { arp, clock, log, ons } = setup({ ctx: false });
    arp.setEnabled(true);
    arp.handleKeyDown(60);
    clock.advance(0.05);
    assert.deepEqual(log[0], ['init']);
    assert.deepEqual(ons(), [[60, 0.01]]);
  });

  test('a second key does not restart the running pattern', () => {
    const { arp, clock, steps } = setup();
    arp.setEnabled(true);
    arp.handleKeyDown(60);
    clock.advance(0.3);
    arp.handleKeyDown(64);
    clock.advance(0.45);
    assert.deepEqual(
      steps.map((s) => s[0]),
      [0, 1, 2, 3]
    );
  });

  test('releasing the last key stops the clock and silences; the next key starts from step 0', () => {
    const { arp, clock, log, steps, ons } = setup();
    arp.setEnabled(true);
    arp.handleKeyDown(60);
    clock.advance(0.3);
    log.length = 0;
    steps.length = 0;
    arp.handleKeyUp(60);
    assert.deepEqual(log, [['all off']]);
    assert.deepEqual(steps, [[-1, undefined, 0.3]]);
    clock.advance(1);
    assert.deepEqual(ons(), []);
    assert.equal(clock.timers.size, 0, 'no timer keeps running');

    arp.handleKeyDown(67);
    clock.advance(1.02);
    assert.deepEqual(ons(), [[67, 1.01]]);
  });

  test('releasing one of two keys leaves the other one playing', () => {
    const { arp, clock, ons } = setup();
    arp.setEnabled(true);
    arp.handleKeyDown(60);
    arp.handleKeyDown(64);
    arp.handleKeyUp(60);
    clock.advance(0.3);
    assert.deepEqual(
      ons().map((e) => e[0]),
      [64, 64, 64]
    );
  });
});

describe('setEnabled', () => {
  test('keys held before the arp is switched on start playing', () => {
    const { arp, clock, ons } = setup();
    arp.handleKeyDown(64);
    arp.handleKeyDown(60);
    assert.equal(clock.timers.size, 0, 'arp off: no clock');
    arp.setEnabled(true);
    clock.advance(0.2);
    assert.deepEqual(
      ons().map((e) => e[0]),
      [60, 64]
    );
  });

  test('a latched chord starts playing without any key held', () => {
    const { arp, clock, ons } = setup();
    arp.setLatch(true);
    arp.handleKeyDown(60);
    arp.handleKeyUp(60);
    arp.setEnabled(true);
    clock.advance(0.1);
    assert.deepEqual(ons(), [[60, 0.01]]);
  });

  test('without keys, with or without HOLD, no clock runs', () => {
    for (const latch of [false, true]) {
      const { arp, clock } = setup();
      arp.setLatch(latch);
      arp.setEnabled(true);
      assert.equal(clock.timers.size, 0, `latch ${latch}`);
    }
  });

  test('in external sync the arp waits for the drum machine', () => {
    const { arp, clock, ons } = setup();
    arp.setSyncMode('external');
    arp.handleKeyDown(60);
    arp.setEnabled(true);
    clock.advance(1);
    assert.deepEqual(ons(), []);
  });

  test('in external sync a key press starts no clock of its own', () => {
    const { arp, clock, ons, steps } = setup();
    arp.setSyncMode('external');
    arp.setEnabled(true);
    steps.length = 0;
    arp.handleKeyDown(60);
    clock.advance(1);
    assert.deepEqual(ons(), []);
    assert.deepEqual(steps, []);
  });

  test('switching off silences, clears the lights and stops the clock', () => {
    const { arp, clock, log, steps, ons } = setup();
    arp.setEnabled(true);
    arp.handleKeyDown(60);
    clock.advance(0.3);
    log.length = 0;
    steps.length = 0;
    arp.setEnabled(false);
    clock.advance(1);
    assert.deepEqual(log, [['all off']]);
    assert.deepEqual(steps, [[-1, undefined, 0.3]]);
    assert.deepEqual(ons(), []);
  });
});

describe('HOLD switched off while the arp plays', () => {
  test('without held keys the arp stops and silences', () => {
    const { arp, clock, log, steps, ons } = setup();
    arp.setEnabled(true);
    arp.setLatch(true);
    arp.handleKeyDown(60);
    arp.handleKeyUp(60);
    clock.advance(0.3);
    log.length = 0;
    steps.length = 0;
    arp.setLatch(false);
    clock.advance(1);
    assert.deepEqual(log[0], ['all off']);
    assert.equal(steps[0][0], -1);
    assert.deepEqual(ons(), []);
  });

  test('held keys keep playing', () => {
    const { arp, clock, ons } = setup();
    arp.setEnabled(true);
    arp.setLatch(true);
    arp.handleKeyDown(60);
    arp.setLatch(false);
    clock.advance(0.2);
    assert.equal(ons().length, 2);
  });
});

describe('step light after a stop', () => {
  // At 0.05 s the step at 0.135 s is already inside the look-ahead window
  const stops = [
    ['releasing the last key', (arp) => arp.handleKeyUp(60)],
    [
      'HOLD off without a held key',
      (arp) => {
        arp.setLatch(true);
        arp.handleKeyUp(60);
        arp.setLatch(false);
      }
    ],
    [
      'switching the arp off and on again',
      (arp) => {
        arp.handleKeyUp(60);
        arp.setEnabled(false);
        arp.setEnabled(true);
      }
    ],
    ['switching to drum sync', (arp) => arp.setSyncMode('external')]
  ];

  for (const [name, stop] of stops) {
    test(`stays off: ${name}`, () => {
      const { arp, clock, steps } = setup();
      arp.setEnabled(true);
      arp.handleKeyDown(60);
      clock.advance(0.05);
      stop(arp);
      clock.advance(1);
      assert.equal(steps.at(-1)[0], -1);
    });
  }

  test('stays off after the drum machine stops', () => {
    const s = external([60]);
    s.arp.handleExternalClockTick(0, 0.05, 0.5);
    s.arp.handleExternalTransport(false);
    s.clock.advance(1);
    assert.equal(s.steps.at(-1)[0], -1);
  });

  test('lights again for steps scheduled after the stop', () => {
    const { arp, clock, steps } = setup();
    arp.setEnabled(true);
    arp.handleKeyDown(60);
    clock.advance(0.05);
    arp.handleKeyUp(60);
    arp.handleKeyDown(60);
    clock.advance(0.07);
    assert.equal(steps.at(-1)[0], 0);
  });
});

describe('external clock tick', () => {
  const tickSteps = (s, count = 16) => {
    for (let step = 0; step < count; step++) s.arp.handleExternalClockTick(step, step, 0.5);
    s.clock.advance(count + 1);
    return s.ons().map((e) => e[1]);
  };

  test('1/16 plays on every drum step, at the step time', () => {
    const s = external([60]);
    assert.deepEqual(tickSteps(s, 4), [0, 1, 2, 3]);
  });

  test('1/8 plays every second step, 1/4 every fourth', () => {
    for (const [division, expected] of [
      ['1/8', [0, 2, 4, 6]],
      ['1/4', [0, 4]]
    ]) {
      const s = external([60]);
      s.arp.setDivision(division);
      assert.deepEqual(tickSteps(s, 8), expected, division);
    }
  });

  test('note length is gate x step length at the drum tempo, not the arp tempo', () => {
    const s = external([60]);
    s.arp.setGate(0.5);
    s.arp.handleExternalClockTick(0, 1, 1); // drum at 60 BPM, arp at 120
    s.clock.advance(2);
    assert.deepEqual(s.offs(), [[60, 1.125]]);
  });

  test('a 1/4 note lasts gate x the whole beat', () => {
    const s = external([60]);
    s.arp.setDivision('1/4');
    s.arp.setGate(0.5);
    s.arp.handleExternalClockTick(0, 1, 1, 0.25);
    s.clock.advance(2);
    assert.deepEqual(s.offs(), [[60, 1.5]]);
  });

  // One beat of drum ticks at 120 BPM, a sixteenth every 0.125 s
  const beat = (s, stepSecs = [0.125, 0.125, 0.125, 0.125]) => {
    let time = 0;
    stepSecs.forEach((stepSec, step) => {
      s.arp.handleExternalClockTick(step, time, 0.5, stepSec);
      time += stepSec;
    });
    s.clock.advance(2);
    return s.ons().map((e) => e[1]);
  };

  test('triplets and 1/32 play between the drum steps', () => {
    for (const [division, notesPerBeat] of [
      ['1/8t', 3],
      ['1/16t', 6],
      ['1/32', 8]
    ]) {
      const s = external([60]);
      s.arp.setDivision(division);
      s.arp.setGate(0.5);
      const length = 0.5 / notesPerBeat;
      const expected = Array.from({ length: notesPerBeat }, (_, i) => round(i * length));
      assert.deepEqual(beat(s), expected, division);
      s.offs().forEach(([, off], i) => {
        assert.ok(Math.abs(off - (i + 0.5) * length) < 0.0015, `${division} note ${i} ends at ${off}`);
      });
    }
  });

  test('1/32 halves a swung drum step, a full gate ends where the next note starts', () => {
    const s = external([60]);
    s.arp.setDivision('1/32');
    s.arp.setGate(1);
    s.arp.setSwing(0.5); // the drum grid swings, not the arp's own swing
    assert.deepEqual(beat(s, [0.1, 0.15]), [0, 0.05, 0.1, 0.175]);
    assert.deepEqual(
      s.offs().map((e) => e[1]),
      [0.05, 0.1, 0.175, 0.25]
    );
  });

  test('a triplet across two swung steps ends where the next one starts', () => {
    const s = external([60]);
    s.arp.setDivision('1/8t');
    s.arp.setGate(1);
    const ons = beat(s, [0.1, 0.15, 0.1, 0.15]);
    assert.deepEqual(
      s
        .offs()
        .map((e) => e[1])
        .slice(0, 2),
      ons.slice(1, 3)
    );
  });

  test('walks the chord in order, the muted drum step stays silent', () => {
    const s = external([64, 60]);
    s.arp.setStep(1, false);
    tickSteps(s, 4);
    assert.deepEqual(
      s.ons().map((e) => [e[0], e[1]]),
      [
        [60, 0],
        [60, 2],
        [64, 3]
      ]
    );
  });

  test('plays nothing in internal sync, with the arp off or without keys', () => {
    const internal = external([60]);
    internal.arp.syncMode = 'internal';
    assert.deepEqual(tickSteps(internal), []);

    const off = external([60]);
    off.arp.enabled = false;
    off.arp.handleExternalClockTick(0, 0, 0.5);
    assert.equal(off.clock.timers.size, 0);

    for (const latch of [false, true]) {
      const silent = external([]);
      silent.arp.latch = latch;
      silent.arp.currentSequence = [60]; // left over from an earlier chord
      silent.arp.handleExternalClockTick(0, 0, 0.5);
      assert.equal(silent.clock.timers.size, 0, `latch ${latch}`);
    }
  });

  test('plays the latched chord after the keys are released', () => {
    const s = external([60]);
    s.arp.setLatch(true);
    s.arp.handleKeyUp(60);
    assert.deepEqual(tickSteps(s, 2), [0, 1]);
  });

  // that ticks carry the drum tempo at all: test/delay-sync.test.js
  test('a tick without a beat length keeps the tempo', () => {
    const { arp, tempos } = setup();
    arp.setSyncMode('external');
    arp.handleExternalClockTick(0, 0, 60 / 90);
    tempos.length = 0;
    arp.handleExternalClockTick(1, 0, 0);
    arp.handleExternalClockTick(2, 0, undefined);
    assert.deepEqual(tempos, []);
    assert.ok(Math.abs(arp.clockBpm() - 90) < 1e-9);
  });
});

describe('drum transport and sync switch', () => {
  test('drum start restarts the chord from its first note', () => {
    const s = external([60, 64, 67]);
    s.arp.handleExternalClockTick(0, 0, 0.5);
    s.arp.handleExternalTransport(true);
    s.arp.handleExternalClockTick(0, 1, 0.5);
    s.clock.advance(2);
    assert.deepEqual(
      s.ons().map((e) => e[0]),
      [60, 60]
    );
  });

  test('drum stop silences and clears the lights', () => {
    const s = external([60]);
    s.log.length = 0;
    s.steps.length = 0;
    s.arp.handleExternalTransport(false);
    assert.deepEqual(s.log, [['all off']]);
    assert.deepEqual(
      s.steps.map((e) => e[0]),
      [-1]
    );
  });

  test('drum transport does not touch an arp on its own clock', () => {
    const s = idle([60]);
    s.arp.sequenceIndex = 1;
    s.arp.handleExternalTransport(false);
    s.arp.handleExternalTransport(true);
    assert.deepEqual(s.log, []);
    assert.equal(s.arp.sequenceIndex, 1);
  });

  test('switching to external stops the own clock, switching back restarts it', () => {
    for (const latch of [false, true]) {
      const { arp, clock, ons } = setup();
      arp.setEnabled(true);
      arp.setLatch(latch);
      arp.handleKeyDown(60);
      if (latch) arp.handleKeyUp(60);
      clock.advance(0.1);
      arp.setSyncMode('external');
      clock.advance(0.2); // the note already inside the look-ahead window still sounds
      const scheduled = ons().length;
      clock.advance(1);
      assert.equal(ons().length, scheduled, `latch ${latch}: silent without drum ticks`);
      arp.setSyncMode('internal');
      clock.advance(1.05);
      assert.equal(ons().length, scheduled + 1, `latch ${latch}`);
    }
  });

  test('switching back to internal starts nothing with the arp off or without keys', () => {
    const off = setup();
    off.arp.handleKeyDown(60);
    off.arp.setSyncMode('internal');
    assert.equal(off.clock.timers.size, 0);

    const empty = setup();
    empty.arp.setEnabled(true);
    empty.arp.handleKeyDown(60);
    empty.arp.handleKeyUp(60);
    empty.clock.timers.clear(); // lights and notes of the released key
    empty.arp.setSyncMode('internal');
    assert.equal(empty.clock.timers.size, 0);
  });
});

describe('Web Worker clock', () => {
  // Browser stand-ins: the worker's script runs in its own vm context with a hand-fired interval
  function workerGlobals(made) {
    class Blob {
      constructor(parts) {
        this.source = parts.join('');
      }
    }
    class Worker {
      constructor(source) {
        this.intervals = new Map();
        let nextId = 1;
        this.scope = {
          setInterval: (fn, ms) => {
            const id = nextId++;
            this.intervals.set(id, { fn, ms });
            return id;
          },
          clearInterval: (id) => this.intervals.delete(id),
          postMessage: (data) => this.onmessage({ data })
        };
        this.scope.self = this.scope;
        vm.runInNewContext(source, this.scope);
        made.push(this);
      }
      postMessage(data) {
        this.scope.onmessage({ data });
      }
      fire() {
        for (const { fn } of [...this.intervals.values()]) fn();
      }
    }
    return { Blob, Worker, URL: { createObjectURL: (blob) => blob.source } };
  }

  function setupWorker() {
    const workers = [];
    const s = setup({ globals: workerGlobals(workers) });
    return { ...s, worker: workers[0] };
  }

  test('its ticks schedule the notes, one running interval while playing', () => {
    const { arp, clock, worker, ons } = setupWorker();
    arp.setEnabled(true);
    arp.handleKeyDown(60);
    assert.equal(worker.intervals.size, 1);
    const [{ ms }] = worker.intervals.values();
    assert.ok(ms < arp.scheduleAheadTime * 1000, 'ticks come faster than the look-ahead window ends');
    worker.fire();
    clock.advance(0.05);
    assert.deepEqual(ons(), [[60, 0.01]]);

    arp.handleKeyUp(60);
    assert.equal(worker.intervals.size, 0);
  });

  test('a late tick after the arp stopped schedules nothing', () => {
    const { arp, clock, worker } = setupWorker();
    arp.setEnabled(true);
    arp.handleKeyDown(60);
    arp.setEnabled(false);
    worker.onmessage({ data: 'tick' });
    arp.enabled = true;
    worker.onmessage({ data: 'tick' });
    assert.equal(clock.timers.size, 0);
  });
});

/* 손맛은 타이밍 — game logic (no frameworks) */
(function () {
  'use strict';

  /* ======================= constants ======================= */
  var STORAGE_KEY = 'sonmat-v1';
  var SETTINGS_KEY = 'sonmat-settings-v1';
  var BAIT_START = 10;
  var GOAL = 5;
  var WAIT_MIN_MS = 1000;
  var WAIT_MAX_MS = 4000;
  var RESOLVE_MS = 600;
  var MAX_FRAME_DT = 100;      // clamp huge deltas (tab switch, throttling)
  var MAX_RECORDS = 1000;

  var VERSIONS = {
    fresh: {
      label: '민물판', short: '민물',
      species: [
        ['crucian', '붕어'], ['carp', '잉어'], ['catfish', '메기'], ['trout', '송어'], ['bass', '배스'],
        ['mandarin', '쏘가리'], ['chub', '피라미'], ['snakehead', '가물치'], ['mirrorcarp', '향어'], ['loach', '미꾸라지']
      ]
    },
    sea: {
      label: '바다판', short: '바다',
      species: [
        ['mackerel', '고등어'], ['horse-mackerel', '전갱이'], ['rockfish', '우럭'], ['flounder', '광어'], ['seabream', '참돔'],
        ['blackbream', '감성돔'], ['seabass', '농어'], ['greenling', '볼락'], ['hairtail', '갈치'], ['tuna', '참치']
      ]
    }
  };
  var SPECIES_NAME = { fresh: {}, sea: {} };
  Object.keys(VERSIONS).forEach(function (v) {
    VERSIONS[v].species.forEach(function (s) { SPECIES_NAME[v][s[0]] = s[1]; });
  });

  // judge = difficulty chosen on the main screen; null until the player picks one this session
  var DEFAULT_SETTINGS = { judge: null, mute: false, reduced: null };
  var ACTIVE_PHASES = { waiting: true, biting: true, resolving: true, paused: true };

  function fishSrc(version, id) { return 'assets/fish/' + version + '-' + id + '.svg'; }
  var UNKNOWN_SRC = 'assets/fish/unknown.svg';

  /* ======================= storage ======================= */
  var storageUnavailable = false;
  function storageGet(key) {
    try { return window.localStorage.getItem(key); } catch (e) { storageUnavailable = true; return null; }
  }
  function storageSet(key, value) {
    try { window.localStorage.setItem(key, value); return true; } catch (e) { markStorageUnavailable(); return false; }
  }
  function markStorageUnavailable() {
    storageUnavailable = true;
    if (typeof showStorageNotice === 'function') showStorageNotice();
  }
  function defaultData() { return { v: 1, dex: { fresh: {}, sea: {} }, records: [], clearCount: 0 }; }
  var MAX_CLEAR = 1e6;

  function isPlainObject(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function isInt(x, min, max) { return typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max; }

  function validDex(dex) {
    if (!isPlainObject(dex)) return false;
    var keys = Object.keys(dex);
    for (var i = 0; i < keys.length; i++) if (!VERSIONS[keys[i]]) return false;
    return Object.keys(VERSIONS).every(function (v) {
      var d = dex[v];
      if (d === undefined) return true;
      if (!isPlainObject(d)) return false;
      return Object.keys(d).every(function (id) {
        return Object.prototype.hasOwnProperty.call(SPECIES_NAME[v], id) &&
          typeof d[id] === 'string' && d[id].length <= 40;
      });
    });
  }
  function validRecord(r) {
    return isPlainObject(r) &&
      isInt(r.no, 1, 1e9) &&
      typeof r.at === 'string' && r.at.length <= 40 && !isNaN(Date.parse(r.at)) &&
      (r.ver === 'fresh' || r.ver === 'sea') &&
      (r.result === 'success' || r.result === 'fail') &&
      isInt(r.fish, 0, GOAL) &&
      isInt(r.used, 0, BAIT_START) &&
      typeof r.sec === 'number' && isFinite(r.sec) && r.sec >= 0 && r.sec <= 86400 &&
      isInt(r.miss, 0, BAIT_START) && isInt(r.early, 0, BAIT_START) && isInt(r.late, 0, BAIT_START) &&
      r.early + r.late === r.miss &&
      r.fish + r.miss === r.used &&
      (r.judge === 1 || r.judge === 0.5);
  }
  function validateData(obj) {
    if (!isPlainObject(obj)) return null;
    if (!validDex(obj.dex)) return null;
    if (!Array.isArray(obj.records) || obj.records.length > MAX_RECORDS * 2) return null;
    if (!obj.records.every(validRecord)) return null;
    // clearCount: missing (data saved before CLEAR existed) = 0; present but not an integer 0..1e6 = corrupted
    if (obj.clearCount !== undefined && !isInt(obj.clearCount, 0, MAX_CLEAR)) return null;
    return {
      v: 1,
      clearCount: obj.clearCount === undefined ? 0 : obj.clearCount,
      dex: { fresh: Object.assign({}, obj.dex.fresh || {}), sea: Object.assign({}, obj.dex.sea || {}) },
      records: obj.records.map(function (r) {
        return { no: r.no, at: r.at, ver: r.ver, result: r.result, fish: r.fish, used: r.used,
          sec: r.sec, miss: r.miss, early: r.early, late: r.late, judge: r.judge };
      })
    };
  }

  /** @returns {{data: object, corrupted: boolean}} */
  function loadData() {
    var raw = storageGet(STORAGE_KEY);
    if (raw === null || raw === undefined) return { data: defaultData(), corrupted: false };
    var parsed;
    try { parsed = JSON.parse(raw); } catch (e) { return { data: defaultData(), corrupted: true }; }
    // A bad clearCount alone must not wipe a valid 도감 / 판 기록표: reset only clearCount to 0 (notice still shown).
    var badClear = false;
    if (isPlainObject(parsed) && parsed.clearCount !== undefined && !isInt(parsed.clearCount, 0, MAX_CLEAR)) {
      badClear = true;
      parsed = Object.assign({}, parsed);
      delete parsed.clearCount;
    }
    var valid = validateData(parsed);
    if (!valid) return { data: defaultData(), corrupted: true };
    return { data: valid, corrupted: badClear, partial: badClear };
  }
  function saveData() { storageSet(STORAGE_KEY, JSON.stringify(data)); }

  function loadSettings() {
    var s = Object.assign({}, DEFAULT_SETTINGS);
    var raw = storageGet(SETTINGS_KEY);
    if (raw) {
      try {
        var p = JSON.parse(raw);
        if (isPlainObject(p)) {
          if (typeof p.mute === 'boolean') s.mute = p.mute;
          if (typeof p.reduced === 'boolean') s.reduced = p.reduced;
          if (VERSIONS[p.version]) s.version = p.version;
        }
      } catch (e) { /* ignore broken settings, keep defaults */ }
    }
    if (s.reduced === null) {
      var mq = false;
      try { mq = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { mq = false; }
      s.reduced = mq;
    }
    return s;
  }
  function saveSettings() {
    storageSet(SETTINGS_KEY, JSON.stringify({
      mute: settings.mute, reduced: settings.reduced, version: state.version
    }));
  }

  var loaded = loadData();
  var data = loaded.data;
  var settings = loadSettings();

  /* ======================= state machine ======================= */
  // phases: ready, waiting, biting, resolving, paused, success, fail
  var state = {
    version: settings.version || 'fresh',
    phase: 'ready',
    pausedFrom: null,
    bait: BAIT_START,
    fish: 0,
    miss: 0,
    early: 0,
    late: 0,
    waitLeft: 0,
    judgeLeft: 0,
    resolveLeft: 0,
    playMs: 0,
    judgeMs: 1000,
    pendingClear: false,  // both 도감 completed during this round -> CLEAR applied when the round ends
    clearedThisRound: false,
    fx: { celebrate: 0, fanfare: 0 },
    last: null,          // {type:'catch', id, isNew} | {type:'miss', reason}
    newIds: {}
  };

  function isActive() { return !!ACTIVE_PHASES[state.phase]; }
  function randomWait() { return WAIT_MIN_MS + Math.random() * (WAIT_MAX_MS - WAIT_MIN_MS); }

  function resetRound() {
    state.phase = 'ready';
    state.pausedFrom = null;
    state.bait = BAIT_START;
    state.fish = 0;
    state.miss = 0;
    state.early = 0;
    state.late = 0;
    state.waitLeft = 0;
    state.judgeLeft = 0;
    state.resolveLeft = 0;
    state.playMs = 0;
    if (state.pendingClear) applyClear(); // round abandoned (다시 하기 while paused) after CLEAR
    state.last = null;
    state.newIds = {};
    state.clearedThisRound = false;
    stopRipple();
    stopCelebration();
  }

  function isDexComplete(version) { return Object.keys(data.dex[version]).length >= VERSIONS[version].species.length; }
  // CLEAR: both 도감 complete -> count +1, both 도감 start over. 판 기록표 is never touched.
  function applyClear() {
    state.pendingClear = false;
    data.clearCount = Math.min(MAX_CLEAR, (data.clearCount || 0) + 1);
    data.dex = { fresh: {}, sea: {} };
    state.newIds = {};
    saveData();
  }

  function startRound() {
    resetRound();
    state.judgeMs = (settings.judge || 1) * 1000;
    syncTime();
    cast();
    announce('낚시 시작! 찌를 지켜보세요.');
  }

  function cast() {
    state.phase = 'waiting';
    state.waitLeft = randomWait();
    state.judgeLeft = 0;
    state.resolveLeft = 0;
    render();
  }

  function tick(dt) {
    if (dt <= 0) return;
    switch (state.phase) {
      case 'waiting':
        state.playMs += dt;
        state.waitLeft -= dt;
        if (state.waitLeft <= 0) {
          state.waitLeft = 0;
          state.phase = 'biting';
          state.judgeLeft = state.judgeMs;
          announce('입질! 지금 챔질하세요.');
          render();
        }
        break;
      case 'biting':
        state.playMs += dt;
        state.judgeLeft -= dt;
        if (state.judgeLeft <= 0) {
          state.judgeLeft = 0;
          resolveMiss('late');
        }
        break;
      case 'resolving':
        state.playMs += dt;
        state.resolveLeft -= dt;
        if (state.resolveLeft <= 0) {
          state.resolveLeft = 0;
          cast();
        }
        break;
      default:
        break; // ready, paused, success, fail: nothing advances
    }
  }

  // One rAF loop; time bookkeeping with performance.now() deltas.
  var lastNow = null;
  function syncTime() {
    var now = performance.now();
    if (lastNow === null) { lastNow = now; return; }
    var dt = now - lastNow;
    lastNow = now;
    if (!(dt > 0)) return;
    if (dt > MAX_FRAME_DT) dt = MAX_FRAME_DT;
    tick(dt);
  }
  function frame() {
    syncTime();
    window.requestAnimationFrame(frame);
  }

  function hookAttempt() {
    if (state.phase !== 'waiting' && state.phase !== 'biting') return; // ready/resolving/paused/ended: ignored
    syncTime(); // bring timers up to this exact moment
    if (state.phase === 'waiting') {
      resolveMiss('early');
    } else if (state.phase === 'biting') {
      resolveCatch();
    }
    // if syncTime moved us into resolving (window expired just now), input is ignored
  }

  function resolveCatch() {
    state.bait -= 1;
    state.fish += 1;
    var list = VERSIONS[state.version].species;
    var pick = list[Math.floor(Math.random() * list.length) % list.length];
    var id = pick[0];
    var isNew = !data.dex[state.version][id];
    if (isNew) {
      data.dex[state.version][id] = todayString();
      state.newIds[id] = true;
      saveData();
    }
    var complete = isNew && isDexComplete(state.version);
    var clear = complete && isDexComplete('fresh') && isDexComplete('sea');
    if (clear) state.pendingClear = true;
    state.last = { type: 'catch', id: id, isNew: isNew, complete: complete, clear: clear };
    playCatchEffects();
    if (complete) celebrate(clear);
    announce(pick[1] + '을(를) 낚았다!' + (isNew ? ' 새로 등록!' : '') +
      (complete ? ' ' + VERSIONS[state.version].short + ' 도감 완성!' : '') + (clear ? ' CLEAR!' : '') +
      ' (' + state.fish + '/' + GOAL + ')');
    afterAttempt();
  }

  function resolveMiss(reason) {
    state.bait -= 1;
    state.miss += 1;
    if (reason === 'early') state.early += 1; else state.late += 1;
    state.last = { type: 'miss', reason: reason };
    announce('Miss — ' + (reason === 'early' ? '너무 일찍' : '너무 늦게') + '. 남은 미끼 ' + state.bait + '개');
    afterAttempt();
  }

  function afterAttempt() {
    if (state.fish >= GOAL) { endRound('success'); return; }
    if (state.bait <= 0) { endRound('fail'); return; }
    state.phase = 'resolving';
    state.resolveLeft = RESOLVE_MS;
    render();
  }

  var END_GUARD_MS = 1000;
  var endedAt = -Infinity;
  function inEndGuard() { return performance.now() - endedAt < END_GUARD_MS; }

  function endRound(result) {
    state.phase = result;
    endedAt = performance.now();
    state.waitLeft = state.judgeLeft = state.resolveLeft = 0;
    var lastNo = data.records.length ? data.records[data.records.length - 1].no : 0;
    data.records.push({
      no: lastNo + 1,
      at: new Date().toISOString(),
      ver: state.version,
      result: result,
      fish: state.fish,
      used: BAIT_START - state.bait,
      sec: Math.round(state.playMs / 100) / 10,
      miss: state.miss,
      early: state.early,
      late: state.late,
      judge: state.judgeMs / 1000
    });
    if (data.records.length > MAX_RECORDS) data.records.splice(0, data.records.length - MAX_RECORDS);
    if (state.pendingClear) { applyClear(); state.clearedThisRound = true; } // also saves
    saveData();
    announce((result === 'success'
      ? '성공! ' + state.fish + '마리를 낚았습니다.'
      : '실패. 미끼가 떨어졌습니다. ' + state.fish + '마리를 낚았습니다.') +
      (state.clearedThisRound ? ' CLEAR ' + data.clearCount + '회! 도감이 처음부터 다시 시작됩니다.' : ''));
    render();
    renderRecords();
  }

  function pause(auto) {
    if (state.phase !== 'waiting' && state.phase !== 'biting' && state.phase !== 'resolving') return;
    syncTime();
    if (state.phase !== 'waiting' && state.phase !== 'biting' && state.phase !== 'resolving') { render(); return; }
    state.pausedFrom = state.phase;
    state.phase = 'paused';
    announce(auto ? '화면을 벗어나 일시정지했습니다.' : '일시정지했습니다.');
    render();
  }
  function resume() {
    if (state.phase !== 'paused') return;
    syncTime(); // nothing advances while paused; this just resets the reference time
    state.phase = state.pausedFrom || 'waiting';
    state.pausedFrom = null;
    announce('계속합니다.');
    render();
  }
  function togglePause() {
    if (state.phase === 'paused') resume(); else pause(false);
  }

  /* ======================= DOM refs ======================= */
  function $(id) { return document.getElementById(id); }
  var el = {
    game: $('game'),
    stateText: $('state-text'),
    message: $('message'),
    statVersion: $('stat-version'),
    statBait: $('stat-bait'),
    statFish: $('stat-fish'),
    statDex: $('stat-dex'),
    verFresh: $('ver-fresh'),
    verSea: $('ver-sea'),
    startBtn: $('start-btn'),
    pauseBtn: $('pause-btn'),
    hookBtn: $('hook-btn'),
    judge10: $('judge-10'),
    judge05: $('judge-05'),
    diffHint: $('diff-hint'),
    hintWarn: $('hint-warn'),
    hintMain: $('hint-main'),
    settingsJudge: $('settings-judge'),
    catchComplete: $('catch-complete'),
    catchClear: $('catch-clear'),
    overlayClear: $('overlay-clear'),
    clearCount: $('clear-count'),
    statClear: $('stat-clear'),
    statClearChip: $('stat-clear-chip'),
    confetti: $('confetti'),
    ruleJudges: document.querySelectorAll('.rule-judge'),
    baitDots: $('bait-dots'),
    sceneWrap: $('scene-wrap'),
    overlayRestart: $('overlay-restart'),
    settingsStatus: $('settings-status'),
    tabs: Array.prototype.slice.call(document.querySelectorAll('[role="tab"]')),
    muteBtn: $('mute-btn'),
    motionBtn: $('motion-btn'),
    dexVersion: $('dex-version'),
    dexCount: $('dex-count'),
    dexGrid: $('dex-grid'),
    dexClear: $('dex-clear'),
    ripple: $('ripple'),
    catchCard: $('catch-card'),
    catchImg: $('catch-img'),
    catchName: $('catch-name'),
    catchNew: $('catch-new'),
    missCard: $('miss-card'),
    missReason: $('miss-reason'),
    overlay: $('scene-overlay'),
    overlayTitle: $('overlay-title'),
    overlayText: $('overlay-text'),
    notice: $('storage-notice'),
    noticeText: $('notice-text'),
    noticeClose: $('notice-close'),
    copyBtn: $('copy-btn'),
    copyStatus: $('copy-status'),
    copyFallback: $('copy-fallback'),
    copyText: $('copy-text'),
    recordsClear: $('records-clear'),
    recordsBody: $('records-body'),
    sumJudge: $('summary-judge'),
    sumRounds: $('sum-rounds'),
    sumSuccess: $('sum-success'),
    sumFish: $('sum-fish'),
    sumTime: $('sum-time'),
    dialog: $('confirm-dialog'),
    dialogTitle: $('confirm-title'),
    dialogDesc: $('confirm-desc'),
    dialogOk: $('confirm-ok'),
    dialogCancel: $('confirm-cancel')
  };

  /* ======================= rendering ======================= */
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
  function setAttr(node, name, value) { if (node.getAttribute(name) !== value) node.setAttribute(name, value); }
  function setDisabled(node, disabled) { setAttr(node, 'aria-disabled', disabled ? 'true' : 'false'); }

  var lastMessage = '버전과 난이도를 고르고 ‘낚시 시작’을 누르세요.';
  function announce(text) { lastMessage = text; }

  function phaseLabel() {
    switch (state.phase) {
      case 'ready': return '준비';
      case 'waiting': return '기다리는 중';
      case 'biting': return '입질!';
      case 'resolving': return state.last && state.last.type === 'catch' ? '낚았다' : 'Miss';
      case 'paused': return '일시정지';
      case 'success': return '성공';
      case 'fail': return '실패';
    }
    return '';
  }

  function dexCountFor(version) { return Object.keys(data.dex[version]).length; }

  function render() {
    var phase = state.phase;
    var active = isActive();
    var v = state.version;

    setAttr(el.game, 'data-state', phase);
    el.game.classList.toggle('fresh', v === 'fresh');
    el.game.classList.toggle('sea', v === 'sea');
    el.game.classList.toggle('reduced', !!settings.reduced);
    if (phase === 'success' || phase === 'fail') setAttr(el.game, 'data-result', phase);
    else el.game.removeAttribute('data-result');

    setText(el.stateText, phaseLabel());
    setText(el.message, lastMessage);
    setText(el.statVersion, VERSIONS[v].label);
    setText(el.statBait, String(state.bait));
    setText(el.statFish, String(state.fish));
    setText(el.statDex, String(dexCountFor(v)));

    // version + judge selectors: only when no round is in progress
    setAttr(el.verFresh, 'aria-pressed', String(v === 'fresh'));
    setAttr(el.verSea, 'aria-pressed', String(v === 'sea'));
    setDisabled(el.verFresh, active);
    setDisabled(el.verSea, active);
    setAttr(el.judge10, 'aria-pressed', String(settings.judge === 1));
    setAttr(el.judge05, 'aria-pressed', String(settings.judge === 0.5));
    setDisabled(el.judge10, active);
    setDisabled(el.judge05, active);
    var chosen = settings.judge === 1 || settings.judge === 0.5;
    el.hintWarn.hidden = active || chosen;
    setText(el.hintMain, active ? '판 진행 중에는 난이도를 바꿀 수 없어요.' : '입질 후 이 시간 안에 챔질해야 낚아요.');
    el.diffHint.classList.toggle('is-warn', !active && !chosen);
    var judgeVal = active ? state.judgeMs / 1000 : settings.judge;
    var judgeText = judgeVal ? judgeVal.toFixed(1) + '초' : '고른 판정 시간';
    for (var ri = 0; ri < el.ruleJudges.length; ri++) setText(el.ruleJudges[ri], judgeText);
    setText(el.settingsJudge, judgeVal ? judgeVal.toFixed(1) + '초 (' + (judgeVal === 1 ? '여유롭게' : '빠르게') + ')' : '아직 고르지 않았어요');
    renderBaitDots();

    // start / restart: 낚시 시작 (ready) · hidden mid-round · 이번 판 그만두고 다시 하기 (paused) · 다시 하기 (result).
    // Hidden with visibility so the row keeps its size and nothing moves under the thumb.
    var ended = phase === 'success' || phase === 'fail';
    setText(el.startBtn, phase === 'ready' ? '낚시 시작' : (phase === 'paused' ? '이번 판 그만두고 다시 하기' : '다시 하기'));
    el.startBtn.classList.toggle('btn-primary', phase === 'ready' || ended);
    el.startBtn.classList.toggle('btn-secondary', phase === 'paused');
    el.startBtn.classList.toggle('is-long', phase === 'paused');
    var startHidden = phase === 'waiting' || phase === 'biting' || phase === 'resolving';
    if (startHidden && document.activeElement === el.startBtn) el.hookBtn.focus();
    el.startBtn.classList.toggle('slot-hidden', startHidden);
    if (startHidden) setAttr(el.startBtn, 'aria-hidden', 'true'); else el.startBtn.removeAttribute('aria-hidden');
    setDisabled(el.startBtn, startHidden || (phase === 'ready' && !chosen));
    if (phase === 'ready' && !chosen) setAttr(el.startBtn, 'aria-describedby', 'diff-hint');
    else el.startBtn.removeAttribute('aria-describedby');
    setText(el.pauseBtn, phase === 'paused' ? '계속하기' : '일시정지');
    setDisabled(el.pauseBtn, !active);
    setDisabled(el.hookBtn, !(phase === 'waiting' || phase === 'biting'));

    setAttr(el.muteBtn, 'aria-pressed', String(!!settings.mute));
    setAttr(el.motionBtn, 'aria-pressed', String(!!settings.reduced));

    // scene cards
    var last = state.last;
    var showCatch = !!(last && last.type === 'catch' && (phase === 'resolving' || phase === 'success' ||
      (phase === 'paused' && state.pausedFrom === 'resolving')));
    el.catchCard.hidden = !showCatch;
    if (showCatch) {
      var src = fishSrc(v, last.id);
      if (el.catchImg.getAttribute('src') !== src) el.catchImg.setAttribute('src', src);
      setText(el.catchName, SPECIES_NAME[v][last.id] + ' 낚았다!');
      el.catchNew.hidden = !last.isNew;
      el.catchComplete.hidden = !last.complete;
      if (last.complete) setText(el.catchComplete, VERSIONS[v].short + ' 도감 완성!');
      el.catchClear.hidden = !last.clear;
    }
    var showMiss = !!(last && last.type === 'miss' && phase === 'resolving');
    el.missCard.hidden = !showMiss;
    if (showMiss) {
      el.catchCard.hidden = true;
      setText(el.missReason, last.reason === 'early' ? '너무 일찍' : '너무 늦게');
    }

    // overlay
    var ov = null;
    if (phase === 'ready') ov = ['준비 완료!', '‘낚시 시작’을 누르면 찌를 던져요.'];
    else if (phase === 'paused') ov = ['일시정지', '‘계속하기’나 P 키로 이어서 해요. 그만두려면 아래 버튼을 눌러요.'];
    else if (phase === 'success') ov = ['성공!', '낚은 수 ' + state.fish + ' / ' + GOAL + ' · 미끼 ' + (BAIT_START - state.bait) + '개 사용'];
    else if (phase === 'fail') ov = ['실패', '낚은 수 ' + state.fish + ' / ' + GOAL + ' · 미끼를 모두 썼어요'];
    el.overlay.hidden = !ov;
    if (ov) { setText(el.overlayTitle, ov[0]); setText(el.overlayText, ov[1]); }
    el.overlayClear.hidden = !(ended && state.clearedThisRound);
    if (ended && state.clearedThisRound) setText(el.overlayClear, 'CLEAR! ' + data.clearCount + '회째');
    setText(el.clearCount, String(data.clearCount || 0));
    setText(el.statClear, String(data.clearCount || 0));
    el.statClearChip.hidden = !data.clearCount;
    var showRestart = ended;
    if (!showRestart && el.overlayRestart === document.activeElement) el.startBtn.focus();
    el.overlayRestart.hidden = !showRestart;

    renderDex();
  }

  function renderBaitDots() {
    var dots = el.baitDots;
    if (!dots) return;
    if (dots.children.length !== BAIT_START) {
      var f = document.createDocumentFragment();
      for (var i = 0; i < BAIT_START; i++) { var d = document.createElement('span'); d.className = 'dot'; f.appendChild(d); }
      dots.replaceChildren(f);
    }
    for (var k = 0; k < BAIT_START; k++) dots.children[k].classList.toggle('is-used', k >= state.bait);
  }

  var dexRendered = '';
  function renderDex() {
    var v = state.version;
    var key = v + '|' + JSON.stringify(data.dex[v]) + '|' + Object.keys(state.newIds).join(',');
    setText(el.dexVersion, VERSIONS[v].label);
    setText(el.dexCount, String(dexCountFor(v)));
    if (key === dexRendered) return;
    dexRendered = key;
    var frag = document.createDocumentFragment();
    VERSIONS[v].species.forEach(function (s) {
      var got = !!data.dex[v][s[0]];
      var li = document.createElement('li');
      li.className = 'dex-slot' + (got ? '' : ' is-empty') + (state.newIds[s[0]] ? ' is-new' : '');
      var img = document.createElement('img');
      img.src = got ? fishSrc(v, s[0]) : UNKNOWN_SRC;
      img.alt = '';
      img.width = 64; img.height = 36;
      var span = document.createElement('span');
      span.textContent = got ? s[1] : '???';
      if (!got) li.setAttribute('aria-label', '아직 못 낚은 물고기');
      li.appendChild(img);
      li.appendChild(span);
      frag.appendChild(li);
    });
    el.dexGrid.replaceChildren(frag);
  }

  function median(nums) {
    if (!nums.length) return null;
    var a = nums.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  function fmtNum(n) { return Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toFixed(1); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function todayString() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function fmtTime(iso) {
    var d = new Date(iso);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  var TABLE_HEAD = ['번호', '시각', '버전', '결과', '낚은 수', '사용 미끼', '플레이 시간(초)', 'Miss', '너무 일찍', '너무 늦게', '판정(초)'];
  function recordRow(r) {
    return [String(r.no), fmtTime(r.at), VERSIONS[r.ver].short, r.result === 'success' ? '성공' : '실패',
      String(r.fish), String(r.used), r.sec.toFixed(1), String(r.miss), String(r.early), String(r.late), r.judge.toFixed(1)];
  }

  function renderRecords() {
    var recs = data.records.slice().reverse();
    var frag = document.createDocumentFragment();
    if (!recs.length) {
      var tr0 = document.createElement('tr');
      var td0 = document.createElement('td');
      td0.colSpan = TABLE_HEAD.length;
      td0.className = 'empty';
      td0.textContent = '아직 기록이 없습니다. 한 판을 끝내면 여기에 쌓입니다.';
      tr0.appendChild(td0);
      frag.appendChild(tr0);
    }
    recs.forEach(function (r) {
      var tr = document.createElement('tr');
      recordRow(r).forEach(function (cell, i) {
        var td = document.createElement('td');
        td.textContent = cell;
        if (i === 3) td.className = r.result === 'success' ? 'res-success' : 'res-fail';
        tr.appendChild(td);
      });
      frag.appendChild(tr);
    });
    el.recordsBody.replaceChildren(frag);

    var sj = settings.judge || 1;
    var same = data.records.filter(function (r) { return r.judge === sj; });
    setText(el.sumJudge, sj.toFixed(1));
    setText(el.sumRounds, String(same.length));
    setText(el.sumSuccess, String(same.filter(function (r) { return r.result === 'success'; }).length));
    var mf = median(same.map(function (r) { return r.fish; }));
    var mt = median(same.map(function (r) { return r.sec; }));
    setText(el.sumFish, mf === null ? '-' : fmtNum(mf) + '마리');
    setText(el.sumTime, mt === null ? '-' : fmtNum(mt) + '초');
  }

  function recordsTsv() {
    var lines = [TABLE_HEAD.join('\t')];
    data.records.slice().reverse().forEach(function (r) { lines.push(recordRow(r).join('\t')); });
    return lines.join('\n');
  }

  /* ======================= effects ======================= */
  var audio = { ctx: null, master: null, sources: [] };

  function ensureAudio() {
    if (settings.mute) return null;
    try {
      if (!audio.ctx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        audio.ctx = new AC();
        audio.master = audio.ctx.createGain();
        audio.master.gain.value = 0.6;
        audio.master.connect(audio.ctx.destination);
      }
      if (audio.ctx.state === 'suspended') audio.ctx.resume().catch(function () {});
    } catch (e) { audio.ctx = null; return null; }
    return audio.ctx;
  }

  function trackSource(src) {
    audio.sources.push(src);
    src.onended = function () {
      var i = audio.sources.indexOf(src);
      if (i >= 0) audio.sources.splice(i, 1);
    };
  }

  function stopAllSounds() {
    audio.sources.slice().forEach(function (s) { try { s.stop(); } catch (e) { /* already stopped */ } });
    audio.sources = [];
  }

  function playFreshPlop(ctx) {
    var t = ctx.currentTime;
    var osc = ctx.createOscillator();
    var g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, t);
    osc.frequency.exponentialRampToValueAtTime(140, t + 0.18);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.7, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    osc.connect(g); g.connect(audio.master);
    osc.start(t); osc.stop(t + 0.3);
    trackSource(osc);
    var osc2 = ctx.createOscillator();
    var g2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(300, t + 0.08);
    osc2.frequency.exponentialRampToValueAtTime(110, t + 0.3);
    g2.gain.setValueAtTime(0.0001, t + 0.08);
    g2.gain.exponentialRampToValueAtTime(0.35, t + 0.1);
    g2.gain.exponentialRampToValueAtTime(0.0001, t + 0.36);
    osc2.connect(g2); g2.connect(audio.master);
    osc2.start(t + 0.08); osc2.stop(t + 0.38);
    trackSource(osc2);
  }

  function playSeaSplash(ctx) {
    var t = ctx.currentTime;
    var dur = 0.45;
    var len = Math.floor(ctx.sampleRate * dur);
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    var ch = buf.getChannelData(0);
    for (var i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
    var src = ctx.createBufferSource();
    src.buffer = buf;
    var filt = ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(1800, t);
    filt.frequency.exponentialRampToValueAtTime(500, t + dur);
    filt.Q.value = 0.8;
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.9, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filt); filt.connect(g); g.connect(audio.master);
    src.start(t); src.stop(t + dur);
    trackSource(src);
  }

  function playCatchSound() {
    if (settings.mute) return;
    var ctx = ensureAudio();
    if (!ctx || !audio.master) return;
    try {
      if (state.version === 'fresh') playFreshPlop(ctx); else playSeaSplash(ctx);
    } catch (e) { /* audio is optional */ }
  }

  var rippleTimer = 0;
  function stopRipple() {
    el.ripple.classList.remove('is-on');
    if (rippleTimer) { clearTimeout(rippleTimer); rippleTimer = 0; }
  }
  function playRipple() {
    stopRipple();
    if (settings.reduced) return;
    void el.ripple.getBoundingClientRect(); // restart CSS animation
    el.ripple.classList.add('is-on');
    rippleTimer = setTimeout(stopRipple, 1400);
  }

  // Celebration (도감 완성 / CLEAR only): confetti + short fanfare.
  var confettiTimer = 0;
  function stopCelebration() {
    if (confettiTimer) { clearTimeout(confettiTimer); confettiTimer = 0; }
    if (el.confetti) el.confetti.replaceChildren();
  }
  var CONFETTI_COLORS = ['#FF9473', '#FFC93C', '#8FE3C0', '#7CC4F5', '#FFB3C7', '#B9A6F2'];
  function playConfetti(big) {
    stopCelebration();
    if (settings.reduced) return;
    var n = big ? 48 : 30;
    var f = document.createDocumentFragment();
    for (var i = 0; i < n; i++) {
      var piece = document.createElement('span');
      piece.className = 'confetti-piece' + (i % 3 === 0 ? ' is-round' : '');
      piece.style.left = (Math.round((i + 0.5) / n * 1000) / 10) + '%';
      piece.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
      piece.style.animationDelay = ((i * 37) % 400) + 'ms';
      piece.style.animationDuration = (1100 + (i * 53) % 600) + 'ms';
      piece.style.setProperty('--drift', (((i * 29) % 120) - 60) + 'px');
      f.appendChild(piece);
    }
    el.confetti.appendChild(f);
    confettiTimer = setTimeout(stopCelebration, 2200);
  }
  function playFanfare(big) {
    if (settings.mute) return;
    var ctx = ensureAudio();
    if (!ctx || !audio.master) return;
    state.fx.fanfare += 1;
    try {
      var notes = big ? [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5, 1318.5] : [523.25, 659.25, 783.99, 1046.5];
      var t0 = ctx.currentTime + 0.32; // after the catch splash
      notes.forEach(function (fq, i) {
        var t = t0 + i * 0.11;
        var len = i === notes.length - 1 ? 0.45 : 0.16;
        var osc = ctx.createOscillator();
        var g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(fq, t);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.35, t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t + len);
        osc.connect(g); g.connect(audio.master);
        osc.start(t); osc.stop(t + len + 0.02);
        trackSource(osc);
      });
    } catch (e) { /* audio is optional */ }
  }
  function celebrate(big) {
    state.fx.celebrate += 1;
    playConfetti(big);
    playFanfare(big);
  }

  function playCatchEffects() {
    playRipple();
    playCatchSound();
  }

  /* ======================= confirm dialog ======================= */
  var dialogAction = null;
  var dialogReturnFocus = null;
  function openConfirm(title, desc, okLabel, action, opener) {
    if (isActive() && state.phase !== 'paused') pause(true);
    dialogAction = action;
    dialogReturnFocus = opener || document.activeElement;
    el.dialogTitle.textContent = title;
    el.dialogDesc.textContent = desc;
    el.dialogOk.textContent = okLabel;
    try { el.dialog.showModal(); } catch (e) { el.dialog.setAttribute('open', ''); }
    el.dialogCancel.focus();
  }
  function closeConfirm(ok) {
    var action = dialogAction;
    dialogAction = null;
    if (el.dialog.open) el.dialog.close();
    if (ok && action) action();
  }

  /* ======================= input ======================= */
  var spaceHandled = false;       // a Space press the game consumed (keydown..keyup)
  var suppressKeyClick = false;   // swallow a synthetic click from that same Space press

  function isTypingTarget(t) {
    return !!(t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]'));
  }
  function isSpace(e) { return e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar'; }

  function onKeyDown(e) {
    if (el.dialog.open) return;               // dialog handles its own keys
    suppressKeyClick = false;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target;
    if (isTypingTarget(t)) return;
    if (isSpace(e)) {
      // Round just ended: swallow Space so a press meant for 챔질 cannot hit a focused button
      // (e.g. 다시 하기) and wipe the result. After the guard, a deliberately focused button works normally.
      if ((state.phase === 'success' || state.phase === 'fail') &&
          (inEndGuard() || !(t && t.closest && t.closest('button, a, summary, [tabindex]')) || t === el.hookBtn)) {
        e.preventDefault();
        spaceHandled = true;
        return;
      }
      var onHook = t === el.hookBtn;
      var onOtherControl = !onHook && t && t.closest && t.closest('button, a, summary, [tabindex]');
      // during a round Space always means 챔질; otherwise let other focused controls keep native Space
      if (isActive() || onHook || !onOtherControl) {
        e.preventDefault();
        spaceHandled = true;
        if (!e.repeat) { ensureAudio(); hookAttempt(); render(); }
      }
      return;
    }
    if (e.code === 'KeyP' || e.key === 'p' || e.key === 'P' || e.key === 'ㅔ') {
      if (e.repeat) return;
      if (isActive()) { e.preventDefault(); togglePause(); }
    }
  }
  function onKeyUp(e) {
    if (isSpace(e) && spaceHandled) {
      spaceHandled = false;
      suppressKeyClick = true;  // cleared by the next keydown/pointerdown or consumed below
      e.preventDefault();
    }
  }

  // Touch/mouse: the attempt fires on pointerdown (fast, one per press). The click that follows the
  // same press (detail >= 1) is swallowed, so one tap = exactly one attempt. Keyboard / assistive-tech
  // clicks (detail 0, no pointerdown) still go through onHookClick.
  var lastPointerHookAt = -Infinity;
  var POINTER_CLICK_WINDOW_MS = 1500;

  function pointerAttempt() {
    lastPointerHookAt = performance.now();
    ensureAudio();
    hookAttempt();
    render();
  }
  function isPrimaryPointer(e) {
    return e.isPrimary !== false && !(e.pointerType === 'mouse' && e.button !== 0);
  }
  function onHookPointerDown(e) {
    if (!isPrimaryPointer(e)) return;
    pointerAttempt();
  }
  function onScenePointerDown(e) {
    if (!isPrimaryPointer(e)) return;
    var t = e.target;
    if (t && t.closest && t.closest('button, a')) return; // e.g. 다시 하기 on the result card
    if (el.dialog.open) return;
    e.preventDefault(); // no text selection / focus change / emulated mouse events
    pointerAttempt();
  }

  function onHookClick(e) {
    if (e.detail === 0 && (suppressKeyClick || spaceHandled)) { suppressKeyClick = false; return; }
    if (e.detail > 0 && performance.now() - lastPointerHookAt < POINTER_CLICK_WINDOW_MS) return; // already handled on pointerdown
    ensureAudio();
    hookAttempt();
    render();
  }

  // 다시 하기 on the result card sits inside the tap area, so it ignores every input during the
  // post-round guard (a late 챔질 tap/click/Space must never wipe the result).
  function onOverlayRestart(e) {
    if (state.phase !== 'success' && state.phase !== 'fail') return;
    if (inEndGuard()) return;
    if (e && e.detail === 0 && suppressKeyClick) { suppressKeyClick = false; return; }
    resetRound();
    announce('새 판을 준비했습니다. 버전과 난이도를 고르고 ‘낚시 시작’을 누르세요.');
    render();
    el.startBtn.focus();
  }

  /* ---------- tabs (WAI-ARIA tabs, automatic activation) ---------- */
  function selectTab(tab, focus) {
    el.tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      var panel = document.getElementById(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = !on;
    });
    if (focus) tab.focus();
  }
  function onTabKeyDown(e) {
    var i = el.tabs.indexOf(e.currentTarget);
    var n = el.tabs.length;
    var next = -1;
    if (e.key === 'ArrowRight' || e.key === 'Right') next = (i + 1) % n;
    else if (e.key === 'ArrowLeft' || e.key === 'Left') next = (i - 1 + n) % n;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    if (next < 0) return;
    e.preventDefault();
    selectTab(el.tabs[next], true);
  }

  function onStartClick(e) {
    // keyboard-generated click (Enter/Space) right after a round ended: ignore, keep the result visible
    if (e && e.detail === 0 && (state.phase === 'success' || state.phase === 'fail') && inEndGuard()) return;
    if (e && e.detail === 0 && suppressKeyClick) { suppressKeyClick = false; return; }
    if (state.phase === 'waiting' || state.phase === 'biting' || state.phase === 'resolving') return; // hidden mid-round
    if (state.phase === 'ready' && !(settings.judge === 1 || settings.judge === 0.5)) {
      announce('난이도를 먼저 골라 주세요.');
      render();
      el.judge10.focus();
      return;
    }
    ensureAudio();
    if (state.phase === 'ready') {
      startRound();
      render();
      el.hookBtn.focus({ preventScroll: true }); // so Space/Enter keep meaning 챔질, never 다시 하기
      bringGameIntoView();
      return;
    }
    resetRound();
    announce('새 판을 준비했습니다. 버전과 난이도를 고르고 ‘낚시 시작’을 누르세요.');
    render();
  }

  // Small screens: 낚시 시작 can sit below the fold. When a round starts, jump (no smooth motion) so the
  // status bar, scene and 챔질 are on screen; nothing moves afterwards during the round.
  function bringGameIntoView() {
    var bar = document.querySelector('.statusbar');
    if (!bar) return;
    var sr = el.sceneWrap.getBoundingClientRect();
    var hr = el.hookBtn.getBoundingClientRect();
    if (sr.top >= 0 && hr.bottom <= window.innerHeight) return;
    var top = Math.max(0, window.scrollY + bar.getBoundingClientRect().top - 12);
    try { window.scrollTo(0, top); } catch (e) { /* ignore */ }
  }

  function onVersionClick(e) {
    var btn = e.currentTarget;
    if (isActive() || btn.getAttribute('aria-disabled') === 'true') return;
    var v = btn.getAttribute('data-version');
    if (!VERSIONS[v] || v === state.version) return;
    state.version = v;
    if (state.phase !== 'ready') resetRound();
    saveSettings();
    announce(VERSIONS[v].label + '을 골랐습니다.');
    render();
  }

  function onJudgeClick(e) {
    var btn = e.currentTarget;
    if (isActive() || btn.getAttribute('aria-disabled') === 'true') return;
    var j = Number(btn.getAttribute('data-judge'));
    if (j !== 1 && j !== 0.5) return;
    settings.judge = j;
    state.judgeMs = j * 1000;
    announce('난이도: ' + (j === 1 ? '여유롭게 1.0초' : '빠르게 0.5초') + '를 골랐습니다.');
    render();
    renderRecords();
  }

  function onMuteClick() {
    settings.mute = !settings.mute;
    if (settings.mute) stopAllSounds();
    saveSettings();
    render();
  }

  function onMotionClick() {
    settings.reduced = !settings.reduced;
    if (settings.reduced) { stopRipple(); stopCelebration(); }
    saveSettings();
    render();
  }

  function onPauseClick() {
    if (el.pauseBtn.getAttribute('aria-disabled') === 'true') return;
    togglePause();
  }

  function onCopyClick() {
    var tsv = recordsTsv();
    el.copyFallback.hidden = true;
    var fallback = function () {
      el.copyText.value = tsv;
      el.copyFallback.hidden = false;
      el.copyText.focus();
      el.copyText.select();
      setText(el.copyStatus, '직접 복사해 주세요.');
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(tsv).then(function () {
          setText(el.copyStatus, '표를 복사했습니다.');
        }, fallback);
      } else {
        fallback();
      }
    } catch (e) { fallback(); }
  }

  function onRecordsClear(e) {
    openConfirm('판 기록표를 지울까요?', '모든 판 기록이 지워지고 되돌릴 수 없습니다. 도감은 그대로 남습니다.', '기록 지우기',
      function () {
        data.records = [];
        saveData();
        renderRecords();
        setText(el.settingsStatus, '판 기록표를 지웠어요.');
      }, e.currentTarget);
  }
  function onDexClear(e) {
    openConfirm('도감을 초기화할까요?', '민물판과 바다판 도감이 모두 지워지고 되돌릴 수 없습니다. 판 기록표는 그대로 남습니다.', '도감 초기화',
      function () {
        data.dex = { fresh: {}, sea: {} };
        state.newIds = {};
        saveData();
        announce('도감을 초기화했습니다.');
        setText(el.settingsStatus, '도감을 초기화했어요.');
        render();
      }, e.currentTarget);
  }

  function onVisibility() {
    if (document.visibilityState === 'hidden') pause(true);
  }
  function onBlur() { pause(true); }

  function registerListeners() {
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('pointerdown', function () { suppressKeyClick = false; }, true);
    el.hookBtn.addEventListener('click', onHookClick);
    el.hookBtn.addEventListener('pointerdown', onHookPointerDown);
    el.sceneWrap.addEventListener('pointerdown', onScenePointerDown);
    el.overlayRestart.addEventListener('click', onOverlayRestart);
    el.tabs.forEach(function (t) {
      t.addEventListener('click', function () { selectTab(t, false); });
      t.addEventListener('keydown', onTabKeyDown);
    });
    el.startBtn.addEventListener('click', onStartClick);
    el.pauseBtn.addEventListener('click', onPauseClick);
    el.verFresh.addEventListener('click', onVersionClick);
    el.verSea.addEventListener('click', onVersionClick);
    el.judge10.addEventListener('click', onJudgeClick);
    el.judge05.addEventListener('click', onJudgeClick);
    el.muteBtn.addEventListener('click', onMuteClick);
    el.motionBtn.addEventListener('click', onMotionClick);
    el.copyBtn.addEventListener('click', onCopyClick);
    el.recordsClear.addEventListener('click', onRecordsClear);
    el.dexClear.addEventListener('click', onDexClear);
    el.noticeClose.addEventListener('click', function () { el.notice.hidden = true; el.hookBtn.focus(); });
    el.dialogOk.addEventListener('click', function () { closeConfirm(true); });
    el.dialogCancel.addEventListener('click', function () { closeConfirm(false); });
    el.dialog.addEventListener('close', function () {
      dialogAction = null;
      var f = dialogReturnFocus;
      dialogReturnFocus = null;
      if (f && typeof f.focus === 'function' && document.contains(f)) f.focus();
    });
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
  }

  /* ======================= startup ======================= */
  var noticeExtra = '';
  function showStorageNotice() {
    if (!el || !el.notice) return;
    var parts = [];
    if (storageUnavailable) parts.push('브라우저 저장소를 사용할 수 없어 기록이 저장되지 않습니다.');
    else if (loaded.corrupted) parts.push(loaded.partial
      ? '저장된 기록이 손상되어 초기화했습니다. (CLEAR 횟수만 0으로 바꾸고 도감·판 기록표는 그대로 두었어요.)'
      : '저장된 기록이 손상되어 초기화했습니다.');
    if (noticeExtra) parts.push(noticeExtra);
    if (!parts.length) parts.push('저장된 기록이 손상되어 초기화했습니다.');
    el.noticeText.textContent = parts.join(' ');
    el.notice.hidden = false;
  }
  if (loaded.corrupted) saveData(); // replace the broken value (defaults, or valid parts with clearCount 0)
  // both 도감 already full on load (e.g. reload in the middle of a CLEAR round) -> apply CLEAR now and say so
  if (isDexComplete('fresh') && isDexComplete('sea')) {
    applyClear();
    noticeExtra = 'CLEAR가 반영되어 도감이 새로 시작됐어요.';
  }
  if (loaded.corrupted || noticeExtra) showStorageNotice();
  if (storageUnavailable) showStorageNotice();
  // Float character art (assets/ui). Until it loads (or if it is missing) the drawn float is shown.
  function checkFloatArt() {
    var pending = 2, ok = true;
    ['assets/ui/float.svg', 'assets/ui/float-bite.svg'].forEach(function (src) {
      var img = new Image();
      img.onload = function () { if (--pending === 0 && ok) el.game.classList.add('has-float-art'); };
      img.onerror = function () { ok = false; pending--; };
      img.src = src;
    });
  }
  checkFloatArt();
  registerListeners();
  render();
  renderRecords();
  window.requestAnimationFrame(frame);

  // Minimal read-only snapshot for automated tests; only when the URL asks for it.
  try {
    if (/[?&]sonmat-test(=|&|$)/.test(window.location.search)) {
      window.__sonmatTest = Object.freeze({
        snapshot: function () {
          return {
            phase: state.phase, pausedFrom: state.pausedFrom, bait: state.bait, fish: state.fish,
            miss: state.miss, early: state.early, late: state.late,
            waitLeft: state.waitLeft, judgeLeft: state.judgeLeft, resolveLeft: state.resolveLeft,
            playMs: state.playMs, version: state.version, judge: settings.judge,
            clearCount: data.clearCount, pendingClear: state.pendingClear,
            celebrations: state.fx.celebrate, fanfares: state.fx.fanfare,
            confetti: el.confetti.children.length
          };
        }
      });
    }
  } catch (e) { /* ignore */ }
})();

/**
 * Lottie ステータス表示（改善⑭：lottie-web の導入）
 *
 * 役割：拡張翻訳の「処理中」と「完了」を、ステータスチップの文面変化に連動して
 * 小さい Lottie アニメーションで示す。
 * - 「拡張翻訳中…」の間：金色のスピナー（ループ）
 * - 「拡張翻訳を表示中」へ移った直後：緑のチェックを1回だけ描いて消える
 *
 * 設計上の割り切り：
 * - main.js には一切手を入れない。#status-chip の textContent を
 *   MutationObserver で監視するだけなので、既存フローへの影響がない。
 * - lottie-web は CDN 読み込み。届かない環境（オフライン等）では
 *   window.lottie が無いことを検出して静かに無効化する（表示は従来どおり）。
 * - アニメーションは外部 JSON を置かず、このファイル内の animationData
 *   （単純な図形のみ）で完結させる。
 */
(function () {
  'use strict';

  var GOLD = [0.824, 0.6, 0.133, 1];   // #d29922（実アプリのアクセント）
  var GREEN = [0.137, 0.525, 0.212, 1]; // #238636

  function stroke(color, width) {
    return { ty: 'st', c: { a: 0, k: color }, o: { a: 0, k: 100 }, w: { a: 0, k: width }, lc: 2, lj: 2 };
  }
  function groupTransform() {
    return {
      ty: 'tr',
      p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] },
      s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 },
    };
  }
  function layerBase(op, extraKs) {
    var ks = {
      o: { a: 0, k: 100 },
      r: { a: 0, k: 0 },
      p: { a: 0, k: [50, 50, 0] },
      a: { a: 0, k: [50, 50, 0] },
      s: { a: 0, k: [100, 100, 100] },
    };
    if (extraKs) { for (var k in extraKs) { ks[k] = extraKs[k]; } }
    return { ty: 4, ip: 0, op: op, st: 0, bm: 0, ks: ks, shapes: [] };
  }

  // スピナー：円弧（70%）が1秒で1回転
  var spinnerLayer = layerBase(30, {
    r: {
      a: 1,
      k: [
        { i: { x: [0.83], y: [0.83] }, o: { x: [0.17], y: [0.17] }, t: 0, s: [0] },
        { t: 30, s: [360] },
      ],
    },
  });
  spinnerLayer.shapes = [{
    ty: 'gr', nm: 'arc',
    it: [
      { ty: 'el', p: { a: 0, k: [50, 50] }, s: { a: 0, k: [66, 66] } },
      { ty: 'tm', s: { a: 0, k: 0 }, e: { a: 0, k: 70 }, o: { a: 0, k: 0 }, m: 1 },
      stroke(GOLD, 9),
      groupTransform(),
    ],
  }];
  var SPINNER = { v: '5.7.4', fr: 30, ip: 0, op: 30, w: 100, h: 100, layers: [spinnerLayer] };

  // 成功：円が描かれ、続いてチェックが描かれる（45フレーム＝1.5秒、1回のみ）
  function drawAnim(t0, t1) {
    return {
      a: 1,
      k: [
        { i: { x: [0.65], y: [1] }, o: { x: [0.35], y: [0] }, t: t0, s: [0] },
        { t: t1, s: [100] },
      ],
    };
  }
  var circleLayer = layerBase(45);
  circleLayer.shapes = [{
    ty: 'gr', nm: 'circle',
    it: [
      { ty: 'el', p: { a: 0, k: [50, 50] }, s: { a: 0, k: [66, 66] } },
      { ty: 'tm', s: { a: 0, k: 0 }, e: drawAnim(0, 18), o: { a: 0, k: 0 }, m: 1 },
      stroke(GREEN, 7),
      groupTransform(),
    ],
  }];
  var checkLayer = layerBase(45);
  checkLayer.shapes = [{
    ty: 'gr', nm: 'check',
    it: [
      {
        ty: 'sh',
        ks: {
          a: 0,
          k: {
            i: [[0, 0], [0, 0], [0, 0]], o: [[0, 0], [0, 0], [0, 0]],
            v: [[33, 52], [45, 64], [68, 39]], c: false,
          },
        },
      },
      { ty: 'tm', s: { a: 0, k: 0 }, e: drawAnim(14, 30), o: { a: 0, k: 0 }, m: 1 },
      stroke(GREEN, 9),
      groupTransform(),
    ],
  }];
  var SUCCESS = { v: '5.7.4', fr: 30, ip: 0, op: 45, w: 100, h: 100, layers: [circleLayer, checkLayer] };

  function init() {
    var box = document.getElementById('lottie-status');
    var chip = document.getElementById('status-chip');
    if (!box || !chip || typeof window.lottie === 'undefined') { return; }

    var anim = null;
    var mode = null; // 'spinner' | 'success' | null
    var hideTimer = null;

    function destroyAnim() {
      if (anim) { try { anim.destroy(); } catch (e) { /* noop */ } anim = null; }
    }
    function hide() {
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      destroyAnim();
      mode = null;
      box.classList.add('hidden');
    }
    function show(data, loop, nextMode) {
      destroyAnim();
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      box.classList.remove('hidden');
      mode = nextMode;
      try {
        anim = window.lottie.loadAnimation({
          container: box, renderer: 'svg', loop: !!loop, autoplay: true, animationData: data,
        });
      } catch (e) {
        anim = null;
        mode = null;
        box.classList.add('hidden');
      }
    }
    function onChipText() {
      var text = chip.textContent || '';
      if (text.indexOf('拡張翻訳中') !== -1) {
        if (mode !== 'spinner') { show(SPINNER, true, 'spinner'); }
      } else if (text.indexOf('拡張翻訳を表示中') !== -1) {
        if (mode === 'spinner') {
          show(SUCCESS, false, 'success');
          hideTimer = setTimeout(hide, 1700);
        }
      } else if (mode) {
        hide();
      }
    }
    new MutationObserver(onChipText).observe(chip, { childList: true, characterData: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

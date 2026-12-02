/**
 * main.js ― 拡張翻訳 - CultureLens（MVP）
 * 入力: カメラ映像 + マイク音声（Web Speech API / 手入力フォールバック）
 * 処理: engine/translate-engine.js（Gemini マルチモーダル拡張翻訳）
 * 出力: 字幕 + Three.js 空間タグピン
 */
import * as THREE from 'three';
import { extendedTranslate, getApiKey, setApiKey, hasApiKey, MOCK_RESULT } from './engine/translate-engine.js?v=20261126-1';

const $ = (id) => document.getElementById(id);
const video = $('camera');
let stream = null;
// 写真カード（D5）のカメラ状態：off / starting / on / denied / failed
let cameraState = 'off';

/* ---------- カメラ ---------- */
async function startCamera() {
  cameraState = 'starting';
  renderPhotoCard();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    video.srcObject = stream;
    $('status-chip').textContent = tr('status_camera_on');
    $('btn-record').disabled = false;
    $('btn-translate').disabled = false;
    $('btn-shutter').disabled = false;
    applyResultVisibility();
    startQrScan();
    cameraState = 'on';
  } catch (e) {
    // 生のエラー文は利用者に見せず、開発用にコンソールへ残す（原因と直し方は写真カードのキャプション）
    console.warn('camera start failed:', e && e.name, e && e.message);
    $('status-chip').textContent = tr('status_camera_failed');
    // 原因で案内を分ける（許可が無い／それ以外）。写真カードのキャプションに出す
    cameraState = (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) ? 'denied' : 'failed';
  }
  updateCameraButton();
  renderPhotoCard();
}

/* ---------- カメラ ON/OFF トグル ----------
   OFFにしても翻訳結果（字幕・タグカード・ギャップ／フック・見比べ）は
   そのまま読める。止めるのは映像と空間タグとトラッキングだけ。 */
function stopCamera() {
  if (recognition) { recognition.stop(); }
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  video.srcObject = null;
  stopQrScan();
  stopTracking(true);
  tagGroup.visible = false;
  $('btn-record').disabled = true;
  $('btn-translate').disabled = true;
  $('btn-shutter').disabled = true;
  $('status-chip').textContent = tr('status_camera_off');
  cameraState = 'off';
  updateCameraButton();
  renderPhotoCard();
}
function toggleCamera() {
  if (stream) stopCamera();
  else startCamera();
}
// ピクトグラム（DESIGN.md 4.2）: UI の絵文字の代わり。<symbol id="p-*"> を参照する。読み上げは隣の文字で伝えるので aria-hidden
function pict(name) { return '<svg class="pict" aria-hidden="true" focusable="false"><use href="#' + name + '"/></svg>'; }
function setPictLabel(el, name, text) { el.innerHTML = pict(name) + escapeHtml(text); }
function updateCameraButton() {
  // 表示は「押すとどうなるか」：カメラON中は「OFF」、停止中は「ON」。カメラ ON の間はピクトグラムの右上の点が金（.off の有無で CSS が切り替える）
  setPictLabel($('btn-camera'), 'p-camera-on', stream ? 'OFF' : 'ON');
  $('btn-camera').classList.toggle('off', !stream);
  renderControlsTexts();
}
// 操作パネルの見出しと、カメラ OFF で使えない操作の理由（R17）。パネルは日本語固定の部品を含むため
// lang="ja" が付いている。ここで出す文は表示言語なので、要素ごとに lang を表示言語に合わせる
function renderControlsTexts() {
  const lang = DOC_LANG[resultLang] || 'en';
  $('controls-title').textContent = tr('controls_title');
  $('controls-title').lang = lang;
  $('controls-hint').textContent = tr('controls_hint_camera');
  $('controls-hint').lang = lang;
  $('controls-hint').classList.toggle('hidden', !!stream);
}

function captureFrame() {
  const c = document.createElement('canvas');
  const scale = Math.min(1, 960 / (video.videoWidth || 960));
  c.width = (video.videoWidth || 960) * scale;
  c.height = (video.videoHeight || 720) * scale;
  c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
  const dataUrl = c.toDataURL('image/jpeg', 0.72);
  return { mimeType: 'image/jpeg', data: dataUrl.split(',')[1], bytes: Math.floor(dataUrl.length * 0.75) };
}

/* ---------- 写真モード（静止画の拡張翻訳） ----------
   カメラを向け続けるのが難しい場面向けに、撮った写真／端末内の写真を
   静止画のまま拡張翻訳する。翻訳パイプラインと結果表示はライブと共通で、
   ラベルは静止画に対して1回だけ配置する（NCC追跡はライブ専用のまま）。
   履歴はセッション内のみ（localStorage には画像を保存しない）。 */
let photoMode = false;
let currentPhoto = null; // { dataUrl, frame }
const photoHistory = []; // 新しい順

function showPhoto(entry) {
  currentPhoto = entry;
  photoMode = true;
  stopTracking(true);
  const img = $('photo');
  img.src = entry.dataUrl;
  img.classList.remove('hidden');
  video.classList.add('hidden'); // 映像は隠すがストリームは生かし、撮り直しを速くする
  $('photo-bar').classList.remove('hidden');
  $('status-chip').textContent = '写真を表示中';
  renderPhotoThumbs();
}

function exitPhoto() {
  photoMode = false;
  currentPhoto = null;
  $('photo').classList.add('hidden');
  $('photo').removeAttribute('src');
  video.classList.remove('hidden');
  $('photo-bar').classList.add('hidden');
  $('status-chip').textContent = stream ? 'カメラ起動中（背面）' : 'カメラ未起動';
  renderPhotoThumbs();
}

function addPhotoHistory(entry) {
  photoHistory.unshift(entry);
  if (photoHistory.length > 20) photoHistory.length = 20;
  $('photo-history').classList.remove('hidden');
  renderPhotoThumbs();
}

function renderPhotoThumbs() {
  const box = $('photo-thumbs');
  box.innerHTML = '';
  for (const entry of photoHistory) {
    const t = document.createElement('img');
    t.src = entry.dataUrl;
    t.alt = '撮った写真';
    if (entry === currentPhoto) t.className = 'active';
    t.addEventListener('click', () => showPhoto(entry));
    box.appendChild(t);
  }
}

function takePhoto() {
  if (!stream) return;
  const frame = captureFrame();
  const entry = { dataUrl: `data:${frame.mimeType};base64,${frame.data}`, frame };
  addPhotoHistory(entry);
  showPhoto(entry);
}

function loadPhotoFile(file) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 1280 / (img.naturalWidth || 1280));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    const dataUrl = c.toDataURL('image/jpeg', 0.85);
    const frame = { mimeType: 'image/jpeg', data: dataUrl.split(',')[1], bytes: Math.floor(dataUrl.length * 0.75) };
    const entry = { dataUrl, frame };
    addPhotoHistory(entry);
    showPhoto(entry);
  };
  img.onerror = () => { URL.revokeObjectURL(url); $('status-chip').textContent = '写真を読み込めませんでした'; };
  img.src = url;
}

// 静止画は object-fit: contain で全体表示されるため、写真内の座標(0〜1)を
// ステージ内の表示矩形に合わせて変換する（レターボックス分の補正）
function photoStageTransform() {
  const img = $('photo');
  const stage = $('stage');
  const W = stage.clientWidth || 1, H = stage.clientHeight || 1;
  const iw = img.naturalWidth || W, ih = img.naturalHeight || H;
  const s = Math.min(W / iw, H / ih);
  const dw = iw * s, dh = ih * s, ox = (W - dw) / 2, oy = (H - dh) / 2;
  return (u, v) => ({ fx: (ox + u * dw) / W, fy: (oy + v * dh) / H });
}

/* ---------- 音声入力（語り手の声） ---------- */
let recognition = null;
function toggleRecord() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { alert('このブラウザは音声認識に未対応です。下のテキスト欄に手入力してください。'); return; }
  if (recognition) { recognition.stop(); return; }
  recognition = new SR();
  recognition.lang = 'ja-JP';
  recognition.interimResults = true;
  recognition.continuous = true;
  let base = $('transcript').value;
  recognition.onresult = (ev) => {
    let text = '';
    for (const r of ev.results) text += r[0].transcript;
    $('transcript').value = base + text;
  };
  recognition.onend = () => { recognition = null; setPictLabel($('btn-record'), 'p-mic', '語る（音声入力）'); $('btn-record').classList.remove('recording'); };
  recognition.onerror = () => { recognition = null; };
  recognition.start();
  // 録音中はマイクの右上の点を金に（DESIGN.md 4.2。⏹ の形は無いため文字は「停止」だけ）
  setPictLabel($('btn-record'), 'p-mic', '停止');
  $('btn-record').classList.add('recording');
}

/* ---------- Three.js 空間タグ ---------- */
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
const scene = new THREE.Scene();
const cam3d = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
cam3d.position.z = 5;
// ジャイロ追従用：カメラ位置（0,0,5）を支点にタグ全体を回すためのグループ
const gyroGroup = new THREE.Group();
gyroGroup.position.set(0, 0, 5);
scene.add(gyroGroup);
let tagGroup = new THREE.Group();
tagGroup.position.z = -5;
gyroGroup.add(tagGroup);
let placedTags = []; // 配置済みタグ（言語切替時にラベルを描き直すために保持）

function resizeGL() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  cam3d.aspect = w / h;
  cam3d.updateProjectionMatrix();
}
new ResizeObserver(resizeGL).observe(canvas);

function makeLabelTexture(title, idx) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(10,12,16,0.82)';
  g.beginPath(); g.roundRect(4, 14, 504, 100, 22); g.fill();
  g.fillStyle = '#d29922';
  g.beginPath(); g.arc(52, 64, 26, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#111'; g.font = 'bold 40px sans-serif'; g.textAlign = 'center';
  g.fillText(String(idx + 1), 52, 79);
  g.fillStyle = '#fff'; g.font = 'bold 30px sans-serif'; g.textAlign = 'left';
  const t = title.length > 22 ? title.slice(0, 22) + '…' : title;
  g.fillText(t, 92, 76);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function placeTags(tags) {
  stopTracking(false);
  gyroGroup.remove(tagGroup);
  tagGroup = new THREE.Group();
  tagGroup.position.z = -5;
  // 画面の横方向の可視範囲（ラベルのはみ出し防止に使う）
  const halfH = 5 * Math.tan(THREE.MathUtils.degToRad(cam3d.fov / 2));
  const halfW = halfH * cam3d.aspect;
  const placed = [];
  // 写真モードでは静止画の表示矩形に合わせて座標を補正する（ライブは恒等変換）
  const toStage = photoMode ? photoStageTransform() : (u, v) => ({ fx: u, fy: v });
  tags.forEach((tag, i) => {
    // AIが返した画像内座標(0〜1)を NDC 経由で空間にピン留めする（固定カメラ近似）
    const { fx, fy } = toStage(tag.x, tag.y);
    const ax = (fx - 0.5) * 4.6;
    const ay = (0.5 - fy) * 3.4;
    const anchor = new THREE.Group();
    anchor.position.set(ax, ay, 0);

    // 実物の位置を示す小さなアンカードット（実物を覆わない）
    const halo = new THREE.Mesh(
      new THREE.CircleGeometry(0.085, 24),
      new THREE.MeshBasicMaterial({ color: 0xd29922, transparent: true, opacity: 0.35 })
    );
    const dot = new THREE.Mesh(
      new THREE.CircleGeometry(0.045, 24),
      new THREE.MeshBasicMaterial({ color: 0xd29922, transparent: true, opacity: 0.95 })
    );
    anchor.add(halo, dot);

    // ラベルはコンパクトにし、実物の上部に浮かせてリーダーラインで結ぶ
    // 横方向はラベル全体が画面内に収まるようずらし、ラインを斜めにしてアンカーと結ぶ
    const labelDy = Math.max(0.3, Math.min(0.52, 1.95 - ay));
    const labelX = THREE.MathUtils.clamp(ax, -(halfW - 0.85), halfW - 0.85) - ax;
    const floatGroup = new THREE.Group();
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(1.55, 0.39),
      new THREE.MeshBasicMaterial({ map: makeLabelTexture(tagTitle(tag), i), transparent: true })
    );
    label.position.set(labelX, labelDy, 0);
    const lineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0.07, 0),
      new THREE.Vector3(labelX, Math.max(0.09, labelDy - 0.21), 0),
    ]);
    const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xd29922, transparent: true, opacity: 0.8 }));
    floatGroup.add(line, label);
    floatGroup.userData.phase = i * 1.3;
    anchor.userData.floatGroup = floatGroup;
    anchor.add(floatGroup);

    tagGroup.add(anchor);
    placed.push({ anchor, label, line, labelX, lineTopY: Math.max(0.09, labelDy - 0.21), u: fx, v: fy, tag, idx: i });
  });
  gyroGroup.add(tagGroup);
  placedTags = placed;
  // 写真モードではラベルを1回配置するだけ（NCC追跡はライブ専用）
  if (photoMode) stopTracking(true);
  else initTrackers(placed);
}

/* ---------- 視覚トラッキング（テンプレートマッチング） ----------
   撮影フレームから各タグ位置の画像パッチを切り出し、現在の映像の中で
   正規化相関（NCC）が最大の位置を定期的に探してアンカーを追従させる。
   回転だけでなく移動にも追従する。見失いが続くタグはいったん隠すが、
   低頻度の全画面スキャンで再検出を続け、見つけたら再表示する。
   処理負荷が高い状態が続いたら追従を止めて全ラベルを隠す（発熱・重さ対策）。 */
const TRACK_W = 192;          // 追跡用の作業解像度（横px）
const TRACK_INTERVAL = 100;   // 追跡間隔(ms)
const TRACK_ACCEPT = 0.55;    // これ未満の相関は「見失い」
const TRACK_REACQUIRE = 0.65; // 再検出のしきい値（誤って別物に復活しないよう通常より厳しめ）
const TRACK_LOST_LIMIT = 10;  // 見失いが続いたらそのタグを隠す（約1秒分）
const TRACK_SLOW_LIMIT = 70;  // 1tickの平均処理時間(ms)がこれを超え続けたら全停止
const trackCanvas = document.createElement('canvas');
const trackCtx = trackCanvas.getContext('2d', { willReadFrequently: true });
let captureGray = null; // 撮影時点のグレースケールフレーム {data,w,h}
let trackers = [];
let trackTimer = null;
let trackCostEma = 0;
let tickCount = 0;
let reacquireIdx = 0;
let allLostShown = false;

function grabGray() {
  if (!video.videoWidth) return null;
  const w = TRACK_W;
  const h = Math.max(1, Math.round(TRACK_W * video.videoHeight / video.videoWidth));
  if (trackCanvas.width !== w || trackCanvas.height !== h) { trackCanvas.width = w; trackCanvas.height = h; }
  trackCtx.drawImage(video, 0, 0, w, h);
  const px = trackCtx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < px.length; i += 4, j++) {
    gray[j] = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
  }
  return { data: gray, w, h };
}

function makeTemplate(frame, u, v) {
  const cx = Math.round(u * frame.w), cy = Math.round(v * frame.h);
  const half = 15;
  const x0 = Math.max(0, cx - half), y0 = Math.max(0, cy - half);
  const x1 = Math.min(frame.w, cx + half), y1 = Math.min(frame.h, cy + half);
  const tw = x1 - x0, th = y1 - y0;
  if (tw < 12 || th < 12) return null;
  // テンプレートは2pxおきにサンプルして軽量化（統計はすべてこの点集合で一貫させる）
  const pts = [];
  let sum = 0, sum2 = 0;
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const val = frame.data[y * frame.w + x];
      pts.push({ dx: x - x0, dy: y - y0, v: val });
      sum += val; sum2 += val * val;
    }
  }
  const n = pts.length;
  const mean = sum / n;
  const varT = sum2 / n - mean * mean;
  if (varT < 4) return null; // ほぼ無地のパッチは追跡できない
  return { pts, n, mean, varT, tw, th, offX: cx - x0, offY: cy - y0 };
}

function nccAt(frame, tpl, x0, y0) {
  let sumI = 0, sumI2 = 0, cross = 0;
  const d = frame.data, w = frame.w;
  for (let k = 0; k < tpl.pts.length; k++) {
    const p = tpl.pts[k];
    const val = d[(y0 + p.dy) * w + (x0 + p.dx)];
    sumI += val; sumI2 += val * val; cross += val * p.v;
  }
  const n = tpl.n;
  const meanI = sumI / n;
  const varI = sumI2 / n - meanI * meanI;
  if (varI < 1) return -1;
  return (cross / n - meanI * tpl.mean) / Math.sqrt(varI * tpl.varT);
}

function searchTemplate(frame, tr, othersPx) {
  const tpl = tr.tpl;
  const cx = Math.round(tr.u * frame.w), cy = Math.round(tr.v * frame.h);
  const radius = tr.lost > 0 ? 42 : 24; // 見失い中は探索範囲を広げて復帰を狙う
  const baseX = cx - tpl.offX, baseY = cy - tpl.offY;
  // 他タグの現在位置に近い候補は割り引く（似た模様への吸着とラベルの入れ替わりを防ぐ）
  const scoreAt = (x, y) => {
    let s = nccAt(frame, tpl, x, y);
    const px = x + tpl.offX, py = y + tpl.offY;
    for (const o of othersPx) {
      if (Math.abs(px - o.x) < 12 && Math.abs(py - o.y) < 12) { s *= 0.8; break; }
    }
    return s;
  };
  let best = null;
  for (let y = baseY - radius; y <= baseY + radius; y += 2) {
    for (let x = baseX - radius; x <= baseX + radius; x += 2) {
      if (x < 0 || y < 0 || x + tpl.tw > frame.w || y + tpl.th > frame.h) continue;
      const s = scoreAt(x, y);
      if (!best || s > best.score) best = { score: s, x, y };
    }
  }
  if (best) { // 最良点の近傍を1px刻みで微調整
    const bx = best.x, by = best.y;
    for (let y = by - 1; y <= by + 1; y++) {
      for (let x = bx - 1; x <= bx + 1; x++) {
        if (x < 0 || y < 0 || x + tpl.tw > frame.w || y + tpl.th > frame.h) continue;
        const s = scoreAt(x, y);
        if (s > best.score) best = { score: s, x, y };
      }
    }
  }
  if (!best) return null;
  return { score: best.score, u: (best.x + tpl.offX) / frame.w, v: (best.y + tpl.offY) / frame.h, x: best.x, y: best.y };
}

// 一致度が高いときだけ、現在の見た目をテンプレートへ少しずつ反映し、
// 角度や明るさで見た目が徐々に変わっても追従が外れにくくする
function updateTemplate(frame, tr, x0, y0) {
  const tpl = tr.tpl, d = frame.data, w = frame.w;
  let sum = 0, sum2 = 0;
  for (const p of tpl.pts) {
    const cur = d[(y0 + p.dy) * w + (x0 + p.dx)];
    p.v = p.v * 0.9 + cur * 0.1;
    sum += p.v; sum2 += p.v * p.v;
  }
  tpl.mean = sum / tpl.n;
  tpl.varT = Math.max(1, sum2 / tpl.n - tpl.mean * tpl.mean);
}

// 再検出用：フレーム全体からテンプレートを探す（粗く走査→近傍を精密化）
function searchFullFrame(frame, tr) {
  const tpl = tr.tpl;
  const othersPx = trackers
    .filter((t) => t !== tr && t.state === 'active')
    .map((t) => ({ x: t.u * frame.w, y: t.v * frame.h }));
  const scoreAt = (x, y) => {
    let s = nccAt(frame, tpl, x, y);
    const px = x + tpl.offX, py = y + tpl.offY;
    for (const o of othersPx) {
      if (Math.abs(px - o.x) < 12 && Math.abs(py - o.y) < 12) { s *= 0.8; break; }
    }
    return s;
  };
  let best = null;
  for (let y = 0; y + tpl.th <= frame.h; y += 3) {
    for (let x = 0; x + tpl.tw <= frame.w; x += 3) {
      const s = scoreAt(x, y);
      if (!best || s > best.score) best = { score: s, x, y };
    }
  }
  if (!best) return null;
  const bx = best.x, by = best.y;
  for (let y = by - 2; y <= by + 2; y++) {
    for (let x = bx - 2; x <= bx + 2; x++) {
      if (x < 0 || y < 0 || x + tpl.tw > frame.w || y + tpl.th > frame.h) continue;
      const s = scoreAt(x, y);
      if (s > best.score) best = { score: s, x, y };
    }
  }
  return { score: best.score, u: (best.x + tpl.offX) / frame.w, v: (best.y + tpl.offY) / frame.h, x: best.x, y: best.y };
}

function applyAnchorPos(tr) {
  const ax = (tr.u - 0.5) * 4.6;
  const ay = (0.5 - tr.v) * 3.4;
  tr.anchor.position.set(ax, ay, 0);
  // ラベルの横はみ出し防止オフセットも追従に合わせて更新する
  const halfH = 5 * Math.tan(THREE.MathUtils.degToRad(cam3d.fov / 2));
  const halfW = halfH * cam3d.aspect;
  const labelX = THREE.MathUtils.clamp(ax, -(halfW - 0.85), halfW - 0.85) - ax;
  if (Math.abs(labelX - tr.labelX) > 0.02) {
    tr.labelX = labelX;
    tr.label.position.x = labelX;
    tr.line.geometry.setFromPoints([
      new THREE.Vector3(0, 0.07, 0),
      new THREE.Vector3(labelX, tr.lineTopY, 0),
    ]);
  }
}

function trackTick() {
  if (!stream || video.readyState < 2) return;
  tickCount++;
  const hasActive = trackers.some((t) => t.state === 'active');
  const lostList = trackers.filter((t) => t.state === 'lost');
  const scanTick = lostList.length > 0 && tickCount % 8 === 0; // 再検出スキャンは約0.8秒に1回だけ（負荷分散）
  if (!hasActive && !scanTick) return;
  const frame = grabGray();
  if (!frame) return;
  const t0 = performance.now();
  for (const tr of trackers) {
    if (tr.state !== 'active') continue;
    const othersPx = trackers
      .filter((t) => t !== tr && t.state === 'active')
      .map((t) => ({ x: t.u * frame.w, y: t.v * frame.h }));
    const hit = searchTemplate(frame, tr, othersPx);
    if (hit && hit.score >= TRACK_ACCEPT) {
      tr.lost = 0;
      // 適応型平滑化：大きく動いたときは強く追従し、小さなブレだけ抑える（遅れ対策）
      const jump = Math.hypot((hit.u - tr.u) * frame.w, (hit.v - tr.v) * frame.h);
      const alpha = Math.min(0.92, 0.45 + jump / 25);
      tr.u += (hit.u - tr.u) * alpha;
      tr.v += (hit.v - tr.v) * alpha;
      applyAnchorPos(tr);
      if (hit.score >= 0.75) updateTemplate(frame, tr, hit.x, hit.y);
    } else {
      tr.lost++;
      if (tr.lost >= TRACK_LOST_LIMIT) { tr.state = 'lost'; tr.anchor.visible = false; }
    }
  }
  // 再検出：隠れたタグを1つずつ全画面から探し、見つけたら再表示する
  if (scanTick) {
    const tr = lostList[reacquireIdx++ % lostList.length];
    if (tr && tr.state === 'lost') {
      const hit = searchFullFrame(frame, tr);
      if (hit && hit.score >= TRACK_REACQUIRE) {
        tr.state = 'active';
        tr.lost = 0;
        tr.u = hit.u;
        tr.v = hit.v;
        tr.anchor.visible = true;
        applyAnchorPos(tr);
        if (hit.score >= 0.75) updateTemplate(frame, tr, hit.x, hit.y);
        if (!trackers.some((t) => t.state === 'lost')) allLostShown = false;
        if ($('status-chip').textContent.includes('再検出中')) $('status-chip').textContent = '拡張翻訳を表示中';
      }
    }
  }
  const cost = performance.now() - t0;
  trackCostEma = trackCostEma ? trackCostEma * 0.8 + cost * 0.2 : cost;
  if (trackCostEma > TRACK_SLOW_LIMIT) { hideAllTags('負荷軽減のため、ラベルを非表示にしました'); return; }
  if (trackers.length && trackers.every((t) => t.state === 'lost') && !allLostShown) {
    allLostShown = true;
    $('status-chip').textContent = '対象を見失ったためラベルを非表示にしました（再検出中）';
  }
}

function hideAllTags(msg) {
  stopTracking(false);
  tagGroup.children.forEach((a) => { a.visible = false; });
  $('status-chip').textContent = msg;
}

function stopTracking(resetCost) {
  if (trackTimer) { clearInterval(trackTimer); trackTimer = null; }
  trackers = [];
  tickCount = 0;
  reacquireIdx = 0;
  allLostShown = false;
  if (resetCost) trackCostEma = 0;
}

function initTrackers(placed) {
  stopTracking(true);
  if (!captureGray || !stream) return;
  for (const p of placed) {
    const tpl = makeTemplate(captureGray, p.u, p.v);
    if (!tpl) continue;
    trackers.push({ ...p, tpl, lost: 0, state: 'active' });
  }
  if (trackers.length) trackTimer = setInterval(trackTick, TRACK_INTERVAL);
}

function animate(t) {
  requestAnimationFrame(animate);
  tagGroup.children.forEach((a) => {
    const f = a.userData.floatGroup;
    if (f) f.position.y = Math.sin(t / 900 + f.userData.phase) * 0.04;
  });
  renderer.render(scene, cam3d);
}
requestAnimationFrame(animate);
resizeGL();

/* ---------- 拡張翻訳の実行 ---------- */
async function runTranslate() {
  const useDemo = $('chk-demo').checked;
  // B-9 キーレス分離: キー未設定でAI生成が押されたら、モックで誤魔化さず
  // 「AI生成は追加機能」という案内を出す。登録スポットの表示はこの経路を通らない。
  if (!useDemo && !hasApiKey()) { trackAiFailure('key-required'); showAiKeyRequiredGuidance(); return; }
  hideAiFailureGuidance();
  const transcript = $('transcript').value.trim();
  $('btn-translate').disabled = true;
  $('btn-photo-translate').disabled = true;
  $('status-chip').textContent = '拡張翻訳中…';
  let frame = { mimeType: 'image/jpeg', data: '', bytes: 0 };
  captureGray = null;
  if (!useDemo) {
    if (photoMode && currentPhoto) {
      // 写真モード: 選択中の静止画をそのまま翻訳する（追跡用の控えは作らない）
      frame = currentPhoto.frame;
    } else if (stream) {
      frame = captureFrame();
      // 追跡用に、撮影時点の映像を作業解像度グレースケールで控える
      captureGray = grabGray();
    }
  }

  try {
    const result = useDemo ? { ...MOCK_RESULT, source: 'demo' } : await extendedTranslate(frame, transcript, { lang: resultLang });
    hideAiFailureGuidance();
    renderResult(result);
    // 計測（3-3）: AI生成の成功を ai_generate として送る（出所は ai_source で区別）
    trackAiGenerate(result);
    $('status-chip').textContent = '拡張翻訳を表示中';
  } catch (e) {
    // F-30: 生のエラー文は来訪者へ見せない。登録表示には触らず、
    // AI部分だけを丁寧な案内に切り替える（handleAiError に集約）。
    handleAiError(e);
  } finally {
    $('btn-translate').disabled = false;
    $('btn-photo-translate').disabled = false;
  }
}

/* ---------- カメラ画面の翻訳結果 表示/非表示トグル（右上の👁） ---------- */
let resultVisible = true;
let hasResult = false;
function applyResultVisibility() {
  $('subtitle-bar').classList.toggle('hidden', !(resultVisible && hasResult));
  tagGroup.visible = resultVisible;
}
$('btn-toggle-result').onclick = () => {
  resultVisible = !resultVisible;
  $('btn-toggle-result').classList.toggle('off', !resultVisible);
  applyResultVisibility();
};

/* ---------- 施設コンテキスト（B2B: J-44） ----------
   URL（パス形式 /f/… /s/… /t/…、またはクエリ形式 ?f= ?s= ?t=）が施設文脈を
   持つ場合に読み取り、セッション内は保持する（facility-context.js）。
   URLなしの通常起動では null で、従来の動作は一切変わらない。
   パック取得・言語・計測は、この単一の状態を参照する（後続の改修項目）。 */
const facilityContext = window.CultureLensFacility ? window.CultureLensFacility.init() : null;
window.CultureLensContext = facilityContext;
// ?lang= はこのセッション限りの表示言語として優先する。ただし既存の
// localStorage 言語設定（etw_result_lang）は恒久的に上書きしない。
// 2-11で対応言語は en/zh/ko/ja の4つになり、受理と正規化は
// facility-context.js（cleanLang）と i18n.js（normalizeLang）が担う。
const sessionLang = facilityContext && window.CultureLensI18n
  ? window.CultureLensI18n.normalizeLang(facilityContext.lang) : null;

/* ---------- 表示言語の状態（2-11） ----------
   宣言を後段の表示言語セクションより前に置くのは、キーレス案内などの
   初期表示（このファイルの前段で実行される）から参照するため。
   優先順位: ?lang= のセッション上書き → localStorage の保存済み設定 → en。
   保存済み値も正規化し、対応外なら en に倒れる。 */
let resultLang = (window.CultureLensI18n
  ? window.CultureLensI18n.normalizeLang(sessionLang || localStorage.getItem('etw_result_lang'))
  : null) || 'en';
const I18n = window.CultureLensI18n || null;
// html の lang を表示言語に合わせる（漢字の字形を言語ごとに正しく出すため。DESIGN.md 3）。
// 初期表示もここで合わせる。zh は簡体字（zh-Hans）
const DOC_LANG = { en: 'en', ja: 'ja', zh: 'zh-Hans', ko: 'ko' };
function applyDocLang() { document.documentElement.lang = DOC_LANG[resultLang] || 'en'; }
applyDocLang();
// B2B表示面の文面を現在の表示言語で引く（文面の正本は i18n.js）
const tr = (key) => (I18n ? I18n.t(resultLang, key) : key);

/* ---------- キーレス分離（B2B: B-9） ----------
   登録スポットの表示は APIキーに依存しない。AI生成（拡張翻訳）は
   「追加機能」として切り離し、キー未設定ではモックを本物らしく
   見せず、案内を出す。判定は keyless-mode.js に集約する。
   登録コンテンツの供給側（パック取得 2-4／ハイブリッド判定 2-5）は
   renderRegisteredResult() を呼ぶだけでよく、キーの有無を一切
   気にしなくてよい。 */
let hasRegisteredContent = false;
function currentAccess() {
  const demo = $('chk-demo') ? $('chk-demo').checked : false;
  const input = {
    hasApiKey: hasApiKey(),
    demo: demo,
    hasRegisteredContent: hasRegisteredContent,
    hasFacilityContext: !!facilityContext,
  };
  return window.CultureLensKeyless ? window.CultureLensKeyless.resolveAccess(input)
    : { mode: 'keyless-empty', canShowRegistered: hasRegisteredContent, canUseAi: input.hasApiKey, aiIsAddon: true, needsKeyForAi: !input.hasApiKey, showKeylessNotice: !input.hasApiKey };
}
function updateKeylessNotice() {
  const box = $('keyless-notice');
  if (!box) return;
  const a = currentAccess();
  if (!a.showKeylessNotice) { box.classList.add('hidden'); box.textContent = ''; return; }
  box.textContent = tr(facilityContext ? 'keyless_notice_facility' : 'keyless_notice_plain');
  box.classList.remove('hidden');
}
function showAiKeyRequiredGuidance() {
  updateKeylessNotice();
  $('status-chip').textContent = tr(hasRegisteredContent ? 'key_required_status_registered' : 'key_required_status');
}
/* ---------- 障害時の振る舞い（B2B: F-30） ----------
   AI生成が失敗しても、登録コンテンツ（字幕・タグ・カード・実務情報・
   スポット案内）には一切触らない。失敗の影響は専用パネル #ai-failure と
   ステータス表示だけに閉じ込め、生のエラー文は来訪者へ見せない。
   失敗の分類と案内文は ai-failure.js に集約する。再試行は AI生成
   （runTranslate）だけをやり直し、パックの再取得やスポットの再表示は
   しないため、登録表示はそのまま残る。 */
let lastAiFailureKind = null;
function hideAiFailureGuidance() {
  lastAiFailureKind = null;
  const box = $('ai-failure');
  if (box) box.classList.add('hidden');
}
function showAiFailureGuidance(kind) {
  const F = window.CultureLensAiFailure;
  const g = F ? F.guidanceFor(kind, resultLang)
    : { title: 'AI生成を完了できませんでした', text: 'AI生成の途中で問題が発生しました。もう一度お試しください。登録スポットの表示には影響ありません。', showRetry: true };
  lastAiFailureKind = kind;
  $('ai-failure-title').textContent = g.title;
  $('ai-failure-text').textContent = g.text;
  $('btn-ai-retry').classList.toggle('hidden', !g.showRetry);
  $('ai-failure').classList.remove('hidden');
  $('status-chip').textContent = g.title;
}
function handleAiError(err) {
  const F = window.CultureLensAiFailure;
  const kind = F ? F.classifyAiError(err) : 'unknown';
  // 計測（3-3）: 失敗の発生を ai_failure として種別つきで送る。
  // key-required は障害として数えない前提で、種別を分けて送る（設計 §2 #4・§8）。
  // 言語切替での案内の出し直し（showAiFailureGuidance の再描画）では数えないため、
  // 発火点は失敗の集約点であるここに置く
  trackAiFailure(kind);
  // キー未設定は既存のキーレス案内（B-9）に寄せる。再試行しても進まない
  // 種別なので、汎用の失敗パネルではなく設定への案内を出す。
  if (kind === 'key-required') { hideAiFailureGuidance(); showAiKeyRequiredGuidance(); return; }
  showAiFailureGuidance(kind);
}
$('btn-ai-retry').addEventListener('click', () => { hideAiFailureGuidance(); runTranslate(); });

// 登録型コンテンツの表示入口（キー確認を一切しない）
function renderRegisteredResult(r) {
  hasRegisteredContent = true;
  renderResult({ ...r, source: (r && r.source) || 'registered' });
  updateKeylessNotice();
}
window.CultureLensRegistered = { show: renderRegisteredResult };
updateKeylessNotice();

/* ---------- パック連携（2-3〜2-9／2-12／2-14） ----------
   施設コンテキストがある場合、マニフェスト→施設パックの順に読み、
   スポットはハイブリッド判定（pack-loader.js）で表示を決める。
   登録表示はキーに依存しない。取得失敗時はキャッシュで継続する。 */
let currentPack = null;
let currentSpot = null;
/* ---------- プレビュー（4-3、確認フロー C-14） ----------
   事業者の公開前確認だけの例外表示。URLの ?preview=1&ptoken= と、
   マニフェストの施設エントリが保持する preview_token が一致した
   ときだけ previewAuthorized が立ち、draft スポットも登録表示と
   同じ経路で見えるようになる（判定は pack-loader の
   decidePreviewDisplay）。トークンは秘匿ではなく、通常来訪者と
   事業者確認を分ける目印である。一致しない場合は従来どおり
   draft は存在しない扱いになる。 */
let previewAuthorized = false;
function applyPreviewAuth(entry) {
  const P = window.CultureLensPacks;
  previewAuthorized = !!(P && P.isPreviewRequest && P.isPreviewRequest(facilityContext, entry));
  return previewAuthorized;
}
function updatePreviewBadge(show) {
  const b = $('preview-badge');
  if (!b) return;
  b.textContent = show ? tr('badge_preview') : '';
  b.classList.toggle('hidden', !show);
}

/* ---------- 計測送信（3-3、D-18） ----------
   表示が確定した経路から metrics.js の整形＋送信を呼ぶ。送信先は
   metrics.js の定数で固定。施設が特定できない通常起動では送らない
   （設計 §1）。プレビュー確認中（事業者の作業）とデモ比較モード中
   （5-4）は、通常の来訪者表示として数えないため sender 側で抑制する。
   送信の失敗は metrics.js 側で握りつぶされ、表示には影響しない。 */
const Metrics = window.CultureLensMetrics || null;
const metricsSender = Metrics ? Metrics.createSender({ isSuppressed: metricsSuppressed }) : null;
let lastSpotRoute = 'direct';
function metricsSuppressed() {
  if (previewAuthorized) return true;
  const DCm = window.CultureLensDemoCompare;
  const mode = window.CultureLensViewMode ? window.CultureLensViewMode.current() : 'normal';
  return !!(DCm && DCm.isComparisonMode(mode));
}
// 計測の共通部。施設IDは「表示に使ったパック → 施設コンテキスト」の順で引く。
// どちらからも特定できなければ null（＝その表示は計測対象にしない）。
function metricsBase(spot) {
  const facilityId = (currentPack && currentPack.facility_id)
    || (facilityContext && facilityContext.facilityId) || null;
  if (!facilityId) return null;
  return {
    facilityId: facilityId,
    spotCode: spot ? (spot.qr_code || (spot.identifiers && spot.identifiers.qr) || null)
      : (facilityContext && facilityContext.spotCode) || null,
    spotId: spot ? (spot.spot_id || null) : null,
    lang: resultLang,
    entry: facilityContext ? facilityContext.source : 'spot',
    ctx: facilityContext ? facilityContext.ctx : null,
    packVersion: currentPack && typeof currentPack.pack_version === 'number' ? currentPack.pack_version : null,
  };
}
function trackFacilityView() {
  if (!Metrics || !metricsSender) return;
  const base = metricsBase(null);
  if (base) metricsSender.sendEvent(Metrics.buildFacilityView(base));
}
function trackSpotView(spot, decision, route) {
  if (!Metrics || !metricsSender) return;
  const base = metricsBase(spot);
  if (base) metricsSender.sendEvent(Metrics.buildSpotView({ ...base, decision: decision, route: route }));
}
function trackAiGenerate(result) {
  if (!Metrics || !metricsSender) return;
  const base = metricsBase(currentSpot);
  if (base) metricsSender.sendEvent(Metrics.buildAiGenerate({ ...base, resultSource: result && result.source }));
}
function trackAiFailure(kind) {
  if (!Metrics || !metricsSender) return;
  const base = metricsBase(currentSpot);
  if (base) metricsSender.sendEvent(Metrics.buildAiFailure({ ...base, failureKind: kind }));
}
// アレルゲン名称の4言語表記は i18n.js の ALLERGENS に集約（2-11）
function hideSpotGuidance() { $('spot-guidance').classList.add('hidden'); }
function showSpotGuidance(title, text) {
  $('guidance-title').textContent = title;
  $('guidance-text').textContent = text;
  $('spot-guidance').classList.remove('hidden');
}
// 実務情報の描き方（R26、P3・P5・V6）: 品名価格カードと同じ部品（青の価格・注記・アレルゲンのチップ・嗜好対応のチップ）と、
// 施設パネルと同じ確認日の行で組む。実務情報ボックスとデモ比較の両方がこの1つを使う。
// p は { amount, taxIncluded, notes[], allergens[], dietary, confirmed }（表示言語に解決済みの文字列）
function practicalPartsHtml(p) {
  if (!p) return '';
  const out = [];
  if (typeof p.amount === 'number') {
    out.push('<div class="dish-price practical-price">¥' + escapeHtml(p.amount.toLocaleString('ja-JP')) +
      (p.taxIncluded ? '<small> ' + escapeHtml(tr('tax_included')) + '</small>' : '') + '</div>');
  }
  const notes = (p.notes || []).filter(Boolean);
  if (notes.length) out.push('<div class="dish-note">' + notes.map((t) => '<span>' + escapeHtml(t) + '</span>').join('') + '</div>');
  const chips = [];
  if (Array.isArray(p.allergens) && p.allergens.length) {
    chips.push('<span>' + escapeHtml(tr('allergens_label')) + '</span>');
    p.allergens.forEach((code) => chips.push('<span class="chip-allergen">' + escapeHtml(I18n ? I18n.allergenLabel(code, resultLang) : code) + '</span>'));
  }
  const d = p.dietary || null;
  if (d) {
    if (d.vegetarian) chips.push('<span class="chip-dietary">' + escapeHtml(tr('dietary_vegetarian')) + '</span>');
    if (d.vegan) chips.push('<span class="chip-dietary">' + escapeHtml(tr('dietary_vegan')) + '</span>');
    if (d.halal && d.halal !== 'not_available') chips.push('<span class="chip-dietary">' + escapeHtml(tr('dietary_halal') + ': ' + d.halal) + '</span>');
  }
  if (chips.length) out.push('<div class="dish-tags">' + chips.join('') + '</div>');
  if (p.confirmed) out.push('<dl class="facility-fields"><div><dt>' + escapeHtml(tr('facility_confirmed_label')) + '</dt><dd>' + escapeHtml(p.confirmed) + '</dd></div></dl>');
  return out.length ? '<div class="practical-parts">' + out.join('') + '</div>' : '';
}
function renderPractical(spot) {
  const box = $('practical-box');
  const body = $('practical-body');
  const pr = (spot && spot.practical) || null;
  if (!pr) { box.classList.add('hidden'); return; }
  $('practical-title').textContent = tr('practical_title');
  const pick = (block) => { const x = I18n ? I18n.pickContent(block, resultLang, null) : null; return x ? x.block : null; };
  const html = practicalPartsHtml({
    amount: pr.price && typeof pr.price.amount === 'number' ? pr.price.amount : null,
    taxIncluded: !!(pr.price && pr.price.tax_included),
    notes: [pr.price ? pick(pr.price.note) : null, pick(pr.portion_note)],
    allergens: pr.allergens,
    dietary: pr.dietary,
    confirmed: pr.last_confirmed_at || (spot.supervision && spot.supervision.last_confirmed_at) || null,
  });
  if (!html) { box.classList.add('hidden'); return; }
  body.innerHTML = html;
  box.classList.remove('hidden');
}
// スポット表示画面のレイアウト切替（UI刷新 2026-12、DESIGN.md 5.1）。
// 写真カード化・字幕の移設などの見た目は CSS（body.spot-view）側で行う
function setSpotView(on) {
  document.body.classList.toggle('spot-view', !!on);
  placeTagsPanel(!!on);
}
// 文化タグパネルの位置（R23、DESIGN.md 5.1、2026-12-02 JOE 決定）: スポット表示中は来訪者が読む本体として
// キーレス案内・操作パネルより上（スポットリストの直後）へ。通常画面では元の位置（AI 障害案内の直後）に戻す
function placeTagsPanel(spotView) {
  const panel = $('tags-panel');
  const anchor = spotView ? $('keyless-notice') : $('ai-failure').nextSibling;
  if (anchor && panel.nextSibling !== anchor && panel !== anchor) anchor.parentNode.insertBefore(panel, anchor);
}
// 品名末尾の半角括弧（英語名の説明書き。例 "Tendon (tempura rice bowl)"）を品名から外し、
// 注記行に回す（DESIGN.md 5.1）。全角括弧（中国語などの品名）はそのまま品名として扱う
function splitTitleGloss(title) {
  const m = /^(.+?)\s*\(([^()]+)\)\s*$/.exec(title || '');
  return m ? { name: m[1], gloss: m[2] } : { name: title || '', gloss: null };
}
// 品名・価格カード（DESIGN.md 5.1）。登録スポットの構造化データだけから作る。
// 価格・アレルゲン・嗜好対応は renderPractical と同じデータを、置き場所だけ変えて出す
function renderDishCard(spot, defLang) {
  const card = $('dish-card');
  const c = (spot && spot.content) || {};
  const disp = I18n ? I18n.pickContent(c, resultLang, defLang) : null;
  if (!disp || !disp.block) { card.classList.add('hidden'); return; }
  // 原名は日本語の品名。表示言語の品名と同じになるとき（日本語表示）は出さない
  const orig = c.ja && c.ja.title;
  $('dish-orig').textContent = (orig && disp.lang !== 'ja') ? orig : '';
  const tg = splitTitleGloss(disp.block.title || spot.spot_id);
  $('dish-name').textContent = tg.name;
  const pr = (spot && spot.practical) || {};
  const price = $('dish-price');
  price.innerHTML = '';
  // D23（DESIGN.md 0.4）: 価格は数字だけ。税込は注記の行に回す（括弧は外す）
  if (pr.price && typeof pr.price.amount === 'number') {
    price.textContent = '¥' + pr.price.amount.toLocaleString('ja-JP');
  }
  const notes = [];
  if (tg.gloss) notes.push(tg.gloss);
  if (pr.price && typeof pr.price.amount === 'number' && pr.price.tax_included) {
    notes.push(tr('tax_included').replace(/^[(（]\s*/, '').replace(/\s*[)）]$/, ''));
  }
  const notePick = I18n && pr.price ? I18n.pickContent(pr.price.note, resultLang, null) : null;
  if (notePick) notes.push(notePick.block);
  const portionPick = I18n ? I18n.pickContent(pr.portion_note, resultLang, null) : null;
  if (portionPick) notes.push(portionPick.block);
  $('dish-note').innerHTML = notes.map((t) => '<span>' + escapeHtml(t) + '</span>').join('');
  // アレルゲン・嗜好対応のチップは D23 のアレルゲンタイルへ（ラベルはタイルの見出し）
  const tags = [];
  const hasAllergens = Array.isArray(pr.allergens) && pr.allergens.length > 0;
  if (hasAllergens) {
    pr.allergens.forEach((code) => tags.push('<span class="chip-allergen">' + escapeHtml(I18n ? I18n.allergenLabel(code, resultLang) : code) + '</span>'));
  }
  if (pr.dietary) {
    if (pr.dietary.vegetarian) tags.push('<span class="chip-dietary">' + escapeHtml(tr('dietary_vegetarian')) + '</span>');
    if (pr.dietary.vegan) tags.push('<span class="chip-dietary">' + escapeHtml(tr('dietary_vegan')) + '</span>');
    if (pr.dietary.halal && pr.dietary.halal !== 'not_available') tags.push('<span class="chip-dietary">' + escapeHtml(tr('dietary_halal') + ': ' + pr.dietary.halal) + '</span>');
  }
  $('dish-tags').innerHTML = tags.join('');
  $('allergen-label').textContent = tr(hasAllergens ? 'allergens_label' : 'dietary_label');
  $('allergen-card').classList.toggle('hidden', !tags.length);
  card.classList.remove('hidden');
}
function displaySpot(spot, pack, route) {
  const prevSpotId = currentSpot && currentSpot.spot_id;
  currentSpot = spot;
  markCurrentSpotRow();
  if (pack || currentPack) renderFacilityInfo(pack || currentPack);
  if (route) lastSpotRoute = route;
  hideAiFailureGuidance(); // スポットが替わったら、前のAI失敗案内は引き継がない
  const P = window.CultureLensPacks;
  const defLang = (I18n && pack && pack.facility && I18n.normalizeLang(pack.facility.default_lang)) || 'en';
  const d = (previewAuthorized && P.decidePreviewDisplay)
    ? P.decidePreviewDisplay({ spot: spot, lang: resultLang, defaultLang: defLang })
    : P.decideDisplay({ spot: spot, lang: resultLang, defaultLang: defLang });
  hideSpotGuidance();
  $('practical-box').classList.add('hidden');
  updatePreviewBadge(d.kind === 'preview');
  if (d.kind === 'preview') {
    renderRegisteredResult(P.contentToResult(d.content, spot));
    renderPractical(spot);
    renderDishCard(spot, defLang);
    $('status-chip').textContent = tr('status_preview');
  } else if (d.kind === 'registered' || d.kind === 'registered-fallback-lang') {
    renderRegisteredResult(P.contentToResult(d.content, spot));
    renderPractical(spot);
    renderDishCard(spot, defLang);
    $('status-chip').textContent = tr(d.kind === 'registered-fallback-lang' ? 'status_fallback_lang' : 'status_registered');
  } else if (d.kind === 'guidance') {
    setSpotView(false);
    if (d.status === 'retired') showSpotGuidance(tr('guidance_retired_title'), tr('guidance_retired_text'));
    else showSpotGuidance(tr('guidance_suspended_title'), tr('guidance_suspended_text'));
    $('status-chip').textContent = tr('status_guidance');
  } else if (d.kind === 'not-found') {
    setSpotView(false);
    showSpotGuidance(tr('guidance_not_found_title'), tr('guidance_not_published_text'));
    $('status-chip').textContent = tr('status_not_published');
  } else {
    setSpotView(false);
    $('status-chip').textContent = tr('status_not_registered_ai_hint');
  }
  // 計測（3-3）: 表示が確定したので spot_view を送る。プレビュー表示は
  // buildSpotView が対象外（null）にし、比較モード中は sender が抑制する。
  // 言語切替での再表示も、その都度「見られた」事実として数える（設計 §2）
  trackSpotView(spot, d, lastSpotRoute);
  updateReportButton();
  renderPhotoCard();
  // 動き（DESIGN.md 4.1）: 別の品目に切り替えたときだけ。初回表示・言語切替では動かさない
  if (prevSpotId && spot && prevSpotId !== spot.spot_id) playSpotSwitchMotion();
}
// 動き（DESIGN.md 4.1、CSS :root の --ease-out / --dur-* を使う）。
// 動きを減らす設定では移動と拡大縮小をやめ、透明度だけ残す
const prefersReducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function motionToken(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}
function motionMs(name, fallback) { return parseFloat(motionToken(name, fallback)) || parseFloat(fallback); }
// 主役＝スポット切替: 品名価格カードの中身が一緒に透明＋8px 下から入る（枠は動かさない）。
// 途中で再び切り替えたら、動いている途中のものを止めて始め直す
function playSpotSwitchMotion() {
  const reduce = prefersReducedMotion();
  const timing = { duration: motionMs('--dur-swap', '220ms'), easing: motionToken('--ease-out', 'ease-out'), fill: 'backwards' };
  const enter = reduce ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }];
  const parts = Array.from($('dish-card').children);
  if ($('photo-card').dataset.state === 'photo') parts.push($('spot-photo'));
  parts.forEach((el) => {
    if (!el.animate) return;
    el.getAnimations().forEach((a) => a.cancel());
    el.animate(el.id === 'spot-photo' ? [{ opacity: 0 }, { opacity: 1 }] : enter, timing);
  });
  // 品名価格カードが画面外のときだけ、見える位置までスクロールする
  const r = $('dish-card').getBoundingClientRect();
  // スティッキーヘッダー（トップバー）の下に 12px 空けて止める
  const bar = document.querySelector('.topbar');
  const barH = bar ? bar.getBoundingClientRect().height : 0;
  if (r.top < barH || r.bottom > window.innerHeight) {
    const top = $('photo-card').getBoundingClientRect().top + window.scrollY - barH - 12;
    window.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
  }
}
// 言語メニュー（ドロップダウン）: 言語ボタンの側（右上）を起点に開く。閉じるのは即時
function playMenuOpenMotion(menu) {
  if (!menu.animate) return;
  const reduce = prefersReducedMotion();
  menu.getAnimations().forEach((a) => a.cancel());
  menu.animate(reduce ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(0.95)' }, { opacity: 1, transform: 'none' }],
    { duration: motionMs('--dur-menu', '200ms'), easing: motionToken('--ease-out', 'ease-out') });
}
// 写真カード（UI刷新 2026-12 D5、DESIGN.md 5.1）: 写真部の中身とキャプション行を状態で切り替える。
// 状態は 空（none）／読込（starting）／エラー（denied・failed）／成功（camera・photo）
const PHOTO_CAPTION_KEYS = {
  none: 'photo_caption_none', starting: 'photo_caption_starting', denied: 'photo_caption_denied',
  failed: 'photo_caption_failed', camera: 'photo_caption_camera', photo: 'photo_caption_shop',
};
// 状態チップの「注意」（D23、DESIGN.md 0.4、2026-12-02 JOE 決定）: 登録写真の表示中は、その言語の登録が準備中・
// プレビューの注意のときだけチップを写真の左下に出す。チップの文はあちこちで書き換わるため、文で判定して印を付ける
function markStatusNotice() {
  const chip = $('status-chip');
  const notices = [tr('status_fallback_lang'), tr('status_preview')];
  chip.toggleAttribute('data-notice', notices.includes(chip.textContent));
}
new MutationObserver(markStatusNotice).observe($('status-chip'), { childList: true, characterData: true, subtree: true });
function renderPhotoCard() {
  const card = $('photo-card');
  if (!card) return;
  const img = currentSpot && currentSpot.media && typeof currentSpot.media.image === 'string' ? currentSpot.media.image : null;
  let state;
  if (stream) state = 'camera';
  else if (cameraState === 'starting' || cameraState === 'denied' || cameraState === 'failed') state = cameraState;
  else if (img) state = 'photo';
  else state = 'none';
  card.dataset.state = state;
  const ph = $('spot-photo');
  if (img && ph.getAttribute('src') !== img) ph.src = img;
  if (!img) ph.removeAttribute('src');
  $('photo-caption-text').textContent = tr(PHOTO_CAPTION_KEYS[state]);
  const verified = !!(currentSpot && currentSpot.supervision && currentSpot.supervision.supervised);
  $('photo-badge').innerHTML = verified ? pict('p-verified') + escapeHtml(tr('photo_badge_verified')) : '';
  $('photo-badge').classList.toggle('hidden', !verified);
  // D23（DESIGN.md 0.4）: 登録写真の表示中は、確認済みバッジを写真の左上の pill に（✓ は濃い金）
  const pv = $('photo-verified');
  const showPv = verified && state === 'photo';
  pv.innerHTML = showPv ? pict('p-verified') + escapeHtml(tr('photo_badge_verified')) : '';
  pv.classList.toggle('hidden', !showPv);
  setPictLabel($('btn-photo-cta'), 'p-camera-on', tr('photo_cta_camera'));
  $('btn-photo-cta').classList.remove('hidden');
  $('btn-toggle-result').setAttribute('aria-label', tr('photo_toggle_label'));
}
$('btn-photo-cta').addEventListener('click', () => { if (!stream) startCamera(); });
// 施設パネル（UI刷新 2026-12 D4、DESIGN.md 5.1）: 店名（原名＝日本語名）を大きく、
// 表示言語の店名と括弧内の説明を小さく、その下にエリア・対応言語・確認日の行。
// 言語切替（setResultLang → showFacilityPanel）とスポット切替（displaySpot）の両方から呼ぶ
function stripTrailingParen(text) {
  const m = /^(.+?)\s*[(（]([^()（）]+)[)）]\s*$/.exec(text || '');
  return m ? { name: m[1], gloss: m[2] } : { name: text || '', gloss: null };
}
function renderFacilityInfo(pack) {
  if (!pack) return;
  const fac = pack.facility || {};
  const name = fac.name || {};
  const namePick = I18n ? I18n.pickContent(name, resultLang, fac.default_lang || null) : null;
  const dispName = stripTrailingParen((namePick && namePick.block) || pick(name.en, name.ja) || pack.facility_id);
  const nameEl = $('facility-name');
  if (name.ja) {
    nameEl.lang = 'ja';
    nameEl.textContent = stripTrailingParen(name.ja).name;
  } else {
    nameEl.removeAttribute('lang');
    nameEl.textContent = dispName.name;
  }
  const sub = [];
  if (name.ja && namePick && namePick.lang !== 'ja') sub.push(dispName.name);
  if (dispName.gloss) sub.push(dispName.gloss);
  $('facility-sub').innerHTML = sub.map((t) => '<span>' + escapeHtml(t) + '</span>').join('');
  // D23（DESIGN.md 0.4、スポット表示中だけ CSS で出す）: ラベル → 表示言語の店名 → 日本語名と括弧の説明
  $('facility-label').textContent = tr('sv_facility_label');
  $('facility-sv-title').textContent = dispName.name;
  const svSub = [];
  if (name.ja && namePick && namePick.lang !== 'ja') svSub.push('<span lang="ja">' + escapeHtml(stripTrailingParen(name.ja).name) + '</span>');
  if (dispName.gloss) svSub.push('<span>' + escapeHtml(dispName.gloss) + '</span>');
  $('facility-sv-sub').innerHTML = svSub.join('');
  const rows = [];
  const areaKey = fac.area ? 'area_' + fac.area : null;
  if (areaKey && I18n && I18n.STRINGS[areaKey]) rows.push([tr('facility_area_label'), escapeHtml(tr(areaKey))]);
  const langs = Array.isArray(fac.supported_langs) ? fac.supported_langs : [];
  if (langs.length && I18n) {
    rows.push([tr('facility_langs_label'), langs.map((l) => '<span lang="' + (DOC_LANG[l] || l) + '">'
      + escapeHtml(I18n.LANG_LABELS[l] || l) + '</span>').join('')]);
  }
  const confirmed = facilityConfirmedDate(pack);
  if (confirmed) rows.push([tr('facility_confirmed_label'), escapeHtml(confirmed)]);
  $('facility-fields').innerHTML = rows.map((r) => '<div><dt>' + escapeHtml(r[0]) + '</dt><dd>' + r[1] + '</dd></div>').join('');
}
// 情報の確認日: 表示中スポットの確認日。未選択時は公開スポットのうち最新の日付
function facilityConfirmedDate(pack) {
  const dateOf = (sp) => (sp && ((sp.practical && sp.practical.last_confirmed_at)
    || (sp.supervision && sp.supervision.last_confirmed_at))) || null;
  if (currentSpot && dateOf(currentSpot)) return dateOf(currentSpot);
  const dates = (pack.spots || []).filter((sp) => sp.status === 'published').map(dateOf).filter(Boolean).sort();
  return dates.length ? dates[dates.length - 1] : null;
}
// スポットリストの1行（UI刷新 2026-12、DESIGN.md 5.1）: サムネイル・品名（表示言語）・原名・価格。
// 中身は登録スポットの構造化データだけから作る
function buildSpotRow(sp, pack, defLang) {
  const c = sp.content || {};
  const blockPick = I18n ? I18n.pickContent(c, resultLang, defLang) : null;
  const title = (blockPick && blockPick.block && blockPick.block.title) || sp.spot_id;
  const orig = c.ja && c.ja.title;
  const btn = document.createElement('button');
  btn.className = 'spot-row';
  btn.dataset.spotId = sp.spot_id;
  const thumb = document.createElement('span');
  thumb.className = 'spot-thumb';
  const img = sp.media && typeof sp.media.image === 'string' ? sp.media.image : null;
  if (img) {
    const im = document.createElement('img');
    im.src = img; im.alt = ''; im.loading = 'lazy';
    thumb.appendChild(im);
  } else {
    thumb.textContent = orig ? Array.from(orig)[0] : '';
  }
  thumb.setAttribute('aria-hidden', 'true');
  thumb.lang = 'ja';
  const text = document.createElement('span');
  text.className = 'spot-text';
  const name = document.createElement('span');
  name.className = 'spot-name';
  const tg = splitTitleGloss(title);
  name.textContent = tg.name + (sp.status === 'draft' ? ' ' + tr('preview_panel_draft') : '');
  const sub = document.createElement('span');
  sub.className = 'spot-sub';
  // 原名は日本語なので lang="ja"（表示言語が zh でも日本語の字形で出す）
  const subParts = [];
  if (orig && blockPick && blockPick.lang !== 'ja') subParts.push('<span lang="ja">' + escapeHtml(orig) + '</span>');
  if (tg.gloss) subParts.push('<span>' + escapeHtml(tg.gloss) + '</span>');
  sub.innerHTML = subParts.join('');
  const cur = document.createElement('span');
  cur.className = 'spot-current';
  cur.textContent = tr('spot_list_current');
  text.append(name, sub, cur);
  btn.append(thumb, text);
  const pr = sp.practical && sp.practical.price;
  if (pr && typeof pr.amount === 'number') {
    const price = document.createElement('span');
    price.className = 'spot-price';
    price.textContent = '¥' + pr.amount.toLocaleString('ja-JP');
    btn.appendChild(price);
  }
  btn.addEventListener('click', () => displaySpot(sp, pack, 'facility-list'));
  return btn;
}
// 表示中の品目をリスト上で明示する（金枠＋「表示中」は CSS が aria-current で出す）
function markCurrentSpotRow() {
  const id = currentSpot && currentSpot.spot_id;
  document.querySelectorAll('#facility-spots .spot-row').forEach((b) => {
    if (id && b.dataset.spotId === id) b.setAttribute('aria-current', 'true');
    else b.removeAttribute('aria-current');
  });
}
function showFacilityPanel(pack, opts) {
  if (!pack) return;
  const name = (pack.facility && pack.facility.name) || {};
  setFacilityLoadState('ready');
  renderFacilityInfo(pack);
  $('spot-list-title').textContent = tr('spot_list_title');
  $('spot-list-label').textContent = tr('sv_menu_label');
  const box = $('facility-spots');
  box.innerHTML = '';
  const defLang = (pack.facility && pack.facility.default_lang) || null;
  const visibleSpots = (pack.spots || []).filter((sp) => sp.status === 'published' || (previewAuthorized && sp.status === 'draft'));
  visibleSpots.forEach((sp) => {
    box.appendChild(buildSpotRow(sp, pack, defLang));
  });
  // 空状態（D6）: 公開スポットが無いときは、AI 翻訳へ進む道を示す
  $('spot-list-empty').textContent = tr('spot_list_empty');
  $('spot-list-empty').classList.toggle('hidden', visibleSpots.length > 0);
  markCurrentSpotRow();
  $('spot-list').classList.remove('hidden');
  $('facility-panel').classList.remove('hidden');
  // 計測（3-3）: facility_view はパック読み込み直後の初回表示だけを数える。
  // 言語切替での出し直し（setResultLang 経由）では数えない
  if (opts && opts.countView) trackFacilityView();
}
// 施設エントリを開く共通経路（URL入口 /f/・?f= と、QR検出での施設表示で共用）。
// プレビュー認可→パック取得→施設パネル表示までを行い、表示したことを
// ステータスチップ（status_facility_mode）で知らせる。
async function openFacilityEntry(P, entry) {
  applyPreviewAuth(entry);
  const loaded = await P.loadFacilityPack({ entry: entry });
  currentPack = loaded.pack;
  showFacilityPanel(currentPack, { countView: true });
  $('status-chip').textContent = tr('status_facility_mode');
}
// 施設パネルの読込・エラー状態（D6）。成功時（ready）は showFacilityPanel が中身を描く
let facilityLoadState = 'ready';
function setFacilityLoadState(state) {
  facilityLoadState = state;
  const panel = $('facility-panel');
  panel.dataset.state = state;
  $('facility-state').textContent = state === 'loading' ? tr('facility_loading') : state === 'error' ? tr('facility_load_failed') : '';
  $('btn-facility-retry').textContent = tr('facility_retry');
  if (state !== 'ready') panel.classList.remove('hidden');
}
$('btn-facility-retry').addEventListener('click', () => { initPackContext(); });
async function initPackContext() {
  if (!facilityContext || !window.CultureLensPacks) return;
  const P = window.CultureLensPacks;
  // 読込状態を出すのは、施設・スポットの入口（?s= / ?f= / パス）から開いたときだけ
  if (facilityContext.source !== 'spot' && facilityContext.source !== 'facility') return;
  setFacilityLoadState('loading');
  try {
    const m = await P.loadManifest({});
    if (facilityContext.source === 'spot') {
      const entry = P.findFacilityForSpot(m.manifest, facilityContext.spotCode);
      if (!entry) { hideFacilityLoad(); showSpotGuidance(tr('guidance_not_found_title'), tr('guidance_spot_unregistered_text')); return; }
      applyPreviewAuth(entry);
      const loaded = await P.loadFacilityPack({ entry: entry });
      currentPack = loaded.pack;
      showFacilityPanel(currentPack, { countView: true });
      displaySpot(P.resolveSpot(currentPack, facilityContext.spotCode), currentPack, 'direct');
    } else if (facilityContext.source === 'facility') {
      const entry = P.findFacilityEntry(m.manifest, facilityContext.facilityId);
      if (!entry) { hideFacilityLoad(); showSpotGuidance(tr('guidance_facility_not_found_title'), tr('guidance_facility_unregistered_text')); return; }
      await openFacilityEntry(P, entry);
    }
  } catch (e) {
    $('status-chip').textContent = tr('status_pack_load_failed');
    setFacilityLoadState('error');
  }
}
// 登録が無い（案内を出す）ときは、読込中の施設パネルを閉じる
function hideFacilityLoad() {
  setFacilityLoadState('ready');
  if (!currentPack) $('facility-panel').classList.add('hidden');
}

/* ---------- QR検出（B2B: A-3） ----------
   カメラ起動中だけ、300ms間隔でフレームをQR検出にかける。検出方式の
   選択（BarcodeDetector優先／同梱jsQR代替／不可なら無効化）は
   qr-scanner.js が担う。トラッキング（100ms間隔のNCC）とは別タイマーで、
   検出が終わるまで次を重ねない。BarcodeDetector では映像をそのまま渡し、
   jsQR では最大640px幅に縮小した ImageData だけを作る（負荷抑制）。
   読めたコードは initPackContext と同じ経路（マニフェスト→施設特定→
   パック取得→displaySpot）で即表示する。施設入口QR（/f/{facility_id}）は
   openFacilityEntry（URL入口と共用の経路）で施設パネルを開く
   （BUG-20261126-02: 従来はスポットコードしか処理せず、施設QRを
   デコードしても捨てていた）。同じコード・同じ施設はセッション内で
   一度だけ表示し、連続検出で再表示を繰り返さない。QRが使えない環境でも
   従来フロー（カメラ認識・一覧選択）はそのまま動く。 */
const QR_SCAN_INTERVAL = 300;
const qrScanner = window.CultureLensQr ? window.CultureLensQr.createScanner() : null;
let qrTimer = null;
let qrScanBusy = false;
let qrKind = null;
const qrShownCodes = new Set();
const qrShownFacilityIds = new Set();
const qrCanvas = document.createElement('canvas');
const qrCtx = qrCanvas.getContext('2d', { willReadFrequently: true });

function qrFrame() {
  if (qrKind === 'jsqr') {
    const scale = Math.min(1, 640 / (video.videoWidth || 640));
    const w = Math.max(1, Math.round((video.videoWidth || 640) * scale));
    const h = Math.max(1, Math.round((video.videoHeight || 480) * scale));
    if (qrCanvas.width !== w || qrCanvas.height !== h) { qrCanvas.width = w; qrCanvas.height = h; }
    qrCtx.drawImage(video, 0, 0, w, h);
    return { imageData: qrCtx.getImageData(0, 0, w, h) };
  }
  return video;
}

async function showSpotByQrCode(code) {
  const P = window.CultureLensPacks;
  if (!P) return;
  $('status-chip').textContent = tr('status_qr_reading');
  try {
    const m = await P.loadManifest({});
    const entry = P.findFacilityForSpot(m.manifest, code);
    if (!entry) {
      showSpotGuidance(tr('guidance_not_found_title'), tr('guidance_spot_unregistered_text'));
      $('status-chip').textContent = tr('status_not_registered_spot');
      return;
    }
    applyPreviewAuth(entry);
    const loaded = await P.loadFacilityPack({ entry: entry });
    currentPack = loaded.pack;
    showFacilityPanel(currentPack, { countView: true });
    displaySpot(P.resolveSpot(currentPack, code), currentPack, 'qr-scan');
  } catch (e) {
    $('status-chip').textContent = tr('status_qr_load_failed');
  }
}

async function showFacilityByQrId(facilityId) {
  const P = window.CultureLensPacks;
  if (!P) return;
  $('status-chip').textContent = tr('status_qr_reading');
  try {
    const m = await P.loadManifest({});
    const entry = P.findFacilityEntry(m.manifest, facilityId);
    if (!entry) {
      showSpotGuidance(tr('guidance_facility_not_found_title'), tr('guidance_facility_unregistered_text'));
      $('status-chip').textContent = tr('status_qr_load_failed');
      return;
    }
    // URL入口（initPackContext の施設分岐）と同じ解決経路で開く
    await openFacilityEntry(P, entry);
  } catch (e) {
    $('status-chip').textContent = tr('status_qr_load_failed');
  }
}

async function qrTick() {
  if (!stream || photoMode || qrScanBusy || video.readyState < 2) return;
  qrScanBusy = true;
  try {
    // qr-scanner.js が古い版（detectTarget 無し）でもスポット検出は従来どおり動かす
    const found = qrScanner.detectTarget
      ? await qrScanner.detectTarget(qrFrame())
      : await qrScanner.detectSpotCode(qrFrame());
    if (found && found.type === 'facility') {
      if (!qrShownFacilityIds.has(found.facilityId)) {
        qrShownFacilityIds.add(found.facilityId);
        showFacilityByQrId(found.facilityId);
      }
    } else if (found && found.code && !qrShownCodes.has(found.code)) {
      qrShownCodes.add(found.code);
      showSpotByQrCode(found.code);
    }
  } catch (e) { /* 検出の失敗は従来フローを妨げない */ }
  qrScanBusy = false;
}

function startQrScan() {
  if (!qrScanner || qrTimer) return;
  qrScanner.selectDetector().then((sel) => {
    qrKind = sel.kind;
    if (!sel.available || !stream || qrTimer) return;
    qrTimer = setInterval(qrTick, QR_SCAN_INTERVAL);
  }).catch(() => { /* QRが使えなくても従来フローは継続する */ });
}
function stopQrScan() {
  if (qrTimer) { clearInterval(qrTimer); qrTimer = null; }
  qrScanBusy = false;
}

/* ---------- 表示言語（2-11：チップ＋メニューで4言語切替） ----------
   結果は言語別の形を保持し、表示だけを切り替える。言語状態はアプリ
   全体で1つ（localStorage に保存）。resultLang の宣言は前段にある
   （初期表示から参照するため）。対応言語は en/zh/ko/ja。
   AI生成結果は en/ja では二言語JSON、zh/ko では主フィールドに当該
   言語が入るため、pick() は「ja のとき _ja 側、それ以外は主側」で
   4言語すべて正しく選べる。 */
let lastResult = null;
const pick = (en, ja) => (resultLang === 'ja' ? (ja || en || '') : (en || ''));
const tagTitle = (tag) => pick(tag.title, tag.title_ja);
const tagDesc = (tag) => pick(tag.description, tag.description_ja);
const tagWhy = (tag) => pick(tag.why_it_matters, tag.why_it_matters_ja);

function updateLangChip() {
  const short = (I18n && I18n.LANG_SHORT[resultLang]) || resultLang;
  $('btn-lang').innerHTML = '<b>' + short + '</b> ▾';
  document.querySelectorAll('#lang-menu button').forEach((b) => {
    b.classList.toggle('active', b.dataset.lang === resultLang);
  });
}
function hideLangMenu() { $('lang-menu').classList.add('hidden'); $('btn-lang').setAttribute('aria-expanded', 'false'); }
function setResultLang(lang) {
  hideLangMenu();
  const next = I18n ? I18n.normalizeLang(lang) : null;
  if (!next || next === resultLang) { updateLangChip(); return; }
  const failureKind = lastAiFailureKind; // displaySpot が案内を消す前に保持する
  resultLang = next;
  applyDocLang();
  // ?lang= のセッション上書きが効いている間は、恒久設定（localStorage）を書き換えない
  if (!sessionLang) localStorage.setItem('etw_result_lang', resultLang);
  updateLangChip();
  // U-1: 施設パネルの名前（施設名・スポット名）も本文と同じフォールバック
  // （要求言語→既定言語→en）で出し直す。スポット未選択でも再描画しないと、
  // 名前だけ切替前の言語のまま残る（実機確認 第2回の観察事項(a)の再現原因）。
  if (facilityLoadState !== 'ready') setFacilityLoadState(facilityLoadState);
  if (currentPack) {
    if (currentSpot) displaySpot(currentSpot, currentPack);
    showFacilityPanel(currentPack);
  }
  else if (lastResult) { renderTexts(); refreshTagLabels(); }
  // キーレス案内と出典バッジも、表示中のものは新しい言語で出し直す
  updateKeylessNotice();
  if (lastResult) updateSourceBadge(lastResult);
  // 比較ビューのボタン文面と、開いている間の内容も新しい表示言語で出し直す
  updateDemoCompareButton();
  if (lastResult && !$('demo-compare').classList.contains('hidden')) renderDemoCompare();
  // AI失敗案内が出ている間は、文面も新しい表示言語で出し直す
  if (failureKind) showAiFailureGuidance(failureKind);
  // 誤り報告の導線と文面も、新しい表示言語で出し直す
  renderReportTexts();
  renderControlsTexts();
  renderTagsPanelTexts();
  renderCompareTexts();
  if (!$('compare').classList.contains('hidden')) openCompare();
  updateReportButton();
}
$('btn-lang').onclick = () => {
  const menu = $('lang-menu');
  menu.classList.toggle('hidden');
  const open = !menu.classList.contains('hidden');
  $('btn-lang').setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) playMenuOpenMotion(menu);
};
// キーボード操作（検品 2026-12-01）: Esc で言語メニューを閉じ、言語ボタンへフォーカスを戻す
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('lang-menu').classList.contains('hidden')) return;
  hideLangMenu();
  $('btn-lang').focus();
});
document.querySelectorAll('#lang-menu button').forEach((b) => {
  b.addEventListener('click', () => setResultLang(b.dataset.lang));
});
updateLangChip();

// 空間タグのラベルだけを現在の言語で描き直す（配置とトラッキングは維持する）
function refreshTagLabels() {
  for (const p of placedTags) {
    const tex = makeLabelTexture(tagTitle(p.tag), p.idx);
    if (p.label.material.map) p.label.material.map.dispose();
    p.label.material.map = tex;
    p.label.material.needsUpdate = true;
  }
}

// 字幕・タグカード・ギャップ欄を、現在の言語で描き直す
function renderTexts() {
  const r = lastResult;
  if (!r) return;
  $('subtitle-original').textContent = pick(r.literal_translation, r.literal_translation_ja);
  $('subtitle-extended').textContent = pick(r.extended_translation, r.extended_translation_ja);
  // スポット表示中（body.spot-view）は字幕の代わりにここで読む（DESIGN.md 5.1）。表示可否は CSS が決める
  const ext = pick(r.extended_translation, r.extended_translation_ja) || '';
  $('spot-extended').textContent = ext;
  $('spot-extended').classList.toggle('hidden', !ext);
  // D23（DESIGN.md 0.4）: 拡張翻訳文はアレルゲンの直後の金の線つきの塊。ラベルは表示言語
  $('spot-extended-label').textContent = tr('sv_ext_label');
  $('spot-extended-wrap').classList.toggle('hidden', !ext);
  renderTagsPanelTexts();
  const cards = $('tag-cards');
  cards.innerHTML = '';
  $('tags-empty').style.display = r.tags?.length ? 'none' : '';
  // タグカード（R24、V4）: 番号は付けない。「なぜ大切か」は 12px 太字・Gold Ink のラベル行（表示言語）＋本文
  (r.tags || []).forEach((tag) => {
    const div = document.createElement('div');
    div.className = 'tag-card';
    const why = tagWhy(tag);
    div.innerHTML = `<h3>${escapeHtml(tagTitle(tag))}</h3><p>${escapeHtml(tagDesc(tag))}</p>` +
      (why ? `<p class="why-label" lang="${DOC_LANG[resultLang] || 'en'}">${escapeHtml(tr('demo_compare_why'))}</p><p class="why">${escapeHtml(why)}</p>` : '');
    cards.appendChild(div);
  });
  if (r.cultural_gap || r.curiosity_hook) {
    $('gap-box').classList.remove('hidden');
    $('gap-text').textContent = pick(r.cultural_gap, r.cultural_gap_ja);
    $('hook-text').textContent = pick(r.curiosity_hook, r.curiosity_hook_ja);
  }
}

// 文化タグパネルの見出し・空状態・ギャップ／フックの見出し（R24、V3）: 以前は日本語固定。既存の4言語キーで出す
function renderTagsPanelTexts() {
  const lang = DOC_LANG[resultLang] || 'en';
  [['tags-title', 'demo_compare_tags'], ['tags-empty', 'tags_empty'], ['gap-title', 'demo_compare_gap'], ['hook-title', 'demo_compare_hook']]
    .forEach(([id, key]) => { $(id).textContent = tr(key); $(id).lang = lang; });
}
function updateSourceBadge(r) {
  const b = $('source-badge');
  if (!b) return;
  let text = '';
  if (r && r.source === 'registered') text = tr(r.supervised ? 'badge_supervised' : 'badge_registered');
  else if (r && typeof r.source === 'string' && r.source.indexOf('gemini') === 0) text = tr('badge_ai');
  else if (r && (r.source === 'mock' || r.source === 'demo')) text = tr('badge_demo');
  // 確認済み（監修済み）のときだけピクトグラム 12 を前に置く（DESIGN.md 4.2）
  b.innerHTML = text ? (r && r.source === 'registered' && r.supervised ? pict('p-verified') : '') + escapeHtml(text) : '';
  b.classList.toggle('hidden', !text);
}

function renderResult(r) {
  hasResult = true;
  lastResult = r;
  // 実務情報（価格・アレルギー等）は登録スポットの構造化データ専用。
  // AI生成・モック等の結果では、前に表示していた登録スポットの実務情報が
  // 残って「AIの内容に付いた情報」と誤読されないよう、ここで隠す。
  // 登録表示（source='registered'）はこの後 displaySpot が renderPractical で
  // 出し直すため、登録フローには影響しない（BUG-20261126-01）。
  if (!r || r.source !== 'registered') $('practical-box').classList.add('hidden');
  // スポット表示レイアウト（DESIGN.md 5.1）は登録表示の間だけ。AI生成・デモ結果では通常のステージに戻す
  setSpotView(!!r && r.source === 'registered');
  updateSourceBadge(r);
  renderTexts();
  const speakText = pick(r.extended_translation, r.extended_translation_ja);
  if ($('chk-speak').checked && speakText) {
    const u = new SpeechSynthesisUtterance(speakText);
    u.lang = (I18n && I18n.SPEECH_LOCALES[resultLang]) || 'en-US'; u.rate = 0.98;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  }
  placeTags(r.tags || []);
  applyResultVisibility();
  $('btn-compare').disabled = false;
  $('btn-demo-compare').disabled = false;
  updateReportButton();
}

/* ---------- 見比べシート（案D：EN・日本語の対照表示） ----------
   R28: 見出し・行見出し・閉じるは表示言語（4言語）。本文の EN と日本語には lang を付ける。
   タグの行（V8）はタイトルを太字、「なぜ大切か」をラベル行にして説明と分ける */
function compareLangBlock(langTag, label, html) {
  return `<div class="cmp-block" lang="${langTag}"><span class="cmp-tag">${escapeHtml(label)}</span>${html}</div>`;
}
function compareRow(label, en, ja) {
  if (!en && !ja) return '';
  return `<div class="cmp-row"><h4>${escapeHtml(label)}</h4>` +
    compareLangBlock('en', 'EN', `<p>${escapeHtml(en || '')}</p>`) +
    compareLangBlock('ja', '日本語', `<p>${escapeHtml(ja || '')}</p>`) + '</div>';
}
function compareTagBlock(title, desc, why) {
  const whyLabel = `<p class="why-label" lang="${DOC_LANG[resultLang] || 'en'}">${escapeHtml(tr('demo_compare_why'))}</p>`;
  return `<p class="cmp-title">${escapeHtml(title || '')}</p>` + (desc ? `<p>${escapeHtml(desc)}</p>` : '') +
    (why ? whyLabel + `<p>${escapeHtml(why)}</p>` : '');
}
function compareTagRow(label, tag) {
  if (!tag.title && !tag.title_ja) return '';
  return `<div class="cmp-row"><h4>${escapeHtml(label)}</h4>` +
    compareLangBlock('en', 'EN', compareTagBlock(tag.title, tag.description, tag.why_it_matters)) +
    compareLangBlock('ja', '日本語', compareTagBlock(tag.title_ja, tag.description_ja, tag.why_it_matters_ja)) + '</div>';
}
function renderCompareTexts() {
  const lang = DOC_LANG[resultLang] || 'en';
  $('compare').lang = lang;
  $('compare-title').textContent = tr('compare_title');
  $('btn-close-compare').textContent = tr('report_close');
  setPictLabel($('btn-compare'), 'p-compare', tr('compare_open'));
  $('btn-compare').lang = lang;
}
// 登録スポットの表示中は、パックの英語（content.en）と日本語（content.ja）をそのまま並べる（R22、B2）。
// 登録表示の結果は表示言語の1言語分しか持たないため、*_ja が無く日本語の行が空になっていた。
// AI 生成・デモの結果は従来どおり結果の *_ja を使う
function compareSource() {
  const r = lastResult;
  if (!r || r.source !== 'registered' || !currentSpot || !currentSpot.content) return r;
  const en = currentSpot.content.en || {};
  const ja = currentSpot.content.ja || {};
  const tagsEn = Array.isArray(en.tags) ? en.tags : [];
  const tagsJa = Array.isArray(ja.tags) ? ja.tags : [];
  const n = Math.max(tagsEn.length, tagsJa.length);
  const tags = [];
  for (let i = 0; i < n; i++) {
    const a = tagsEn[i] || {}; const b = tagsJa[i] || {};
    tags.push({ title: a.title, description: a.description, why_it_matters: a.why_it_matters,
      title_ja: b.title, description_ja: b.description, why_it_matters_ja: b.why_it_matters });
  }
  return {
    literal_translation: en.literal_translation, literal_translation_ja: ja.literal_translation,
    extended_translation: en.extended_translation, extended_translation_ja: ja.extended_translation,
    tags: tags,
    cultural_gap: en.cultural_gap, cultural_gap_ja: ja.cultural_gap,
    curiosity_hook: en.curiosity_hook, curiosity_hook_ja: ja.curiosity_hook,
  };
}
function openCompare() {
  const r = compareSource();
  if (!r) return;
  renderCompareTexts();
  let html = '';
  html += compareRow(tr('compare_literal'), r.literal_translation, r.literal_translation_ja);
  html += compareRow(tr('demo_compare_extended'), r.extended_translation, r.extended_translation_ja);
  (r.tags || []).forEach((tag, i) => { html += compareTagRow(tr('compare_tag') + ' ' + (i + 1), tag); });
  html += compareRow(tr('demo_compare_gap'), r.cultural_gap, r.cultural_gap_ja);
  html += compareRow(tr('demo_compare_hook'), r.curiosity_hook, r.curiosity_hook_ja);
  $('compare-body').innerHTML = html || `<p class="muted">${escapeHtml(tr('compare_empty'))}</p>`;
  $('compare').classList.remove('hidden');
}
$('btn-compare').addEventListener('click', openCompare);
$('btn-close-compare').addEventListener('click', () => $('compare').classList.add('hidden'));
// 比較モーダル（R19）: 開いたらフォーカスをモーダルの閉じるボタンへ。Esc で閉じ、開いたボタンへ戻す
// （開く処理より先に登録されるため、開き終わった次の周回でフォーカスを移す）
$('btn-compare').addEventListener('click', () => setTimeout(() => { if (!$('compare').classList.contains('hidden')) $('btn-close-compare').focus({ preventScroll: true }); }, 0));
$('btn-demo-compare').addEventListener('click', () => setTimeout(() => { if (!$('demo-compare').classList.contains('hidden')) $('btn-close-demo-compare').focus({ preventScroll: true }); }, 0));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('demo-compare').classList.contains('hidden')) { closeDemoCompare(); $('btn-demo-compare').focus(); }
  else if (!$('compare').classList.contains('hidden')) { $('compare').classList.add('hidden'); $('btn-compare').focus(); }
});

/* ---------- 比較ビュー（5-4、デモ用：直訳だけ vs 拡張翻訳） ----------
   営業デモの冒頭「直訳だけでは伝わらない」を再現する専用表示。
   明示操作（ボタン）でのみ開き、閉じれば通常表示に戻る。整形は
   demo-compare.js の純粋関数が担う。表示モードは viewMode で持ち、
   比較モード中は isComparisonMode(viewMode) で判定できる（将来の
   計測送信 3-3 は、この間は通常来訪者の計測に混ぜないために使う）。 */
const DC = window.CultureLensDemoCompare;
let viewMode = DC ? DC.VIEW_MODE_NORMAL : 'normal';
window.CultureLensViewMode = { current: () => viewMode };
function demoComparePractical() {
  // 実務情報はスポット側の構造化データ。登録表示のときだけ、そのスポットのものを渡す
  if (lastResult && lastResult.source === 'registered' && currentSpot) return currentSpot.practical || null;
  return null;
}
function demoPickText(block) {
  if (!block) return null;
  const p = I18n ? I18n.pickContent(block, resultLang, null) : null;
  return p ? p.block : null;
}
// デモ比較の実務情報（R26、P3）: 実務情報ボックスと同じ部品で、拡張翻訳の列の品名の直後に出す
function demoPracticalLines(summary) {
  if (!summary) return '';
  const html = practicalPartsHtml({
    amount: summary.price ? summary.price.amount : null,
    taxIncluded: !!(summary.price && summary.price.tax_included),
    notes: [summary.price ? summary.price.note : null, summary.portion_note],
    allergens: summary.allergens,
    dietary: summary.dietary,
    confirmed: summary.last_confirmed_at,
  });
  if (!html) return '';
  return `<div class="demo-cmp-section demo-cmp-practical"><h5>${escapeHtml(tr('practical_title'))}</h5>${html}</div>`;
}
function renderDemoCompare() {
  if (!DC || !lastResult) return;
  const cmp = DC.buildComparison(lastResult, { lang: resultLang, practical: demoComparePractical(), pickText: demoPickText });
  if (!cmp) return;
  $('demo-compare-banner').textContent = tr('demo_compare_banner');
  $('demo-compare-title').textContent = tr('demo_compare_title');
  $('btn-close-demo-compare').textContent = tr('demo_compare_close');
  const lit = cmp.literal;
  const ext = cmp.extended;
  let extHtml = '';
  if (ext.title) extHtml += `<h4>${escapeHtml(ext.title)}</h4>`;
  extHtml += demoPracticalLines(ext.practical);
  if (ext.literal_translation) extHtml += `<p>${escapeHtml(ext.literal_translation)}</p>`;
  if (ext.extended_translation) extHtml += `<p>${escapeHtml(ext.extended_translation)}</p>`;
  if (ext.scene_summary) extHtml += `<div class="demo-cmp-section"><h5>${escapeHtml(tr('demo_compare_scene'))}</h5><p>${escapeHtml(ext.scene_summary)}</p></div>`;
  if (ext.tags && ext.tags.length) {
    extHtml += `<div class="demo-cmp-section"><h5>${escapeHtml(tr('demo_compare_tags'))}</h5>` + ext.tags.map((tag) =>
      `<div class="demo-cmp-tag"><p><b>${escapeHtml(tag.title)}</b></p><p>${escapeHtml(tag.description)}</p>` +
      (tag.why_it_matters ? `<p class="demo-cmp-why">${escapeHtml(tr('demo_compare_why'))}: ${escapeHtml(tag.why_it_matters)}</p>` : '') + '</div>').join('') + '</div>';
  }
  if (ext.cultural_gap) extHtml += `<div class="demo-cmp-section"><h5>${escapeHtml(tr('demo_compare_gap'))}</h5><p>${escapeHtml(ext.cultural_gap)}</p></div>`;
  if (ext.curiosity_hook) extHtml += `<div class="demo-cmp-section"><h5>${escapeHtml(tr('demo_compare_hook'))}</h5><p>${escapeHtml(ext.curiosity_hook)}</p></div>`;
  $('demo-compare-body').innerHTML =
    '<div class="demo-cmp-cols">' +
    `<div class="demo-cmp-col demo-cmp-literal"><h3>${escapeHtml(tr('demo_compare_literal'))}</h3>` +
    (lit.title ? `<h4>${escapeHtml(lit.title)}</h4>` : '') +
    (lit.literal_translation ? `<p>${escapeHtml(lit.literal_translation)}</p>` : '') +
    '</div>' +
    `<div class="demo-cmp-col"><h3>${escapeHtml(tr('demo_compare_extended'))}</h3>${extHtml}</div>` +
    '</div>';
}
function openDemoCompare() {
  if (!lastResult || !DC) return;
  viewMode = DC.VIEW_MODE_DEMO_COMPARE;
  renderDemoCompare();
  $('demo-compare').classList.remove('hidden');
}
function closeDemoCompare() {
  viewMode = DC ? DC.VIEW_MODE_NORMAL : 'normal';
  $('demo-compare').classList.add('hidden');
}
function updateDemoCompareButton() { setPictLabel($('btn-demo-compare'), 'p-split', tr('demo_compare_open')); }
$('btn-demo-compare').addEventListener('click', openDemoCompare);
$('btn-close-demo-compare').addEventListener('click', closeDemoCompare);
updateDemoCompareButton();

/* ---------- 誤り報告（2-15、F-31） ----------
   表示内容の誤りに気づいた来訪者・事業者が、対象スポットと種別を
   選んで制作側へ送れる導線。導線はスポットか結果が表示されている
   ときだけ出し、通常の閲覧の邪魔にならない位置（結果パネル下部）に
   置く。送信は受け口の POST /report（beacon ではなく結果が返る
   fetch）で、成否をその場で伝える。自由文は任意・500字までで、
   個人情報を書かない注意書きを添える（設計 §5-4）。文面は i18n.js
   の report_* キー（4言語）。報告先は metrics.js の定数で固定。 */
function reportTargetDefault() {
  if (lastResult && lastResult.source === 'registered') return 'registered';
  if (lastResult && typeof lastResult.source === 'string' && lastResult.source) return 'ai';
  return 'other';
}
function updateReportButton() {
  const b = $('btn-report');
  if (!b) return;
  setPictLabel(b, 'p-warning', tr('report_open'));
  b.classList.toggle('hidden', !(currentSpot || lastResult));
}
function setOptionTexts(selectId, values) {
  const sel = $(selectId);
  if (!sel) return;
  for (const opt of sel.options) {
    if (values[opt.value]) opt.textContent = values[opt.value];
  }
}
function renderReportTexts() {
  if (!$('report')) return;
  $('report-title').textContent = tr('report_title');
  $('report-intro').textContent = tr('report_intro');
  $('report-reporter-label').textContent = tr('report_reporter_label');
  $('report-target-label').textContent = tr('report_target_label');
  $('report-category-label').textContent = tr('report_category_label');
  $('report-text-label').textContent = tr('report_text_label');
  $('report-text').placeholder = tr('report_text_placeholder');
  $('report-privacy').textContent = tr('report_privacy_note');
  $('btn-report-send').textContent = tr('report_send');
  $('btn-report-close').textContent = tr('report_close');
  setOptionTexts('report-reporter', { visitor: tr('report_reporter_visitor'), business: tr('report_reporter_business') });
  setOptionTexts('report-target', {
    registered: tr('report_target_registered'), ai: tr('report_target_ai'),
    practical: tr('report_target_practical'), other: tr('report_target_other'),
  });
  setOptionTexts('report-category', {
    price: tr('report_category_price'), allergen: tr('report_category_allergen'),
    hours: tr('report_category_hours'), translation: tr('report_category_translation'),
    content: tr('report_category_content'), other: tr('report_category_other'),
  });
}
// 報告の対象の品目（R27、P4）: 品名価格カードと同じく、表示言語の品名（括弧の説明を外す）＋日本語の原名
function renderReportSubject() {
  const el = $('report-subject');
  const c = currentSpot && currentSpot.content;
  const defLang = (I18n && currentPack && currentPack.facility && I18n.normalizeLang(currentPack.facility.default_lang)) || 'en';
  const disp = c && I18n ? I18n.pickContent(c, resultLang, defLang) : null;
  if (!disp || !disp.block || !disp.block.title) { el.textContent = ''; el.classList.add('hidden'); return; }
  const name = splitTitleGloss(disp.block.title).name;
  const orig = c.ja && c.ja.title;
  el.innerHTML = '<b>' + escapeHtml(name) + '</b>' + (orig && disp.lang !== 'ja' ? '<span lang="ja">' + escapeHtml(orig) + '</span>' : '');
  el.classList.remove('hidden');
}
// 誤り報告モーダル（R27、V7）: 比較モーダル2つ（R19）と同じく、開いたら閉じるボタンへフォーカス、Esc で閉じて開いたボタンへ戻す
function openReport() {
  renderReportTexts();
  renderReportSubject();
  $('report-target').value = reportTargetDefault();
  const st = $('report-status');
  st.classList.add('hidden');
  st.classList.remove('ok', 'ng');
  $('report').classList.remove('hidden');
  $('btn-report-close').focus({ preventScroll: true });
}
function closeReport() { $('report').classList.add('hidden'); $('btn-report').focus({ preventScroll: true }); }
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('report').classList.contains('hidden')) closeReport();
});
async function submitReport() {
  const st = $('report-status');
  const sendBtn = $('btn-report-send');
  st.classList.remove('hidden', 'ok', 'ng');
  if (!Metrics || !metricsSender) {
    st.textContent = tr('report_failed');
    st.classList.add('ng');
    return;
  }
  const payload = Metrics.buildReport({
    facilityId: (currentPack && currentPack.facility_id) || (facilityContext && facilityContext.facilityId) || null,
    spotCode: currentSpot ? (currentSpot.qr_code || (currentSpot.identifiers && currentSpot.identifiers.qr) || null)
      : (facilityContext && facilityContext.spotCode) || null,
    spotId: currentSpot ? (currentSpot.spot_id || null) : null,
    target: $('report-target').value,
    category: $('report-category').value,
    reporter: $('report-reporter').value,
    lang: resultLang,
    freeText: $('report-text').value,
    contentVersion: currentSpot && currentSpot.supervision ? currentSpot.supervision.content_version : null,
  });
  sendBtn.disabled = true;
  st.textContent = tr('report_sending');
  const res = await metricsSender.sendReport(payload);
  sendBtn.disabled = false;
  if (res.ok) {
    st.textContent = tr('report_sent');
    st.classList.add('ok');
    $('report-text').value = '';
  } else {
    st.textContent = tr('report_failed');
    st.classList.add('ng');
  }
}
$('btn-report').addEventListener('click', openReport);
$('btn-report-close').addEventListener('click', closeReport);
$('btn-report-send').addEventListener('click', submitReport);
renderReportTexts();
renderControlsTexts();
renderTagsPanelTexts();
renderCompareTexts();
updateReportButton();

function escapeHtml(s) { const d = document.createElement('div'); d.textContent = s ?? ''; return d.innerHTML; }

/* ---------- 設定・初期化 ---------- */
$('btn-settings').addEventListener('click', () => { $('api-key').value = getApiKey(); $('settings').classList.remove('hidden'); });
$('btn-close-settings').addEventListener('click', () => $('settings').classList.add('hidden'));
$('btn-save-key').addEventListener('click', () => { setApiKey($('api-key').value.trim()); $('settings').classList.add('hidden'); updateKeylessNotice(); });
$('chk-demo').addEventListener('change', updateKeylessNotice);
$('btn-camera').addEventListener('click', toggleCamera);
updateCameraButton();
$('btn-record').addEventListener('click', toggleRecord);
$('btn-translate').addEventListener('click', runTranslate);
$('btn-shutter').addEventListener('click', takePhoto);
$('btn-pick').addEventListener('click', () => $('file-photo').click());
$('file-photo').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  if (f) loadPhotoFile(f);
  e.target.value = '';
});
$('btn-photo-translate').addEventListener('click', runTranslate);
$('btn-photo-retake').addEventListener('click', exitPhoto);
$('btn-photo-save').addEventListener('click', () => {
  if (!currentPhoto) return;
  // 表示中の写真（カメラ映像のフレームのみ）を端末へ保存する。CultureLens は
  // 通常セッション内メモリにしか写真を持たないため、保存はこの明示操作のときだけ。
  const a = document.createElement('a');
  const t = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  a.href = currentPhoto.dataUrl;
  a.download = `culturelens-${t.getFullYear()}${pad(t.getMonth() + 1)}${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}.jpg`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  $('status-chip').textContent = '写真を端末に保存しました';
});
initPackContext();

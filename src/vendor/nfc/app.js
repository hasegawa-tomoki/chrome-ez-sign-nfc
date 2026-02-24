import { RCS380 } from './rcs380.js';
import { NFC14443A } from './nfc14443a.js';
import { EPaper } from './epaper.js';
import { prepareImageData } from './image.js';

const logArea = document.getElementById('log');
const deviceInfoArea = document.getElementById('deviceInfo');
const connectBtn = document.getElementById('connectBtn');
const disconnectBtn = document.getElementById('disconnectBtn');
const fileInput = document.getElementById('fileInput');
const preview = document.getElementById('preview');
const writeBtn = document.getElementById('writeBtn');
const progressBar = document.getElementById('progressBar');
const progressFill = document.getElementById('progressFill');
const progressText = document.getElementById('progressText');

let rcs380 = null;
let epaper = null;
let deviceInfo = null;
let imageReady = false;

function log(message) {
  const ts = new Date().toLocaleTimeString('ja-JP', { hour12: false });
  logArea.textContent += `[${ts}] ${message}\n`;
  logArea.scrollTop = logArea.scrollHeight;
  console.log(message);
}

function updateWriteBtn() {
  writeBtn.disabled = !(epaper && imageReady);
}

fileInput.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  preview.onload = () => {
    URL.revokeObjectURL(url);
    imageReady = true;
    updateWriteBtn();
    log(`画像を読み込みました: ${preview.naturalWidth}x${preview.naturalHeight}`);
  };
  preview.src = url;
});

connectBtn.addEventListener('click', async () => {
  connectBtn.disabled = true;
  deviceInfoArea.textContent = '接続中...';

  try {
    log('USB デバイスを要求中...');
    rcs380 = await RCS380.connect(log);
    log('RC-S380 に接続しました');

    log('デバイスを初期化中...');
    await rcs380.initDevice();
    log('初期化完了');

    const nfc = new NFC14443A(rcs380, log);
    log('NFC タグを検出中 (タグをリーダーに置いてください)...');
    const { uid, sak, ats } = await nfc.activate();
    log(`タグ検出成功: UID=${Array.from(uid).map(b => b.toString(16).padStart(2, '0')).join('')}, SAK=0x${sak.toString(16)}`);

    epaper = new EPaper(nfc, log);

    log('SELECT AID...');
    await epaper.selectAid();
    log('SELECT AID 成功');

    log('認証中...');
    await epaper.authenticate();
    log('認証成功');

    log('デバイス情報を取得中...');
    deviceInfo = await epaper.getDeviceInfo();
    log('デバイス情報取得成功');
    log(`  名前: ${deviceInfo.name || '(不明)'}`);
    log(`  サイズ: ${deviceInfo.width} x ${deviceInfo.height}`);
    log(`  色数: ${deviceInfo.colors}`);
    log(`  BPP: ${deviceInfo.bpp}`);
    log(`  方向: ${deviceInfo.orientationText || '(不明)'}`);

    deviceInfoArea.textContent = JSON.stringify(deviceInfo, null, 2);
    disconnectBtn.disabled = false;
    updateWriteBtn();

  } catch (e) {
    log(`ERROR: ${e.message}`);
    console.error(e);
    deviceInfoArea.textContent = `エラー: ${e.message}`;
    epaper = null;
    deviceInfo = null;
  } finally {
    connectBtn.disabled = false;
  }
});

writeBtn.addEventListener('click', async () => {
  if (!epaper || !imageReady) return;

  writeBtn.disabled = true;
  progressBar.style.display = 'block';
  progressFill.style.width = '0%';
  progressText.textContent = '画像を変換中...';

  try {
    const width = deviceInfo.width;
    const height = deviceInfo.height;

    log(`画像変換開始: ${width}x${height}`);
    const compressedBlocks = prepareImageData(preview, width, height);
    const totalSize = compressedBlocks.reduce((s, b) => s + b.length, 0);
    log(`変換完了: ${compressedBlocks.length} ブロック, 圧縮後 ${totalSize} bytes`);

    progressText.textContent = '画像を送信中...';
    await epaper.sendImageData(compressedBlocks, (current, total) => {
      const pct = Math.round((current / total) * 100);
      progressFill.style.width = pct + '%';
      progressText.textContent = `送信中... ${current}/${total} フラグメント (${pct}%)`;
    });

    progressText.textContent = 'ディスプレイを更新中...';
    progressFill.style.width = '100%';
    log('リフレッシュ中 (数秒かかります)...');
    await epaper.refreshDisplay();

    log('書き込み完了！');
    progressText.textContent = '書き込み完了';

  } catch (e) {
    log(`書き込みエラー: ${e.message}`);
    console.error(e);
    progressText.textContent = `エラー: ${e.message}`;
  } finally {
    updateWriteBtn();
  }
});

disconnectBtn.addEventListener('click', async () => {
  if (rcs380) {
    try {
      await rcs380.disconnect();
      log('切断しました');
    } catch (e) {
      log(`切断エラー: ${e.message}`);
    }
    rcs380 = null;
    epaper = null;
    deviceInfo = null;
    disconnectBtn.disabled = true;
    deviceInfoArea.textContent = '未接続';
    updateWriteBtn();
    progressBar.style.display = 'none';
    progressText.textContent = '';
  }
});

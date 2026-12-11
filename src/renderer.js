const $ = id => document.getElementById(id);
let busy = false;
const dialog = $('settingsDialog');
let previewGeneration = 0;

function updateSubtitlePreview() {
  const text = $('subtitlePreviewText');
  const frame = $('subtitlePreviewFrame');
  text.textContent = $('subtitleSample').value || ' ';
  text.style.color = $('subtitleColor').value;
  const sourceWidth = Number(frame.dataset.width) || 1280;
  const scale = frame.clientWidth / sourceWidth;
  text.style.fontSize = `${Math.max(11, Math.min(36, Number($('subtitleSize').value) * scale))}px`;
  const vertical = Math.max(0, Math.min(90, Number($('subtitleVertical').value) || 0));
  $('subtitleVerticalValue').textContent = `${vertical}%`;
  text.style.top = 'auto';
  text.style.bottom = `${vertical}%`;
}

function moveSubtitleToPointer(clientY) {
  const rect = $('subtitlePreviewFrame').getBoundingClientRect();
  if (!rect.height) return;
  const bottom = Math.max(0, Math.min(90, Math.round((rect.bottom - clientY) / rect.height * 100)));
  $('subtitleVertical').value = String(bottom);
  updateSubtitlePreview();
}

async function loadVideoPreview(input) {
  const generation = ++previewGeneration;
  const image = $('previewImage');
  const placeholder = $('previewPlaceholder');
  image.classList.add('hidden');
  image.removeAttribute('src');
  placeholder.classList.remove('hidden');
  if (!String(input || '').trim()) {
    $('previewStatus').textContent = 'Chọn video để hiện một khung hình mẫu';
    updateSubtitlePreview();
    return;
  }
  $('previewStatus').textContent = 'Đang lấy khung hình từ video…';
  try {
    const preview = await window.studio.previewVideo(input);
    if (generation !== previewGeneration) return;
    if (!preview.image) {
      $('previewStatus').textContent = preview.message;
      updateSubtitlePreview();
      return;
    }
    image.src = preview.image;
    image.classList.remove('hidden');
    placeholder.classList.add('hidden');
    const width = Number(preview.width) || 1280, height = Number(preview.height) || 720;
    $('subtitlePreviewFrame').style.aspectRatio = `${width} / ${height}`;
    $('subtitlePreviewFrame').dataset.width = width;
    $('previewStatus').textContent = `${preview.message} · ${width} × ${height}`;
    updateSubtitlePreview();
  } catch (error) {
    if (generation !== previewGeneration) return;
    $('previewStatus').textContent = error.message || 'Không tạo được khung hình xem trước.';
    updateSubtitlePreview();
  }
}

$('settingsOpen').onclick = () => dialog.showModal();
$('speechSpeed').oninput = () => { $('speedValue').textContent = `${Number($('speechSpeed').value).toFixed(2)}×`; };
$('subtitleSize').oninput = () => { $('subtitleSizeValue').textContent = `${$('subtitleSize').value} px`; updateSubtitlePreview(); };
$('subtitleColor').oninput = updateSubtitlePreview;
$('subtitleVertical').oninput = updateSubtitlePreview;
$('subtitleSample').oninput = updateSubtitlePreview;
$('subtitlePreviewText').onpointerdown = event => {
  if (event.button !== 0) return;
  event.preventDefault();
  $('subtitlePreviewText').setPointerCapture(event.pointerId);
  moveSubtitleToPointer(event.clientY);
};
$('subtitlePreviewText').onpointermove = event => {
  if ($('subtitlePreviewText').hasPointerCapture(event.pointerId)) moveSubtitleToPointer(event.clientY);
};
$('subtitlePreviewText').onpointerup = event => {
  if ($('subtitlePreviewText').hasPointerCapture(event.pointerId)) $('subtitlePreviewText').releasePointerCapture(event.pointerId);
};
$('subtitlePreviewText').onpointercancel = event => {
  if ($('subtitlePreviewText').hasPointerCapture(event.pointerId)) $('subtitlePreviewText').releasePointerCapture(event.pointerId);
};
updateSubtitlePreview();
$('source').onchange = () => loadVideoPreview($('source').value);
$('browse').onclick = async () => {
  const file = await window.studio.pickVideo();
  if (file) { $('source').value = file; $('fileHint').textContent = file; loadVideoPreview(file); }
};
$('chooseOutput').onclick = async () => {
  try {
    const dir = await window.studio.pickOutputDir();
    if (dir) {
      $('outDir').value = dir;
      await window.studio.saveOutputDir(dir);
      $('outputHint').textContent = 'Đã lưu thư mục xuất.';
    }
  } catch (err) { $('outputHint').textContent = err.message; }
};
$('saveKey').onclick = async e => {
  e.preventDefault();
  try {
    const result = await window.studio.saveKey($('apiKey').value);
    $('apiKey').value = '';
    $('keyStatus').textContent = result.configured ? 'Đã lưu key mã hóa trên máy.' : 'Đã xóa key.';
  } catch (err) { $('keyStatus').textContent = err.message; }
};
$('clearKey').onclick = async () => {
  await window.studio.saveKey(''); $('apiKey').value = ''; $('keyStatus').textContent = 'Đã xóa key đã lưu.';
};
window.studio.getSettings().then(s => {
  $('keyStatus').textContent = s.configured ? 'Đã có API key.' : 'Chưa cấu hình API key.';
  $('outDir').value = s.outputDir;
}).catch(err => { $('keyStatus').textContent = err.message; });

window.studio.onProgress(p => {
  $('status').textContent = p.message;
  $('progressText').textContent = p.message;
  $('progressBar').style.width = `${p.percent}%`;
  $('percent').textContent = `${p.percent}%`;
  const order = ['download','audio','asr','translate','tts','mux','done'];
  document.querySelectorAll('.steps>div').forEach(el => {
    const cur = order.indexOf(p.stage), step = order.indexOf(el.dataset.stage);
    el.classList.toggle('done', step < cur); el.classList.toggle('active', step === cur);
  });
});

window.studio.onSegments(({ phase, segments }) => {
  const panel = $('transcriptPanel');
  const root = $('transcriptRows');
  const wasHidden = panel.classList.contains('hidden');
  root.replaceChildren();
  panel.classList.remove('hidden');
  $('transcriptStatus').textContent = phase === 'source'
    ? 'Đã trích xuất lời nói · đang dịch tự động…'
    : 'Đã dịch xong · đang tiếp tục tạo giọng và ghép video.';
  for (const segment of segments) {
    const row = document.createElement('div'); row.className = 'transcript-row';
    const time = document.createElement('span'); time.className = 'transcript-time';
    time.textContent = `${Number(segment.start || 0).toFixed(1)}s – ${Number(segment.end || 0).toFixed(1)}s`;
    const speaker = document.createElement('span'); speaker.className = 'transcript-speaker';
    speaker.textContent = `Người nói ${Number(segment.speakerId || 0) + 1}`;
    time.append(speaker);
    const source = document.createElement('div'); source.className = 'transcript-source'; source.textContent = segment.source || '';
    const translated = document.createElement('div'); translated.className = 'transcript-translated';
    translated.textContent = segment.translated || 'Đang chờ bản dịch…';
    row.append(time, source, translated); root.append(row);
  }
  if (phase === 'source' && wasHidden) panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
});

$('start').onclick = async () => {
  if (busy) return;
  busy = true;
  $('start').disabled = true;
  $('error').classList.add('hidden');
  $('result').classList.add('hidden');
  $('progressBar').style.width = '2%'; $('percent').textContent = '…';
  $('status').textContent = 'Đang chạy toàn bộ quy trình…';
  try {
    const result = await window.studio.runJob({
      input: $('source').value,
      target: $('target').value,
      outputDir: $('outDir').value || undefined,
      speechSpeed: Number($('speechSpeed').value),
      subtitleSize: Number($('subtitleSize').value),
      subtitleColor: $('subtitleColor').value,
      subtitleVertical: Number($('subtitleVertical').value)
    });
    $('result').classList.remove('hidden');
    const label = document.createElement('b'); label.textContent = result.output;
    const open = document.createElement('button'); open.className = 'secondary'; open.textContent = 'Mở thư mục';
    open.onclick = () => window.studio.openFolder(result.folder);
    $('result').replaceChildren('Video đã xuất: ', label, open);
    $('status').textContent = 'Hoàn tất';
  } catch (err) {
    $('error').textContent = err.message || String(err);
    $('error').classList.remove('hidden');
    $('status').textContent = 'Tác vụ chưa hoàn tất';
  } finally {
    busy = false;
    $('start').disabled = false;
  }
};

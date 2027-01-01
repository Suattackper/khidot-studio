const $ = id => document.getElementById(id);
let busy = false;
let activeReviewMode = false;
let previewGeneration = 0;
let previewTimer;
let currentPreviewInput = '';
let modelDownloadBusy = false;
let modelCatalog = null;
let savePreferencesTimer;
let estimateTimer;
let piperVoiceProfiles = [];
let piperVoiceProfilesPromise;
let speakerVoiceById = {};
const translatedVoicePreviewCache = new Map();

function enhanceSelect(select) {
  if (!select || select.dataset.customized === 'true') return;
  select.dataset.customized = 'true';
  select.classList.add('select-native-hidden');
  const shell = document.createElement('div'); shell.className = 'custom-select';
  const trigger = document.createElement('button'); trigger.type = 'button'; trigger.className = 'custom-select-trigger'; trigger.setAttribute('aria-haspopup', 'listbox');
  const labelText = select.getAttribute('aria-label') || select.closest('label')?.firstChild?.textContent?.trim() || 'Chọn một mục';
  trigger.setAttribute('aria-label', labelText); trigger.setAttribute('aria-expanded', 'false');
  const value = document.createElement('span'); value.className = 'custom-select-value';
  const arrow = document.createElement('span'); arrow.className = 'custom-select-arrow'; arrow.setAttribute('aria-hidden', 'true');
  trigger.append(value, arrow);
  const menu = document.createElement('div'); menu.className = 'custom-select-menu'; menu.setAttribute('role', 'listbox'); menu.hidden = true;
  shell.append(trigger); select.insertAdjacentElement('afterend', shell);

  const refresh = () => {
    const selected = select.options[select.selectedIndex];
    value.textContent = selected?.textContent || 'Chọn…';
    trigger.disabled = select.disabled;
    menu.replaceChildren();
    [...select.options].forEach(option => {
      const item = document.createElement('button'); item.type = 'button'; item.className = 'custom-select-option';
      item.setAttribute('role', 'option'); item.setAttribute('aria-selected', String(option.value === select.value));
      item.disabled = option.disabled; item.textContent = option.textContent;
      item.onclick = () => {
        if (option.disabled) return;
        select.value = option.value;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
        closeMenu(true);
      };
      menu.append(item);
    });
  };
  const closeMenu = (restoreFocus = false) => {
    menu.hidden = true; trigger.setAttribute('aria-expanded', 'false');
    if (menu.isConnected) menu.remove();
    if (restoreFocus) trigger.focus();
  };
  const openMenu = (focusSelected = true) => {
    if (trigger.disabled) return;
    select._onCustomOpen?.();
    refresh(); document.body.append(menu); menu.hidden = false; trigger.setAttribute('aria-expanded', 'true');
    const rect = trigger.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    const openAbove = below < Math.min(220, menu.scrollHeight) && above > below;
    menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - rect.width - 8))}px`;
    menu.style.width = `${rect.width}px`;
    menu.style.maxHeight = `${Math.max(100, Math.min(280, openAbove ? above : below))}px`;
    if (openAbove) { menu.style.bottom = `${window.innerHeight - rect.top + 5}px`; menu.style.top = 'auto'; }
    else { menu.style.top = `${rect.bottom + 5}px`; menu.style.bottom = 'auto'; }
    if (focusSelected) menu.querySelector('[aria-selected="true"]:not(:disabled)')?.focus();
  };
  trigger.onclick = () => menu.hidden ? openMenu() : closeMenu();
  trigger.onkeydown = event => {
    if (['ArrowDown','ArrowUp','Enter',' '].includes(event.key)) { event.preventDefault(); openMenu(); }
  };
  menu.onkeydown = event => {
    const items = [...menu.querySelectorAll('.custom-select-option:not(:disabled)')];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); items[Math.min(items.length - 1, index + 1)]?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); items[Math.max(0, index - 1)]?.focus(); }
    else if (event.key === 'Home') { event.preventDefault(); items[0]?.focus(); }
    else if (event.key === 'End') { event.preventDefault(); items.at(-1)?.focus(); }
  };
  select.addEventListener('change', refresh);
  select.addEventListener('input', refresh);
  new MutationObserver(refresh).observe(select, { childList: true, subtree: true, attributes: true });
  select._refreshCustomSelect = refresh;
  shell._closeCustomSelect = closeMenu;
  refresh();
}

document.addEventListener('pointerdown', event => {
  if (event.target.closest('.custom-select-menu, .custom-select')) return;
  document.querySelectorAll('.custom-select-menu:not([hidden])').forEach(menu => {
    const shell = document.querySelector('.custom-select-trigger[aria-expanded="true"]')?.closest('.custom-select');
    shell?._closeCustomSelect?.(false);
  });
});
window.addEventListener('scroll', event => { if (!event.target.closest?.('.custom-select-menu')) document.querySelectorAll('.custom-select-trigger[aria-expanded="true"]').forEach(button => button.closest('.custom-select')?._closeCustomSelect?.()); }, true);
window.addEventListener('resize', () => document.querySelectorAll('.custom-select-trigger[aria-expanded="true"]').forEach(button => button.closest('.custom-select')?._closeCustomSelect?.()));

function formatDuration(seconds) {
  const value = Math.max(0, Math.round(seconds));
  return value < 60 ? `${value} giây` : `${Math.floor(value / 60)} phút ${value % 60 ? `${value % 60} giây` : ''}`.trim();
}
async function updateProcessEstimate() {
  const input = $('source').value.trim();
  const output = $('processEstimate');
  if (!input || /^https?:\/\//i.test(input)) { output.textContent = input ? 'URL trực tiếp · chưa có thời lượng' : 'Chọn video để ước tính thời gian'; return; }
  output.textContent = 'Đang đọc thời lượng video…';
  try {
    const duration = await window.studio.getVideoDuration(input);
    if (!duration) { output.textContent = 'Không đọc được thời lượng video'; return; }
    output.innerHTML = `Video ${formatDuration(duration)}<strong>Ước tính ${formatDuration(duration * 2)} – ${formatDuration(duration * 6)}</strong><small>Ước tính sơ bộ, tùy CPU, model và âm thanh</small>`;
  } catch { output.textContent = 'Chưa thể ước tính thời gian'; }
}

function navigateTo(view) {
  document.querySelectorAll('.app-view').forEach(panel => panel.classList.toggle('active', panel.dataset.viewPanel === view));
  document.querySelectorAll('.nav-item[data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  $('appMain').scrollTop = 0;
  window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

document.querySelectorAll('.nav-item[data-view]').forEach(button => button.addEventListener('click', () => navigateTo(button.dataset.view)));
document.querySelectorAll('[data-go-view]').forEach(button => button.addEventListener('click', () => navigateTo(button.dataset.goView)));

function updateSubtitlePreview(renderFrame = true) {
  const text = $('subtitlePreviewText');
  const frame = $('subtitlePreviewFrame');
  const color = id => /^#[0-9a-f]{6}$/i.test($(id).value) ? $(id).value : '#ffffff';
  const textColor = color('subtitleColor'), outlineColor = color('subtitleOutlineColor'), backgroundColor = color('subtitleBackgroundColor');
  text.textContent = $('subtitleSample').value || ' ';
  text.style.color = textColor;
  [['subtitleColor', textColor], ['subtitleOutlineColor', outlineColor], ['subtitleBackgroundColor', backgroundColor]].forEach(([id, value]) => {
    const hex = $(`${id}Hex`); if (hex && document.activeElement !== hex) hex.value = value.toUpperCase();
  });
  const sourceWidth = Number(frame.dataset.width) || 1280;
  const scale = frame.clientWidth / sourceWidth;
  text.style.fontSize = `${Math.max(11, Math.min(36, Number($('subtitleSize').value) * scale))}px`;
  const vertical = Math.max(0, Math.min(90, Number($('subtitleVertical').value) || 0));
  $('subtitleVerticalValue').textContent = `${vertical}%`;
  const placement = $('subtitlePlacement').value;
  const alignment = $('subtitleAlignment').value;
  text.style.top = placement === 'top' ? `${vertical}%` : placement === 'middle' ? `${40 + vertical}%` : 'auto';
  text.style.bottom = placement === 'bottom' ? `${vertical}%` : 'auto';
  text.style.left = alignment === 'center' ? '50%' : alignment === 'left' ? '4%' : 'auto';
  text.style.right = alignment === 'right' ? '4%' : 'auto';
  text.style.width = 'max-content';
  text.style.maxWidth = '92%';
  text.style.transform = alignment === 'center' ? 'translateX(-50%)' : 'none';
  if (placement === 'middle') text.style.transform += ' translateY(-50%)';
  text.style.textAlign = alignment;
  text.style.fontFamily = `'${$('subtitleFont').value}', 'Segoe UI', sans-serif`;
  text.style.fontWeight = $('subtitleBold').checked ? '700' : '400';
  const outline = Number($('subtitleOutline').value) || 0;
  const shadow = Number($('subtitleShadow').value) || 0;
  text.style.webkitTextStroke = outline ? `${Math.max(.4, outline * .55)}px ${outlineColor}` : '0 transparent';
  text.style.textShadow = shadow ? `0 ${shadow}px ${shadow * 2}px #000` : 'none';
  const bgOpacity = Number($('subtitleBackgroundOpacity').value) || 0;
  const bg = backgroundColor;
  text.style.background = bgOpacity ? `${bg}${Math.round(bgOpacity / 100 * 255).toString(16).padStart(2,'0')}` : 'transparent';
  text.style.padding = bgOpacity ? '3px 9px' : '0';
  text.style.borderRadius = bgOpacity ? '4px' : '0';
  $('subtitleOutlineValue').textContent = String(outline);
  $('subtitleShadowValue').textContent = String(shadow);
  $('subtitleBackgroundOpacityValue').textContent = `${bgOpacity}%`;
  if (renderFrame && currentPreviewInput && currentPreviewInput === $('source').value.trim()) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => loadVideoPreview(currentPreviewInput), 280);
  }
}

function moveSubtitleToPointer(clientY) {
  const rect = $('subtitlePreviewFrame').getBoundingClientRect();
  if (!rect.height) return;
  const placement = $('subtitlePlacement').value;
  const offset = placement === 'top' ? (clientY - rect.top) / rect.height * 100
    : placement === 'middle' ? (clientY - rect.top) / rect.height * 100 - 40
      : (rect.bottom - clientY) / rect.height * 100;
  $('subtitleVertical').value = String(Math.max(0, Math.min(20, offset.toFixed(1))));
  updateSubtitlePreview(false);
}

async function loadVideoPreview(input, sourceChanged = false) {
  const generation = ++previewGeneration;
  const image = $('previewImage');
  const placeholder = $('previewPlaceholder');
  currentPreviewInput = String(input || '').trim();
  if (sourceChanged) {
    image.classList.add('hidden');
    image.removeAttribute('src');
    placeholder.classList.remove('hidden');
    $('subtitlePreviewText').classList.remove('hidden');
  }
  if (!currentPreviewInput) {
    $('previewStatus').textContent = 'Chọn video để hiện một khung hình mẫu';
    image.classList.add('hidden');
    placeholder.classList.remove('hidden');
    $('subtitlePreviewText').classList.remove('hidden');
    return;
  }
  $('previewStatus').textContent = 'Đang render khung hình và phụ đề…';
  try {
    const preview = await window.studio.previewVideo({
      input: currentPreviewInput,
      sample: $('subtitleSample').value,
      subtitleSize: Number($('subtitleSize').value),
      subtitleColor: $('subtitleColor').value,
      subtitleVertical: Number($('subtitleVertical').value),
      subtitleFont: $('subtitleFont').value,
      subtitleBold: $('subtitleBold').checked,
      subtitleOutline: Number($('subtitleOutline').value),
      subtitleOutlineColor: $('subtitleOutlineColor').value,
      subtitleShadow: Number($('subtitleShadow').value),
      subtitleBackgroundOpacity: Number($('subtitleBackgroundOpacity').value),
      subtitleBackgroundColor: $('subtitleBackgroundColor').value,
      subtitlePlacement: $('subtitlePlacement').value,
      subtitleAlignment: $('subtitleAlignment').value
    });
    if (generation !== previewGeneration) return;
    if (!preview.image) {
      $('previewStatus').textContent = preview.message;
      image.classList.add('hidden');
      placeholder.classList.remove('hidden');
      $('subtitlePreviewText').classList.remove('hidden');
      return;
    }
    image.src = preview.image;
    image.classList.remove('hidden');
    placeholder.classList.add('hidden');
    $('subtitlePreviewText').classList.remove('hidden');
    const width = Number(preview.width) || 1280, height = Number(preview.height) || 720;
    $('subtitlePreviewFrame').style.aspectRatio = `${width} / ${height}`;
    $('subtitlePreviewFrame').dataset.width = width;
    $('previewStatus').textContent = `${preview.message} · ${width} × ${height}`;
  } catch (error) {
    if (generation !== previewGeneration) return;
    $('previewStatus').textContent = error.message || 'Không tạo được khung hình xem trước.';
    if (sourceChanged) { image.classList.add('hidden'); placeholder.classList.remove('hidden'); }
  }
}

function subtitlePreferences() {
  return {
    subtitleSize: Number($('subtitleSize').value), subtitleColor: $('subtitleColor').value,
    subtitleVertical: Number($('subtitleVertical').value), subtitleFont: $('subtitleFont').value,
    subtitleBold: $('subtitleBold').checked, subtitleOutline: Number($('subtitleOutline').value),
    subtitleOutlineColor: $('subtitleOutlineColor').value, subtitleShadow: Number($('subtitleShadow').value),
    subtitleBackgroundOpacity: Number($('subtitleBackgroundOpacity').value), subtitleBackgroundColor: $('subtitleBackgroundColor').value,
    subtitlePlacement: $('subtitlePlacement').value, subtitleAlignment: $('subtitleAlignment').value
  };
}
function savePreferencesSoon() {
  clearTimeout(savePreferencesTimer);
  $('settingsSaveStatus').textContent = 'Đang lưu tùy chọn…';
  savePreferencesTimer = setTimeout(async () => {
    try {
      await window.studio.savePreferences({
        preferences: { theme: $('themeSetting').value, accent: $('accentSetting').value, density: $('densitySetting').value },
        subtitle: subtitlePreferences(), speechSpeed: Number($('speechSpeed').value), videoSpeed: Number($('videoSpeed').value),
        backgroundDuringSpeech: Number($('backgroundDuringSpeech').value) / 100,
        voice: {
          mode: $('voiceAssignmentMode').value,
          speakerId: modelCatalog?.selectedTts === 'piper-vi-vivos' ? Number($('voicePreviewSpeaker').value) : undefined,
          vieneuVoice: modelCatalog?.selectedTts === 'vieneu-v3-turbo' ? $('voicePreviewSpeaker').value : undefined,
          speakerById: { ...speakerVoiceById }
        }
      });
      $('settingsSaveStatus').textContent = 'Đã lưu tùy chọn.';
    } catch (error) { $('settingsSaveStatus').textContent = `Không lưu được cài đặt: ${error.message || error}`; }
  }, 360);
}
function applyAppearance(theme, accent, density) {
  const resolvedTheme = theme === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : theme;
  document.body.dataset.theme = resolvedTheme;
  document.body.dataset.accent = accent;
  document.body.dataset.density = density;
  document.body.classList.toggle('compact', density === 'compact');
}

$('speechSpeed').oninput = () => { $('speedValue').textContent = `${Number($('speechSpeed').value).toFixed(2)}×`; savePreferencesSoon(); };
$('videoSpeed').oninput = () => { $('videoSpeedValue').textContent = `${Number($('videoSpeed').value).toFixed(2)}×`; savePreferencesSoon(); };
$('backgroundDuringSpeech').oninput = () => { $('backgroundDuringSpeechValue').textContent = `${$('backgroundDuringSpeech').value}%`; savePreferencesSoon(); };
for (const id of ['subtitleSize','subtitleColor','subtitleVertical','subtitleSample','subtitleFont','subtitleBold','subtitleOutline','subtitleOutlineColor','subtitleShadow','subtitleBackgroundOpacity','subtitleBackgroundColor','subtitlePlacement','subtitleAlignment']) {
  $(id).addEventListener('input', () => { updateSubtitlePreview(); savePreferencesSoon(); });
  $(id).addEventListener('change', () => { updateSubtitlePreview(); savePreferencesSoon(); });
}
for (const hex of document.querySelectorAll('[data-hex-for]')) {
  const color = $(hex.dataset.hexFor);
  const syncColor = () => {
    const value = hex.value.trim();
    if (/^#[0-9a-f]{6}$/i.test(value)) {
      color.value = value.toLowerCase();
      color.dispatchEvent(new Event('input', { bubbles: true }));
    }
  };
  hex.addEventListener('input', syncColor);
  hex.addEventListener('change', () => {
    syncColor();
    if (/^#[0-9a-f]{6}$/i.test(hex.value.trim())) hex.value = hex.value.trim().toUpperCase();
  });
}
for (const id of ['themeSetting','accentSetting','densitySetting']) $(id).addEventListener('change', () => {
  applyAppearance($('themeSetting').value, $('accentSetting').value, $('densitySetting').value); savePreferencesSoon();
});
$('subtitlePreviewFrame').onpointerdown = event => {
  if (event.button !== 0) return;
  event.preventDefault();
  $('subtitlePreviewFrame').setPointerCapture(event.pointerId);
  moveSubtitleToPointer(event.clientY);
};
$('subtitlePreviewFrame').onpointermove = event => {
  if ($('subtitlePreviewFrame').hasPointerCapture(event.pointerId)) moveSubtitleToPointer(event.clientY);
};
$('subtitlePreviewFrame').onpointerup = event => {
  if ($('subtitlePreviewFrame').hasPointerCapture(event.pointerId)) $('subtitlePreviewFrame').releasePointerCapture(event.pointerId);
  if (currentPreviewInput) loadVideoPreview(currentPreviewInput);
};
$('subtitlePreviewFrame').onpointercancel = event => {
  if ($('subtitlePreviewFrame').hasPointerCapture(event.pointerId)) $('subtitlePreviewFrame').releasePointerCapture(event.pointerId);
};
updateSubtitlePreview();
$('source').onchange = () => loadVideoPreview($('source').value, true);
$('source').addEventListener('change', () => { clearTimeout(estimateTimer); estimateTimer = setTimeout(updateProcessEstimate, 200); });
$('browse').onclick = async () => {
  const file = await window.studio.pickVideo();
  if (file) { $('source').value = file; $('fileHint').textContent = file; loadVideoPreview(file, true); updateProcessEstimate(); }
};
$('chooseOutput').onclick = async () => {
  try {
    const dir = await window.studio.pickOutputDir();
    if (dir) {
      $('outDir').value = dir;
      await window.studio.saveOutputDir(dir);
      $('outputHint').textContent = 'Đã lưu thư mục xuất.';
      $('outputSummary').textContent = `Đầu ra · ${dir}`;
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
  try { await window.studio.saveKey(''); $('apiKey').value = ''; $('keyStatus').textContent = 'Đã xóa key đã lưu.'; }
  catch (error) { $('keyStatus').textContent = error.message || String(error); }
};
window.studio.getSettings().then(s => {
  $('keyStatus').textContent = s.configured ? 'Đã có API key.' : 'Chưa cấu hình API key.';
  $('outDir').value = s.outputDir;
  if (s.defaultOutputDir) $('outputHint').textContent = `Mặc định: ${s.defaultOutputDir}`;
  $('outputSummary').textContent = `Đầu ra · ${s.outputDir}`;
  $('modelStoragePath').textContent = s.modelDirectory;
  $('appDataPath').textContent = s.modelDirectory || s.userDataDirectory;
  const prefs = s.preferences || {};
  $('themeSetting').value = prefs.theme || 'dark'; $('accentSetting').value = prefs.accent || 'lime'; $('densitySetting').value = prefs.density || 'comfortable';
  applyAppearance($('themeSetting').value, $('accentSetting').value, $('densitySetting').value);
  const subtitle = s.subtitle || {};
  for (const [key, id] of Object.entries({ subtitleSize:'subtitleSize', subtitleColor:'subtitleColor', subtitleVertical:'subtitleVertical', subtitleFont:'subtitleFont', subtitleBold:'subtitleBold', subtitleOutline:'subtitleOutline', subtitleOutlineColor:'subtitleOutlineColor', subtitleShadow:'subtitleShadow', subtitleBackgroundOpacity:'subtitleBackgroundOpacity', subtitleBackgroundColor:'subtitleBackgroundColor', subtitlePlacement:'subtitlePlacement', subtitleAlignment:'subtitleAlignment' })) {
    if (subtitle[key] !== undefined) {
      if ($(id).type === 'checkbox') $(id).checked = Boolean(subtitle[key]); else $(id).value = String(subtitle[key]);
    }
  }
  $('speechSpeed').value = String(s.speechSpeed || 1.0); $('speedValue').textContent = `${Number($('speechSpeed').value).toFixed(2)}×`;
  $('videoSpeed').value = String(s.videoSpeed || 1.0); $('videoSpeedValue').textContent = `${Number($('videoSpeed').value).toFixed(2)}×`;
  const savedBackground = Number(s.backgroundDuringSpeech);
  $('backgroundDuringSpeech').value = String(Math.round((!savedBackground || savedBackground === 0.65 ? 1 : savedBackground) * 100)); $('backgroundDuringSpeechValue').textContent = `${$('backgroundDuringSpeech').value}%`;
  $('voiceAssignmentMode').value = s.voice?.mode || 'match';
  $('voicePreviewSpeaker').value = String(Math.max(0, Math.min(64, Number(s.voice?.speakerId) || 0)));
  speakerVoiceById = s.voice?.speakerById && typeof s.voice.speakerById === 'object' ? { ...s.voice.speakerById } : {};
  for (const colorId of ['subtitleColor','subtitleOutlineColor','subtitleBackgroundColor']) $(`${colorId}Hex`).value = $(colorId).value.toUpperCase();
  document.querySelectorAll('select').forEach(select => select._refreshCustomSelect?.());
  updateSubtitlePreview();
}).catch(err => { $('keyStatus').textContent = err.message; });

function installVoicePreviewOptions() {
  const select = $('voicePreviewSpeaker');
  select._onCustomOpen = () => { if (modelCatalog?.selectedTts === 'piper-vi-vivos') void loadPiperVoiceProfiles(); };
  select.replaceChildren();
  for (let id = 0; id < 65; id++) {
    const option = document.createElement('option'); option.value = String(id); option.textContent = `Piper VIVOS · Giọng ${String(id + 1).padStart(2, '0')}`;
    select.append(option);
  }
}

function renderModels(catalog) {
  const mainEl = $('appMain');
  const savedScroll = mainEl ? mainEl.scrollTop : 0;
  modelCatalog = catalog;
  const root = $('modelCards'); root.replaceChildren();
  const selected = catalog.selectedAsr;
  const groupLabels = { asr: 'Nhận diện lời nói', speaker: 'Phân biệt người nói', separation: 'Tách giọng và nhạc', tts: 'Giọng đọc offline' };
  for (const groupName of ['asr','speaker','separation','tts']) {
    const entries = catalog.items.filter(item => item.category === groupName);
    if (!entries.length) continue;
    const group = document.createElement('section'); group.className = 'model-group';
    const groupHeading = document.createElement('div'); groupHeading.className = 'model-group-heading';
    const heading = document.createElement('h3'); heading.textContent = groupLabels[groupName];
    const count = document.createElement('span'); count.textContent = `${entries.length} model`;
    groupHeading.append(heading, count);
    const groupGrid = document.createElement('div'); groupGrid.className = 'model-group-grid';
    group.append(groupHeading, groupGrid);
    for (const item of entries) {
    const card = document.createElement('article'); card.className = 'model-card'; card.dataset.modelKey = item.key;
    const head = document.createElement('div'); head.className = 'model-card-head';
    const titleWrap = document.createElement('div');
    const category = document.createElement('div'); category.className = 'model-category';
    category.textContent = item.category === 'asr' ? 'NHẬN DIỆN LỜI NÓI' : item.category === 'speaker' ? 'PHÂN BIỆT NGƯỜI NÓI' : item.category === 'separation' ? 'TÁCH ÂM THANH' : 'GIỌNG ĐỌC OFFLINE';
    const title = document.createElement('h3'); title.textContent = item.name;
    const note = document.createElement('p'); note.textContent = item.note;
    titleWrap.append(category, title, note);
    const state = document.createElement('span'); state.className = `model-state${item.installed ? ' installed' : ''}`;
    state.textContent = item.installed ? (item.selected ? 'Đang dùng' : 'Đã tải') : item.selected ? 'Đã chọn · chưa tải' : 'Chưa tải';
    head.append(titleWrap, state);
    const meta = document.createElement('div'); meta.className = 'model-meta';
    const size = document.createElement('span'); size.textContent = item.size;
    const license = document.createElement('span'); license.textContent = item.license;
    meta.append(size, license);
    const actions = document.createElement('div'); actions.className = 'model-actions';
    const details = document.createElement('button'); details.className = 'ghost model-detail-button'; details.textContent = 'Chi tiết';
    details.onclick = () => showModelDetails(item); actions.append(details);
    if (item.category === 'asr') {
      if (!item.installed) {
        const download = document.createElement('button'); download.className = 'secondary'; download.textContent = 'Tải model';
        download.onclick = () => downloadOneModel(item.key); actions.append(download);
      }
      const choose = document.createElement('button'); choose.className = `ghost select-model${item.selected ? ' selected' : ''}`;
      choose.disabled = !item.installed || item.selected; choose.textContent = item.selected ? (item.installed ? 'Model đang dùng' : 'Đã chọn · cần tải') : 'Chọn model này';
      choose.onclick = async () => {
        try { await window.studio.selectAsrModel(item.modelId); await refreshModels(); $('modelManagerStatus').textContent = `${item.name} được chọn làm model nhận diện.`; }
        catch (error) { $('modelManagerStatus').textContent = error.message || String(error); }
      };
      actions.append(choose);
    } else if (item.category === 'tts') {
      if (!item.installed && item.key !== 'piper-vi-custom') {
        const download = document.createElement('button'); download.className = 'secondary'; download.textContent = 'Tải giọng';
        download.onclick = () => downloadOneModel(item.key); actions.append(download);
      }
      const choose = document.createElement('button'); choose.className = `ghost select-model${item.selected ? ' selected' : ''}`;
      choose.disabled = !item.installed || item.selected; choose.textContent = item.selected ? (item.installed ? 'Giọng đang dùng' : 'Đã chọn · cần tải') : 'Chọn giọng này';
      choose.onclick = async () => {
        try { renderModels(await window.studio.selectTtsVoice(item.key)); $('modelManagerStatus').textContent = `${item.name} được chọn làm giọng đọc tiếng Việt.`; }
        catch (error) { $('modelManagerStatus').textContent = error.message || String(error); }
      };
      actions.append(choose);
    } else {
      const action = document.createElement('button'); action.className = item.installed ? 'ghost' : 'secondary';
      action.disabled = item.installed; action.textContent = item.installed ? 'Đã cài trên máy' : 'Tải model';
      action.onclick = () => downloadOneModel(item.key); actions.append(action);
    }
    const progress = document.createElement('div'); progress.className = 'model-progress hidden'; progress.innerHTML = '<div></div>';
    const progressFill = progress.firstElementChild;
    card.append(head, meta, actions, progress); groupGrid.append(card);
    card._progressFill = progressFill; card._progressTrack = progress;
    }
    root.append(group);
  }
  const hasAnyTts = catalog.items.some(item => item.category === 'tts' && item.installed);
  const coreReady = [
    Boolean(catalog.items.find(item => item.modelId === selected)?.installed),
    Boolean(catalog.items.find(item => item.key === 'speaker-diarization')?.installed),
    Boolean(catalog.items.find(item => item.key === 'source-separation')?.installed),
    hasAnyTts
  ].filter(Boolean).length;
  $('modelNavBadge').textContent = `${coreReady}/4`;
  $('modelSetupBanner').classList.toggle('hidden', coreReady === 4);
  $('workflowModelSummary').textContent = `${coreReady}/4 đã sẵn sàng`;
  $('voicePreviewButton').disabled = !hasAnyTts;
  const activeTts = catalog.items.find(item => item.category === 'tts' && item.selected)
    || catalog.items.find(item => item.category === 'tts' && item.installed);
  const previewSelect = $('voicePreviewSpeaker');
  const activeKey = activeTts?.key || '';
  const keyChanged = previewSelect.dataset.voiceCatalogKey !== activeKey;
  previewSelect.dataset.voiceCatalogKey = activeKey;
  if (activeTts && activeTts.key === 'vieneu-v3-turbo') {
    const prevVal = keyChanged ? '' : previewSelect.value;
    previewSelect.replaceChildren();
    const list = Array.isArray(activeTts.voices) && activeTts.voices.length
      ? activeTts.voices
      : [{ id: 'Hải Đăng', label: 'Hải Đăng (Nam - Bắc)' }];
    for (const v of list) {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = v.label || v.id;
      previewSelect.append(opt);
    }
    const preferred = list.find(v => v.id === prevVal)?.id || activeTts.defaultVoiceId || list[0].id;
    previewSelect.value = preferred;
    previewSelect._refreshCustomSelect?.();
  } else if (activeTts && activeTts.key === 'piper-vi-vivos') {
    if (keyChanged || previewSelect.options.length !== 65) {
      installVoicePreviewOptions();
      previewSelect._refreshCustomSelect?.();
    }
  } else if (activeTts) {
    previewSelect.replaceChildren();
    const opt = document.createElement('option');
    opt.value = '0';
    opt.textContent = activeTts.name;
    previewSelect.append(opt);
    previewSelect.value = '0';
    previewSelect._refreshCustomSelect?.();
  }
  $('voicePreviewStatus').textContent = hasAnyTts
    ? `Đang chọn: ${activeTts?.name || 'Piper tiếng Việt'}. Nhập câu ngắn rồi bấm Nghe thử.`
    : 'Tải model giọng tiếng Việt trước, sau đó nghe thử từng giọng ở đây.';
  $('modelStoragePath').textContent = catalog.directory || '—';
  if (mainEl) mainEl.scrollTop = savedScroll;
}

async function refreshSetupSystemInfo(fallbackDir) {
  try {
    const info = await window.studio.getSystemInfo();
    $('setupCpu').textContent = `${info.cpuCores || '?'} nhân`;
    $('setupRam').textContent = `${info.totalRamGb || '?'} GB`;
    $('setupDisk').textContent = info.freeDiskGb !== null ? `${info.freeDiskGb} GB` : 'Không rõ';
    if ($('setupGpu') && $('setupGpuWrap')) {
      const hasGpu = info.gpuName && info.gpuName !== 'Không rõ';
      $('setupGpuWrap').classList.toggle('hidden', !hasGpu);
      if (hasGpu) $('setupGpu').textContent = info.gpuName;
    }
    $('setupModelDir').textContent = info.modelDirectory || fallbackDir || '—';
    const warnEl = $('setupWarnings');
    if (info.warnings?.length) {
      warnEl.textContent = info.warnings.join(' ');
      warnEl.classList.remove('hidden');
    } else {
      warnEl.classList.add('hidden');
    }
    return info;
  } catch {
    $('setupCpu').textContent = 'Windows x64';
    $('setupRam').textContent = '—';
    $('setupDisk').textContent = '—';
    return null;
  }
}

let setupWizardChecked = false;
async function maybeOpenSetupWizard(catalog) {
  if (setupWizardChecked || !catalog?.items) return;
  setupWizardChecked = true;
  const requiredKeys = ['speaker-diarization', 'source-separation', 'piper-vi-vivos'];
  const hasAnyAsr = catalog.items.some(item => item.category === 'asr' && item.installed);
  const missingCore = !hasAnyAsr || requiredKeys.some(key => !catalog.items.find(item => item.key === key)?.installed);
  if (!missingCore) return;
  const dialog = $('setupWizardDialog');
  if (!dialog || dialog.open) return;
  const info = await refreshSetupSystemInfo(catalog.directory);
  const rec = info?.recommendedAsrModel || 'Xenova/whisper-small';
  $('setupAsrSelect').value = rec;
  $('setupAsrSelect')._refreshCustomSelect?.();
  const recName = rec.includes('tiny') ? 'Whisper Tiny' : rec.includes('base') ? 'Whisper Base' : 'Whisper Small';
  $('setupAsrHint').textContent = `Gợi ý theo cấu hình máy của bạn: ${recName}.`;
  dialog.showModal();
}

$('setupChangeDirBtn').onclick = async () => {
  if (modelDownloadBusy) return;
  try {
    const picked = await window.studio.chooseModelsFolder();
    if (!picked?.modelDirectory) return;
    $('setupModelDir').textContent = picked.modelDirectory;
    $('modelStoragePath').textContent = picked.modelDirectory;
    $('appDataPath').textContent = picked.modelDirectory;
    await refreshSetupSystemInfo(picked.modelDirectory);
    await refreshModels();
  } catch (error) {
    $('setupProgressWrap').classList.remove('hidden');
    $('setupProgressText').textContent = error.message || String(error);
  }
};

$('closeSetupWizard').onclick = () => { if (!modelDownloadBusy) $('setupWizardDialog').close(); };
$('setupSkipBtn').onclick = () => { if (!modelDownloadBusy) $('setupWizardDialog').close(); };
$('setupInstallBtn').onclick = async () => {
  if (modelDownloadBusy) return;
  modelDownloadBusy = true;
  const installBtn = $('setupInstallBtn');
  const skipBtn = $('setupSkipBtn');
  installBtn.disabled = true;
  skipBtn.disabled = true;
  $('closeSetupWizard').disabled = true;
  $('setupProgressWrap').classList.remove('hidden');
  $('setupProgressFill').style.width = '4%';
  $('setupProgressText').textContent = 'Đang chuẩn bị tải bộ model cơ bản…';
  try {
    const selectedAsr = $('setupAsrSelect').value;
    const catalog = await window.studio.downloadCoreModels(selectedAsr);
    renderModels(catalog);
    $('setupProgressFill').style.width = '100%';
    $('setupProgressText').textContent = 'Thiết lập hoàn tất! Ứng dụng đã sẵn sàng.';
    setTimeout(() => { if ($('setupWizardDialog').open) $('setupWizardDialog').close(); }, 900);
  } catch (error) {
    $('setupProgressText').textContent = `Tải thất bại: ${error.message || error}`;
  } finally {
    modelDownloadBusy = false;
    installBtn.disabled = false;
    skipBtn.disabled = false;
    $('closeSetupWizard').disabled = false;
    await refreshModels();
  }
};

async function refreshModels(preserveStatus = false) {
  if (!preserveStatus) $('modelManagerStatus').textContent = 'Đang kiểm tra file model trên máy…';
  try {
    const catalog = await window.studio.listModels();
    renderModels(catalog);
    if (!preserveStatus) $('modelManagerStatus').textContent = 'Model chỉ tải khi bạn yêu cầu tại đây. Quy trình video sẽ không tự tải model.';
    void maybeOpenSetupWizard(catalog);
  } catch (error) { $('modelManagerStatus').textContent = error.message || String(error); }
}

function showModelDetails(item) {
  const category = { asr: 'Nhận diện lời nói', speaker: 'Phân biệt người nói', separation: 'Tách âm thanh', tts: 'Giọng đọc offline' }[item.category] || 'Model';
  const hardware = item.hardware || (item.key === 'whisper-tiny' || item.key === 'whisper-base' ? 'CPU 4 nhân, RAM 8 GB. Không cần GPU.'
    : item.key === 'whisper-small' ? 'CPU 6 nhân, RAM 8–12 GB. Không cần GPU.'
      : item.key === 'whisper-medium' ? 'CPU 8 nhân, RAM 16 GB. Không cần GPU, xử lý lâu hơn.'
        : item.key === 'whisper-large-v3' ? 'CPU 8 nhân trở lên, RAM 24 GB khuyến nghị. Model nặng.'
          : item.key === 'whisper-large-v3-turbo' ? 'CPU 8 nhân, RAM 16 GB trở lên. Không cần GPU.'
          : item.category === 'speaker' ? 'RAM 8 GB trở lên, CPU đa nhân; GPU không bắt buộc.'
            : item.category === 'separation' ? 'RAM 8 GB trở lên. GPU hỗ trợ tăng tốc nếu có.' : 'RAM 8 GB; chạy CPU, không cần GPU.');
  $('modelDetailCategory').textContent = category.toUpperCase(); $('modelDetailTitle').textContent = item.name;
  $('modelDetailDescription').textContent = item.note || 'Model chạy cục bộ trên máy.';
  $('modelDetailSize').textContent = item.size || 'Tùy model'; $('modelDetailLanguages').textContent = item.languages || 'Không áp dụng cho nội dung văn bản.'; $('modelDetailHardware').textContent = hardware;
  $('modelDetailLicense').textContent = item.license || 'Kiểm tra giấy phép riêng của model và dữ liệu huấn luyện.';
  $('modelDetailLink').href = item.licenseUrl || '#'; $('modelDetailDialog').showModal();
}
$('closeModelDetail').onclick = () => $('modelDetailDialog').close();

async function downloadOneModel(key) {
  if (modelDownloadBusy) return;
  modelDownloadBusy = true;
  $('modelManagerStatus').textContent = 'Đang bắt đầu tải model…';
  try {
    renderModels(await window.studio.downloadModel(key));
    $('modelManagerStatus').textContent = 'Đã tải model thành công.';
  } catch (error) {
    $('modelManagerStatus').textContent = `Lỗi tải model: ${error.message || error}`;
  } finally {
    modelDownloadBusy = false;
    await refreshModels(true);
  }
}

$('downloadCoreModels').onclick = async () => {
  if (modelDownloadBusy) return;
  modelDownloadBusy = true; $('downloadCoreModels').disabled = true; $('modelManagerStatus').textContent = 'Đang chuẩn bị tải bộ model cơ bản…';
  try { renderModels(await window.studio.downloadCoreModels()); $('modelManagerStatus').textContent = 'Đã tải xong bộ model cơ bản.'; }
  catch (error) { $('modelManagerStatus').textContent = error.message || String(error); }
  finally { modelDownloadBusy = false; $('downloadCoreModels').disabled = false; await refreshModels(); }
};
$('refreshModels').onclick = refreshModels;
$('importPiperVoice').onclick = async () => {
  if (modelDownloadBusy) return;
  try {
    $('modelManagerStatus').textContent = 'Chọn file .onnx giọng Piper để nhập…';
    const catalog = await window.studio.importPiperVoice();
    if (!catalog) { $('modelManagerStatus').textContent = 'Đã hủy nhập giọng.'; return; }
    renderModels(catalog);
    $('modelManagerStatus').textContent = 'Đã nhập và chọn giọng Piper tùy chỉnh.';
  } catch (error) {
    $('modelManagerStatus').textContent = error.message || String(error);
  }
};
$('openModelsFolder').onclick = () => window.studio.openModelsFolder();
$('openSettingsFolder').onclick = () => window.studio.openModelsFolder();
$('changeModelDirSettings').onclick = async () => {
  if (modelDownloadBusy) return;
  try {
    const picked = await window.studio.chooseModelsFolder();
    if (!picked?.modelDirectory) return;
    $('appDataPath').textContent = picked.modelDirectory;
    $('modelStoragePath').textContent = picked.modelDirectory;
    $('setupModelDir').textContent = picked.modelDirectory;
    await refreshModels();
    void pollSystemMetrics();
  } catch (error) {
    $('settingsSaveStatus').textContent = error.message || String(error);
  }
};
installVoicePreviewOptions();
document.querySelectorAll('select').forEach(enhanceSelect);
$('voicePreviewSpeaker').addEventListener('change', savePreferencesSoon);
$('voiceAssignmentMode').addEventListener('change', savePreferencesSoon);
$('voicePreviewButton').onclick = async () => {
  const button = $('voicePreviewButton'); button.disabled = true; button.textContent = 'Đang tạo mẫu…';
  $('voicePreviewStatus').textContent = 'Đang tổng hợp một câu ngắn để nghe thử.';
  try {
    const isVieneu = modelCatalog?.selectedTts === 'vieneu-v3-turbo';
    const sample = await window.studio.previewVoice({
      ...(isVieneu ? { vieneuVoice: $('voicePreviewSpeaker').value } : { speakerId: Number($('voicePreviewSpeaker').value) }),
      text: $('voicePreviewText').value
    });
    const player = $('voicePreviewAudio'); player.src = sample.audio; player.classList.add('visible'); await player.play();
    $('voicePreviewStatus').textContent = isVieneu
      ? `Đang phát VieNeu-TTS · ${sample.voiceLabel || $('voicePreviewSpeaker').value}.`
      : `Đang phát Piper · giọng ${String((sample.speakerId || 0) + 1).padStart(2, '0')}. Chỉnh câu rồi nghe thử lại.`;
  } catch (error) { $('voicePreviewStatus').textContent = error.message || String(error); }
  finally { button.disabled = !modelCatalog?.items.some(item => item.category === 'tts' && item.installed); button.textContent = '▶ Nghe thử'; }
};
refreshModels();

window.studio.onModelProgress(progress => {
  $('modelManagerStatus').textContent = progress.message || 'Đang tải model…';
  if ($('setupWizardDialog')?.open) {
    $('setupProgressWrap').classList.remove('hidden');
    if (progress.percent !== null && progress.percent !== undefined) {
      $('setupProgressFill').style.width = `${Math.max(2, Math.min(100, Number(progress.percent) || 0))}%`;
    }
    $('setupProgressText').textContent = progress.message || 'Đang tải model…';
  }
  const card = document.querySelector(`.model-card[data-model-key="${CSS.escape(progress.key || '')}"]`);
  if (!card?._progressTrack) return;
  card._progressTrack.classList.remove('hidden');
  card._progressFill.style.width = `${Math.max(0, Math.min(100, Number(progress.percent) || 0))}%`;
});

window.studio.onProgress(p => {
  $('globalStatus').textContent = p.message;
  $('status').textContent = p.message;
  $('progressText').textContent = p.message;
  $('progressBar').style.width = `${p.percent}%`;
  $('percent').textContent = `${p.percent}%`;
  const order = ['download','audio','asr','translate','review','tts','mux','done'];
  document.querySelectorAll('.steps>div').forEach(el => {
    const cur = order.indexOf(p.stage), step = order.indexOf(el.dataset.stage);
    el.classList.toggle('done', step < cur); el.classList.toggle('active', step === cur);
  });
});

function voiceProfileLabel(profile) {
  const voiceId = Number(profile.speakerId) || 0;
  const gender = profile.gender === 'male' ? 'Nam' : profile.gender === 'female' ? 'Nữ' : 'Giọng';
  const pitch = Number(profile.medianF0) > 0 ? ` · ${Math.round(Number(profile.medianF0))} Hz` : '';
  return `${gender}${pitch} · VIVOS ${String(voiceId + 1).padStart(2, '0')}`;
}

function updateVoiceChoiceOptions(select) {
  const selected = select.value || 'auto';
  select.replaceChildren();
  const automatic = document.createElement('option'); automatic.value = 'auto'; automatic.textContent = 'Tự chọn theo giọng gốc'; select.append(automatic);
  const voices = piperVoiceProfiles.length ? piperVoiceProfiles : Array.from({ length: 65 }, (_, speakerId) => ({ speakerId }));
  voices.forEach(profile => {
    const option = document.createElement('option'); option.value = String(profile.speakerId); option.textContent = piperVoiceProfiles.length ? voiceProfileLabel(profile) : `Piper VIVOS · Giọng ${String(profile.speakerId + 1).padStart(2, '0')}`;
    select.append(option);
  });
  select.value = [...select.options].some(option => option.value === selected) ? selected : 'auto';
  select._refreshCustomSelect?.();
}

function loadPiperVoiceProfiles() {
  if (piperVoiceProfilesPromise) return piperVoiceProfilesPromise;
  const getNotice = () => $('speakerVoiceAssignments').querySelector('.voice-profile-notice');
  if (getNotice()) getNotice().textContent = 'Đang đo âm vực các giọng cục bộ lần đầu. Có thể tiếp tục chỉnh transcript.';
  piperVoiceProfilesPromise = window.studio.getVoiceProfiles().then(profiles => {
    piperVoiceProfiles = Array.isArray(profiles) ? profiles : [];
    document.querySelectorAll('.speaker-voice-select').forEach(updateVoiceChoiceOptions);
    updateVoicePreviewOptions();
    if (getNotice()) getNotice().textContent = 'Tên giọng hiển thị theo giới tính và cao độ đo được. VIVOS đánh số giọng, không cung cấp tên riêng.';
    return piperVoiceProfiles;
  }).catch(error => {
    piperVoiceProfilesPromise = null;
    if (getNotice()) getNotice().textContent = `Không đọc được danh sách giọng. Tự ghép giọng vẫn hoạt động. ${error.message || ''}`;
    return [];
  });
  return piperVoiceProfilesPromise;
}

function updateVoicePreviewOptions() {
  const select = $('voicePreviewSpeaker');
  if (!select || !piperVoiceProfiles.length) return;
  const selected = select.value || '0'; select.replaceChildren();
  piperVoiceProfiles.forEach(profile => {
    const option = document.createElement('option'); option.value = String(profile.speakerId); option.textContent = voiceProfileLabel(profile); select.append(option);
  });
  select.value = selected; select._refreshCustomSelect?.();
}

function currentReviewSegments() {
  return [...$('transcriptRows').querySelectorAll('.transcript-row')].map(row => ({
    speakerId: Number(row.dataset.speakerId) || 0,
    gender: row.dataset.voiceGender || 'unknown',
    pitchHz: Number(row.dataset.voicePitchHz) || null
  }));
}

function renderSpeakerVoiceAssignments(segments) {
  const panel = $('speakerVoiceAssignments');
  panel.replaceChildren(); panel.classList.remove('hidden');
  const title = document.createElement('div'); title.className = 'speaker-voice-heading';
  const heading = document.createElement('b'); heading.textContent = 'Giọng lồng tiếng theo người nói';
  const note = document.createElement('span'); note.className = 'voice-profile-notice'; note.textContent = 'Mặc định hệ thống đề xuất giọng theo giới tính và âm vực.';
  title.append(heading, note); panel.append(title);
  const grouped = new Map();
  for (const segment of segments) {
    const id = Number(segment.speakerId) || 0;
    const record = grouped.get(id) || { genders: [], pitches: [] };
    if (segment.speakerGender && segment.speakerGender !== 'unknown') record.genders.push(segment.speakerGender);
    if (Number(segment.speakerPitchHz) > 0) record.pitches.push(Number(segment.speakerPitchHz));
    grouped.set(id, record);
  }
  const list = document.createElement('div'); list.className = 'speaker-voice-grid';
  [...grouped.entries()].sort((a, b) => a[0] - b[0]).forEach(([speakerId, record]) => {
    const card = document.createElement('div'); card.className = 'speaker-voice-card';
    const label = document.createElement('label'); label.textContent = `Người nói ${speakerId + 1}`; label.htmlFor = `speaker-voice-${speakerId}`;
    const select = document.createElement('select'); select.className = 'speaker-voice-select'; select.dataset.speakerId = String(speakerId); select._onCustomOpen = () => { void loadPiperVoiceProfiles(); };
    select.id = `speaker-voice-${speakerId}`;
    updateVoiceChoiceOptions(select);
    select.value = Object.hasOwn(speakerVoiceById, String(speakerId)) ? String(speakerVoiceById[speakerId]) : 'auto';
    const gender = record.genders.sort((a, b) => record.genders.filter(x => x === b).length - record.genders.filter(x => x === a).length)[0] || 'unknown';
    const pitchHz = record.pitches.length ? record.pitches.reduce((sum, item) => sum + item, 0) / record.pitches.length : null;
    const profile = document.createElement('small');
    const genderText = gender === 'male' ? 'Nam' : gender === 'female' ? 'Nữ' : 'Chưa rõ giới tính';
    profile.textContent = `${genderText}${pitchHz ? ` · ${Math.round(pitchHz)} Hz` : ''} · Tự ghép nếu để mặc định`;
    select.onchange = () => {
      if (select.value === 'auto') delete speakerVoiceById[String(speakerId)];
      else speakerVoiceById[String(speakerId)] = Number(select.value);
      savePreferencesSoon();
    };
    enhanceSelect(select);
    card.append(label, select, profile); list.append(card);
  });
  panel.append(list);
}

function refreshSpeakerVoiceAssignmentsFromRows() {
  const segments = currentReviewSegments().map(item => ({
    speakerId: item.speakerId,
    speakerGender: item.gender,
    speakerPitchHz: item.pitchHz
  }));
  renderSpeakerVoiceAssignments(segments);
}

function rememberTranslatedPreview(key, audio) {
  translatedVoicePreviewCache.delete(key);
  translatedVoicePreviewCache.set(key, audio);
  while (translatedVoicePreviewCache.size > 32) translatedVoicePreviewCache.delete(translatedVoicePreviewCache.keys().next().value);
}

let transcriptBodyOpen = false;
function updateTranscriptToggleButton(count) {
  const btn = $('toggleTranscriptBody');
  if (!btn) return;
  const suffix = Number.isFinite(count) ? ` (${count} dòng)` : '';
  btn.textContent = transcriptBodyOpen ? `Ẩn văn bản${suffix} ▴` : `Xem văn bản${suffix} ▾`;
}
if ($('toggleTranscriptBody')) {
  $('toggleTranscriptBody').onclick = () => {
    transcriptBodyOpen = !transcriptBodyOpen;
    $('transcriptBody').classList.toggle('hidden', !transcriptBodyOpen);
    updateTranscriptToggleButton($('transcriptRows').children.length);
  };
}

window.studio.onSegments(({ phase, segments }) => {
  const panel = $('transcriptPanel');
  const root = $('transcriptRows');
  const wasHidden = panel.classList.contains('hidden');
  root.replaceChildren();
  panel.classList.remove('hidden');
  const reviewMode = phase === 'translated' && activeReviewMode;
  if (reviewMode) transcriptBodyOpen = true;
  $('transcriptBody').classList.toggle('hidden', !transcriptBodyOpen);
  updateTranscriptToggleButton(segments.length);
  panel.classList.toggle('review-active', reviewMode);
  $('reviewFooter').classList.toggle('hidden', !reviewMode);
  $('speakerVoiceAssignments').classList.toggle('hidden', !reviewMode);
  $('transcriptStatus').textContent = phase === 'source'
    ? 'Đã trích xuất lời nói · đang dịch tự động…'
    : reviewMode ? 'Đã dịch xong · chỉnh văn bản, thời gian hoặc người nói rồi tiếp tục.'
      : 'Đã dịch xong · đang tiếp tục tạo giọng và ghép video.';
  for (const segment of segments) {
    const row = document.createElement('div'); row.className = 'transcript-row';
    row.dataset.speakerId = String(Number(segment.speakerId) || 0);
    row.dataset.voiceGender = segment.speakerGender || 'unknown';
    row.dataset.voicePitchHz = String(Number(segment.speakerPitchHz) || '');
    const meta = document.createElement('div'); meta.className = 'transcript-meta';
    const time = document.createElement('span'); time.className = 'transcript-time';
    const speaker = document.createElement(reviewMode ? 'select' : 'span');
    speaker.className = reviewMode ? 'review-speaker' : 'transcript-speaker';
    const gender = document.createElement('span'); gender.className = 'speaker-gender';
    const genderName = { male: 'Giọng nam ước tính', female: 'Giọng nữ ước tính', unknown: 'Chưa đủ âm thanh để ước tính' }[segment.speakerGender || 'unknown'];
    gender.textContent = genderName + (Number.isFinite(Number(segment.speakerPitchHz)) ? ` · ${Math.round(Number(segment.speakerPitchHz))} Hz` : '');
    if (reviewMode) {
      const maxSpeaker = Math.max(3, ...segments.map(s => Number(s.speakerId) || 0));
      for (let id = 0; id <= Math.min(11, maxSpeaker + 2); id++) {
        const option = document.createElement('option'); option.value = String(id); option.textContent = `Người ${id + 1}`;
        option.selected = id === (Number(segment.speakerId) || 0); speaker.append(option);
      }
      speaker.onchange = () => {
        row.dataset.speakerId = speaker.value;
        refreshSpeakerVoiceAssignmentsFromRows();
      };
      enhanceSelect(speaker);
    } else {
      speaker.textContent = segment.singleVoice ? '1 giọng nói' : `Người nói ${Number(segment.speakerId || 0) + 1}`;
      if (!segment.singleVoice && Number.isFinite(Number(segment.speakerConfidence)) && Number(segment.speakerConfidence) < 0.35) {
        speaker.title = 'Độ khớp người nói thấp, nên kiểm tra lại';
        speaker.textContent += ' · cần kiểm tra';
        speaker.classList.add('speaker-warning');
      }
    }
    const voiceCol = document.createElement('div');
    voiceCol.className = `transcript-voice-col${segment.voiceLabel ? '' : ' muted'}`;
    voiceCol.textContent = segment.voiceLabel || 'Đang chờ tạo giọng…';
    if (reviewMode) {
      const times = document.createElement('div'); times.className = 'review-times';
      for (const [field, value] of [['start', segment.start], ['end', segment.end]]) {
        const input = document.createElement('input'); input.type = 'number'; input.step = '0.01'; input.min = '0';
        input.value = Number(value || 0).toFixed(2); input.dataset.field = field; input.setAttribute('aria-label', field === 'start' ? 'Thời điểm bắt đầu' : 'Thời điểm kết thúc');
        times.append(input);
      }
      meta.append(times, speaker, ...(segment.singleVoice ? [] : [gender]));
    } else {
      time.textContent = `${Number(segment.start || 0).toFixed(1)}s – ${Number(segment.end || 0).toFixed(1)}s`;
      meta.append(time, speaker, ...(segment.singleVoice ? [] : [gender]));
    }
    const source = document.createElement('div');
    source.className = 'transcript-source'; source.textContent = segment.source || '';
    const translated = reviewMode ? document.createElement('textarea') : document.createElement('div');
    translated.className = 'transcript-translated';
    if (reviewMode) translated.value = segment.translated || '';
    else translated.textContent = segment.translated || 'Đang chờ bản dịch…';
    if (reviewMode) translated.dataset.field = 'translated';
    const translationCell = document.createElement('div'); translationCell.className = 'translation-cell';
    translationCell.append(translated);
    if (reviewMode) {
      const previewButton = document.createElement('button'); previewButton.className = 'voice-line-preview ghost'; previewButton.textContent = '▶ Nghe thử bản dịch';
      previewButton.onclick = async () => {
        previewButton.disabled = true; previewButton.textContent = 'Đang tạo giọng…';
        try {
          const speakerId = Number(row.dataset.speakerId) || 0;
          const gender = row.dataset.voiceGender || 'unknown';
          const pitchHz = Number(row.dataset.voicePitchHz) || null;
          const assignment = speakerVoiceById[String(speakerId)];
          const key = `${assignment === undefined ? `auto:${gender}:${pitchHz || ''}` : `voice:${assignment}`}\u0000${translated.value.trim()}`;
          const cached = translatedVoicePreviewCache.get(key);
          const sample = cached ? { audio: cached } : await window.studio.previewVoice({
            ...(assignment === undefined ? { mode: 'match', gender, pitchHz } : { speakerId: Number(assignment) }),
            text: translated.value
          });
          if (!cached) rememberTranslatedPreview(key, sample.audio);
          const player = $('translatedPreviewAudio'); player.src = sample.audio; await player.play();
          previewButton.textContent = '▶ Nghe lại';
        } catch (error) { previewButton.textContent = 'Thử nghe lại'; previewButton.title = error.message || 'Không tạo được mẫu'; }
        finally { previewButton.disabled = false; }
      };
      translationCell.append(previewButton);
    }
    row.append(meta, voiceCol, source, translationCell); root.append(row);
  }
  if (reviewMode) renderSpeakerVoiceAssignments(segments);
  if (phase === 'source' && wasHidden) panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
});

$('continueReview').onclick = async () => {
  const button = $('continueReview');
  button.disabled = true;
  try {
    const segments = [...$('transcriptRows').querySelectorAll('.transcript-row')].map(row => {
      const values = Object.fromEntries([...row.querySelectorAll('[data-field]')].map(el => [el.dataset.field, el.value]));
      return { ...values, source: row.querySelector('.transcript-source')?.textContent || '', speakerId: row.querySelector('select')?.value || 0 };
    });
    await window.studio.submitReview({ segments, speakerById: { ...speakerVoiceById } });
    button.textContent = 'Đã lưu · đang tạo giọng…';
    button.classList.add('hidden');
  } catch (err) {
    $('error').textContent = err.message || String(err); $('error').classList.remove('hidden');
    button.disabled = false;
  }
};

$('cancelJob').onclick = async () => {
  if (!busy) return;
  $('cancelJob').disabled = true;
  $('status').textContent = 'Đang hủy tác vụ…';
  try { await window.studio.cancelJob(); } catch {}
};

$('start').onclick = async () => {
  if (busy) return;
  busy = true;
  activeReviewMode = $('reviewBeforeVoice').checked;
  $('start').disabled = true;
  $('cancelJob').disabled = false;
  $('cancelJob').classList.remove('hidden');
  $('reviewBeforeVoice').disabled = true;
  $('continueReview').disabled = false;
  $('continueReview').classList.remove('hidden');
  $('continueReview').textContent = 'Lưu chỉnh sửa và tiếp tục →';
  $('error').classList.add('hidden');
  $('result').classList.add('hidden');
  $('transcriptPanel').classList.add('hidden');
  transcriptBodyOpen = false;
  $('transcriptBody').classList.add('hidden');
  $('transcriptRows').replaceChildren();
  $('progressBar').style.width = '2%'; $('percent').textContent = '…';
  $('status').textContent = 'Đang chạy toàn bộ quy trình…';
  const jobStartedAt = Date.now();
  try {
    const result = await window.studio.runJob({
      input: $('source').value,
      target: $('target').value,
      outputDir: $('outDir').value || undefined,
      speechSpeed: Number($('speechSpeed').value),
      videoSpeed: Number($('videoSpeed').value),
      backgroundDuringSpeech: Number($('backgroundDuringSpeech').value) / 100,
      subtitleSize: Number($('subtitleSize').value),
      subtitleColor: $('subtitleColor').value,
      subtitleVertical: Number($('subtitleVertical').value),
      subtitleFont: $('subtitleFont').value,
      subtitleBold: $('subtitleBold').checked,
      subtitleOutline: Number($('subtitleOutline').value),
      subtitleOutlineColor: $('subtitleOutlineColor').value,
      subtitleShadow: Number($('subtitleShadow').value),
      subtitleBackgroundOpacity: Number($('subtitleBackgroundOpacity').value),
      subtitleBackgroundColor: $('subtitleBackgroundColor').value,
      subtitlePlacement: $('subtitlePlacement').value,
      subtitleAlignment: $('subtitleAlignment').value,
      voiceAssignmentMode: $('voiceAssignmentMode').value,
      piperSpeakerId: modelCatalog?.selectedTts === 'piper-vi-vivos' ? Number($('voicePreviewSpeaker').value) : 0,
      vieneuVoice: modelCatalog?.selectedTts === 'vieneu-v3-turbo' ? $('voicePreviewSpeaker').value : undefined,
      voiceBySpeaker: { ...speakerVoiceById },
      expectedSpeakers: Number($('speakerCount').value),
      reviewBeforeVoice: $('reviewBeforeVoice').checked
    });
    const elapsedSec = Math.max(1, Math.round((Date.now() - jobStartedAt) / 1000));
    const elapsedText = elapsedSec >= 60 ? `${Math.floor(elapsedSec / 60)} phút ${elapsedSec % 60} giây` : `${elapsedSec} giây`;
    $('result').classList.remove('hidden');
    const heading = document.createElement('b'); heading.textContent = `Video đã xuất (hoàn tất trong ${elapsedText}) — xem thử tại đây`;
    const pathLabel = document.createElement('div'); pathLabel.className = 'result-path'; pathLabel.textContent = result.output;
    const open = document.createElement('button'); open.className = 'secondary'; open.textContent = 'Mở thư mục';
    open.onclick = () => window.studio.openFolder(result.folder);
    const video = document.createElement('video'); video.className = 'result-player';
    video.controls = true; video.playsInline = true; video.preload = 'metadata'; video.src = result.playbackUrl;
    $('result').replaceChildren(heading, pathLabel, open, video);
    $('status').textContent = `Hoàn tất trong ${elapsedText}`;
    $('result').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (err) {
    const message = err.message || String(err);
    $('error').replaceChildren(document.createTextNode(message));
    if (message.includes('Mở mục Model & giọng đọc')) {
      const openModels = document.createElement('button'); openModels.className = 'secondary'; openModels.textContent = 'Mở Model & giọng đọc';
      openModels.style.marginLeft = '10px'; openModels.onclick = () => navigateTo('models'); $('error').append(openModels);
    }
    $('error').classList.remove('hidden');
    $('status').textContent = 'Tác vụ chưa hoàn tất';
  } finally {
    busy = false;
    $('start').disabled = false;
    $('cancelJob').classList.add('hidden');
    $('cancelJob').disabled = false;
    $('reviewBeforeVoice').disabled = false;
  }
};

const toggleSidebarBtn = $('toggleSidebar');
if (toggleSidebarBtn) {
  if (localStorage.getItem('khidot:sidebarCollapsed') === '1') document.body.classList.add('sidebar-collapsed');
  toggleSidebarBtn.onclick = () => {
    const collapsed = document.body.classList.toggle('sidebar-collapsed');
    localStorage.setItem('khidot:sidebarCollapsed', collapsed ? '1' : '0');
  };
}

async function pollSystemMetrics() {
  if (!window.studio.getSystemMetrics) return;
  try {
    const m = await window.studio.getSystemMetrics();
    $('sysCpuVal').textContent = `${m.cpuPercent}%`;
    $('sysCpuBar').style.width = `${m.cpuPercent}%`;
    $('sysCpuBar').className = `sys-bar-fill${m.cpuPercent >= 90 ? ' warn' : m.cpuPercent >= 75 ? ' busy' : ''}`;
    $('sysRamVal').textContent = `${m.ramUsedGb}/${m.ramTotalGb} GB (${m.ramPercent}%)`;
    $('sysRamBar').style.width = `${m.ramPercent}%`;
    $('sysRamBar').className = `sys-bar-fill${m.ramPercent >= 88 ? ' warn' : m.ramPercent >= 75 ? ' busy' : ''}`;
    const hasGpuName = Boolean(m.gpuName && m.gpuName !== 'Không rõ');
    const hasGpuPercent = m.gpuPercent !== null && m.gpuPercent !== undefined;
    const showGpu = hasGpuName || hasGpuPercent;
    if ($('sysGpuWrap')) $('sysGpuWrap').classList.toggle('hidden', !showGpu);
    if ($('topGpuWrap')) $('topGpuWrap').classList.toggle('hidden', !showGpu);
    if ($('topGpuDivider')) $('topGpuDivider').classList.toggle('hidden', !showGpu);
    if (showGpu) {
      const shortGpu = (m.gpuName || '').replace(/^(NVIDIA GeForce|AMD Radeon|Intel\(R\))\s+/i, '');
      if (hasGpuPercent) {
        $('sysGpuVal').textContent = `${m.gpuPercent}%`;
        $('sysGpuVal').title = m.gpuName || '';
        $('sysGpuBarWrap').classList.remove('hidden');
        $('sysGpuBar').style.width = `${m.gpuPercent}%`;
        $('sysGpuBar').className = `sys-bar-fill${m.gpuPercent >= 90 ? ' warn' : m.gpuPercent >= 75 ? ' busy' : ''}`;
        if ($('topGpuVal')) { $('topGpuVal').textContent = `${m.gpuPercent}%`; $('topGpuVal').title = m.gpuName || ''; }
      } else {
        $('sysGpuVal').textContent = shortGpu.length > 18 ? `${shortGpu.slice(0, 17)}…` : shortGpu;
        $('sysGpuVal').title = m.gpuName || '';
        $('sysGpuBarWrap').classList.add('hidden');
        if ($('topGpuVal')) { $('topGpuVal').textContent = shortGpu.length > 16 ? `${shortGpu.slice(0, 15)}…` : shortGpu; $('topGpuVal').title = m.gpuName || ''; }
      }
    }
    $('sysDiskVal').textContent = m.freeDiskGb !== null ? `${m.freeDiskGb} GB` : '—';
    const dot = $('sysMonitorDot');
    const dotClass = `sys-dot ${m.status || 'good'}`;
    const dotTitle = m.status === 'warn' ? 'Tài nguyên sắp đầy' : m.status === 'busy' ? 'CPU đang tải cao' : 'Ổn định';
    dot.className = dotClass;
    dot.title = dotTitle;
    if ($('topCpuVal')) $('topCpuVal').textContent = `${m.cpuPercent}%`;
    if ($('topRamVal')) $('topRamVal').textContent = `${m.ramUsedGb}/${m.ramTotalGb} GB (${m.ramPercent}%)`;
    if ($('topDiskVal')) $('topDiskVal').textContent = m.freeDiskGb !== null ? `${m.freeDiskGb} GB` : '—';
    if ($('topSysDot')) { $('topSysDot').className = dotClass; $('topSysDot').title = dotTitle; }
  } catch {}
}
void pollSystemMetrics();
setInterval(() => { if (!document.hidden) void pollSystemMetrics(); }, 2000);

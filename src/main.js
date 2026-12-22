import { EditorView, basicSetup } from 'codemirror';
import { Compartment } from '@codemirror/state';
import { indentLess, indentMore } from '@codemirror/commands';
import { indentUnit, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { autocompletion } from '@codemirror/autocomplete';
import { openSearchPanel, closeSearchPanel, searchPanelOpen } from '@codemirror/search';
import { keymap } from '@codemirror/view';
import { cpp } from '@codemirror/lang-cpp';
import { tags as t } from '@lezer/highlight';
import './styles.css';
import { editorIndentGuides } from './completions.js';
import { renderHelpGuide } from './help.js';
import { defaultFiles, EXAMPLES } from './examples.js';
import {
  loadWorkspace, getNodeById, getNodePath, getChildren, getAllFolders,
  getDescendantIds, isDescendant, createFolder, createFile, upsertFile,
  saveFilesAsFolder, updateFileContent, renameNode, moveNode, deleteNode,
  toggleFolderExpanded, collapseAllFolders, expandAncestors, isHeaderFile, isSourceFile,
  getHeaderFilesForCompilation, collectExportEntries, findImportConflicts, importEntries,
  suggestCopyName, duplicateFile,
} from './workspace.js';
import { createZipBlob, readFileListForImport, readDataTransferForImport } from './zip.js';
import { makeEventBuffer, makeStdinBuffer, pushEvent, pushStdin, resetEvents, resetStdin, EventType } from './shared.js';

const $ = (id) => document.getElementById(id);
let workspace = loadWorkspace();
let selectedFolderId = null;
let selectedNodeId = null;
let pendingFileClickTimer = null;
let filterQuery = '';
let draggedNodeId = null;
let syncingEditor = false;
let allowUnload = false;
let lastRunContext = { mode: 'current', activeName: '' };

let files = defaultFiles().map(f => ({ ...f, nodeId: null, path: null }));
let active = 0;
let bgCanvas, frameCanvas, ctxBg, ctxFrame, targetCtx;
let bestFrame, ctxBest; // Most complete frame, restored after main() destroys local sprites.
let bestScore = -1;
let scoreCanvas, ctxScore; // Tiny copy used to score how much ink a frame has.
let lastX = 0, lastY = 0;
let running = false;
const eventSab = makeEventBuffer();
const stdinSab = makeStdinBuffer();

/* ---------------- editor preferences ---------------- */
const PREFS_STORAGE_KEY = 'simplecpp.prefs';
const DEFAULT_EDITOR_FONT = 13;

function loadPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) || '{}');
    const theme = raw && raw.theme === 'light' ? 'light' : 'dark';
    const fontSize = (raw && typeof raw.fontSize === 'number' && Number.isFinite(raw.fontSize))
      ? Math.max(10, Math.min(32, Math.round(raw.fontSize)))
      : DEFAULT_EDITOR_FONT;
    const wordWrap = !!(raw && raw.wordWrap);
    const seenHint = !!(raw && raw.seenHint);
    return { theme, fontSize, wordWrap, seenHint };
  } catch {
    return { theme: 'dark', fontSize: DEFAULT_EDITOR_FONT, wordWrap: false, seenHint: false };
  }
}

const prefs = loadPrefs();
let editorFontSize = prefs.fontSize;
function savePrefs() {
  try { localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs)); } catch {}
}

if (prefs.theme === 'light') document.documentElement.dataset.theme = 'light';
else delete document.documentElement.dataset.theme;
document.documentElement.style.setProperty('--editor-font-size', `${prefs.fontSize}px`);

const darkHighlightStyle = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#6a9955', fontStyle: 'italic' },
  { tag: [t.controlKeyword, t.moduleKeyword, t.processingInstruction, t.meta], color: '#c586c0' },
  { tag: [t.keyword, t.operatorKeyword, t.definitionKeyword, t.modifier], color: '#569cd6' },
  { tag: [t.typeName, t.standard(t.typeName), t.className, t.namespace], color: '#4ec9b0' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName))], color: '#dcdcaa' },
  { tag: [t.variableName, t.definition(t.variableName), t.propertyName, t.definition(t.propertyName)], color: '#d4d4d4' },
  { tag: [t.string, t.special(t.string), t.character], color: '#ce9178' },
  { tag: [t.number, t.integer, t.float], color: '#b5cea8' },
  { tag: [t.bool, t.null, t.atom], color: '#569cd6' },
  { tag: [t.operator, t.punctuation, t.bracket, t.separator], color: '#d4d4d4' },
  { tag: [t.invalid], color: '#f48771', textDecoration: 'underline wavy' },
]);

const darkEditorTheme = [
  EditorView.theme({
    '&': { backgroundColor: '#181c24', color: '#d4d4d4' },
    '.cm-content': { caretColor: '#ffffff' },
    '.cm-gutters': { backgroundColor: '#151921', color: '#6e7681', borderRight: '1px solid #303846' },
    '.cm-activeLineGutter': { backgroundColor: 'rgba(255, 255, 255, 0.06)', color: '#c9d1d9' },
    '.cm-activeLine': { backgroundColor: 'rgba(255, 255, 255, 0.04)' },
    '&.cm-focused .cm-cursor': { borderLeft: '2px solid #ffffff' },
    '&.cm-focused .cm-selectionBackground, ::selection': { backgroundColor: '#264f78' },
    '.cm-selectionBackground': { backgroundColor: 'rgba(38, 79, 120, 0.55)' },
    '.cm-panels': { backgroundColor: '#1b2029', color: '#d8dee9', borderColor: '#303846' },
    '.cm-textfield': { backgroundColor: '#13161c', color: '#d8dee9', borderColor: '#303846' },
    '.cm-button': { backgroundImage: 'none', backgroundColor: '#232a35', color: '#d8dee9', borderColor: '#303846' },
    '.cm-searchMatch': { backgroundColor: 'rgba(227, 179, 65, 0.25)', outline: '1px solid rgba(227, 179, 65, 0.5)' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'rgba(108, 182, 255, 0.3)' },
  }, { dark: true }),
  syntaxHighlighting(darkHighlightStyle),
];

const lightEditorTheme = EditorView.theme({
  '&': { backgroundColor: '#ffffff', color: '#1f2328' },
  '.cm-content': { caretColor: '#1f2328' },
  '.cm-gutters': { backgroundColor: '#f6f8fa', color: '#59636e', borderRight: '1px solid #d0d7de' },
  '.cm-activeLineGutter': { backgroundColor: '#eaeef2' },
  '.cm-activeLine': { backgroundColor: 'rgba(234, 238, 242, 0.55)' },
  '&.cm-focused .cm-cursor': { borderLeft: '2px solid #1f2328' },
  '&.cm-focused .cm-selectionBackground, ::selection': { backgroundColor: '#b6e3ff' },
  '.cm-panels': { backgroundColor: '#f6f8fa', color: '#1f2328', borderColor: '#d0d7de' },
  '.cm-textfield': { backgroundColor: '#ffffff', color: '#1f2328', borderColor: '#d0d7de' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: '#eaeef2', color: '#1f2328', borderColor: '#d0d7de' },
}, { dark: false });

const themeCompartment = new Compartment();
const wrapCompartment = new Compartment();

/* ---------------- editor ---------------- */
const insertFourSpaces = (view) => {
  if (view.state.readOnly) return false;
  if (view.state.selection.ranges.some(range => !range.empty)) return indentMore(view);
  view.dispatch(view.state.replaceSelection('    '));
  return true;
};

const view = new EditorView({
  doc: files[active].content,
  extensions: [
    keymap.of([{ key: 'Tab', run: insertFourSpaces, shift: indentLess }]),
    basicSetup,
    autocompletion({ activateOnTyping: false, override: [] }),
    cpp(),
    indentUnit.of('    '),
    editorIndentGuides,
    themeCompartment.of(prefs.theme === 'light' ? lightEditorTheme : darkEditorTheme),
    wrapCompartment.of(prefs.wordWrap ? EditorView.lineWrapping : []),
    EditorView.updateListener.of(u => {
      if (u.docChanged && !syncingEditor && files[active]) {
        files[active].content = u.state.doc.toString();
        updateDirtyIndicators();
      }
      if (u.selectionSet || u.docChanged) updateCursorPosition();
    }),
    EditorView.theme({ '&': { fontSize: 'var(--editor-font-size, 13px)' }, '.cm-content': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } }),
  ],
  parent: $('editor'),
});

function syncActiveBuffer() {
  if (files[active]) files[active].content = view.state.doc.toString();
}

window.addEventListener('beforeunload', (e) => {
  if (!allowUnload && hasUnsavedChanges()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

function isTabDirty(tab) {
  if (!tab) return false;
  if (tab.nodeId) {
    const node = getNodeById(workspace, tab.nodeId);
    return !node || tab.content !== node.content;
  }
  if (currentExampleName && Object.prototype.hasOwnProperty.call(EXAMPLES, currentExampleName)) {
    const orig = EXAMPLES[currentExampleName].find(f => f.name === tab.name);
    if (!orig) return true;
    return tab.content !== orig.content;
  }
  return tab.content.length > 0;
}

function hasUnsavedChanges() {
  if (!files.length) return false;
  syncActiveBuffer();
  if (files.some(isTabDirty)) return true;
  if (currentExampleName && Object.prototype.hasOwnProperty.call(EXAMPLES, currentExampleName)) {
    const orig = EXAMPLES[currentExampleName];
    if (files.length !== orig.length) return true;
    if (orig.some(o => !files.some(f => f.name === o.name))) return true;
  }
  return false;
}

function getDirtyNodeIds() {
  const dirty = new Set();
  for (const f of files) {
    if (f.nodeId && isTabDirty(f)) dirty.add(f.nodeId);
  }
  return dirty;
}

function updateDirtyIndicators() {
  const dirtyAny = hasUnsavedChanges();
  const tabEls = $('file-tabs')?.children;
  if (tabEls) {
    for (let i = 0; i < files.length && i < tabEls.length; i++) {
      tabEls[i].classList.toggle('dirty', isTabDirty(files[i]));
    }
  }
  const dirtyIds = getDirtyNodeIds();
  const rows = $('file-tree')?.querySelectorAll('.tree-row[data-type="file"]');
  if (rows) {
    for (const row of rows) {
      row.classList.toggle('dirty', dirtyIds.has(row.dataset.id));
    }
  }
  const saveBtn = $('save-project');
  if (saveBtn) saveBtn.classList.toggle('has-unsaved', dirtyAny);
  const mobileMoreBtnEl = $('mobile-more-btn');
  if (mobileMoreBtnEl) mobileMoreBtnEl.classList.toggle('has-unsaved', dirtyAny);
  const mobileCodeTab = document.querySelector('#mobile-nav button[data-tab="code"]');
  if (mobileCodeTab) mobileCodeTab.classList.toggle('has-unsaved', dirtyAny);
  updateEditorFooter(dirtyAny);
}

function updateCursorPosition() {
  const el = $('editor-cursor');
  if (!el || !view) return;
  if (!files[active]) {
    el.textContent = '—';
    return;
  }
  const sel = view.state.selection.main;
  const line = view.state.doc.lineAt(sel.head);
  const col = sel.head - line.from + 1;
  const extra = sel.empty ? '' : ` (${sel.to - sel.from} sel)`;
  el.textContent = `Ln ${line.number}, Col ${col}${extra}`;
}

function updateEditorFooter(dirty = hasUnsavedChanges()) {
  const cur = files[active];
  let prefix = '';
  if (!cur) prefix = 'No file open · ';
  else if (cur.path) prefix = `${cur.path}${dirty ? ' (unsaved)' : ''} · `;
  else if (dirty) prefix = `${currentExampleName || 'Unsaved'} (unsaved) · `;
  const infoEl = $('editor-foot-info');
  if (infoEl) infoEl.textContent = `${prefix}C++17/C++20 · compiled entirely in your browser`;
}

function syncEditorActionStates() {
  const hasFile = !!files[active];
  const pane = $('editor-pane');
  const empty = $('editor-empty');
  if (pane) pane.classList.toggle('no-open-file', !hasFile);
  if (empty) empty.hidden = hasFile;
  for (const id of ['format', 'save-project', 'save-as-project', 'download', 'editor-find']) {
    const btn = $(id);
    if (btn) btn.disabled = !hasFile;
  }
  const runBtn = $('run');
  if (runBtn) runBtn.disabled = running || !hasFile;
  const runAllBtn = $('run-all');
  if (runAllBtn) runAllBtn.disabled = running || !hasFile;
  const termPanel = $('terminal');
  if (termPanel) termPanel.classList.toggle('is-running', running);
  $('app')?.classList.toggle('is-running', running);
}

const ICON_FOLDER = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 4.2A1.2 1.2 0 0 1 2.7 3h3.4c.4 0 .75.18.98.5l.72 1h5.5a1.2 1.2 0 0 1 1.2 1.2v1H1.5z" fill="currentColor" fill-opacity="0.72"/><rect x="1.5" y="5.5" width="13" height="7.7" rx="1.3" fill="currentColor"/></svg>';
const ICON_FOLDER_OPEN = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 4.2A1.2 1.2 0 0 1 2.7 3h3.3c.4 0 .76.19.98.52l.67.98h5.15a1.2 1.2 0 0 1 1.2 1.2V7H1.5z" fill="currentColor" fill-opacity="0.62"/><path d="M1.2 7.3a1 1 0 0 1 1-.8h11.6a1 1 0 0 1 .98 1.2l-1.1 4.6a1.2 1.2 0 0 1-1.17.92H3.05a1.2 1.2 0 0 1-1.17-.95z" fill="currentColor"/></svg>';
const ICON_FILE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2.2A1.2 1.2 0 0 1 4.2 1h5.1L13 4.7v9.1A1.2 1.2 0 0 1 11.8 15H4.2A1.2 1.2 0 0 1 3 13.8z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M9.2 1v3.8H13z" fill="currentColor" fill-opacity="0.7"/><path d="M5.4 8.2h5.2M5.4 10.9h3.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
const ICON_NEW_FILE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.5h6.5L13 5v9.5H3zM9.5 1.5V5H13M8 7.5v4M6 9.5h4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_NEW_FOLDER = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 3.5h4.5l1.5 1.8h7v7.7h-13zM8 7.3v3.8M6.1 9.2h3.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_MORE = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2" fill="currentColor"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/><circle cx="12.5" cy="8" r="1.2" fill="currentColor"/></svg>';

function getFileIconClass(name) {
  if (isHeaderFile(name)) return 'header';
  if (isSourceFile(name)) return 'cpp';
  return 'text';
}

function getTabFolderPath(file) {
  if (!file.path) return '';
  const slash = file.path.lastIndexOf('/');
  return slash > 0 ? file.path.slice(0, slash) : '';
}

function renderTabs() {
  const box = $('file-tabs');
  box.innerHTML = '';

  files.forEach((f, i) => {
    const tab = document.createElement('div');
    tab.className = 'tab' + (i === active ? ' active' : '') + (isTabDirty(f) ? ' dirty' : '');
    if (f.path) tab.title = f.path;
    tab.onclick = () => selectFile(i);
    tab.onmousedown = (e) => {
      if (e.button === 1) e.preventDefault();
    };
    tab.onauxclick = (e) => {
      if (e.button === 1) {
        e.preventDefault();
        e.stopPropagation();
        removeFile(i);
      }
    };
    tab.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      openTabMenu(i, e);
    };
    const icon = document.createElement('span');
    icon.className = 'tab-icon ' + getFileIconClass(f.name);
    icon.innerHTML = ICON_FILE;
    tab.appendChild(icon);
    const name = document.createElement('span');
    name.className = 'tab-name';
    name.textContent = f.name;
    tab.appendChild(name);
    const folderPath = getTabFolderPath(f);
    if (folderPath) {
      const pathEl = document.createElement('span');
      pathEl.className = 'tab-path';
      pathEl.textContent = folderPath;
      tab.appendChild(pathEl);
    }
    const close = document.createElement('button');
    close.className = 'tab-close';
    close.textContent = '×';
    close.title = 'Close tab';
    close.onclick = (e) => { e.stopPropagation(); removeFile(i); };
    tab.appendChild(close);
    box.appendChild(tab);
  });
  syncEditorActionStates();
  updateDirtyIndicators();
  const activeTabEl = box.children[active];
  if (activeTabEl) {
    activeTabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

$('file-tabs').addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    e.currentTarget.scrollLeft += e.deltaY;
    e.preventDefault();
  }
}, { passive: false });

function syncEditorFromActive() {
  syncingEditor = true;
  try {
    if (!files.length) {
      active = -1;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '' } });
    } else {
      active = Math.max(0, Math.min(active, files.length - 1));
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: files[active].content } });
    }
  } finally {
    syncingEditor = false;
  }
  renderTabs();
  renderFileTree();
  updateCursorPosition();
}

function selectFile(i) {
  if (!files.length) return;
  syncActiveBuffer();
  active = Math.max(0, Math.min(i, files.length - 1));
  syncEditorFromActive();
  view.focus();
}

async function removeFile(i) {
  if (i < 0 || i >= files.length) return;
  syncActiveBuffer();
  const target = files[i];
  if (isTabDirty(target)) {
    const choice = await promptUnsavedChanges(`closing "${target.name}"`);
    if (!choice || choice === 'cancel') return;
    if (choice === 'save') {
      if (target.nodeId) {
        updateFileContent(workspace, target.nodeId, target.content);
      } else {
        selectFile(i);
        const saved = await saveCurrentProject();
        if (!saved) return;
      }
    }
  }
  files.splice(i, 1);
  if (!files.length) {
    active = -1;
    currentExampleName = null;
    select.value = '';
  } else if (active >= files.length) {
    active = files.length - 1;
  } else if (i < active) {
    active -= 1;
  }
  syncEditorFromActive();
}

async function saveDirtyTabList(dirtyTabs) {
  for (const t of dirtyTabs) {
    if (t.nodeId) {
      updateFileContent(workspace, t.nodeId, t.content);
    } else {
      const idx = files.indexOf(t);
      if (idx >= 0) selectFile(idx);
      const saved = await saveCurrentProject();
      if (!saved) return false;
    }
  }
  return true;
}

async function closeOtherFiles(keepIndex) {
  if (keepIndex < 0 || keepIndex >= files.length || files.length <= 1) return;
  syncActiveBuffer();
  const kept = files[keepIndex];
  const others = files.filter((_, idx) => idx !== keepIndex);
  const dirtyOthers = others.filter(isTabDirty);
  if (dirtyOthers.length) {
    const choice = await promptUnsavedChanges('closing other tabs', dirtyOthers);
    if (!choice || choice === 'cancel') return;
    if (choice === 'save' && !(await saveDirtyTabList(dirtyOthers))) return;
  }
  files = [kept];
  active = 0;
  syncEditorFromActive();
}

async function closeAllFiles() {
  if (!files.length) return;
  syncActiveBuffer();
  const dirtyTabs = files.filter(isTabDirty);
  if (dirtyTabs.length) {
    const choice = await promptUnsavedChanges('closing all tabs', dirtyTabs);
    if (!choice || choice === 'cancel') return;
    if (choice === 'save' && !(await saveDirtyTabList(dirtyTabs))) return;
  }
  files = [];
  active = -1;
  currentExampleName = null;
  select.value = '';
  syncEditorFromActive();
}

function revealFileInSidebar(nodeId) {
  const node = getNodeById(workspace, nodeId);
  if (!node) return;
  if (isMobileLayout()) {
    setMobileTab('files');
  } else if ($('app').classList.contains('sidebar-collapsed')) {
    $('app').classList.remove('sidebar-collapsed');
    $('toggle-sidebar').setAttribute('aria-expanded', 'true');
    mainSplitter.refresh();
    view.requestMeasure();
  }
  if (filterQuery.trim()) {
    filterQuery = '';
    $('sidebar-search').value = '';
  }
  expandAncestors(workspace, nodeId);
  selectedNodeId = nodeId;
  selectedFolderId = node.parentId ?? null;
  renderFileTree();
  const row = $('file-tree')?.querySelector(`.tree-row[data-id="${CSS.escape(nodeId)}"]`);
  if (row) row.scrollIntoView({ block: 'nearest' });
}

/* ---------------- fast tooltips ---------------- */
const tooltipEl = $('app-tooltip');
let tooltipTimer = null;
let tooltipTarget = null;
let tooltipWarmUntil = 0;

function readTooltipText(el) {
  if (!el || !(el instanceof Element)) return '';
  if (el.hasAttribute('title')) {
    const t = el.getAttribute('title') || '';
    if (t) el.dataset.tooltip = t;
    el.removeAttribute('title');
  }
  return el.dataset.tooltip || '';
}

function positionTooltip(target) {
  const rect = target.getBoundingClientRect();
  tooltipEl.hidden = false;
  const tipRect = tooltipEl.getBoundingClientRect();
  const margin = 8;
  const gap = 6;
  let left = rect.left + (rect.width - tipRect.width) / 2;
  left = Math.max(margin, Math.min(window.innerWidth - tipRect.width - margin, left));
  let top = rect.bottom + gap;
  if (top + tipRect.height + margin > window.innerHeight && rect.top - tipRect.height - gap >= margin) {
    top = rect.top - tipRect.height - gap;
  }
  tooltipEl.style.left = `${Math.round(left)}px`;
  tooltipEl.style.top = `${Math.round(top)}px`;
}

function hideTooltip() {
  if (tooltipTimer) {
    clearTimeout(tooltipTimer);
    tooltipTimer = null;
  }
  if (!tooltipEl.hidden) tooltipWarmUntil = Date.now() + 250;
  tooltipTarget = null;
  tooltipEl.classList.remove('visible');
  tooltipEl.hidden = true;
}

function scheduleTooltip(target) {
  const text = readTooltipText(target);
  if (!text) { hideTooltip(); return; }
  if (tooltipTarget === target && !tooltipEl.hidden) return;
  if (tooltipTimer) clearTimeout(tooltipTimer);
  tooltipTarget = target;
  const show = () => {
    tooltipTimer = null;
    if (tooltipTarget !== target || !document.contains(target)) return;
    tooltipEl.textContent = text;
    positionTooltip(target);
    tooltipEl.classList.add('visible');
  };
  const delay = Date.now() < tooltipWarmUntil ? 0 : 120;
  if (delay === 0) show();
  else tooltipTimer = setTimeout(show, delay);
}

document.addEventListener('mouseover', (e) => {
  const target = e.target instanceof Element ? e.target.closest('[data-tooltip], [title]') : null;
  if (!target || target.matches(':disabled') || (running && target.id === 'canvas')) { hideTooltip(); return; }
  scheduleTooltip(target);
});
document.addEventListener('mouseout', (e) => {
  if (!tooltipTarget) return;
  const related = e.relatedTarget instanceof Element ? e.relatedTarget : null;
  if (!related || !tooltipTarget.contains(related)) hideTooltip();
});
document.addEventListener('focusin', (e) => {
  const target = e.target instanceof Element ? e.target.closest('[data-tooltip], [title]') : null;
  if (!target || target.matches(':disabled')) return;
  scheduleTooltip(target);
});
document.addEventListener('focusout', hideTooltip);
document.addEventListener('pointerdown', hideTooltip, true);
document.addEventListener('scroll', hideTooltip, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTooltip(); }, true);

/* ---------------- modal dialog ---------------- */
const modal = $('workspace-modal');
const modalForm = $('ws-modal-form');
const modalTitle = $('ws-modal-title');
const modalBody = $('ws-modal-body');
const modalError = $('ws-modal-error');
const modalSubmit = $('ws-modal-submit');
const modalSecondary = $('ws-modal-secondary');
const modalCancel = $('ws-modal-cancel');

let modalHandler = null;
let modalSecondaryHandler = null;
let modalOnCancel = null;
let modalSubmitted = false;
modalCancel.onclick = () => modal.close();
modalSecondary.onclick = () => {
  if (!modalSecondaryHandler) return;
  modalSubmitted = true;
  const fn = modalSecondaryHandler;
  modal.close();
  fn();
};
modal.addEventListener('close', () => {
  const onCancel = !modalSubmitted ? modalOnCancel : null;
  modalHandler = null;
  modalSecondaryHandler = null;
  modalOnCancel = null;
  modalSubmitted = false;
  if (onCancel) onCancel();
});
modalForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!modalHandler) { modal.close(); return; }
  modalError.hidden = true;
  modalError.textContent = '';
  try {
    modalHandler();
    modalSubmitted = true;
    modal.close();
  } catch (err) {
    modalError.textContent = (err && err.message) || String(err);
    modalError.hidden = false;
  }
});

function buildFolderSelect(defaultFolderId = null, excludeIds = new Set()) {
  const sel = document.createElement('select');
  sel.id = 'ws-modal-folder';
  const rootOpt = document.createElement('option');
  rootOpt.value = '';
  rootOpt.textContent = '/ (Root)';
  sel.appendChild(rootOpt);
  for (const folder of getAllFolders(workspace)) {
    if (excludeIds.has(folder.id)) continue;
    const opt = document.createElement('option');
    opt.value = folder.id;
    opt.textContent = `${'  '.repeat(folder.depth)}📁 ${folder.path}`;
    sel.appendChild(opt);
  }
  sel.value = (defaultFolderId && !excludeIds.has(defaultFolderId)) ? defaultFolderId : '';
  return sel;
}

function openModal({ title, submitLabel = 'OK', cancelLabel = 'Cancel', secondary = null, danger = false, build, onSubmit, onCancel = null }) {
  hideTooltip();
  closeAllMenus();
  modalTitle.textContent = title;
  modalBody.innerHTML = '';
  modalError.hidden = true;
  modalError.textContent = '';
  modalSubmit.textContent = submitLabel;
  modalCancel.textContent = cancelLabel;
  modalSubmit.className = danger ? 'danger-btn' : 'primary';
  if (secondary) {
    modalSecondary.hidden = false;
    modalSecondary.textContent = secondary.label;
    modalSecondary.className = secondary.danger ? 'danger-btn' : '';
    modalSecondaryHandler = secondary.onClick;
  } else {
    modalSecondary.hidden = true;
    modalSecondary.textContent = '';
    modalSecondary.className = '';
    modalSecondaryHandler = null;
  }
  modalSubmitted = false;
  modalOnCancel = onCancel;
  const controls = build(modalBody) || {};
  modalHandler = () => onSubmit(controls);
  modal.showModal();
  if (controls.focus) {
    controls.focus.focus();
    if (controls.selectRange && typeof controls.focus.setSelectionRange === 'function') {
      controls.focus.setSelectionRange(controls.selectRange[0], controls.selectRange[1]);
    } else if (typeof controls.focus.select === 'function') {
      controls.focus.select();
    }
  }
}

/* ---------------- examples dropdown ---------------- */
const select = $('example-select');
let currentExampleName = 'Blank';

function renderExampleOptions(selected) {
  select.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Examples';
  placeholder.hidden = true;
  placeholder.disabled = true;
  select.appendChild(placeholder);

  for (const name of Object.keys(EXAMPLES)) {
    const opt = document.createElement('option');
    opt.value = opt.textContent = name;
    select.appendChild(opt);
  }
  if (selected && Object.prototype.hasOwnProperty.call(EXAMPLES, selected)) {
    select.value = selected;
  } else {
    select.value = '';
  }
}

function loadExample(name) {
  if (!Object.prototype.hasOwnProperty.call(EXAMPLES, name)) return false;
  syncActiveBuffer();
  currentExampleName = name;
  files = EXAMPLES[name].map(f => ({ name: f.name, content: f.content, nodeId: null, path: null }));
  active = 0;
  select.value = name;
  syncEditorFromActive();
  clearAll();
  if (isMobileLayout()) setMobileTab('code');
  return true;
}

function promptUnsavedChanges(actionLabel = 'continuing', targetFiles = files) {
  const dirtyNames = targetFiles.filter(isTabDirty).map(f => f.path || f.name);
  const targetDesc = dirtyNames.length === 1
    ? `"${dirtyNames[0]}"`
    : (dirtyNames.length > 1
      ? `${dirtyNames.length} files (${dirtyNames.slice(0, 3).join(', ')}${dirtyNames.length > 3 ? ', …' : ''})`
      : (currentExampleName ? `"${currentExampleName}"` : 'your current files'));
  return new Promise((resolve) => {
    openModal({
      title: 'Unsaved changes',
      submitLabel: 'Save',
      cancelLabel: 'Cancel',
      secondary: { label: 'Discard', danger: true, onClick: () => resolve('discard') },
      build(body) {
        const p = document.createElement('p');
        p.className = 'ws-modal-msg';
        p.textContent = `You have unsaved changes in ${targetDesc}. Do you want to save before ${actionLabel}?`;
        body.appendChild(p);
        return {};
      },
      onSubmit() { resolve('save'); },
      onCancel() { resolve('cancel'); },
    });
  });
}

async function confirmDiscardUnsaved(actionLabel = 'continuing') {
  if (!hasUnsavedChanges()) return true;
  const choice = await promptUnsavedChanges(actionLabel);
  if (choice === 'discard') return true;
  if (choice === 'save') return await saveCurrentProject();
  return false;
}

renderExampleOptions('Blank');
select.onchange = async () => {
  const next = select.value;
  if (!next) return;
  if (!(await confirmDiscardUnsaved('switching examples'))) {
    select.value = currentExampleName || '';
    return;
  }
  loadExample(next);
};

/* ---------------- saved files sidebar ---------------- */

function syncOpenTabsFromWorkspace({ syncContent = false } = {}) {
  let activeContentChanged = false;
  for (let i = 0; i < files.length; i++) {
    const tab = files[i];
    if (!tab.nodeId) continue;
    const node = getNodeById(workspace, tab.nodeId);
    if (node && node.type === 'file') {
      tab.name = node.name;
      tab.path = getNodePath(workspace, node.id);
      if (syncContent && tab.content !== node.content) {
        tab.content = node.content;
        if (i === active) activeContentChanged = true;
      }
    }
  }
  if (activeContentChanged) syncEditorFromActive();
  else renderTabs();
}

async function openWorkspaceFile(nodeId, { append = false, skipConfirm = false } = {}) {
  const node = getNodeById(workspace, nodeId);
  if (!node || node.type !== 'file') return;
  syncActiveBuffer();

  const existingIdx = files.findIndex(f => f.nodeId === nodeId);
  if (existingIdx >= 0) {
    active = existingIdx;
    selectedFolderId = node.parentId ?? null;
    syncEditorFromActive();
    view.focus();
    return;
  }

  if (!append && !skipConfirm && !(await confirmDiscardUnsaved('opening another file'))) return;

  const entry = {
    name: node.name,
    content: node.content,
    nodeId: node.id,
    path: getNodePath(workspace, node.id),
  };

  if (append) {
    files.push(entry);
    active = files.length - 1;
  } else {
    files = [entry];
    active = 0;
    clearAll();
  }
  currentExampleName = null;
  select.value = '';
  selectedNodeId = node.id;
  selectedFolderId = node.parentId ?? null;
  expandAncestors(workspace, node.id);
  syncEditorFromActive();
  setStatus(`Opened ${entry.path}.`);
  if (isMobileLayout()) setMobileTab('code');
  view.focus();
}

async function openFolderFiles(folderId) {
  const folder = getNodeById(workspace, folderId);
  if (!folder || folder.type !== 'folder') return;
  const directFiles = getChildren(workspace, folderId).filter(n => n.type === 'file');
  if (!directFiles.length) {
    setStatus(`Folder "${folder.name}" has no files to open.`, 'error');
    return;
  }
  if (!(await confirmDiscardUnsaved('continuing'))) return;
  syncActiveBuffer();
  files = directFiles.map(n => ({
    name: n.name,
    content: n.content,
    nodeId: n.id,
    path: getNodePath(workspace, n.id),
  }));
  const mainIdx = files.findIndex(f => /^main\.(cpp|cc|cxx|c)$/i.test(f.name));
  const cppIdx = files.findIndex(f => isSourceFile(f.name));
  active = mainIdx >= 0 ? mainIdx : (cppIdx >= 0 ? cppIdx : 0);
  currentExampleName = null;
  select.value = '';
  selectedFolderId = folderId;
  expandAncestors(workspace, folderId);
  clearAll();
  syncEditorFromActive();
  setStatus(`Opened ${files.length} file${files.length === 1 ? '' : 's'} from ${getNodePath(workspace, folderId)}.`);
  if (isMobileLayout()) setMobileTab('code');
  view.focus();
}

async function promptNewFile(parentId = selectedFolderId) {
  if (!(await confirmDiscardUnsaved('continuing'))) return;
  openModal({
    title: 'New file',
    submitLabel: 'Create',
    build(body) {
      const nameField = document.createElement('div');
      nameField.className = 'ws-field';
      nameField.innerHTML = '<label for="ws-modal-name">File name (e.g. hello.cpp or utils.h)</label>';
      const input = document.createElement('input');
      input.id = 'ws-modal-name';
      input.type = 'text';
      input.placeholder = 'hello.cpp';
      input.autocomplete = 'off';
      nameField.appendChild(input);
      body.appendChild(nameField);

      const folderField = document.createElement('div');
      folderField.className = 'ws-field';
      folderField.innerHTML = '<label for="ws-modal-folder">Folder</label>';
      const folderSel = buildFolderSelect(parentId);
      folderField.appendChild(folderSel);
      body.appendChild(folderField);
      return { input, folderSel, focus: input };
    },
    onSubmit({ input, folderSel }) {
      const targetFolder = folderSel.value || null;
      const rawName = input.value.trim();
      const node = createFile(workspace, targetFolder, rawName, '');
      openWorkspaceFile(node.id, { append: false, skipConfirm: true });
      setStatus(`Created ${getNodePath(workspace, node.id)}.`);
    },
  });
}

function promptNewFolder(parentId = selectedFolderId) {
  openModal({
    title: parentId ? `New subfolder in "${getNodeById(workspace, parentId)?.name || ''}"` : 'New folder',
    submitLabel: 'Create',
    build(body) {
      const nameField = document.createElement('div');
      nameField.className = 'ws-field';
      nameField.innerHTML = '<label for="ws-modal-name">Folder name</label>';
      const input = document.createElement('input');
      input.id = 'ws-modal-name';
      input.type = 'text';
      input.placeholder = 'Lab 1';
      input.autocomplete = 'off';
      nameField.appendChild(input);
      body.appendChild(nameField);

      const folderField = document.createElement('div');
      folderField.className = 'ws-field';
      folderField.innerHTML = '<label for="ws-modal-folder">Parent folder</label>';
      const folderSel = buildFolderSelect(parentId);
      folderField.appendChild(folderSel);
      body.appendChild(folderField);
      return { input, folderSel, focus: input };
    },
    onSubmit({ input, folderSel }) {
      const folder = createFolder(workspace, folderSel.value || null, input.value);
      selectedFolderId = folder.id;
      renderFileTree();
      setStatus(`Created folder ${getNodePath(workspace, folder.id)}.`);
    },
  });
}

function promptRenameNode(nodeId) {
  const node = getNodeById(workspace, nodeId);
  if (!node) return;
  openModal({
    title: `Rename ${node.type}`,
    submitLabel: 'Rename',
    build(body) {
      const field = document.createElement('div');
      field.className = 'ws-field';
      field.innerHTML = `<label for="ws-modal-name">New ${node.type} name</label>`;
      const input = document.createElement('input');
      input.id = 'ws-modal-name';
      input.type = 'text';
      input.value = node.name;
      input.autocomplete = 'off';
      field.appendChild(input);
      body.appendChild(field);
      const dot = node.type === 'file' ? node.name.lastIndexOf('.') : -1;
      const selectRange = dot > 0 ? [0, dot] : [0, node.name.length];
      return { input, focus: input, selectRange };
    },
    onSubmit({ input }) {
      renameNode(workspace, nodeId, input.value);
      syncOpenTabsFromWorkspace();
      renderFileTree();
      setStatus(`Renamed to ${getNodePath(workspace, nodeId)}.`);
    },
  });
}

function promptMoveNode(nodeId) {
  const node = getNodeById(workspace, nodeId);
  if (!node) return;
  const exclude = new Set();
  if (node.type === 'folder') {
    exclude.add(node.id);
    for (const id of getDescendantIds(workspace, node.id)) exclude.add(id);
  }
  openModal({
    title: `Move "${node.name}"`,
    submitLabel: 'Move',
    build(body) {
      const field = document.createElement('div');
      field.className = 'ws-field';
      field.innerHTML = '<label for="ws-modal-folder">Destination folder</label>';
      const folderSel = buildFolderSelect(node.parentId, exclude);
      field.appendChild(folderSel);
      body.appendChild(field);
      return { folderSel, focus: folderSel };
    },
    onSubmit({ folderSel }) {
      moveNode(workspace, nodeId, folderSel.value || null);
      syncOpenTabsFromWorkspace();
      renderFileTree();
      setStatus(`Moved to ${getNodePath(workspace, nodeId)}.`);
    },
  });
}

function promptDeleteNode(nodeId) {
  const node = getNodeById(workspace, nodeId);
  if (!node) return;
  const descCount = node.type === 'folder' ? getDescendantIds(workspace, node.id).size : 0;
  const detail = descCount > 0
    ? `Delete folder "${node.name}" and its ${descCount} nested item${descCount === 1 ? '' : 's'}?`
    : `Delete ${node.type} "${node.name}"?`;
  openModal({
    title: `Delete ${node.type}`,
    submitLabel: 'Delete',
    danger: true,
    build(body) {
      const p = document.createElement('p');
      p.className = 'ws-modal-msg';
      p.textContent = detail;
      body.appendChild(p);
      return {};
    },
    onSubmit() {
      const path = getNodePath(workspace, nodeId);
      const removed = new Set(deleteNode(workspace, nodeId));
      if (selectedFolderId && removed.has(selectedFolderId)) selectedFolderId = null;
      if (selectedNodeId && removed.has(selectedNodeId)) selectedNodeId = null;

      const hadDeletedTab = files.some(f => f.nodeId && removed.has(f.nodeId));
      if (hadDeletedTab) {
        files = files.filter(f => !f.nodeId || !removed.has(f.nodeId));
        if (!files.length) {
          active = -1;
          currentExampleName = null;
          select.value = '';
        } else if (active >= files.length) {
          active = files.length - 1;
        }
        syncEditorFromActive();
      } else {
        renderFileTree();
      }
      setStatus(`Deleted ${path}.`);
    },
  });
}

function makeActionButton(iconHtml, title, onClick, extraClass = '') {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tree-act' + (extraClass ? ' ' + extraClass : '');
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.innerHTML = iconHtml;
  btn.onclick = (e) => {
    e.stopPropagation();
    onClick(e);
  };
  return btn;
}

function renderFileTree() {
  if (pendingFileClickTimer) {
    clearTimeout(pendingFileClickTimer);
    pendingFileClickTimer = null;
  }
  hideTooltip();
  const container = $('file-tree');
  container.innerHTML = '';
  const query = filterQuery.trim().toLowerCase();
  const collapseBtn = $('sidebar-collapse-all');
  if (collapseBtn) collapseBtn.disabled = !!query || workspace.expanded.length === 0;
  const exportBtn = $('sidebar-export-btn');
  if (exportBtn) exportBtn.disabled = workspace.nodes.length === 0;

  if (!workspace.nodes.length) {
    const empty = document.createElement('div');
    empty.className = 'tree-empty';
    empty.innerHTML = '<p>No saved files yet. Create a file or folder, or click Save in the editor.</p>';
    const actions = document.createElement('div');
    actions.className = 'tree-empty-actions';
    const bFile = document.createElement('button');
    bFile.type = 'button';
    bFile.textContent = '+ New .cpp';
    bFile.onclick = () => promptNewFile(null);
    const bFolder = document.createElement('button');
    bFolder.type = 'button';
    bFolder.textContent = '+ New folder';
    bFolder.onclick = () => promptNewFolder(null);
    actions.append(bFile, bFolder);
    empty.appendChild(actions);
    container.appendChild(empty);
    return;
  }

  // When filtering, show every matching node plus its ancestor folders.
  let visibleIds = null;
  if (query) {
    visibleIds = new Set();
    for (const node of workspace.nodes) {
      const path = getNodePath(workspace, node.id).toLowerCase();
      if (node.name.toLowerCase().includes(query) || path.includes(query)) {
        visibleIds.add(node.id);
        let cur = node.parentId ? getNodeById(workspace, node.parentId) : null;
        while (cur) {
          visibleIds.add(cur.id);
          cur = cur.parentId ? getNodeById(workspace, cur.parentId) : null;
        }
      }
    }
    if (!visibleIds.size) {
      const empty = document.createElement('div');
      empty.className = 'tree-empty';
      empty.innerHTML = '<p>No saved files match your filter.</p>';
      container.appendChild(empty);
      return;
    }
  }

  const activeNodeId = files[active]?.nodeId || null;
  const dirtyNodeIds = getDirtyNodeIds();

  function renderBranch(parentId, depth) {
    const children = getChildren(workspace, parentId);
    for (const node of children) {
      if (visibleIds && !visibleIds.has(node.id)) continue;
      const row = document.createElement('div');
      row.className = 'tree-row';
      row.style.setProperty('--depth', String(depth));
      row.dataset.id = node.id;
      row.dataset.type = node.type;
      row.dataset.path = getNodePath(workspace, node.id);
      row.setAttribute('role', 'treeitem');
      row.draggable = true;

      if (node.type === 'folder') {
        const isExpanded = !!query || workspace.expanded.includes(node.id);
        row.setAttribute('aria-expanded', String(isExpanded));
        if (selectedFolderId === node.id) row.classList.add('selected-folder');

        const chev = document.createElement('span');
        chev.className = 'tree-chevron' + (isExpanded ? ' expanded' : '');
        chev.textContent = '▸';
        row.appendChild(chev);

        const icon = document.createElement('span');
        icon.className = 'tree-icon folder' + (isExpanded ? ' open' : '');
        icon.innerHTML = isExpanded ? ICON_FOLDER_OPEN : ICON_FOLDER;
        row.appendChild(icon);

        const label = document.createElement('span');
        label.className = 'tree-label';
        label.textContent = node.name;
        label.title = getNodePath(workspace, node.id);
        row.appendChild(label);

        const actions = document.createElement('span');
        actions.className = 'tree-row-actions';
        actions.append(
          makeActionButton(ICON_NEW_FILE, `New file in ${node.name}`, () => promptNewFile(node.id)),
          makeActionButton(ICON_NEW_FOLDER, `New subfolder in ${node.name}`, () => promptNewFolder(node.id)),
          makeActionButton(ICON_MORE, `Actions for ${node.name}`, (e) => openTreeMenu(node, e.currentTarget)),
        );
        row.appendChild(actions);

        row.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          openTreeMenu(node, e);
        });

        row.onclick = () => {
          selectedNodeId = node.id;
          selectedFolderId = node.id;
          toggleFolderExpanded(workspace, node.id);
          renderFileTree();
        };

        // Allow dropping internal nodes or external files/folders/zips onto this folder row.
        row.addEventListener('dragover', (e) => {
          const isExternal = !draggedNodeId && hasExternalFiles(e.dataTransfer);
          if (!draggedNodeId && !isExternal) return;
          if (draggedNodeId) {
            if (draggedNodeId === node.id) return;
            const dragged = getNodeById(workspace, draggedNodeId);
            if (!dragged) return;
            if (dragged.type === 'folder' && isDescendant(workspace, node.id, dragged.id)) return;
            e.dataTransfer.dropEffect = 'move';
          } else {
            e.dataTransfer.dropEffect = 'copy';
          }
          e.preventDefault();
          e.stopPropagation();
          row.classList.add('drag-over');
        });
        row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
        row.addEventListener('drop', async (e) => {
          const isExternal = !draggedNodeId && hasExternalFiles(e.dataTransfer);
          if (!draggedNodeId && !isExternal) return;
          e.preventDefault();
          e.stopPropagation();
          row.classList.remove('drag-over');
          fileTreeEl.classList.remove('drag-over-root');
          if (isExternal) {
            try {
              const payload = await readDataTransferForImport(e.dataTransfer);
              await runImport(payload, node.id);
            } catch (err) {
              setStatus('Import failed: ' + ((err && err.message) || err), 'error');
            }
            return;
          }
          try {
            moveNode(workspace, draggedNodeId, node.id);
            syncOpenTabsFromWorkspace();
            renderFileTree();
            setStatus(`Moved to ${getNodePath(workspace, draggedNodeId)}.`);
          } catch (err) {
            setStatus((err && err.message) || String(err), 'error');
          }
          draggedNodeId = null;
        });

        row.addEventListener('dragstart', (e) => {
          draggedNodeId = node.id;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', node.id);
        });
        row.addEventListener('dragend', () => {
          draggedNodeId = null;
          container.classList.remove('drag-over-root');
        });

        container.appendChild(row);
        if (isExpanded) renderBranch(node.id, depth + 1);
      } else {
        if (activeNodeId === node.id) row.classList.add('active-file');
        if (selectedNodeId === node.id && activeNodeId !== node.id) row.classList.add('selected-node');
        if (dirtyNodeIds.has(node.id)) row.classList.add('dirty');

        const spacer = document.createElement('span');
        spacer.className = 'tree-chevron';
        row.appendChild(spacer);

        const icon = document.createElement('span');
        icon.className = 'tree-icon ' + getFileIconClass(node.name);
        icon.innerHTML = ICON_FILE;
        row.appendChild(icon);

        const label = document.createElement('span');
        label.className = 'tree-label';
        label.textContent = node.name;
        label.title = getNodePath(workspace, node.id);
        row.appendChild(label);

        const actions = document.createElement('span');
        actions.className = 'tree-row-actions';
        actions.append(
          makeActionButton(ICON_MORE, `Actions for ${node.name}`, (e) => openTreeMenu(node, e.currentTarget)),
        );
        row.appendChild(actions);

        row.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          openTreeMenu(node, e);
        });

        row.onclick = (e) => {
          // Update selection classes in place so the row DOM element stays
          // intact for a subsequent dblclick event.
          selectedNodeId = node.id;
          selectedFolderId = node.parentId ?? null;
          for (const el of container.querySelectorAll('.tree-row.selected-node, .tree-row.selected-folder')) {
            el.classList.remove('selected-node', 'selected-folder');
          }
          if (!row.classList.contains('active-file')) row.classList.add('selected-node');

          if (pendingFileClickTimer) {
            clearTimeout(pendingFileClickTimer);
            pendingFileClickTimer = null;
          }
          if (e.detail >= 2) return;
          const append = e.ctrlKey || e.metaKey;
          pendingFileClickTimer = setTimeout(() => {
            pendingFileClickTimer = null;
            openWorkspaceFile(node.id, { append });
          }, 220);
        };
        row.ondblclick = () => {
          if (pendingFileClickTimer) {
            clearTimeout(pendingFileClickTimer);
            pendingFileClickTimer = null;
          }
          if (files.some(f => f.nodeId === node.id)) return;
          openWorkspaceFile(node.id, { append: true });
        };

        row.addEventListener('dragstart', (e) => {
          draggedNodeId = node.id;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', node.id);
        });
        row.addEventListener('dragend', () => {
          draggedNodeId = null;
          container.classList.remove('drag-over-root');
        });

        container.appendChild(row);
      }
    }
  }

  renderBranch(null, 0);
}

function hasExternalFiles(dt) {
  return !!(dt && dt.types && Array.from(dt.types).includes('Files'));
}

const fileTreeEl = $('file-tree');
fileTreeEl.addEventListener('click', (e) => {
  if (e.target === fileTreeEl) {
    selectedNodeId = null;
    selectedFolderId = null;
    renderFileTree();
  }
});
fileTreeEl.addEventListener('dragover', (e) => {
  const isExternal = !draggedNodeId && hasExternalFiles(e.dataTransfer);
  if (!draggedNodeId && !isExternal) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = isExternal ? 'copy' : 'move';
  fileTreeEl.classList.add('drag-over-root');
});
fileTreeEl.addEventListener('dragleave', (e) => {
  if (e.target === fileTreeEl) fileTreeEl.classList.remove('drag-over-root');
});
fileTreeEl.addEventListener('drop', async (e) => {
  const isExternal = !draggedNodeId && hasExternalFiles(e.dataTransfer);
  if (!draggedNodeId && !isExternal) return;
  e.preventDefault();
  fileTreeEl.classList.remove('drag-over-root');
  if (isExternal) {
    try {
      const payload = await readDataTransferForImport(e.dataTransfer);
      await runImport(payload, null);
    } catch (err) {
      setStatus('Import failed: ' + ((err && err.message) || err), 'error');
    }
    return;
  }
  try {
    moveNode(workspace, draggedNodeId, null);
    syncOpenTabsFromWorkspace();
    renderFileTree();
    setStatus(`Moved to ${getNodePath(workspace, draggedNodeId)}.`);
  } catch (err) {
    setStatus((err && err.message) || String(err), 'error');
  }
  draggedNodeId = null;
});

/* ---------------- import & export ---------------- */
function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const importBtn = $('sidebar-import-btn');
const importMenu = $('import-menu');
const exportBtn = $('sidebar-export-btn');
const exportMenu = $('export-menu');
const buildSettingsBtn = $('build-settings-btn');
const buildSettingsMenu = $('build-settings-menu');
const mobileMoreBtn = $('mobile-more-btn');
const mobileMoreMenu = $('mobile-more-menu');
const treeCtxMenu = $('tree-context-menu');
const tabCtxMenu = $('tab-context-menu');

const mobileQuery = window.matchMedia('(max-width: 820px)');
function isMobileLayout() { return mobileQuery.matches; }

function setMobileTab(tab) {
  const next = (tab === 'files' || tab === 'output') ? tab : 'code';
  $('app').dataset.mobileTab = next;
  document.querySelectorAll('#mobile-nav button[data-tab]').forEach((btn) => {
    const activeTab = btn.dataset.tab === next;
    btn.classList.toggle('active', activeTab);
    btn.setAttribute('aria-pressed', String(activeTab));
  });
  closeAllMenus();
  if (next === 'code') {
    requestAnimationFrame(() => view?.requestMeasure());
  } else if (next === 'output') {
    requestAnimationFrame(() => {
      if (!graphicsCollapsed) outputSplitter.refresh();
      termSplitter.refresh();
    });
  }
}

document.querySelectorAll('#mobile-nav button[data-tab]').forEach((btn) => {
  btn.onclick = () => setMobileTab(btn.dataset.tab);
});

function closeAllMenus() {
  if (importMenu) importMenu.hidden = true;
  if (exportMenu) exportMenu.hidden = true;
  if (buildSettingsMenu) buildSettingsMenu.hidden = true;
  if (mobileMoreMenu) mobileMoreMenu.hidden = true;
  if (treeCtxMenu) treeCtxMenu.hidden = true;
  if (tabCtxMenu) tabCtxMenu.hidden = true;
  if (importBtn) importBtn.setAttribute('aria-expanded', 'false');
  if (exportBtn) exportBtn.setAttribute('aria-expanded', 'false');
  if (buildSettingsBtn) buildSettingsBtn.setAttribute('aria-expanded', 'false');
  if (mobileMoreBtn) mobileMoreBtn.setAttribute('aria-expanded', 'false');
}

function renderMobileMoreMenu() {
  if (!mobileMoreMenu) return;
  const hasFile = !!files[active];
  const dirtyAny = hasUnsavedChanges();
  const isLight = prefs.theme === 'light';
  mobileMoreMenu.innerHTML = '';

  const addSection = (title) => {
    const el = document.createElement('div');
    el.className = 'popover-title';
    el.textContent = title;
    mobileMoreMenu.appendChild(el);
  };
  const addGrid = (items, extraCls = '') => {
    const grid = document.createElement('div');
    grid.className = 'mobile-more-grid' + (extraCls ? ' ' + extraCls : '');
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      if (item.cls) btn.className = item.cls;
      if (item.disabled) btn.disabled = true;
      btn.textContent = item.label;
      btn.onclick = (e) => {
        e.stopPropagation();
        if (item.keepOpen) {
          item.onClick();
          renderMobileMoreMenu();
        } else {
          closeAllMenus();
          item.onClick();
        }
      };
      grid.appendChild(btn);
    }
    mobileMoreMenu.appendChild(grid);
  };

  addGrid([
    { label: '▶▶ Run all', cls: 'run-all-item', disabled: running || !hasFile, onClick: () => run('all') },
    { label: 'Clear', onClick: () => clearAll() },
  ]);

  addSection('File & Editor');
  addGrid([
    { label: dirtyAny ? 'Save •' : 'Save', cls: dirtyAny ? 'has-unsaved' : '', disabled: !hasFile, onClick: () => saveCurrentProject() },
    { label: 'Save as…', disabled: !hasFile, onClick: () => saveAsCurrentFile() },
    { label: 'Format', disabled: !hasFile, onClick: () => formatActiveFile() },
    { label: 'Download', disabled: !hasFile, onClick: () => downloadActiveFile() },
  ]);
  addGrid([
    { label: 'Find', disabled: !hasFile, onClick: () => { setMobileTab('code'); $('editor-find').click(); } },
    { label: 'Wrap', cls: prefs.wordWrap ? 'active' : '', keepOpen: true, onClick: () => $('editor-wrap').click() },
    { label: 'A−', keepOpen: true, onClick: () => $('font-dec').click() },
    { label: 'A+', keepOpen: true, onClick: () => $('font-inc').click() },
  ], 'cols-4');

  mobileMoreMenu.appendChild(document.createElement('hr'));
  addSection('Build settings');
  const buildRow = document.createElement('label');
  buildRow.className = 'popover-row';
  buildRow.innerHTML = '<span>Build mode</span>';
  const modeSel = document.createElement('select');
  modeSel.innerHTML = '<option value="fast">Fast</option><option value="quality">Quality</option>';
  modeSel.value = $('build-mode').value;
  modeSel.onchange = () => {
    $('build-mode').value = modeSel.value;
    syncBuildSettingsIndicator();
  };
  buildRow.appendChild(modeSel);
  mobileMoreMenu.appendChild(buildRow);

  const sanRow = document.createElement('label');
  sanRow.className = 'popover-check';
  const sanCb = document.createElement('input');
  sanCb.type = 'checkbox';
  sanCb.checked = $('sanitize').checked;
  sanCb.onchange = () => {
    $('sanitize').checked = sanCb.checked;
    syncBuildSettingsIndicator();
  };
  const sanText = document.createElement('span');
  sanText.innerHTML = '<strong>Sanitize</strong><small>Catch null pointers, /0.0 &amp; missing returns</small>';
  sanRow.append(sanCb, sanText);
  mobileMoreMenu.appendChild(sanRow);

  mobileMoreMenu.appendChild(document.createElement('hr'));
  addGrid([
    { label: isLight ? 'Dark theme' : 'Light theme', onClick: () => $('toggle-theme').click() },
    { label: 'User Guide', onClick: () => $('toggle-help').click() },
  ]);

  const home = document.createElement('a');
  home.className = 'mobile-more-link';
  home.href = $('cs101-home').href;
  home.innerHTML = $('cs101-home').innerHTML;
  mobileMoreMenu.appendChild(home);
}

function syncBuildSettingsIndicator() {
  if (!buildSettingsBtn) return;
  const mode = $('build-mode')?.value === 'quality' ? 'Quality' : 'Fast';
  const sanitizeOn = !!$('sanitize')?.checked;
  const isCustom = mode !== 'Fast' || !sanitizeOn;
  buildSettingsBtn.classList.toggle('is-custom', isCustom);
  const tip = `Build settings (${mode} · Sanitize ${sanitizeOn ? 'on' : 'off'})`;
  buildSettingsBtn.removeAttribute('title');
  buildSettingsBtn.dataset.tooltip = tip;
}

function positionFloatingMenu(menu, anchorOrEvent) {
  menu.hidden = false;
  const menuRect = menu.getBoundingClientRect();
  const margin = 8;
  let x, y;
  if (anchorOrEvent instanceof Element) {
    const r = anchorOrEvent.getBoundingClientRect();
    x = r.right - menuRect.width;
    y = r.bottom + 4;
    if (x < margin) x = r.left;
  } else {
    x = anchorOrEvent.clientX;
    y = anchorOrEvent.clientY;
  }
  x = Math.max(margin, Math.min(window.innerWidth - menuRect.width - margin, x));
  if (y + menuRect.height + margin > window.innerHeight) {
    y = Math.max(margin, y - menuRect.height - (anchorOrEvent instanceof Element ? anchorOrEvent.getBoundingClientRect().height + 8 : 0));
  }
  menu.style.left = `${Math.round(x)}px`;
  menu.style.top = `${Math.round(y)}px`;
}

function openTabMenu(tabIndex, event) {
  const target = files[tabIndex];
  if (!target || !tabCtxMenu) return;
  closeAllMenus();
  hideTooltip();
  tabCtxMenu.innerHTML = '';

  const addItem = (label, onClick, { disabled = false, danger = false } = {}) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    btn.disabled = disabled;
    if (danger) btn.className = 'danger';
    btn.textContent = label;
    btn.onclick = (e) => {
      e.stopPropagation();
      closeAllMenus();
      onClick();
    };
    tabCtxMenu.appendChild(btn);
  };

  addItem('Close', () => removeFile(tabIndex));
  addItem('Close others', () => closeOtherFiles(tabIndex), { disabled: files.length <= 1 });
  addItem('Close all', () => closeAllFiles());
  if (target.nodeId) {
    tabCtxMenu.appendChild(document.createElement('hr'));
    addItem('Reveal in Saved Files', () => revealFileInSidebar(target.nodeId));
  }

  positionFloatingMenu(tabCtxMenu, event);
}

function openTreeMenu(node, anchorOrEvent) {
  if (pendingFileClickTimer) {
    clearTimeout(pendingFileClickTimer);
    pendingFileClickTimer = null;
  }
  closeAllMenus();
  hideTooltip();
  treeCtxMenu.innerHTML = '';

  const addItem = (label, onClick, { danger = false } = {}) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    if (danger) btn.className = 'danger';
    btn.textContent = label;
    btn.onclick = (e) => {
      e.stopPropagation();
      closeAllMenus();
      onClick();
    };
    treeCtxMenu.appendChild(btn);
  };
  const addSep = () => treeCtxMenu.appendChild(document.createElement('hr'));

  if (node.type === 'folder') {
    addItem('New file…', () => promptNewFile(node.id));
    addItem('New subfolder…', () => promptNewFolder(node.id));
    addItem('Open all files in tabs', () => openFolderFiles(node.id));
    addSep();
    addItem('Download as .zip', () => exportFolderAsZip(node.id));
    addItem('Move to folder…', () => promptMoveNode(node.id));
    addItem('Rename', () => promptRenameNode(node.id));
    addSep();
    addItem('Delete', () => promptDeleteNode(node.id), { danger: true });
  } else {
    addItem('Open in new tab', () => openWorkspaceFile(node.id, { append: true }));
    addItem('Duplicate', () => handleDuplicateFile(node.id));
    addSep();
    addItem('Download', () => {
      syncActiveBuffer();
      const latest = getNodeById(workspace, node.id);
      if (!latest) return;
      const openTab = files.find(f => f.nodeId === node.id);
      const content = openTab ? openTab.content : latest.content;
      triggerBlobDownload(new Blob([content], { type: 'text/plain;charset=utf-8' }), latest.name);
      setStatus(`Downloaded ${latest.name}.`);
    });
    addItem('Move to folder…', () => promptMoveNode(node.id));
    addItem('Rename', () => promptRenameNode(node.id));
    addSep();
    addItem('Delete', () => promptDeleteNode(node.id), { danger: true });
  }

  positionFloatingMenu(treeCtxMenu, anchorOrEvent);
}

function toggleMenu(btn, menu) {
  const opening = menu.hidden;
  closeAllMenus();
  if (opening) {
    hideTooltip();
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
  }
}

importBtn.onclick = (e) => { e.stopPropagation(); toggleMenu(importBtn, importMenu); };
exportBtn.onclick = (e) => { e.stopPropagation(); toggleMenu(exportBtn, exportMenu); };
if (buildSettingsBtn && buildSettingsMenu) {
  buildSettingsBtn.onclick = (e) => { e.stopPropagation(); toggleMenu(buildSettingsBtn, buildSettingsMenu); };
  $('build-mode').addEventListener('change', syncBuildSettingsIndicator);
  $('sanitize').addEventListener('change', syncBuildSettingsIndicator);
  syncBuildSettingsIndicator();
}
if (mobileMoreBtn && mobileMoreMenu) {
  mobileMoreBtn.onclick = (e) => {
    e.stopPropagation();
    const opening = mobileMoreMenu.hidden;
    if (opening) renderMobileMoreMenu();
    toggleMenu(mobileMoreBtn, mobileMoreMenu);
  };
}
document.addEventListener('click', (e) => {
  if (!(e.target instanceof Element)) return;
  if (!e.target.closest('.menu-anchor') && !e.target.closest('#tree-context-menu') && !e.target.closest('#tab-context-menu')) closeAllMenus();
});
document.addEventListener('scroll', (e) => {
  const insideTreeMenu = e.target instanceof Element && e.target.closest('#tree-context-menu');
  const insideTabMenu = e.target instanceof Element && e.target.closest('#tab-context-menu');
  if ((treeCtxMenu && !treeCtxMenu.hidden && !insideTreeMenu) || (tabCtxMenu && !tabCtxMenu.hidden && !insideTabMenu)) {
    closeAllMenus();
  }
}, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAllMenus(); });

function exportAllAsZip() {
  closeAllMenus();
  syncActiveBuffer();
  if (!workspace.nodes.length) {
    setStatus('No saved files to export.', 'error');
    return;
  }
  const entries = collectExportEntries(workspace, null);
  triggerBlobDownload(createZipBlob(entries), 'simplecpp-workspace.zip');
  setStatus(`Exported all saved files (${entries.length} item${entries.length === 1 ? '' : 's'}) as .zip.`);
}

function exportFolderAsZip(folderId) {
  closeAllMenus();
  syncActiveBuffer();
  const folder = getNodeById(workspace, folderId);
  if (!folder || folder.type !== 'folder') return;
  const parentPath = folder.parentId ? getNodePath(workspace, folder.parentId) : '';
  const entries = collectExportEntries(workspace, [folderId], { stripPrefix: parentPath });
  const zipName = `${folder.name.replace(/[\\/:*?"<>|]+/g, '_') || 'folder'}.zip`;
  triggerBlobDownload(createZipBlob(entries), zipName);
  setStatus(`Exported ${zipName}.`);
}

function promptExportSelected() {
  closeAllMenus();
  syncActiveBuffer();
  if (!workspace.nodes.length) {
    setStatus('No saved files to export.', 'error');
    return;
  }
  openModal({
    title: 'Select files & folders to export',
    submitLabel: 'Download',
    build(body) {
      const bar = document.createElement('div');
      bar.className = 'export-picker-bar';
      const countEl = document.createElement('span');
      const links = document.createElement('div');
      links.className = 'export-picker-links';
      const btnAll = document.createElement('button');
      btnAll.type = 'button';
      btnAll.textContent = 'Select all';
      const btnNone = document.createElement('button');
      btnNone.type = 'button';
      btnNone.textContent = 'Clear';
      links.append(btnAll, btnNone);
      bar.append(countEl, links);
      body.appendChild(bar);

      const list = document.createElement('div');
      list.className = 'export-tree-list';
      const checkboxes = new Map();

      function updateCount() {
        let n = 0;
        for (const cb of checkboxes.values()) if (cb.checked) n += 1;
        countEl.textContent = `${n} selected`;
      }

      function walk(parentId, depth) {
        for (const node of getChildren(workspace, parentId)) {
          const label = document.createElement('label');
          label.className = 'export-tree-row';
          label.style.setProperty('--depth', String(depth));
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = true;
          cb.dataset.id = node.id;
          cb.addEventListener('change', () => {
            cb.indeterminate = false;
            if (node.type === 'folder') {
              for (const descId of getDescendantIds(workspace, node.id)) {
                const childCb = checkboxes.get(descId);
                if (childCb) { childCb.checked = cb.checked; childCb.indeterminate = false; }
              }
            }
            // Keep ancestor folder checkboxes in sync when a descendant changes.
            let parentId = node.parentId;
            while (parentId) {
              const parentCb = checkboxes.get(parentId);
              if (parentCb) {
                const children = getChildren(workspace, parentId);
                const checkedCount = children.filter(c => checkboxes.get(c.id)?.checked).length;
                const indetCount = children.filter(c => checkboxes.get(c.id)?.indeterminate).length;
                parentCb.checked = children.length > 0 && checkedCount === children.length;
                parentCb.indeterminate = !parentCb.checked && (checkedCount > 0 || indetCount > 0);
              }
              parentId = getNodeById(workspace, parentId)?.parentId ?? null;
            }
            updateCount();
          });
          checkboxes.set(node.id, cb);

          const icon = document.createElement('span');
          icon.className = 'tree-icon ' + (node.type === 'folder' ? 'folder' : getFileIconClass(node.name));
          icon.innerHTML = node.type === 'folder' ? ICON_FOLDER : ICON_FILE;

          const text = document.createElement('span');
          text.textContent = node.name;
          label.append(cb, icon, text);
          list.appendChild(label);
          if (node.type === 'folder') walk(node.id, depth + 1);
        }
      }
      walk(null, 0);
      updateCount();

      btnAll.onclick = () => { for (const cb of checkboxes.values()) { cb.checked = true; cb.indeterminate = false; } updateCount(); };
      btnNone.onclick = () => { for (const cb of checkboxes.values()) { cb.checked = false; cb.indeterminate = false; } updateCount(); };
      body.appendChild(list);
      return { checkboxes };
    },
    onSubmit({ checkboxes }) {
      const selectedIds = [];
      for (const [id, cb] of checkboxes.entries()) {
        if (cb.checked) selectedIds.push(id);
      }
      if (!selectedIds.length) throw new Error('Select at least one file or folder.');
      if (selectedIds.length === 1) {
        const only = getNodeById(workspace, selectedIds[0]);
        if (only && only.type === 'file') {
          triggerBlobDownload(new Blob([only.content], { type: 'text/plain;charset=utf-8' }), only.name);
          setStatus(`Downloaded ${only.name}.`);
          return;
        }
        if (only && only.type === 'folder') {
          exportFolderAsZip(only.id);
          return;
        }
      }
      const entries = collectExportEntries(workspace, selectedIds);
      triggerBlobDownload(createZipBlob(entries), 'simplecpp-export.zip');
      setStatus(`Exported simplecpp-export.zip (${entries.length} item${entries.length === 1 ? '' : 's'}).`);
    },
  });
}

function promptImportConflict(conflicts) {
  return new Promise((resolve) => {
    openModal({
      title: conflicts.length === 1 ? 'File already exists' : `${conflicts.length} files already exist`,
      submitLabel: 'Continue',
      build(body) {
        const msg = document.createElement('p');
        msg.className = 'ws-modal-msg';
        msg.textContent = conflicts.length === 1
          ? `"${conflicts[0]}" already exists. Choose whether to overwrite it or create a copy:`
          : 'The following items already exist. Choose whether to overwrite them or create copies:';
        body.appendChild(msg);

        if (conflicts.length > 1) {
          const ul = document.createElement('ul');
          ul.className = 'conflict-list';
          for (const path of conflicts.slice(0, 40)) {
            const li = document.createElement('li');
            li.textContent = path;
            ul.appendChild(li);
          }
          if (conflicts.length > 40) {
            const li = document.createElement('li');
            li.textContent = `…and ${conflicts.length - 40} more`;
            ul.appendChild(li);
          }
          body.appendChild(ul);
        }

        const group = document.createElement('div');
        group.className = 'ws-radio-group';

        const copyLabel = document.createElement('label');
        copyLabel.className = 'ws-radio';
        const copyRadio = document.createElement('input');
        copyRadio.type = 'radio';
        copyRadio.name = 'conflict-mode';
        copyRadio.value = 'copy';
        copyRadio.id = 'ws-conflict-copy';
        copyRadio.checked = true;
        copyLabel.append(copyRadio, document.createTextNode('Create copy (e.g. file (2).cpp)'));

        const overLabel = document.createElement('label');
        overLabel.className = 'ws-radio';
        const overRadio = document.createElement('input');
        overRadio.type = 'radio';
        overRadio.name = 'conflict-mode';
        overRadio.value = 'overwrite';
        overRadio.id = 'ws-conflict-overwrite';
        overLabel.append(overRadio, document.createTextNode(conflicts.length === 1 ? 'Overwrite existing file' : 'Overwrite existing files'));

        group.append(copyLabel, overLabel);
        body.appendChild(group);
        return { copyRadio, overRadio, focus: copyRadio };
      },
      onSubmit({ overRadio }) {
        resolve(overRadio.checked ? 'overwrite' : 'copy');
      },
      onCancel() {
        resolve(null);
      },
    });
  });
}

async function runImport({ files: incomingFiles, folders: incomingFolders, skipped }, targetFolderId) {
  if (!incomingFiles.length && !incomingFolders.length) {
    const suffix = skipped ? ` (skipped ${skipped} unsupported file${skipped === 1 ? '' : 's'})` : '';
    setStatus(`No supported files to import${suffix}.`, skipped ? 'error' : '');
    return;
  }
  syncActiveBuffer();
  const conflicts = findImportConflicts(workspace, targetFolderId, incomingFiles);
  let conflictMode = 'copy';
  if (conflicts.length) {
    conflictMode = await promptImportConflict(conflicts);
    if (!conflictMode) {
      setStatus('Import cancelled.');
      return;
    }
  }
  const res = importEntries(workspace, targetFolderId, incomingFiles, incomingFolders, conflictMode);
  syncOpenTabsFromWorkspace({ syncContent: true });
  renderFileTree();
  if (res.importedNodes.length === 1 && !incomingFolders.length) {
    await openWorkspaceFile(res.importedNodes[0].id, { append: false });
  }
  const total = res.created + res.overwritten;
  const parts = [];
  if (total) parts.push(`${total} file${total === 1 ? '' : 's'}`);
  if (res.foldersCreated) parts.push(`${res.foldersCreated} folder${res.foldersCreated === 1 ? '' : 's'}`);
  const notes = [];
  if (res.overwritten) notes.push(`${res.overwritten} overwritten`);
  if (skipped) notes.push(`${skipped} skipped`);
  const summary = parts.length ? parts.join(', ') : 'nothing';
  setStatus(`Imported ${summary}${notes.length ? ` (${notes.join(', ')})` : ''}.`);
}

$('import-files-item').onclick = () => { closeAllMenus(); $('import-files-input').click(); };
$('import-folder-item').onclick = () => { closeAllMenus(); $('import-folder-input').click(); };
$('export-all-item').onclick = exportAllAsZip;
$('export-select-item').onclick = promptExportSelected;

$('import-files-input').addEventListener('change', async (e) => {
  const list = e.target.files;
  if (!list || !list.length) return;
  try {
    const payload = await readFileListForImport(list, { fromDirectory: false });
    await runImport(payload, selectedFolderId);
  } catch (err) {
    setStatus('Import failed: ' + ((err && err.message) || err), 'error');
  } finally {
    e.target.value = '';
  }
});

$('import-folder-input').addEventListener('change', async (e) => {
  const list = e.target.files;
  if (!list || !list.length) return;
  try {
    const payload = await readFileListForImport(list, { fromDirectory: true });
    await runImport(payload, selectedFolderId);
  } catch (err) {
    setStatus('Import failed: ' + ((err && err.message) || err), 'error');
  } finally {
    e.target.value = '';
  }
});

$('sidebar-new-file').onclick = () => promptNewFile(selectedFolderId);
$('editor-empty-new').onclick = () => promptNewFile(selectedFolderId);
$('sidebar-new-folder').onclick = () => promptNewFolder(selectedFolderId);
$('sidebar-collapse-all').onclick = () => {
  if (collapseAllFolders(workspace)) {
    selectedFolderId = null;
    renderFileTree();
    setStatus('Collapsed all folders.');
  }
};
$('sidebar-search').addEventListener('input', (e) => {
  filterQuery = e.target.value;
  renderFileTree();
});

$('toggle-sidebar').onclick = () => {
  const collapsed = $('app').classList.toggle('sidebar-collapsed');
  $('toggle-sidebar').setAttribute('aria-expanded', String(!collapsed));
  mainSplitter.refresh();
  view.requestMeasure();
};

function saveCurrentProject() {
  syncActiveBuffer();
  const activeTab = files[active];
  if (!activeTab) return Promise.resolve(false);

  // If already editing saved file(s), persist all dirty saved tabs (and any unsaved companion tabs).
  if (activeTab && activeTab.nodeId) {
    const activeNode = getNodeById(workspace, activeTab.nodeId);
    if (activeNode) {
      try {
        for (const tab of files) {
          if (tab.nodeId) {
            updateFileContent(workspace, tab.nodeId, tab.content);
          } else {
            const { file } = upsertFile(workspace, activeNode.parentId, tab.name, tab.content, { autoExt: false });
            tab.nodeId = file.id;
            tab.name = file.name;
            tab.path = getNodePath(workspace, file.id);
          }
        }
        renderTabs();
        renderFileTree();
        setStatus(`Saved ${getNodePath(workspace, activeNode.id)}.`);
        return Promise.resolve(true);
      } catch (err) {
        setStatus('Could not save file: ' + ((err && err.message) || err), 'error');
        return Promise.resolve(false);
      }
    }
  }

  // Unsaved single file: prompt for file name + folder.
  if (files.length === 1) {
    const suggested = currentExampleName && currentExampleName !== 'Blank'
      ? `${currentExampleName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.cpp`
      : (activeTab.name || 'main.cpp');
    return new Promise((resolve) => {
      openModal({
        title: 'Save file',
        submitLabel: 'Save',
        build(body) {
          const nameField = document.createElement('div');
          nameField.className = 'ws-field';
          nameField.innerHTML = '<label for="ws-modal-name">File name</label>';
          const input = document.createElement('input');
          input.id = 'ws-modal-name';
          input.type = 'text';
          input.value = suggested;
          input.autocomplete = 'off';
          nameField.appendChild(input);
          body.appendChild(nameField);

          const folderField = document.createElement('div');
          folderField.className = 'ws-field';
          folderField.innerHTML = '<label for="ws-modal-folder">Save in folder</label>';
          const folderSel = buildFolderSelect(selectedFolderId);
          folderField.appendChild(folderSel);
          body.appendChild(folderField);
          const dot = suggested.lastIndexOf('.');
          return { input, folderSel, focus: input, selectRange: dot > 0 ? [0, dot] : [0, suggested.length] };
        },
        onSubmit({ input, folderSel }) {
          const targetFolder = folderSel.value || null;
          const { file, updated } = upsertFile(workspace, targetFolder, input.value, activeTab.content);
          const path = getNodePath(workspace, file.id);
          activeTab.nodeId = file.id;
          activeTab.name = file.name;
          activeTab.path = path;
          currentExampleName = null;
          select.value = '';
          selectedFolderId = targetFolder;
          renderTabs();
          renderFileTree();
          setStatus(`${updated ? 'Updated' : 'Saved'} ${path}.`);
          resolve(true);
        },
        onCancel() { resolve(false); },
      });
    });
  }

  // Unsaved multi-file project: save all tabs into a folder.
  const suggestedFolder = currentExampleName && currentExampleName !== 'Blank'
    ? currentExampleName
    : 'My Project';
  return new Promise((resolve) => {
    openModal({
      title: 'Save files as folder',
      submitLabel: 'Save',
      build(body) {
        const nameField = document.createElement('div');
        nameField.className = 'ws-field';
        nameField.innerHTML = '<label for="ws-modal-name">Folder name</label>';
        const input = document.createElement('input');
        input.id = 'ws-modal-name';
        input.type = 'text';
        input.value = suggestedFolder;
        input.autocomplete = 'off';
        nameField.appendChild(input);
        body.appendChild(nameField);

        const folderField = document.createElement('div');
        folderField.className = 'ws-field';
        folderField.innerHTML = '<label for="ws-modal-folder">Parent folder</label>';
        const folderSel = buildFolderSelect(selectedFolderId);
        folderField.appendChild(folderSel);
        body.appendChild(folderField);
        return { input, folderSel, focus: input };
      },
      onSubmit({ input, folderSel }) {
        const parentFolder = folderSel.value || null;
        const { folder, files: savedNodes, updated } = saveFilesAsFolder(
          workspace,
          parentFolder,
          input.value,
          files.map(f => ({ name: f.name, content: f.content })),
        );
        const byName = new Map(savedNodes.map(n => [n.name.toLowerCase(), n]));
        for (const tab of files) {
          const saved = byName.get(tab.name.toLowerCase());
          if (saved) {
            tab.nodeId = saved.id;
            tab.name = saved.name;
            tab.path = getNodePath(workspace, saved.id);
          }
        }
        currentExampleName = null;
        select.value = '';
        selectedFolderId = folder.id;
        renderTabs();
        renderFileTree();
        setStatus(`${updated ? 'Updated' : 'Saved'} folder "${getNodePath(workspace, folder.id)}".`);
        resolve(true);
      },
      onCancel() { resolve(false); },
    });
  });
}
async function handleDuplicateFile(nodeId) {
  syncActiveBuffer();
  try {
    const node = getNodeById(workspace, nodeId);
    if (!node || node.type !== 'file') throw new Error('File not found.');
    const openTab = files.find(f => f.nodeId === nodeId);
    const copy = openTab
      ? createFile(workspace, node.parentId, suggestCopyName(workspace, node.parentId, node.name, true), openTab.content, { autoExt: false })
      : duplicateFile(workspace, nodeId);
    await openWorkspaceFile(copy.id, { append: false });
    setStatus(`Duplicated to ${getNodePath(workspace, copy.id)}.`);
  } catch (err) {
    setStatus('Could not duplicate file: ' + ((err && err.message) || err), 'error');
  }
}

function saveAsCurrentFile() {
  syncActiveBuffer();
  const activeTab = files[active];
  if (!activeTab) return;
  const activeNode = activeTab.nodeId ? getNodeById(workspace, activeTab.nodeId) : null;
  const defaultFolderId = activeNode ? activeNode.parentId : selectedFolderId;
  const baseName = activeTab.name || 'main.cpp';
  const suggested = activeNode
    ? suggestCopyName(workspace, defaultFolderId, baseName, true)
    : (currentExampleName && currentExampleName !== 'Blank'
      ? `${currentExampleName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.cpp`
      : baseName);

  openModal({
    title: 'Save file as',
    submitLabel: 'Save As',
    build(body) {
      const nameField = document.createElement('div');
      nameField.className = 'ws-field';
      nameField.innerHTML = '<label for="ws-modal-name">New file name</label>';
      const input = document.createElement('input');
      input.id = 'ws-modal-name';
      input.type = 'text';
      input.value = suggested;
      input.autocomplete = 'off';
      nameField.appendChild(input);
      body.appendChild(nameField);

      const folderField = document.createElement('div');
      folderField.className = 'ws-field';
      folderField.innerHTML = '<label for="ws-modal-folder">Save in folder</label>';
      const folderSel = buildFolderSelect(defaultFolderId);
      folderField.appendChild(folderSel);
      body.appendChild(folderField);
      const dot = suggested.lastIndexOf('.');
      return { input, folderSel, focus: input, selectRange: dot > 0 ? [0, dot] : [0, suggested.length] };
    },
    onSubmit({ input, folderSel }) {
      const targetFolder = folderSel.value || null;
      const created = createFile(workspace, targetFolder, input.value, activeTab.content);
      const path = getNodePath(workspace, created.id);
      activeTab.nodeId = created.id;
      activeTab.name = created.name;
      activeTab.path = path;
      currentExampleName = null;
      select.value = '';
      selectedFolderId = targetFolder;
      renderTabs();
      renderFileTree();
      setStatus(`Saved as ${path}.`);
    },
  });
}

$('save-project').onclick = saveCurrentProject;
$('save-as-project').onclick = saveAsCurrentFile;
renderTabs();
renderFileTree();

/* ---------------- resizable panels ---------------- */
function installSplitter(handle, container, cssVar, axis, minFirst, minSecond, defaultValue, onResize) {
  const horizontalDrag = axis === 'x';
  const containerSize = () => horizontalDrag ? container.clientWidth : container.clientHeight;
  const handleSize = () => horizontalDrag ? handle.offsetWidth : handle.offsetHeight;
  const pointerRatio = (event) => {
    const rect = container.getBoundingClientRect();
    return horizontalDrag
      ? (event.clientX - rect.left) / rect.width
      : (event.clientY - rect.top) / rect.height;
  };
  const currentRatio = () => parseFloat(container.style.getPropertyValue(cssVar)) / 100 || defaultValue;

  function setRatio(ratio) {
    const usable = Math.max(1, containerSize() - handleSize());
    const min = Math.min(0.5, minFirst / usable);
    const max = Math.max(min, 1 - minSecond / usable);
    const clamped = Math.max(min, Math.min(max, ratio));
    container.style.setProperty(cssVar, `${(clamped * 100).toFixed(3)}%`);
    handle.setAttribute('aria-valuenow', String(Math.round(clamped * 100)));
    if (onResize) onResize();
  }

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    handle.classList.add('dragging');
    document.body.classList.add('resizing');
    document.body.style.cursor = horizontalDrag ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';

    const move = (e) => setRatio(pointerRatio(e));
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing');
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });

  handle.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    let ratio = currentRatio();
    if (event.key === 'Home') ratio = defaultValue;
    else if (horizontalDrag && event.key === 'ArrowLeft') ratio -= step;
    else if (horizontalDrag && event.key === 'ArrowRight') ratio += step;
    else if (!horizontalDrag && event.key === 'ArrowUp') ratio -= step;
    else if (!horizontalDrag && event.key === 'ArrowDown') ratio += step;
    else return;
    event.preventDefault();
    setRatio(ratio);
  });

  handle.addEventListener('dblclick', (event) => {
    event.preventDefault();
    setRatio(defaultValue);
  });

  return { refresh: () => setRatio(currentRatio()) };
}

function installSidebarSplitter(handle, container, minWidth, maxWidth, defaultWidth, onResize) {
  const currentWidth = () => parseFloat(container.style.getPropertyValue('--sidebar-width')) || defaultWidth;
  function setWidth(px) {
    const maxAllowed = Math.min(maxWidth, Math.max(minWidth, container.clientWidth - 520));
    const clamped = Math.max(minWidth, Math.min(maxAllowed, Math.round(px)));
    container.style.setProperty('--sidebar-width', `${clamped}px`);
    handle.setAttribute('aria-valuenow', String(clamped));
    if (onResize) onResize();
  }
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    handle.classList.add('dragging');
    document.body.classList.add('resizing');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const move = (e) => setWidth(e.clientX - container.getBoundingClientRect().left);
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing');
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });
  handle.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 48 : 16;
    let width = currentWidth();
    if (event.key === 'Home') width = defaultWidth;
    else if (event.key === 'ArrowLeft') width -= step;
    else if (event.key === 'ArrowRight') width += step;
    else return;
    event.preventDefault();
    setWidth(width);
  });
  handle.addEventListener('dblclick', (event) => {
    event.preventDefault();
    setWidth(defaultWidth);
  });
  return { refresh: () => setWidth(currentWidth()) };
}

function installTermInputSplitter(handle, container, minInput, minLog) {
  let manualHeight = null;

  function applyHeight(px) {
    const usable = container.clientHeight - handle.offsetHeight;
    if (usable <= 0) return;
    const maxInput = Math.max(minInput, usable - minLog);
    const clamped = Math.max(minInput, Math.min(maxInput, Math.round(px)));
    manualHeight = clamped;
    container.classList.add('manual-input-height');
    container.style.setProperty('--term-input-height', `${clamped}px`);
    const input = $('term-input');
    if (input) input.style.height = '';
    handle.setAttribute('aria-valuemax', String(Math.round(maxInput)));
    handle.setAttribute('aria-valuenow', String(clamped));
  }

  function resetHeight() {
    manualHeight = null;
    container.classList.remove('manual-input-height');
    container.style.removeProperty('--term-input-height');
    handle.setAttribute('aria-valuenow', String(minInput));
    if (typeof resizeTermInput === 'function') resizeTermInput();
  }

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    handle.classList.add('dragging');
    document.body.classList.add('resizing');
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    const move = (e) => {
      const rect = container.getBoundingClientRect();
      applyHeight(rect.bottom - e.clientY - handle.offsetHeight / 2);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing');
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });

  handle.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 40 : 12;
    const current = manualHeight ?? (container.querySelector('.term-input-row')?.offsetHeight || minInput);
    if (event.key === 'Home') { event.preventDefault(); resetHeight(); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); applyHeight(current + step); return; }
    if (event.key === 'ArrowDown') { event.preventDefault(); applyHeight(current - step); }
  });

  handle.addEventListener('dblclick', (event) => {
    event.preventDefault();
    resetHeight();
  });

  return { refresh: () => { if (manualHeight !== null) applyHeight(manualHeight); } };
}

const mainSplitter = installSplitter($('main-splitter'), $('workspace-area'),
  '--editor-width', 'x', 260, 260, 0.5, () => view.requestMeasure());
const sidebarSplitter = installSidebarSplitter($('sidebar-splitter'), $('app').querySelector('main'),
  160, 460, 230, () => { mainSplitter.refresh(); view.requestMeasure(); });
const termSplitter = installTermInputSplitter($('term-splitter'), $('terminal'), 40, 56);
const outputSplitter = installSplitter($('output-splitter'), $('output-pane'),
  '--graphics-height', 'y', 140, 120, 0.55, () => termSplitter.refresh());
window.addEventListener('resize', () => {
  sidebarSplitter.refresh();
  mainSplitter.refresh();
  outputSplitter.refresh();
  termSplitter.refresh();
});

/* ---------------- formatter ---------------- */
// Real clang-format, compiled to WebAssembly. Loaded on first use so it never
// delays startup. Uses 4 spaces and no tabs to match the editor's Tab key.
const FORMAT_STYLE = '{BasedOnStyle: LLVM, IndentWidth: 4, UseTab: Never}';
let formatterPromise;
function getFormatter() {
  return (formatterPromise ??= import('@wasm-fmt/clang-format/vite')
    .then(async (m) => { await m.default(); return m.format; })
    .catch((e) => { formatterPromise = null; throw e; }));
}

async function formatActiveFile() {
  if (!files[active]) return;
  files[active].content = view.state.doc.toString();
  setStatus('Formatting…', 'busy');
  try {
    const format = await getFormatter();
    const name = files[active].name;
    const filename = /\.(h|hpp|hh|hxx)$/i.test(name) ? 'main.h' : 'main.cpp';
    const formatted = format(files[active].content, filename, FORMAT_STYLE);
    const { from, to } = view.state.selection.main;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: formatted },
      selection: { anchor: Math.min(from, formatted.length), head: Math.min(to, formatted.length) },
    });
    files[active].content = formatted;
    setStatus(`Formatted ${name}.`);
  } catch (err) {
    setStatus('Format failed: ' + ((err && err.message) || err), 'error');
  }
}
$('format').onclick = formatActiveFile;

/* ---------------- download ---------------- */
function downloadActiveFile() {
  if (!files[active]) return;
  files[active].content = view.state.doc.toString();
  const name = files[active].name;
  triggerBlobDownload(new Blob([files[active].content], {
    type: 'text/plain;charset=utf-8',
  }), name);
  setStatus(`Downloaded ${name}.`);
}
$('download').onclick = downloadActiveFile;

/* ---------------- console ---------------- */
// stdout, stderr and the user's stdin all share one terminal-like stream.
const panels = { terminal: $('terminal'), errors: $('errors') };
const termLog = $('term-log');
const termInput = $('term-input');
let pointerOverCanvas = false;

function resizeTermInput() {
  if (panels.terminal.classList.contains('manual-input-height')) return;
  termInput.style.height = 'auto';
  termInput.style.height = Math.min(termInput.scrollHeight, 140) + 'px';
}
function showPanel(name) {
  document.querySelectorAll('#console-tabs button').forEach(b => b.classList.toggle('active', b.dataset.panel === name));
  Object.entries(panels).forEach(([k, el]) => el.classList.toggle('active', k === name));
  // If the pointer is already over the graphics window, keep keys going to the
  // canvas instead of stealing focus for the terminal input.
  if (name === 'terminal') (running && pointerOverCanvas ? $('canvas') : termInput).focus();
}
document.querySelectorAll('#console-tabs button').forEach(b => b.onclick = () => showPanel(b.dataset.panel));

function countErrors(text) {
  const trimmed = (text || '').trim();
  if (!trimmed) return 0;
  const diagMatches = trimmed.match(/(?:^|\n)[^\n]*:\s*(?:fatal\s+)?error:/g);
  if (diagMatches && diagMatches.length) return diagMatches.length;
  return 1;
}

function updateErrorBadge() {
  const badge = $('errors-badge');
  const mobileBadge = $('mobile-errors-badge');
  const count = countErrors(panels.errors.textContent);
  if (badge) {
    badge.textContent = count > 0 ? String(count) : '';
    badge.hidden = count === 0;
    badge.parentElement?.classList.toggle('has-errors', count > 0);
  }
  if (mobileBadge) {
    mobileBadge.textContent = count > 0 ? String(count) : '';
    mobileBadge.hidden = count === 0;
  }
}

function append(kind, text) {
  if (!text) return;
  if (kind === 'errors') {
    panels.errors.textContent += text;
    updateErrorBadge();
    if (text.trim()) showPanel('errors');
    return;
  }
  const line = document.createElement('span');
  if (kind === 'echo') line.className = 'term-echo';
  else if (kind === 'stderr') line.className = 'term-stderr';
  line.textContent = text;
  termLog.appendChild(line);
  termLog.scrollTop = termLog.scrollHeight;
}
function clearConsole() {
  termLog.textContent = '';
  panels.errors.textContent = '';
  updateErrorBadge();
}
function clearAll() {
  clearConsole();
  resetCanvas();
}
const ICON_COPY = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8.5" height="9.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.35"/><path d="M11 5V3.2A1.2 1.2 0 0 0 9.8 2H3.7A1.2 1.2 0 0 0 2.5 3.2v7.6A1.2 1.2 0 0 0 3.7 12H5" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5 6.4 12 13 4.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';

let copyFeedbackTimer = null;
async function copyConsoleOutput() {
  const isErrors = panels.errors.classList.contains('active');
  const text = isErrors ? panels.errors.textContent : termLog.textContent;
  if (!text) {
    setStatus(isErrors ? 'No errors to copy.' : 'Terminal output is empty.');
    return;
  }
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch { /* fallback below */ }
  if (!copied) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { copied = document.execCommand('copy'); } catch { copied = false; }
    ta.remove();
  }
  if (!copied) {
    setStatus('Could not copy to clipboard.', 'error');
    return;
  }
  const btn = $('copy-console');
  if (btn) {
    btn.innerHTML = ICON_CHECK;
    btn.classList.add('copied');
    if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = setTimeout(() => {
      btn.innerHTML = ICON_COPY;
      btn.classList.remove('copied');
      copyFeedbackTimer = null;
    }, 1200);
  }
  setStatus(isErrors ? 'Copied errors.' : 'Copied terminal output.');
}

function saveCanvasAsPng() {
  const rawBase = files[active]?.name
    ? files[active].name.replace(/\.[^.]+$/, '')
    : ($('canvas-title')?.textContent?.trim() || 'canvas');
  const safeBase = rawBase.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'canvas';
  const filename = `${safeBase}.png`;
  canvas.toBlob((blob) => {
    if (!blob) {
      setStatus('Could not export canvas image.', 'error');
      return;
    }
    triggerBlobDownload(blob, filename);
    setStatus(`Saved ${filename}.`);
  }, 'image/png');
}

function setWaitingForInput(flag) {
  const waiting = !!flag;
  panels.terminal.classList.toggle('waiting-input', waiting);
  if (waiting && !pointerOverCanvas && panels.terminal.classList.contains('active')) {
    termInput.focus();
  }
}

let graphicsCollapsed = false;
function setGraphicsCollapsed(collapsed) {
  graphicsCollapsed = !!collapsed;
  const outputPane = $('output-pane');
  const toggleBtn = $('toggle-graphics');
  if (outputPane) outputPane.classList.toggle('graphics-collapsed', graphicsCollapsed);
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-expanded', String(!graphicsCollapsed));
    const tip = graphicsCollapsed ? 'Expand graphics pane' : 'Collapse graphics pane';
    toggleBtn.removeAttribute('title');
    toggleBtn.dataset.tooltip = tip;
  }
  if (!graphicsCollapsed) outputSplitter.refresh();
  termSplitter.refresh();
}

$('toggle-graphics').onclick = (e) => {
  e.stopPropagation();
  hideTooltip();
  setGraphicsCollapsed(!graphicsCollapsed);
};
$('graphics-head').onclick = (e) => {
  if (e.target instanceof Element && e.target.closest('#save-canvas')) return;
  hideTooltip();
  setGraphicsCollapsed(!graphicsCollapsed);
};

$('copy-console').onclick = copyConsoleOutput;
$('save-canvas').onclick = (e) => { e.stopPropagation(); saveCanvasAsPng(); };
$('clear-console').onclick = clearConsole;
$('clear').onclick = clearAll;

function setStatus(text, cls = '') {
  $('status').textContent = text;
  $('status').className = cls;
}

/* ---------------- graphics ---------------- */
const canvas = $('canvas');
const visibleCtx = canvas.getContext('2d');
const css = (color) => '#' + (Number(color) >>> 0).toString(16).padStart(6, '0');

function resetCanvas() {
  visibleCtx.fillStyle = '#fff';
  visibleCtx.fillRect(0, 0, canvas.width, canvas.height);
  ctxBg = ctxFrame = targetCtx = null;
  bgCanvas = frameCanvas = null;
  bestFrame = ctxBest = null;
  bestScore = -1;
  scoreCanvas = ctxScore = null;
  $('canvas-title').textContent = '';
}

function makeLayer(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  return [c, ctx];
}

function inkScore(canvasSource) {
  // Score at full resolution. Downscaling to 64x64 blurs thin 2px lines into
  // near-white pixels, so several strokes can score identically and an early,
  // incomplete frame wins. Full-resolution counting is cheap here because a
  // frame is only presented a handful of times per run.
  if (!ctxScore || scoreCanvas.width !== canvasSource.width ||
      scoreCanvas.height !== canvasSource.height) {
    scoreCanvas = document.createElement('canvas');
    scoreCanvas.width = canvasSource.width;
    scoreCanvas.height = canvasSource.height;
    ctxScore = scoreCanvas.getContext('2d', { willReadFrequently: true });
  }
  ctxScore.clearRect(0, 0, scoreCanvas.width, scoreCanvas.height);
  ctxScore.drawImage(canvasSource, 0, 0);
  const d = ctxScore.getImageData(0, 0, scoreCanvas.width, scoreCanvas.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4)
    if (d[i + 3] > 0 && (d[i] < 250 || d[i + 1] < 250 || d[i + 2] < 250)) n++;
  return n;
}

function paint(cmd) {
  const ctx = targetCtx || visibleCtx;
  const color = css(cmd.color ?? 0);
  switch (cmd.op) {
    case 'init': {
      if (graphicsCollapsed) setGraphicsCollapsed(false);
      canvas.width = cmd.w; canvas.height = cmd.h;
      [bgCanvas, ctxBg] = makeLayer(cmd.w, cmd.h);
      [frameCanvas, ctxFrame] = makeLayer(cmd.w, cmd.h);
      [bestFrame, ctxBest] = makeLayer(cmd.w, cmd.h);
      scoreCanvas = ctxScore = null;
      targetCtx = ctxFrame;
      $('canvas-title').textContent = cmd.title || '';
      visibleCtx.fillStyle = '#fff';
      visibleCtx.fillRect(0, 0, cmd.w, cmd.h);
      break;
    }
    case 'close': resetCanvas(); break;
    case 'target': targetCtx = cmd.target === 1 ? ctxBg : ctxFrame; break;
    case 'clear':
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      break;
    case 'beginRepaint':
      ctxFrame.clearRect(0, 0, frameCanvas.width, frameCanvas.height);
      ctxFrame.drawImage(bgCanvas, 0, 0);
      targetCtx = ctxFrame;
      break;
    case 'present':
      visibleCtx.clearRect(0, 0, canvas.width, canvas.height);
      visibleCtx.drawImage(frameCanvas, 0, 0);
      // Local sprites are destroyed as main() returns, causing a final frame
      // that can be emptier (or fuller, thanks to imprints) than earlier ones.
      // Keep whichever presented frame contained the most drawing.
      {
        const score = inkScore(frameCanvas);
        // Ties go to the newer frame: it has the same drawing but a more recent
        // turtle/sprite state, and a later empty frame will still lose on ink.
        if (score >= bestScore) {
          bestScore = score;
          ctxBest.clearRect(0, 0, bestFrame.width, bestFrame.height);
          ctxBest.drawImage(frameCanvas, 0, 0);
        }
      }
      break;
    case 'line':
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, cmd.width || 2);
      ctx.beginPath(); ctx.moveTo(cmd.x1, cmd.y1); ctx.lineTo(cmd.x2, cmd.y2); ctx.stroke();
      break;
    case 'point':
      ctx.fillStyle = color;
      ctx.fillRect(cmd.x - 1, cmd.y - 1, 3, 3);
      break;
    case 'circle':
      ctx.beginPath();
      ctx.arc(cmd.cx, cmd.cy, Math.max(0.5, cmd.r), 0, Math.PI * 2);
      if (cmd.fill) { ctx.fillStyle = color; ctx.fill(); }
      else { ctx.strokeStyle = color; ctx.lineWidth = Math.max(1, cmd.width || 1); ctx.stroke(); }
      break;
    case 'ellipse':
      ctx.beginPath();
      ctx.ellipse(cmd.cx, cmd.cy, Math.max(0.5, cmd.w / 2), Math.max(0.5, cmd.h / 2), 0, 0, Math.PI * 2);
      if (cmd.fill) { ctx.fillStyle = color; ctx.fill(); }
      else { ctx.strokeStyle = color; ctx.lineWidth = Math.max(1, cmd.width || 1); ctx.stroke(); }
      break;
    case 'polygon':
      if (!cmd.pts.length) break;
      ctx.beginPath();
      ctx.moveTo(cmd.pts[0][0], cmd.pts[0][1]);
      for (let i = 1; i < cmd.pts.length; i++) ctx.lineTo(cmd.pts[i][0], cmd.pts[i][1]);
      ctx.closePath();
      if (cmd.fill) { ctx.fillStyle = color; ctx.fill(); }
      else { ctx.strokeStyle = color; ctx.lineWidth = Math.max(1, cmd.width || 2); ctx.stroke(); }
      break;
    case 'text':
      ctx.fillStyle = color;
      ctx.font = 'bold 24px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(cmd.text, cmd.x, cmd.y + 8);
      break;
  }
}

// main() destroys local sprites on return, triggering a final empty repaint.
// Restore the fullest frame that was displayed so the drawing stays visible.
function restoreBestFrame() {
  if (!bestFrame) return;
  visibleCtx.clearRect(0, 0, canvas.width, canvas.height);
  visibleCtx.drawImage(bestFrame, 0, 0);
}

function pointerPos(e) {
  const r = canvas.getBoundingClientRect();
  return [Math.floor(e.offsetX * canvas.width / r.width),
          Math.floor(e.offsetY * canvas.height / r.height)];
}
canvas.addEventListener('mousedown', (e) => {
  [lastX, lastY] = pointerPos(e);
  pushEvent(eventSab, EventType.ButtonPress, lastX, lastY, 0, 1, e.button + 1, '');
  canvas.focus();
});
canvas.addEventListener('mouseup', (e) => {
  const [x, y] = pointerPos(e);
  pushEvent(eventSab, EventType.ButtonRelease, x, y, 0, 0, e.button + 1, '');
});
canvas.addEventListener('mousemove', (e) => {
  if (!e.buttons) return;
  [lastX, lastY] = pointerPos(e);
  pushEvent(eventSab, EventType.MotionNotify, lastX, lastY, 0, e.buttons, 0, '');
});
// After Run the terminal input is focused (so stdin is easy to type). Hovering
// the graphics window switches keyboard focus to the canvas, letting a plain
// keypress reach the program instead of being typed into the input box. Moving
// away hands focus back to the terminal.
canvas.addEventListener('mouseenter', () => {
  pointerOverCanvas = true;
  if (running) canvas.focus();
});
canvas.addEventListener('mouseleave', () => {
  pointerOverCanvas = false;
  if (document.activeElement === canvas && running &&
      panels.terminal.classList.contains('active')) termInput.focus();
});
canvas.addEventListener('keydown', (e) => {
  const ch = e.key.length === 1 ? e.key : '';
  pushEvent(eventSab, EventType.KeyPress, lastX, lastY, e.keyCode || ch.charCodeAt(0) || 0, 0, 0, ch);
  e.preventDefault();
});

/* ---------------- worker ---------------- */
function demangleCppName(sym) {
  if (!sym) return 'symbol()';
  if (sym.startsWith('_ZN')) {
    let i = 3;
    const parts = [];
    while (i < sym.length && sym[i] !== 'E') {
      const m = sym.slice(i).match(/^(\d+)/);
      if (!m) break;
      const len = Number(m[1]);
      i += m[1].length;
      if (i + len > sym.length) break;
      parts.push(sym.slice(i, i + len));
      i += len;
    }
    if (parts.length) return `${parts.join('::')}()`;
  }
  const simple = sym.match(/^_Z(\d+)/);
  if (simple) {
    const len = Number(simple[1]);
    const start = 2 + simple[1].length;
    if (start + len <= sym.length) return `${sym.slice(start, start + len)}()`;
  }
  return sym.endsWith('()') ? sym : `${sym}()`;
}

function formatMissingSymbolError(symbols, ctx) {
  const names = [...new Set(symbols.map(demangleCppName))];
  const verb = names.length === 1 ? "isn't" : "aren't";
  const fnList = names.join(', ');
  const activeTab = files[active];
  const openNodeIds = new Set(files.map(f => f.nodeId).filter(Boolean));
  const otherOpenCpp = files.filter((f, i) => i !== active && isSourceFile(f.name));
  const otherClosedCpp = workspace.nodes.filter(
    n => n.type === 'file' && isSourceFile(n.name) && !openNodeIds.has(n.id),
  );
  const fileName = (ctx && ctx.activeName ? ctx.activeName : (activeTab?.name || 'this file')).split('/').pop();

  if (ctx && ctx.mode === 'current') {
    if (otherOpenCpp.length && otherClosedCpp.length) {
      return `${fnList} ${verb} defined in ${fileName}. It looks like you have other .cpp files open and closed. Try "Run all" after opening all the required files.`;
    }
    if (otherOpenCpp.length) {
      return `${fnList} ${verb} defined in ${fileName}. It looks like you have other .cpp tabs open (${otherOpenCpp.map(f => f.name).join(', ')}). Try "Run all".`;
    }
    if (otherClosedCpp.length) {
      return `${fnList} ${verb} defined in ${fileName}. It looks like you have other .cpp files in Saved Files that are closed. Try "Run all" after opening all the required files.`;
    }
    return `${fnList} ${verb} defined in ${fileName}. Make sure you wrote its definition or check for a spelling/parameter mismatch.`;
  }

  if (otherClosedCpp.length) {
    return `${fnList} ${verb} defined in the open tabs. It looks like you have other .cpp files in Saved Files that are closed. Open all the required files and try "Run all" again.`;
  }
  return `${fnList} ${verb} defined in any open file. Make sure you wrote its definition or check for a spelling/parameter mismatch.`;
}

function createWorker() {
  const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  w.onmessage = ({ data: msg }) => {
    switch (msg.type) {
      case 'status': setStatus(msg.text, 'busy'); break;
      case 'running':
        if (msg.usesGraphics) {
          if (graphicsCollapsed) setGraphicsCollapsed(false);
        } else {
          if (!graphicsCollapsed) setGraphicsCollapsed(true);
          if (panels.terminal.classList.contains('active')) termInput.focus();
        }
        break;
      case 'waitingInput': setWaitingForInput(msg.waiting); break;
      case 'draw': paint(msg.cmd); break;
      case 'stdout': append('stdout', msg.text); break;
      case 'stderr': append('stderr', msg.text); break;
      case 'compileError':
      case 'runtimeError':
        setWaitingForInput(false);
        restoreBestFrame();
        if (msg.type === 'compileError' && Array.isArray(msg.missingSymbols) && msg.missingSymbols.length) {
          append('errors', formatMissingSymbolError(msg.missingSymbols, lastRunContext) + '\n');
        } else {
          append('errors', msg.text + '\n');
        }
        showPanel('errors');
        setStatus(msg.type === 'compileError' ? 'Compilation failed.' : 'Runtime error.', 'error');
        running = false;
        syncEditorActionStates();
        $('stop').disabled = true;
        break;
      case 'done':
        setWaitingForInput(false);
        restoreBestFrame();
        setStatus(`Finished in ${msg.ms} ms (exit ${msg.result.exitCode}).`);
        running = false;
        syncEditorActionStates();
        $('stop').disabled = true;
        break;
    }
  };
  w.onerror = (e) => {
    setWaitingForInput(false);
    append('errors', 'Worker error: ' + e.message + '\n');
    setStatus('Worker error.', 'error');
    running = false;
    syncEditorActionStates();
    $('stop').disabled = true;
  };
  return w;
}
let worker = createWorker();

// Ask the worker to warm toolchain assets into Cache Storage. This runs
// opportunistically in the background and does not block the UI.
worker.postMessage({ type: 'warm' });

function stop() {
  if (!running) return;
  // There is no safe way to interrupt a running WebAssembly call: terminating
  // the worker is the only reliable stop, so replace it with a fresh one.
  worker.terminate();
  worker = createWorker();
  worker.postMessage({ type: 'warm' });
  setWaitingForInput(false);
  running = false;
  syncEditorActionStates();
  $('stop').disabled = true;
  resetEvents(eventSab);
  resetStdin(stdinSab);
  restoreBestFrame();
  showPanel('terminal');
  setStatus('Stopped.');
}
$('stop').onclick = stop;

function run(mode = 'current') {
  if (running || !files.length) return;
  syncActiveBuffer();
  const activeTab = files[active];
  if (!activeTab) return;

  let tabsToCompile;
  if (mode === 'current') {
    if (!isSourceFile(activeTab.name)) {
      clearAll();
      append('errors', `${activeTab.name} is a header file. Switch to a .cpp tab to run it, or click "Run all".\n`);
      showPanel('errors');
      setStatus('Select a .cpp file to run.', 'error');
      return;
    }
    tabsToCompile = files.filter((f, i) => i === active || !isSourceFile(f.name));
  } else {
    tabsToCompile = files;
  }

  lastRunContext = {
    mode,
    activeName: activeTab.path || activeTab.name,
  };
  setWaitingForInput(false);
  running = true;
  syncEditorActionStates();
  $('stop').disabled = false;
  clearAll();
  showPanel('terminal');
  if (isMobileLayout()) setMobileTab('output');
  const initial = termInput.value;
  termInput.value = '';
  resizeTermInput();
  setStatus('Starting…', 'busy');
  const openFiles = tabsToCompile.map(f => ({ name: f.path || f.name, content: f.content }));
  const openPaths = new Set(openFiles.map(f => f.name));
  const extraHeaders = getHeaderFilesForCompilation(workspace, openPaths);
  worker.postMessage({
    type: 'run',
    files: [...openFiles, ...extraHeaders],
    eventSab, stdinSab, initialStdin: initial ? (initial.endsWith('\n') ? initial : initial + '\n') : '',
    quality: $('build-mode').value === 'quality',
    sanitize: $('sanitize').checked,
  });
}
$('run').onclick = () => run('current');
$('run-all').onclick = () => run('all');

const ICON_SUN = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3.2" fill="#fbbf24" stroke="#f59e0b" stroke-width="1"/><path d="M8 1.5v1.7M8 12.8v1.7M1.5 8h1.7M12.8 8h1.7M3.4 3.4l1.2 1.2M11.4 11.4l1.2 1.2M12.6 3.4l-1.2 1.2M4.6 11.4l-1.2 1.2" stroke="#fbbf24" stroke-width="1.5" stroke-linecap="round"/></svg>';
const ICON_MOON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M12.8 9.9A5.2 5.2 0 1 1 6.1 3.2a4.1 4.1 0 0 0 6.7 6.7z" fill="#6366f1" stroke="#4f46e5" stroke-width="1" stroke-linejoin="round"/><circle cx="11.8" cy="3.6" r="1" fill="#f59e0b"/><circle cx="13.6" cy="5.8" r="0.7" fill="#f59e0b"/></svg>';

function syncThemeButton() {
  const btn = $('toggle-theme');
  const isLight = prefs.theme === 'light';
  btn.innerHTML = isLight ? ICON_MOON : ICON_SUN;
  btn.setAttribute('aria-pressed', String(isLight));
  const tip = isLight ? 'Switch to dark theme' : 'Switch to light theme';
  btn.removeAttribute('title');
  btn.dataset.tooltip = tip;
}

function setTheme(theme) {
  prefs.theme = theme === 'light' ? 'light' : 'dark';
  if (prefs.theme === 'light') document.documentElement.dataset.theme = 'light';
  else delete document.documentElement.dataset.theme;
  view.dispatch({ effects: themeCompartment.reconfigure(prefs.theme === 'light' ? lightEditorTheme : darkEditorTheme) });
  syncThemeButton();
  savePrefs();
}
syncThemeButton();
$('toggle-theme').onclick = () => {
  setTheme(prefs.theme === 'light' ? 'dark' : 'light');
  setStatus(`Switched to ${prefs.theme} theme.`);
};

function syncWrapButton() {
  const btn = $('editor-wrap');
  btn.classList.toggle('active', prefs.wordWrap);
  btn.setAttribute('aria-pressed', String(prefs.wordWrap));
}
function setWordWrap(enabled) {
  prefs.wordWrap = !!enabled;
  view.dispatch({ effects: wrapCompartment.reconfigure(prefs.wordWrap ? EditorView.lineWrapping : []) });
  syncWrapButton();
  savePrefs();
}
syncWrapButton();
$('editor-wrap').onclick = () => {
  setWordWrap(!prefs.wordWrap);
  setStatus(`Word wrap ${prefs.wordWrap ? 'on' : 'off'}.`);
  view.focus();
};

$('editor-find').onclick = () => {
  if (searchPanelOpen(view.state)) {
    closeSearchPanel(view);
    view.focus();
  } else {
    openSearchPanel(view);
  }
};

function setEditorFontSize(size) {
  editorFontSize = Math.max(10, Math.min(32, size));
  prefs.fontSize = editorFontSize;
  document.documentElement.style.setProperty('--editor-font-size', editorFontSize + 'px');
  savePrefs();
  setStatus(`Editor font: ${editorFontSize}px.`);
  view.requestMeasure();
}
$('font-dec').onclick = () => setEditorFontSize(editorFontSize - 1);
$('font-inc').onclick = () => setEditorFontSize(editorFontSize + 1);
updateCursorPosition();

/* ---------------- user guide drawer & first-visit hint ---------------- */
const helpDrawer = $('help-drawer');
const helpToggleBtn = $('toggle-help');
const helpLightbox = $('help-lightbox');
const helpLightboxImg = $('help-lightbox-img');
const helpLightboxCaption = $('help-lightbox-caption');
let helpRendered = false;

function positionHelpDrawer() {
  const topbar = $('app').querySelector('.topbar');
  if (topbar && helpDrawer) {
    helpDrawer.style.top = `${topbar.getBoundingClientRect().bottom}px`;
  }
}

function setHelpOpen(open) {
  if (!helpDrawer) return;
  hideTooltip();
  if (open && !helpRendered) {
    helpRendered = true;
    renderHelpGuide($('help-content'), {
      onCopy: () => setStatus('Copied square example to clipboard.'),
      onZoom: (src, alt, caption) => {
        if (!helpLightbox || !helpLightboxImg) return;
        helpLightboxImg.src = src;
        helpLightboxImg.alt = alt || '';
        if (helpLightboxCaption) helpLightboxCaption.textContent = caption || '';
        helpLightbox.showModal();
      },
    });
  }
  positionHelpDrawer();
  helpDrawer.hidden = !open;
  if (helpToggleBtn) {
    helpToggleBtn.setAttribute('aria-expanded', String(open));
    helpToggleBtn.classList.toggle('active', open);
  }
}

if (helpToggleBtn) helpToggleBtn.onclick = () => setHelpOpen(helpDrawer.hidden);
if ($('help-close')) $('help-close').onclick = () => setHelpOpen(false);

const helpSplitterHandle = $('help-splitter');
const DEFAULT_HELP_WIDTH = 410;
let helpWidth = DEFAULT_HELP_WIDTH;
function setHelpWidth(px) {
  if (!helpDrawer || !helpSplitterHandle) return;
  const maxW = Math.max(280, Math.min(760, window.innerWidth - 160));
  helpWidth = Math.max(280, Math.min(maxW, Math.round(px)));
  helpDrawer.style.setProperty('--help-width', `${helpWidth}px`);
  helpSplitterHandle.setAttribute('aria-valuemax', String(maxW));
  helpSplitterHandle.setAttribute('aria-valuenow', String(helpWidth));
}
if (helpSplitterHandle) {
  helpSplitterHandle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    helpSplitterHandle.classList.add('dragging');
    document.body.classList.add('resizing');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const move = (e) => setHelpWidth(window.innerWidth - e.clientX);
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      helpSplitterHandle.classList.remove('dragging');
      document.body.classList.remove('resizing');
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });
  helpSplitterHandle.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 48 : 16;
    if (event.key === 'Home') { event.preventDefault(); setHelpWidth(DEFAULT_HELP_WIDTH); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); setHelpWidth(helpWidth + step); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); setHelpWidth(helpWidth - step); }
  });
  helpSplitterHandle.addEventListener('dblclick', (event) => {
    event.preventDefault();
    setHelpWidth(DEFAULT_HELP_WIDTH);
  });
}
if ($('help-lightbox-close')) $('help-lightbox-close').onclick = () => helpLightbox.close();
if (helpLightbox) {
  helpLightbox.addEventListener('click', (e) => {
    if (e.target === helpLightbox) helpLightbox.close();
  });
}
window.addEventListener('resize', () => {
  if (helpDrawer && !helpDrawer.hidden) {
    positionHelpDrawer();
    setHelpWidth(helpWidth);
  }
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && helpDrawer && !helpDrawer.hidden && !(helpLightbox && helpLightbox.open) && !modal.open) {
    setHelpOpen(false);
  }
});

const firstVisitBanner = $('first-visit-banner');
function dismissFirstVisitHint() {
  if (firstVisitBanner) firstVisitBanner.hidden = true;
  if (!prefs.seenHint) {
    prefs.seenHint = true;
    savePrefs();
  }
  if (helpDrawer && !helpDrawer.hidden) positionHelpDrawer();
}
if (firstVisitBanner && !prefs.seenHint) {
  firstVisitBanner.hidden = false;
}
if ($('banner-dismiss')) $('banner-dismiss').onclick = dismissFirstVisitHint;
if ($('banner-open-help')) {
  $('banner-open-help').onclick = () => {
    dismissFirstVisitHint();
    setHelpOpen(true);
  };
}

window.addEventListener('keydown', (e) => {
  const isRefresh = e.key === 'F5' || ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'r' || e.key === 'R'));
  if (isRefresh && hasUnsavedChanges() && !modal.open) {
    e.preventDefault();
    (async () => {
      const proceed = await confirmDiscardUnsaved('refreshing the page');
      if (proceed) {
        allowUnload = true;
        location.reload();
      }
    })();
    return;
  }
  if (!(e.ctrlKey || e.metaKey)) return;
  if (e.key === 'Enter') { e.preventDefault(); run(); }
  else if (!e.shiftKey && (e.key === 's' || e.key === 'S')) { e.preventDefault(); saveCurrentProject(); }
  else if (e.shiftKey && (e.key === 'S' || e.key === 's')) { e.preventDefault(); saveAsCurrentFile(); }
  else if (e.shiftKey && (e.key === 'F' || e.key === 'f')) { e.preventDefault(); formatActiveFile(); }
  else if (e.code === 'Equal' || e.code === 'NumpadAdd' || e.key === '+') {
    e.preventDefault();
    setEditorFontSize(editorFontSize + 1);
  } else if (e.code === 'Minus' || e.code === 'NumpadSubtract' || e.key === '-') {
    e.preventDefault();
    setEditorFontSize(editorFontSize - 1);
  } else if (e.code === 'Digit0' || e.code === 'Numpad0' || e.key === '0') {
    e.preventDefault();
    setEditorFontSize(DEFAULT_EDITOR_FONT);
  }
});

function sendStdin() {
  const value = termInput.value;
  if (!value) return;
  const text = value.endsWith('\n') ? value : value + '\n';
  pushStdin(stdinSab, text);
  append('echo', text);
  termInput.value = '';
  resizeTermInput();
}
$('term-send').onclick = sendStdin;
termLog.addEventListener('click', () => {
  if (!window.getSelection || !window.getSelection().toString()) termInput.focus();
});
termInput.addEventListener('input', resizeTermInput);
// A pasted test case can contain newlines; the textarea keeps them verbatim.
termInput.addEventListener('paste', () => requestAnimationFrame(resizeTermInput));
termInput.addEventListener('keydown', (e) => {
  // Shift+Enter inserts a newline (default textarea behaviour) so a whole
  // multi-line test case can be composed before sending it with Enter.
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendStdin(); }
});

$('env-info').textContent = eventSab
  ? 'clang + lld in WebAssembly · stdin/events: shared'
  : 'clang + lld in WebAssembly · stdin/events: batch (serve with COOP/COEP for interactive input)';
resetCanvas();

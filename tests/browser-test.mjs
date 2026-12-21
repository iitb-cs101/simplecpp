import { readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { firefox } from 'playwright';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';

const base = process.env.BASE_URL || 'http://localhost:4173/';
const browser = await firefox.launch({ headless: true });
const page = await browser.newPage();
const consoleErrors = [];
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));

const failures = [];
function check(name, condition, detail = '') {
  console.log((condition ? '  PASS ' : '  FAIL ') + name + (detail ? ' — ' + detail : ''));
  if (!condition) failures.push(name);
}
const status = () => page.locator('#status').textContent();
const stdout = () => page.locator('#term-log').textContent();
const errors = () => page.locator('#errors').textContent();

async function waitFor(pattern, timeout = 90000) {
  await page.waitForFunction(p => new RegExp(p).test(document.getElementById('status').textContent),
    pattern.source || pattern, { timeout });
}
const waitFinished = () => waitFor(/Finished in|failed|error/i);
async function selectExample(name) {
  await page.selectOption('#example-select', name);
  const modal = page.locator('#workspace-modal[open]');
  if (await modal.count()) {
    const title = await page.locator('#ws-modal-title').textContent();
    if (/Unsaved changes/.test(title || '')) await page.click('#ws-modal-secondary');
  }
}
async function openSidebarFile(path) {
  await page.locator(`.tree-row[data-path="${path}"]`).click();
  await page.waitForSelector(`.tree-row[data-path="${path}"].active-file`);
}

await page.goto(base, { waitUntil: 'load' });
// The service worker may reload the page once on first visit to take control.
await page.waitForTimeout(1500);
await page.waitForSelector('#editor .cm-content', { timeout: 30000 });
check('cross-origin isolated (SharedArrayBuffer available)',
  await page.evaluate(() => typeof SharedArrayBuffer !== 'undefined'));
check('stdin/events use SharedArrayBuffer', /stdin\/events: shared/.test(await page.locator('#env-info').textContent()),
  await page.locator('#env-info').textContent());
check('page title is Simplecpp', (await page.title()) === 'Simplecpp');
check('build mode defaults to Fast', (await page.inputValue('#build-mode')) === 'fast');
check('stop button starts disabled', !(await page.isEnabled('#stop')));
check('first-visit hint banner is visible initially', await page.locator('#first-visit-banner').isVisible());
await page.click('#banner-dismiss');
check('dismissing first-visit banner hides it', !(await page.locator('#first-visit-banner').isVisible()));

const inkPixels = () => page.evaluate(() => {
  const c = document.getElementById('canvas');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4)
    if (d[i] < 250 || d[i + 1] < 250 || d[i + 2] < 250) n++;
  return n;
});

/* 1. Blank starter: default first example with an empty editor and canvas. */
console.log('\nBlank example');
check('blank example is first', (await page.inputValue('#example-select')) === 'Blank');
const blankCode = await page.evaluate(() =>
  [...document.querySelectorAll('#editor .cm-line')].map(e => e.textContent).join('\n'));
check('blank example has no code', blankCode === '', JSON.stringify(blankCode));
check('blank example shows a blank canvas', (await inkPixels()) === 0, (await inkPixels()) + ' pixels');

/* 2. Welcome: graphics, stdout and interactive stdin. */
console.log('\nWelcome example');
await page.selectOption('#example-select', 'Welcome');
await page.fill('#term-input', 'Alice');
await page.click('#run');
await waitFinished();
const welcomeOut = await stdout();
const welcomeErr = await errors();
const welcomeInk = await inkPixels();
check('no compiler errors', !welcomeErr.trim(), welcomeErr.slice(0, 160));
check('stdin reaches cin', /Hello, Alice!/.test(welcomeOut), JSON.stringify(welcomeOut));
check('graphics rendered', welcomeInk > 2000, welcomeInk + ' non-white pixels');

const [pngDownload] = await Promise.all([
  page.waitForEvent('download'),
  page.click('#save-canvas'),
]);
check('save canvas downloads a PNG image', /\.png$/i.test(pngDownload.suggestedFilename()),
  pngDownload.suggestedFilename());
await page.click('#copy-console');
check('copy terminal output reports copied status', /Copied terminal output/.test(await status()),
  await status());

/* 2. Multi-file project with a user header. */
console.log('\nMultiple files');
await page.selectOption('#example-select', 'Multiple files');
await page.click('#run-all');
await waitFinished();
check('multi-file output', /flower\(\) returned 16/.test(await stdout()));
check('multi-file compiles', !(await errors()).trim(), (await errors()).slice(0, 160));
check('multi-file graphics', (await inkPixels()) > 1000);

/* 3. Turtle art example (turtleSim API) & collapsible Graphics auto-expand. */
console.log('\nTurtle art');
await page.click('#toggle-graphics');
check('clicking Graphics toggle collapses canvas and hides save PNG button',
  await page.locator('#output-pane.graphics-collapsed').count() === 1 &&
  !(await page.locator('#canvas-wrap').isVisible()) &&
  !(await page.locator('#save-canvas').isVisible()) &&
  (await page.locator('#toggle-graphics').getAttribute('aria-expanded')) === 'false');
await page.selectOption('#example-select', 'Turtle art');
await page.click('#run');
await waitFinished();
check('graphics program auto-expands collapsed Graphics pane',
  await page.locator('#output-pane.graphics-collapsed').count() === 0 &&
  await page.locator('#canvas-wrap').isVisible() &&
  await page.locator('#save-canvas').isVisible() &&
  (await page.locator('#toggle-graphics').getAttribute('aria-expanded')) === 'true');
check('turtleSim runs', /Done drawing/.test(await stdout()), (await stdout()).slice(0, 120));
check('turtleSim draws', (await inkPixels()) > 100, (await inkPixels()) + ' pixels');

/* Fractals example: multi-file project with turtle graphics. */
console.log('\nFractals example');
await page.selectOption('#example-select', 'Fractals');
const fractalTabs = await page.locator('#file-tabs .tab').allTextContents();
check('fractal source files are loaded',
  fractalTabs.some(t => /fractals\.h/.test(t)) && fractalTabs.some(t => /fractals\.cpp/.test(t)),
  JSON.stringify(fractalTabs));
await page.click('#run-all');
await page.waitForFunction(() => /Choose the fractal/.test(document.getElementById('term-log').textContent),
  null, { timeout: 90000 });
await page.waitForFunction(() => document.getElementById('terminal').classList.contains('waiting-input'),
  null, { timeout: 10000 });
check('terminal highlights input row while waiting for cin',
  await page.locator('#terminal.waiting-input').count() === 1);
check('fractal menu is shown', /Fractals available/.test(await stdout()) && /Hilbert Curve/.test(await stdout()));
check('fractal files compile', !(await errors()).trim(), (await errors()).slice(0, 160));
await page.fill('#term-input', '6');
await page.click('#term-send');
await page.waitForFunction(() => /Click to exit/.test(document.getElementById('term-log').textContent),
  null, { timeout: 90000 });
const fractalClick = await page.evaluate(() => {
  const canvas = document.getElementById('canvas').getBoundingClientRect();
  const wrap = document.getElementById('canvas-wrap').getBoundingClientRect();
  return {
    x: Math.round(Math.max(canvas.left, wrap.left) + 20),
    y: Math.round(Math.max(canvas.top, wrap.top) + 20),
  };
});
await page.mouse.click(fractalClick.x, fractalClick.y);
await waitFinished();
check('fractal drawing renders', (await inkPixels()) > 500, (await inkPixels()) + ' pixels');

/* 4. Events: a real click must reach getClick(). */
console.log('\nClick and keys');
await page.selectOption('#example-select', 'Click and keys');
await page.click('#run');
await page.waitForFunction(() => /Click anywhere/.test(document.getElementById('term-log').textContent), null, { timeout: 90000 });
const origin = await page.locator('#canvas').evaluate(el => {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.top) };
});
await page.mouse.click(origin.x + 123, origin.y + 234);
await waitFinished();
const clickOut = await stdout();
check('mouse click reaches getClick()', /Clicked at 123, 234/.test(clickOut), JSON.stringify(clickOut));

console.log('\nKey press during getClick()');
await page.selectOption('#example-select', 'Click and keys');
await page.click('#run');
await page.waitForFunction(() => /Click anywhere/.test(document.getElementById('term-log').textContent),
  null, { timeout: 90000 });
await page.locator('#canvas').hover();
await page.keyboard.press('a');
await page.locator('#canvas').click({ position: { x: 60, y: 70 } });
await waitFinished();
const keyBeforeClickOut = await stdout();
check('key press during getClick() reaches checkEvent()', /You pressed: a/.test(keyBeforeClickOut),
  JSON.stringify(keyBeforeClickOut));
check('click still reported', /Clicked at 60,\s*6\d/.test(keyBeforeClickOut),
  JSON.stringify(keyBeforeClickOut));

console.log('\nKey events');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText(
  '#include <simplecpp>\nint main(){ initCanvas("Keys", 300, 300); cout << "Press a key" << endl; ' +
  'XEvent e; do { nextEvent(e); } while (!keyPressEvent(e)); ' +
  'cout << "You pressed: " << charFromEvent(e) << endl; return 0; }');
await page.click('#run');
await page.waitForFunction(() => /Press a key/.test(document.getElementById('term-log').textContent),
  null, { timeout: 90000 });
await page.locator('#canvas').hover();
check('hovering canvas takes keyboard focus',
  await page.evaluate(() => document.activeElement && document.activeElement.id === 'canvas'));
await page.keyboard.press('a');
await waitFinished();
check('key event reaches program', /You pressed: a/.test(await stdout()), JSON.stringify(await stdout()));
check('key was not typed into stdin', (await page.inputValue('#term-input')) === '',
  JSON.stringify(await page.inputValue('#term-input')));

/* 5. Interactive stdin: send input while the program is already running. */
console.log('\nInteractive stdin');
await selectExample('Welcome');
await page.click('#run');
await page.waitForFunction(() => /Type your name/.test(document.getElementById('term-log').textContent), null, { timeout: 90000 });
await page.fill('#term-input', 'Bob');
await page.click('#term-send');
await waitFinished();
check('stdin sent mid-run reaches cin', /Hello, Bob!/.test(await stdout()), JSON.stringify(await stdout()));

/* 6. wait() is cooperative and does not hang the worker. */
console.log('\nwait()');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText('#include <simplecpp>\nint main(){ wait(0.05); cout << "waited ok" << endl; return 0; }');
await page.click('#run');
await waitFinished();
check('wait() completes', /waited ok/.test(await stdout()), JSON.stringify(await stdout()));
check('console-only program auto-collapses Graphics pane and focuses terminal input',
  await page.locator('#output-pane.graphics-collapsed').count() === 1 &&
  !(await page.locator('#canvas-wrap').isVisible()) &&
  await page.evaluate(() => document.activeElement?.id === 'term-input'));

/* 7. Quality build (-Ofast) still compiles, links and runs. */
console.log('\nQuality build');
await page.click('#build-settings-btn');
await page.selectOption('#build-mode', 'quality');
await page.keyboard.press('Escape');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText('#include <simplecpp>\nint main(){ cout << 1.5 + 1.5 << endl; return 0; }');
await page.click('#run');
await waitFinished();
check('quality build runs', /^3\s*$/m.test(await stdout()), JSON.stringify(await stdout()));
await page.click('#build-settings-btn');
await page.selectOption('#build-mode', 'fast');
await page.keyboard.press('Escape');

/* 8. Multi-line stdin: Shift+Enter and pasted test cases. */
console.log('\nMulti-line stdin');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText(
  '#include <iostream>\n#include <string>\nusing namespace std;\n' +
  'int main(){ string a,b; getline(cin,a); getline(cin,b); ' +
  'cout << "[" << a << "|" << b << "]" << endl; return 0; }');
await page.click('#run');
await page.fill('#term-input', 'alpha');
await page.press('#term-input', 'Shift+Enter');
await page.keyboard.insertText('beta');
check('Shift+Enter inserts a newline', (await page.inputValue('#term-input')) === 'alpha\nbeta');
await page.press('#term-input', 'Enter');
await waitFinished();
check('multi-line input reaches getline()', /\[alpha\|beta\]/.test(await stdout()), JSON.stringify(await stdout()));

console.log('\nPasted test case');
await page.click('#run');
await page.locator('#term-input').focus();
await page.keyboard.insertText('one\ntwo');
check('pasted newlines are preserved', (await page.inputValue('#term-input')) === 'one\ntwo');
await page.press('#term-input', 'Enter');
await waitFinished();
check('pasted test case reaches getline()', /\[one\|two\]/.test(await stdout()), JSON.stringify(await stdout()));

/* 9. Basic file I/O in the scratch filesystem. */
console.log('\nFile I/O');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText(
  '#include <simplecpp>\n#include <fstream>\n' +
  'int main(){ std::ofstream f("scratch.txt"); f << "hello file" << std::endl; f.close(); ' +
  'std::ifstream g("scratch.txt"); std::string s; std::getline(g, s); cout << s << endl; return 0; }');
await page.click('#run');
await waitFinished();
check('file I/O works', /hello file/.test(await stdout()), JSON.stringify(await stdout()));

/* 10. Sanitizer reports undefined behaviour instead of a silent bad value. */
console.log('\nSanitizer');
await page.click('#build-settings-btn');
check('sanitizer defaults on', await page.isChecked('#sanitize'));
await page.uncheck('#sanitize');
await page.keyboard.press('Escape');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText('#include <simplecpp>\nint main(){ int* x = 0; cout << *x << std::endl; return 0; }');
await page.click('#run');
await waitFinished();
check('plain build still completes', /Finished in/.test(await status()), await status());
check('no sanitizer warning when unchecked', !/Undefined behaviour/.test(await errors()));
await page.click('#build-settings-btn');
await page.check('#sanitize');
await page.keyboard.press('Escape');
await page.click('#run');
await waitFor(/Runtime error/i);
const sanErr = await errors();
check('sanitizer catches null deref',
  /Undefined behaviour: null pointer dereference/.test(sanErr) && /main\.cpp:\d+:\d+/.test(sanErr),
  sanErr.slice(0, 200));
check('Errors tab shows pill badge when errors are present',
  await page.locator('#errors-badge').isVisible() &&
  (await page.locator('#errors-badge').textContent()) === '1');

console.log('\nSanitized real program');
await page.click('#console-tabs button[data-panel="terminal"]');
check('Errors pill badge remains visible when switched back to Terminal',
  await page.locator('#errors-badge').isVisible());
await selectExample('Welcome');
check('Errors pill badge clears when switching examples',
  !(await page.locator('#errors-badge').isVisible()));
await page.fill('#term-input', 'Sanitize');
await page.click('#run');
await waitFinished();
check('sanitized Welcome example runs',
  /Hello, Sanitize!/.test(await stdout()) && !/not a Function/.test(await errors()),
  JSON.stringify((await stdout()).slice(-120)));
await page.click('#build-settings-btn');
await page.uncheck('#sanitize');
await page.keyboard.press('Escape');

/* 11. Format runs clang-format on the active file. */
console.log('\nFormat');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText('#include <simplecpp>\nint main(){int x=0;if(x==0){cout<<"hi"<<endl;}return 0;}');
await page.click('#format');
await page.waitForFunction(() => /Formatted main\.cpp/.test(document.getElementById('status').textContent),
  null, { timeout: 30000 });
const formatted = await page.evaluate(() =>
  [...document.querySelectorAll('#editor .cm-line')].map(e => e.textContent).join('\n'));
check('format button formats active file with 4 spaces', /int main\(\) \{\n    int x = 0;/.test(formatted),
  JSON.stringify(formatted.slice(0, 160)));

/* 12. Download saves the active file under its own name. */
console.log('\nDownload');
check('download sits in the top bar editor tools',
  (await page.locator('.topbar .editor-tools #download').count()) === 1 &&
  (await page.locator('#editor-pane .pane-head #download').count()) === 0);
await selectExample('Multiple files');
await page.locator('#file-tabs .tab').filter({ hasText: 'shapes.h' }).click();
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText('#ifndef SHAPES_H\n#define SHAPES_H\n// download marker\n#endif\n');
const [download] = await Promise.all([
  page.waitForEvent('download'),
  page.click('#download'),
]);
const saved = await readFile(await download.path(), 'utf8');
check('download uses the active filename', download.suggestedFilename() === 'shapes.h',
  download.suggestedFilename());
check('download contains the active file content', /download marker/.test(saved),
  JSON.stringify(saved.slice(0, 120)));
check('download reports status', /Downloaded shapes\.h/.test(await status()), await status());

/* 13. Compiler diagnostics appear in the errors panel. */
console.log('\nCompile diagnostics');
await selectExample('Welcome');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText('#include <simplecpp>\nint main(){ this is not c++; }');
await page.click('#run');
await waitFor(/failed|error/i);
check('syntax error reported', /error:/.test(await errors()), (await errors()).slice(0, 160));
check('error panel shown', await page.locator('#errors').evaluate(el => el.classList.contains('active')));

/* 14. Stop terminates a running program and leaves a usable worker. */
console.log('\nStop button');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText(
  '#include <simplecpp>\nint main(){ cout << "started" << endl; wait(10000); cout << "finished" << endl; return 0; }');
await page.click('#run');
await page.waitForFunction(() => /started/.test(document.getElementById('term-log').textContent),
  null, { timeout: 90000 });
check('stop enabled while running', await page.isEnabled('#stop'));
await page.click('#stop');
await page.waitForFunction(() => /Stopped/.test(document.getElementById('status').textContent));
check('stop prevents later output', !/finished/.test(await stdout()), JSON.stringify(await stdout()));
check('run re-enabled after stop', await page.isEnabled('#run'));
check('stop disabled after stop', !(await page.isEnabled('#stop')));

await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText('#include <simplecpp>\nint main(){ cout << "again" << endl; return 0; }');
await page.click('#run');
await waitFinished();
check('a fresh worker runs after stop', /again/.test(await stdout()), JSON.stringify(await stdout()));

/* 15. Panel borders can be dragged to resize the layout. */
console.log('\nResizable panels');
async function dragHandle(selector, dx, dy) {
  const box = await page.locator(selector).boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}
const editorBefore = await page.locator('#editor-pane').boundingBox();
const outputBefore = await page.locator('#output-pane').boundingBox();
await dragHandle('#main-splitter', 140, 0);
const editorAfter = await page.locator('#editor-pane').boundingBox();
const outputAfter = await page.locator('#output-pane').boundingBox();
check('vertical border resizes editor', editorAfter.width > editorBefore.width + 100,
  `${editorBefore.width} -> ${editorAfter.width}`);
check('vertical border shrinks output', outputAfter.width < outputBefore.width - 100,
  `${outputBefore.width} -> ${outputAfter.width}`);

const graphicsBefore = await page.locator('#graphics-area').boundingBox();
const consoleBefore = await page.locator('#console-area').boundingBox();
await dragHandle('#output-splitter', 0, 80);
const graphicsAfter = await page.locator('#graphics-area').boundingBox();
const consoleAfter = await page.locator('#console-area').boundingBox();
check('horizontal border resizes graphics', graphicsAfter.height > graphicsBefore.height + 50,
  `${graphicsBefore.height} -> ${graphicsAfter.height}`);
check('horizontal border shrinks console', consoleAfter.height < consoleBefore.height - 50,
  `${consoleBefore.height} -> ${consoleAfter.height}`);

await page.dblclick('#main-splitter');
await page.dblclick('#output-splitter');
const editorReset = await page.locator('#editor-pane').boundingBox();
const graphicsReset = await page.locator('#graphics-area').boundingBox();
check('double-click resets panel sizes',
  Math.abs(editorReset.width - editorBefore.width) < 3 &&
  Math.abs(graphicsReset.height - graphicsBefore.height) < 3,
  `${editorReset.width}/${graphicsReset.height}`);

const termInputBefore = await page.locator('.term-input-row').boundingBox();
await dragHandle('#term-splitter', 0, -60);
const termInputAfter = await page.locator('.term-input-row').boundingBox();
check('terminal splitter resizes input area vertically',
  termInputAfter.height > termInputBefore.height + 40,
  `${termInputBefore.height} -> ${termInputAfter.height}`);
await page.dblclick('#term-splitter');
const termInputReset = await page.locator('.term-input-row').boundingBox();
check('double-clicking terminal splitter resets input height',
  Math.abs(termInputReset.height - termInputBefore.height) < 3,
  `${termInputReset.height}`);

/* 16. Tab inserts four spaces without moving focus out of the editor. */
console.log('\nEditor tab key');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText('x');
await page.keyboard.press('Home');
await page.keyboard.press('Tab');
const tabbed = await page.evaluate(() =>
  [...document.querySelectorAll('#editor .cm-line')].map(e => e.textContent).join('\n'));
check('Tab inserts four spaces', tabbed === '    x', JSON.stringify(tabbed));
check('Tab keeps focus in the editor',
  await page.evaluate(() => !!document.activeElement.closest('.cm-editor')));
await page.keyboard.press('Shift+Tab');
const outdented = await page.evaluate(() =>
  [...document.querySelectorAll('#editor .cm-line')].map(e => e.textContent).join('\n'));
check('Shift+Tab removes the indentation', outdented === 'x', JSON.stringify(outdented));

/* 17. Ctrl/Cmd + +/- adjusts the editor font without zooming the page. */
console.log('\nEditor font size');
const editorFontSizePx = () => page.locator('#editor .cm-editor')
  .evaluate(el => parseFloat(getComputedStyle(el).fontSize));
const fontBefore = await editorFontSizePx();
await page.keyboard.press('Control+Equal');
const fontEqual = await editorFontSizePx();
check('Ctrl+= enlarges editor font', fontEqual === fontBefore + 1, `${fontBefore} -> ${fontEqual}`);
await page.keyboard.press('Control+Shift+Equal');
const fontPlus = await editorFontSizePx();
check('Ctrl++ enlarges editor font', fontPlus === fontEqual + 1, `${fontEqual} -> ${fontPlus}`);
await page.keyboard.press('Control+Minus');
const fontMinus = await editorFontSizePx();
check('Ctrl+- shrinks editor font', fontMinus === fontPlus - 1, `${fontPlus} -> ${fontMinus}`);
await page.keyboard.press('Control+0');
check('Ctrl+0 resets editor font', (await editorFontSizePx()) === fontBefore, String(await editorFontSizePx()));

/* 18. The fullest frame survives program exit after getClick() steps. */
console.log('\nFinal frame retention');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText(
  '#include <simplecpp>\n' +
  'int main() {\n' +
  '  turtleSim();\n' +
  '  repeat(4) {\n' +
  '    forward(100);\n' +
  '    left(90);\n' +
  '    getClick();\n' +
  '  }\n' +
  '  return 0;\n' +
  '}');
await page.click('#run');
await page.waitForFunction(() => /Turtle Simulator/.test(document.getElementById('canvas-title').textContent),
  null, { timeout: 90000 });
for (let i = 0; i < 4; i++) {
  await page.locator('#canvas').click({ position: { x: 20 + i * 20, y: 20 } });
  await page.waitForTimeout(300);
}
await waitFinished();
const darkNear = (x, y) => page.evaluate(([px, py]) => {
  const d = document.getElementById('canvas').getContext('2d').getImageData(px - 3, py - 3, 7, 7).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4)
    if (d[i] < 100 && d[i + 1] < 100 && d[i + 2] < 100) n++;
  return n;
}, [x, y]);
const strokePixels = await Promise.all([
  darkNear(300, 250), darkNear(350, 200), darkNear(300, 150), darkNear(250, 200),
]);
check('all four strokes survive program exit', strokePixels.every(n => n > 0),
  JSON.stringify(strokePixels));

/* 19. Left sidebar: saved files, folders, nested sub-folders, compile & run, and migration. */
console.log('\nSaved files sidebar, folders and subfolders');
await selectExample('Blank');
check('save icon is in the top bar editor tools',
  (await page.locator('.topbar .editor-tools #save-project').count()) === 1 &&
  (await page.locator('#editor-pane .pane-head #save-project').count()) === 0);
check('left sidebar is visible by default', await page.locator('#sidebar-pane').isVisible());

// Create folder "Assignments", subfolder "Lab 1", and header + cpp files inside it.
await page.click('#sidebar-new-folder');
await page.fill('#ws-modal-name', 'Assignments');
await page.click('#ws-modal-submit');
check('root folder appears in sidebar',
  (await page.locator('.tree-row[data-path="Assignments"]').count()) === 1);

await page.locator('.tree-row[data-path="Assignments"]').hover();
await page.locator('.tree-row[data-path="Assignments"] button[aria-label="New subfolder in Assignments"]').click();
await page.fill('#ws-modal-name', 'Lab 1');
await page.click('#ws-modal-submit');
check('nested subfolder appears in sidebar',
  (await page.locator('.tree-row[data-path="Assignments/Lab 1"]').count()) === 1);

// Create header greet.h inside Assignments/Lab 1
await page.locator('.tree-row[data-path="Assignments/Lab 1"]').hover();
await page.locator('.tree-row[data-path="Assignments/Lab 1"] button[aria-label="New file in Lab 1"]').click();
await page.fill('#ws-modal-name', 'greet.h');
await page.click('#ws-modal-submit');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText('#pragma once\ninline const char* greeting() { return "hello from subfolder"; }\n');
await page.click('#save-project');
await waitFor(/Saved Assignments\/Lab 1\/greet\.h/);

// Create hello.cpp inside Assignments/Lab 1 (auto-appends .cpp when omitted)
await page.locator('.tree-row[data-path="Assignments/Lab 1"]').hover();
await page.locator('.tree-row[data-path="Assignments/Lab 1"] button[aria-label="New file in Lab 1"]').click();
await page.fill('#ws-modal-name', 'hello');
await page.click('#ws-modal-submit');
check('file inside subfolder auto-appends .cpp',
  (await page.locator('.tree-row[data-path="Assignments/Lab 1/hello.cpp"]').count()) === 1);
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText(
  '#include <simplecpp>\n#include "greet.h"\n' +
  'int main(){ cout << greeting() << endl; return 0; }\n');
await page.click('#save-project');
await page.waitForFunction(() => /Saved Assignments\/Lab 1\/hello\.cpp/.test(document.getElementById('status').textContent));

// Compile and run the file inside the nested subfolder (resolving sibling header greet.h).
await page.click('#run');
await waitFinished();
check('file inside nested subfolder compiles and runs with sibling header',
  /hello from subfolder/.test(await stdout()) && !(await errors()).trim(),
  JSON.stringify((await stdout()).slice(-80)) + ' ' + (await errors()).slice(0, 120));

// Examples dropdown must only list built-in examples, not saved files.
const dropdownOptions = await page.locator('#example-select option:not([hidden])').allTextContents();
check('examples dropdown excludes saved files',
  !dropdownOptions.includes('hello.cpp') && !dropdownOptions.includes('Assignments'),
  JSON.stringify(dropdownOptions));

// Save a multi-file example into a folder via the Save button.
await page.selectOption('#example-select', 'Multiple files');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText('// saved main marker\n' +
  '#include <simplecpp>\n#include "shapes.h"\n' +
  'int main(){ initCanvas("Saved", 200, 200); cout << "saved multi" << endl; return 0; }\n');
await page.click('#save-project');
await page.fill('#ws-modal-name', 'Saved Shapes');
await page.selectOption('#ws-modal-folder', '');
await page.click('#ws-modal-submit');
await page.waitForFunction(() => /Saved folder "Saved Shapes"/.test(document.getElementById('status').textContent));
check('saved multi-file folder appears in sidebar',
  (await page.locator('.tree-row[data-path="Saved Shapes/main.cpp"]').count()) === 1 &&
  (await page.locator('.tree-row[data-path="Saved Shapes/shapes.h"]').count()) === 1 &&
  (await page.locator('.tree-row[data-path="Saved Shapes/shapes.cpp"]').count()) === 1);

const storedWs = await page.evaluate(() =>
  JSON.parse(localStorage.getItem('simplecpp.workspace')));
check('workspace is stored as versioned JSON',
  storedWs?.format === 'simplecpp-workspace' && storedWs?.version === 1 &&
  Array.isArray(storedWs?.nodes) && storedWs.nodes.length >= 6,
  JSON.stringify(storedWs?.nodes?.map(n => n.name)));

// Filter files in sidebar.
await page.fill('#sidebar-search', 'hello');
check('sidebar filter shows matching nested file',
  (await page.locator('.tree-row[data-path="Assignments/Lab 1/hello.cpp"]').count()) === 1 &&
  (await page.locator('.tree-row[data-path="Saved Shapes/main.cpp"]').count()) === 0);
await page.fill('#sidebar-search', '');

// Reload and verify persistence, open folder files, and compile & run.
await page.reload({ waitUntil: 'load' });
await page.waitForTimeout(1500);
await page.waitForSelector('#editor .cm-content', { timeout: 30000 });
check('nested subfolder file persists after reload',
  (await page.locator('.tree-row[data-path="Assignments/Lab 1/hello.cpp"]').count()) === 1);
async function clickTreeAction(path, name, label) {
  const row = page.locator(`.tree-row[data-path="${path}"]`);
  await row.hover();
  await row.locator(`button[aria-label="Actions for ${name}"]`).click();
  await page.locator('#tree-context-menu button', { hasText: new RegExp(`^${label}$`) }).click();
}

await clickTreeAction('Saved Shapes', 'Saved Shapes', 'Open all files in tabs');
const restoredTabs = await page.locator('#file-tabs .tab').allTextContents();
check('opening saved folder restores all tabs',
  restoredTabs.some(t => /main\.cpp/.test(t)) &&
  restoredTabs.some(t => /shapes\.h/.test(t)) &&
  restoredTabs.some(t => /shapes\.cpp/.test(t)),
  JSON.stringify(restoredTabs));
await page.click('#run-all');
await waitFinished();
check('restored saved folder compiles and runs',
  /saved multi/.test(await stdout()) && !(await errors()).trim(),
  JSON.stringify((await stdout()).slice(-80)));

// Rename and move a file into Assignments/Lab 1, then toggle sidebar.
await clickTreeAction('Assignments/Lab 1/hello.cpp', 'hello.cpp', 'Rename');
await page.fill('#ws-modal-name', 'welcome_lab.cpp');
await page.click('#ws-modal-submit');
check('renamed file updates path in sidebar',
  (await page.locator('.tree-row[data-path="Assignments/Lab 1/welcome_lab.cpp"]').count()) === 1);

await clickTreeAction('Assignments/Lab 1/welcome_lab.cpp', 'welcome_lab.cpp', 'Move to folder…');
await page.selectOption('#ws-modal-folder', '');
await page.click('#ws-modal-submit');
check('moved file appears at root',
  (await page.locator('.tree-row[data-path="welcome_lab.cpp"]').count()) === 1);

// Fast tooltip appears promptly on hover without waiting for native OS delay.
await page.locator('#sidebar-collapse-all').hover();
await page.waitForTimeout(220);
check('custom tooltip appears quickly on hover',
  await page.locator('#app-tooltip').isVisible() &&
  /Collapse all folders/.test(await page.locator('#app-tooltip').textContent()),
  await page.locator('#app-tooltip').textContent());
await page.locator('#sidebar-collapse-all').click();
check('collapse all folders hides nested subfolder and disables button',
  (await page.locator('.tree-row[data-path="Assignments/Lab 1"]').count()) === 0 &&
  (await page.locator('.tree-row[data-path="Assignments"]').getAttribute('aria-expanded')) === 'false' &&
  await page.locator('#sidebar-collapse-all').isDisabled());
check('tooltip hides after clicking button', !(await page.locator('#app-tooltip').isVisible()));

await page.click('#toggle-sidebar');
check('sidebar can be collapsed', !(await page.locator('#sidebar-pane').isVisible()));
await page.click('#toggle-sidebar');
check('sidebar can be expanded again', await page.locator('#sidebar-pane').isVisible());

/* 20. Export & Import (.zip, folders, single/multiple files, conflict prompt, filtering). */
console.log('\nExport & Import');
await page.click('#sidebar-export-btn');
const [allZipDownload] = await Promise.all([
  page.waitForEvent('download'),
  page.click('#export-all-item'),
]);
check('export all downloads simplecpp-workspace.zip',
  allZipDownload.suggestedFilename() === 'simplecpp-workspace.zip',
  allZipDownload.suggestedFilename());
const allZipBuf = await readFile(await allZipDownload.path());
const allZipEntries = unzipSync(new Uint8Array(allZipBuf));
const allZipNames = Object.keys(allZipEntries);
check('exported zip contains nested folder structure',
  allZipNames.includes('Assignments/Lab 1/greet.h') &&
  allZipNames.includes('Saved Shapes/main.cpp') &&
  allZipNames.includes('welcome_lab.cpp'),
  JSON.stringify(allZipNames));

// Export a single folder as .zip via the row actions menu.
const [folderZipDownload] = await Promise.all([
  page.waitForEvent('download'),
  clickTreeAction('Saved Shapes', 'Saved Shapes', 'Download as \\.zip'),
]);
check('export single folder downloads <folder>.zip',
  folderZipDownload.suggestedFilename() === 'Saved Shapes.zip',
  folderZipDownload.suggestedFilename());
const folderZipNames = Object.keys(unzipSync(new Uint8Array(await readFile(await folderZipDownload.path()))));
check('single folder zip preserves folder prefix',
  folderZipNames.includes('Saved Shapes/main.cpp') && !folderZipNames.includes('welcome_lab.cpp'),
  JSON.stringify(folderZipNames));

// Export selected subset: uncheck all, pick 1 file -> downloads single file directly.
await page.click('#sidebar-export-btn');
await page.click('#export-select-item');
await page.locator('.export-picker-links button', { hasText: 'Clear' }).click();
await page.locator('.export-tree-row', { hasText: 'welcome_lab.cpp' }).locator('input').check();
const [singlePickDownload] = await Promise.all([
  page.waitForEvent('download'),
  page.click('#ws-modal-submit'),
]);
check('selecting a single file in export modal downloads it directly',
  singlePickDownload.suggestedFilename() === 'welcome_lab.cpp',
  singlePickDownload.suggestedFilename());

// Clear workspace and re-import the exported .zip backup.
const tmpZipPath = join(tmpdir(), `simplecpp-test-backup-${Date.now()}.zip`);
await writeFile(tmpZipPath, allZipBuf);
await page.evaluate(() => {
  localStorage.setItem('simplecpp.workspace', JSON.stringify({
    format: 'simplecpp-workspace', version: 1, nodes: [], expanded: [],
  }));
});
await page.reload({ waitUntil: 'load' });
await page.waitForTimeout(1000);
await page.waitForSelector('#editor .cm-content', { timeout: 30000 });
check('workspace starts empty after clearing', (await page.locator('.tree-row').count()) === 0);

await page.setInputFiles('#import-files-input', tmpZipPath);
await page.waitForSelector('.tree-row[data-path="Assignments/Lab 1/greet.h"]');
check('importing zip restores nested folders and files',
  (await page.locator('.tree-row[data-path="Saved Shapes/main.cpp"]').count()) === 1 &&
  (await page.locator('.tree-row[data-path="welcome_lab.cpp"]').count()) === 1);

// Conflict prompt: import welcome_lab.cpp again -> Create copy.
const conflictFile1 = {
  name: 'welcome_lab.cpp',
  mimeType: 'text/plain',
  buffer: Buffer.from('#include <simplecpp>\nint main(){ cout << "copy version" << endl; return 0; }\n'),
};
await page.setInputFiles('#import-files-input', conflictFile1);
await page.waitForSelector('#ws-conflict-copy');
check('conflict modal asks to overwrite or create copy',
  await page.locator('#ws-conflict-copy').isVisible() &&
  await page.locator('#ws-conflict-overwrite').isVisible());
await page.check('#ws-conflict-copy');
await page.click('#ws-modal-submit');
await page.waitForSelector('.tree-row[data-path="welcome_lab (2).cpp"]');
check('choosing create copy saves welcome_lab (2).cpp',
  (await page.locator('.tree-row[data-path="welcome_lab.cpp"]').count()) === 1 &&
  (await page.locator('.tree-row[data-path="welcome_lab (2).cpp"]').count()) === 1);

// Conflict prompt: open welcome_lab.cpp, import again -> Overwrite (editor updates live).
await page.locator('.tree-row[data-path="welcome_lab.cpp"]').click();
await waitFor(/Opened welcome_lab\.cpp/);
const conflictFile2 = {
  name: 'welcome_lab.cpp',
  mimeType: 'text/plain',
  buffer: Buffer.from('#include <simplecpp>\nint main(){ cout << "overwritten version" << endl; return 0; }\n'),
};
await page.setInputFiles('#import-files-input', conflictFile2);
await page.waitForSelector('#ws-conflict-overwrite');
await page.check('#ws-conflict-overwrite');
await page.click('#ws-modal-submit');
await page.waitForFunction(() => /overwritten/.test(document.getElementById('status').textContent));
const overwrittenEditor = await page.evaluate(() =>
  [...document.querySelectorAll('#editor .cm-line')].map(e => e.textContent).join('\n'));
check('choosing overwrite updates existing file and open editor',
  /overwritten version/.test(overwrittenEditor),
  JSON.stringify(overwrittenEditor.slice(0, 100)));

// Filtering unsupported/system files inside an imported .zip (simulating a folder with build artifacts).
const mixedZipPath = join(tmpdir(), `simplecpp-test-mixed-${Date.now()}.zip`);
const mixedZip = zipSync({
  'Mixed/good.cpp': strToU8('#include <simplecpp>\nint main(){ cout << "filtered ok" << endl; return 0; }\n'),
  'Mixed/notes.txt': strToU8('readme notes'),
  'Mixed/.DS_Store': strToU8('junk'),
  'Mixed/a.out': new Uint8Array([0, 1, 2, 3]),
  'Mixed/helper.o': new Uint8Array([4, 5, 6]),
  '__MACOSX/Mixed/._good.cpp': strToU8('appledouble'),
});
await writeFile(mixedZipPath, mixedZip);
await page.setInputFiles('#import-files-input', mixedZipPath);
await page.waitForSelector('.tree-row[data-path="Mixed/good.cpp"]');
check('unsupported and hidden files are skipped on import',
  (await page.locator('.tree-row[data-path="Mixed/good.cpp"]').count()) === 1 &&
  (await page.locator('.tree-row[data-path="Mixed/notes.txt"]').count()) === 1 &&
  (await page.locator('.tree-row[data-path="Mixed/.DS_Store"]').count()) === 0 &&
  (await page.locator('.tree-row[data-path="Mixed/a.out"]').count()) === 0 &&
  (await page.locator('.tree-row[data-path="Mixed/helper.o"]').count()) === 0 &&
  /skipped/.test(await status()),
  await status());
await page.locator('.tree-row[data-path="Mixed/good.cpp"]').click();
await waitFor(/Opened Mixed\/good\.cpp/);
await page.click('#run');
await waitFinished();
check('imported file inside folder compiles and runs',
  /filtered ok/.test(await stdout()) && !(await errors()).trim(),
  `out=${JSON.stringify((await stdout()).slice(-80))} status=${JSON.stringify(await status())} err=${JSON.stringify((await errors()).slice(0, 120))}`);

await rm(tmpZipPath, { force: true });
await rm(mixedZipPath, { force: true });

/* 21. Duplicate file & Save As… */
console.log('\nDuplicate & Save As');
await clickTreeAction('Mixed/good.cpp', 'good.cpp', 'Duplicate');
await page.waitForSelector('.tree-row[data-path="Mixed/good (2).cpp"]');
check('duplicate creates a copy in the same folder',
  (await page.locator('.tree-row[data-path="Mixed/good (2).cpp"]').count()) === 1 &&
  await page.locator('.tree-row[data-path="Mixed/good (2).cpp"]').evaluate(el => el.classList.contains('active-file')));

// Save As… into another folder without modifying the original file.
await page.locator('.tree-row[data-path="Mixed/good.cpp"]').click();
await waitFor(/Opened Mixed\/good\.cpp/);
await page.click('#save-as-project');
await page.fill('#ws-modal-name', 'forked.cpp');
const labFolderId = await page.locator('.tree-row[data-path="Assignments/Lab 1"]').getAttribute('data-id');
await page.selectOption('#ws-modal-folder', labFolderId);
await page.click('#ws-modal-submit');
await page.waitForSelector('.tree-row[data-path="Assignments/Lab 1/forked.cpp"]');
await page.locator('#editor .cm-content').click();
await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText('#include <simplecpp>\nint main(){ cout << "forked ok" << endl; return 0; }\n');
await page.click('#save-project');
await page.locator('.tree-row[data-path="Mixed/good.cpp"]').click();
await waitFor(/Opened Mixed\/good\.cpp/);
const origContent = await page.evaluate(() =>
  [...document.querySelectorAll('#editor .cm-line')].map(e => e.textContent).join('\n'));
check('editing Save As fork leaves original unchanged', /filtered ok/.test(origContent),
  JSON.stringify(origContent.slice(0, 80)));

// Save As… refuses to silently overwrite an existing file (shows inline error).
await page.keyboard.press('ControlOrMeta+Shift+S');
await page.fill('#ws-modal-name', 'good (2).cpp');
await page.click('#ws-modal-submit');
check('Save As shows inline error on duplicate filename',
  await page.locator('#ws-modal-error').isVisible() &&
  /already exists/.test(await page.locator('#ws-modal-error').textContent()));
await page.click('#ws-modal-cancel');

/* 22. Unsaved indicators & Save / Discard / Cancel prompt (examples, saved files, and refresh). */
console.log('\nUnsaved edits warning');
await page.selectOption('#example-select', 'Welcome');
check('clean example has no unsaved indicator',
  (await page.locator('#file-tabs .tab.dirty').count()) === 0 &&
  !(await page.locator('#save-project').evaluate(el => el.classList.contains('has-unsaved'))));
await page.locator('#editor .cm-content').click();
await page.keyboard.press('End');
await page.keyboard.insertText('\n// unsaved edit marker');
check('editing example shows dirty dot and highlights Save',
  (await page.locator('#file-tabs .tab.dirty').count()) === 1 &&
  await page.locator('#save-project').evaluate(el => el.classList.contains('has-unsaved')) &&
  /\(unsaved\)/.test(await page.locator('#editor-foot').textContent()));

// Switching example while dirty prompts with Save, Discard, and Cancel.
await page.selectOption('#example-select', 'Blank');
await page.waitForSelector('#workspace-modal[open]');
check('prompt offers Save, Discard, and Cancel buttons',
  /Save/.test(await page.locator('#ws-modal-submit').textContent()) &&
  /Discard/.test(await page.locator('#ws-modal-secondary').textContent()) &&
  /Cancel/.test(await page.locator('#ws-modal-cancel').textContent()));
await page.click('#ws-modal-cancel');
check('Cancel restores example dropdown and content',
  (await page.inputValue('#example-select')) === 'Welcome' &&
  /unsaved edit marker/.test(await page.evaluate(() =>
    [...document.querySelectorAll('#editor .cm-line')].map(e => e.textContent).join('\n'))));

// Discard switches to a user-saved file cleanly.
await page.locator('.tree-row[data-path="Mixed/good.cpp"]').click();
await page.waitForSelector('#workspace-modal[open]');
await page.click('#ws-modal-secondary');
await waitFor(/Opened Mixed\/good\.cpp/);
check('Discard switches to saved file and clears unsaved indicator',
  (await page.locator('#file-tabs .tab.dirty').count()) === 0 &&
  !(await page.locator('#save-project').evaluate(el => el.classList.contains('has-unsaved'))));

// Editing a user-saved file shows dirty dot on both tab and sidebar row.
await page.locator('#editor .cm-content').click();
await page.keyboard.press('End');
await page.keyboard.insertText('\n// temp edit to discard');
check('editing saved file shows dirty dot on tab and sidebar',
  (await page.locator('#file-tabs .tab.dirty').count()) === 1 &&
  (await page.locator('.tree-row[data-path="Mixed/good.cpp"].dirty').count()) === 1 &&
  /\(unsaved\)/.test(await page.locator('#editor-foot').textContent()));

// Discard leaves the original saved file intact.
await page.selectOption('#example-select', 'Blank');
await page.waitForSelector('#workspace-modal[open]');
await page.click('#ws-modal-secondary');
await page.waitForFunction(() => !document.querySelector('.tree-row.active-file'));
await openSidebarFile('Mixed/good.cpp');
check('Discard preserves original saved file content',
  !/temp edit to discard/.test(await page.evaluate(() =>
    [...document.querySelectorAll('#editor .cm-line')].map(e => e.textContent).join('\n'))));

// Pressing Save in the modal persists edits to the user-saved file before switching.
await page.locator('#editor .cm-content').click();
await page.keyboard.press('End');
await page.keyboard.insertText('\n// saved via prompt');
await page.selectOption('#example-select', 'Blank');
await page.waitForSelector('#workspace-modal[open]');
await page.click('#ws-modal-submit');
await page.waitForFunction(() => !document.querySelector('.tree-row.active-file'));
await openSidebarFile('Mixed/good.cpp');
check('Save in prompt persists edits to saved file',
  /saved via prompt/.test(await page.evaluate(() =>
    [...document.querySelectorAll('#editor .cm-line')].map(e => e.textContent).join('\n'))));

// Keyboard refresh (F5) prompts Save / Discard / Cancel; Cancel stays, Save reloads cleanly.
await page.locator('#editor .cm-content').click();
await page.keyboard.press('End');
await page.keyboard.insertText('\n// saved before refresh');
await page.keyboard.press('F5');
await page.waitForSelector('#workspace-modal[open]');
check('F5 refresh shows Save / Discard / Cancel prompt',
  /refreshing the page/.test(await page.locator('#workspace-modal .ws-modal-msg').textContent()));
await page.click('#ws-modal-cancel');
await page.keyboard.press('F5');
await page.waitForSelector('#workspace-modal[open]');
await Promise.all([
  page.waitForEvent('load'),
  page.click('#ws-modal-submit'),
]);
await page.waitForTimeout(1000);
await page.waitForSelector('#editor .cm-content', { timeout: 30000 });
await page.locator('.tree-row[data-path="Mixed/good.cpp"]').click();
await waitFor(/Opened Mixed\/good\.cpp/);
check('Save on refresh persists changes across reload',
  /saved before refresh/.test(await page.evaluate(() =>
    [...document.querySelectorAll('#editor .cm-line')].map(e => e.textContent).join('\n'))));

/* 23. Editor upgrades: autocomplete, Ln/Col, find, wrap, font buttons, theme, and persistence. */
console.log('\nEditor upgrades & preferences');
await selectExample('Blank');
await page.locator('#editor .cm-content').click();
await page.keyboard.type('initCa');
await page.waitForTimeout(250);
check('autocomplete does not pop up while typing',
  (await page.locator('.cm-tooltip-autocomplete').count()) === 0);
await page.keyboard.press('Control+Space');
await page.waitForTimeout(150);
check('autocomplete stays disabled on Ctrl+Space',
  (await page.locator('.cm-tooltip-autocomplete').count()) === 0);

await page.keyboard.press('ControlOrMeta+A');
await page.keyboard.insertText('line1\n    abcd');
check('cursor indicator shows Ln 2, Col 9',
  (await page.locator('#editor-cursor').textContent()) === 'Ln 2, Col 9',
  await page.locator('#editor-cursor').textContent());

await page.click('#editor-find');
check('find button opens search panel', (await page.locator('#editor .cm-search').count()) === 1);
await page.click('#editor-find');
check('find button closes search panel', (await page.locator('#editor .cm-search').count()) === 0);

await page.click('#editor-wrap');
check('word wrap toggle enables wrapping',
  (await page.locator('#editor .cm-lineWrapping').count()) === 1 &&
  (await page.locator('#editor-wrap').getAttribute('aria-pressed')) === 'true');

const sizeBeforeBtn = await editorFontSizePx();
await page.click('#font-inc');
await page.click('#font-inc');
check('A+ button enlarges editor font', (await editorFontSizePx()) === sizeBeforeBtn + 2,
  `${sizeBeforeBtn} -> ${await editorFontSizePx()}`);
await page.click('#font-dec');
check('A- button shrinks editor font', (await editorFontSizePx()) === sizeBeforeBtn + 1,
  `${sizeBeforeBtn + 2} -> ${await editorFontSizePx()}`);

await page.click('#toggle-theme');
check('theme toggle switches to light theme',
  (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light');

// Reset Blank to clean before reload so beforeunload does not prompt, then verify persisted prefs.
await selectExample('Welcome');
await page.reload({ waitUntil: 'load' });
await page.waitForTimeout(1000);
await page.waitForSelector('#editor .cm-content', { timeout: 30000 });
check('theme, word wrap, and font size persist across reload',
  (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light' &&
  (await page.locator('#editor .cm-lineWrapping').count()) === 1 &&
  (await editorFontSizePx()) === sizeBeforeBtn + 1,
  `theme=${await page.evaluate(() => document.documentElement.dataset.theme)} font=${await editorFontSizePx()}`);

/* 24. Single-click replace, double-click new tab & close all tabs via the cross mark. */
console.log('\nSingle-click replace, double-click new tab & close all tabs');
await selectExample('Blank');
await openSidebarFile('Mixed/good.cpp');
check('single-click replaces current file with clicked file',
  (await page.locator('#file-tabs .tab').count()) === 1 &&
  await page.locator('.tree-row[data-path="Mixed/good.cpp"]').evaluate(el => el.classList.contains('active-file')));
check('tab displays folder path next to file name for files inside folders',
  (await page.locator('#file-tabs .tab .tab-icon.cpp').count()) === 1 &&
  (await page.locator('#file-tabs .tab .tab-name').first().textContent()) === 'good.cpp' &&
  (await page.locator('#file-tabs .tab .tab-path').first().textContent()) === 'Mixed');

await openSidebarFile('welcome_lab.cpp');
check('single-click on another file closes previous and opens new one',
  (await page.locator('#file-tabs .tab').count()) === 1 &&
  /welcome_lab\.cpp/.test(await page.locator('#file-tabs .tab').first().textContent()));
check('tab omits folder path for root-level files',
  (await page.locator('#file-tabs .tab .tab-name').first().textContent()) === 'welcome_lab.cpp' &&
  (await page.locator('#file-tabs .tab .tab-path').count()) === 0);

await page.locator('.tree-row[data-path="Mixed/good.cpp"]').dblclick();
await waitFor(/Opened Mixed\/good\.cpp/);
check('double-click opens file in a new tab alongside current file',
  (await page.locator('#file-tabs .tab').count()) === 2);

// Right-click tab context menu: Close others keeps only the right-clicked tab.
await page.locator('#file-tabs .tab').nth(1).click({ button: 'right' });
await page.waitForSelector('#tab-context-menu:not([hidden])');
await page.locator('#tab-context-menu button', { hasText: /^Close others$/ }).click();
check('tab context menu Close others leaves only that tab open',
  (await page.locator('#file-tabs .tab').count()) === 1 &&
  /good\.cpp/.test(await page.locator('#file-tabs .tab.active').textContent()));

// Re-open welcome_lab.cpp alongside good.cpp, then middle-click to close welcome_lab.cpp.
await page.locator('.tree-row[data-path="welcome_lab.cpp"]').dblclick();
await waitFor(/Opened welcome_lab\.cpp/);
await page.locator('#file-tabs .tab').nth(1).click({ button: 'middle' });
check('middle-clicking a tab closes it',
  (await page.locator('#file-tabs .tab').count()) === 1 &&
  /good\.cpp/.test(await page.locator('#file-tabs .tab.active').textContent()));

await openSidebarFile('welcome_lab.cpp');
await page.locator('.tree-row[data-path="Mixed/good.cpp"]').dblclick();
await waitFor(/Opened Mixed\/good\.cpp/);

await page.locator('.tree-row[data-path="welcome_lab.cpp"]').dblclick();
await page.waitForTimeout(300);
check('double-clicking an already-open file does nothing',
  (await page.locator('#file-tabs .tab').count()) === 2 &&
  /good\.cpp/.test(await page.locator('#file-tabs .tab.active').textContent()));

// Close the first tab so only good.cpp remains, then test closing the last dirty tab.
await page.locator('#file-tabs .tab .tab-close').first().click();
check('closing one of two tabs leaves the other open', (await page.locator('#file-tabs .tab').count()) === 1);

await page.locator('#editor .cm-content').click();
await page.keyboard.press('End');
await page.keyboard.insertText('\n// close-last-dirty');
await page.locator('#file-tabs .tab .tab-close').first().click();
await page.waitForSelector('#workspace-modal[open]');
await page.click('#ws-modal-cancel');
check('cancelling close on last dirty tab keeps it open', (await page.locator('#file-tabs .tab').count()) === 1);

await page.locator('#file-tabs .tab .tab-close').first().click();
await page.waitForSelector('#workspace-modal[open]');
await page.click('#ws-modal-secondary');
check('closing last tab leaves no tabs and shows empty state',
  (await page.locator('#file-tabs .tab').count()) === 0 &&
  await page.locator('#editor-empty').isVisible() &&
  await page.locator('#run').isDisabled() &&
  await page.locator('#format').isDisabled() &&
  await page.locator('#save-project').isDisabled());

await openSidebarFile('Mixed/good.cpp');
check('clicking a file from empty state re-opens editor and enables Run',
  (await page.locator('#file-tabs .tab').count()) === 1 &&
  !(await page.locator('#editor-empty').isVisible()) &&
  await page.locator('#run').isEnabled());

/* 25. Run vs Run all buttons & friendly linker errors. */
console.log('\nRun & Run all buttons & friendly linker errors');
await openSidebarFile('welcome_lab.cpp');
await page.locator('.tree-row[data-path="Mixed/good.cpp"]').dblclick();
await waitFor(/Opened Mixed\/good\.cpp/);

await page.locator('#run').hover();
await page.waitForTimeout(220);
check('Run tooltip matches requested wording',
  (await page.locator('#app-tooltip').textContent()) === 'Run the current opened file',
  await page.locator('#app-tooltip').textContent());
await page.locator('#run-all').hover();
await page.waitForTimeout(220);
check('Run all tooltip matches requested wording',
  (await page.locator('#app-tooltip').textContent()) === 'Run all opened files',
  await page.locator('#app-tooltip').textContent());

// Both welcome_lab.cpp and Mixed/good.cpp have main(); Run executes only the active one.
await page.click('#run');
await waitFinished();
check('Run compiles only active .cpp without duplicate main error',
  /filtered ok/.test(await stdout()) && !(await errors()).trim(),
  `out=${JSON.stringify((await stdout()).slice(-60))} err=${JSON.stringify((await errors()).slice(0, 120))}`);

// Run all catches duplicate main() with real filenames & friendly message.
await page.click('#run-all');
await waitFor(/Compilation failed/i);
const dupErr = await errors();
check('duplicate main error names both files and omits /tmp/tu0.o',
  /welcome_lab\.cpp/.test(dupErr) &&
  /good\.cpp/.test(dupErr) &&
  /A C\+\+ program can only have one main\(\)\. Close the extra tab and run again\./.test(dupErr) &&
  !/\/tmp\/tu\d+\.o/.test(dupErr),
  dupErr.slice(0, 220));

// Multiple files example: clicking Run on main.cpp alone shows the updated "Run all" hint.
await selectExample('Multiple files');
await page.click('#run');
await waitFor(/Compilation failed/i);
const missingErr = await errors();
check('missing symbol error shows demangled names and updated Run all hint',
  /drawFlower\(\).*petals\(\) aren't defined in main\.cpp/.test(missingErr) &&
  /It looks like you have other \.cpp files open and closed\. Try "Run all" after opening all the required files\./.test(missingErr),
  missingErr.slice(0, 220));

// Clicking Run all runs Multiple files cleanly.
await page.click('#run-all');
await waitFinished();
check('Run all compiles and runs multi-file program',
  /flower\(\) returned 16/.test(await stdout()) && !(await errors()).trim());

/* 26. Collapsible user guide drawer & persistent first-visit banner. */
console.log('\nUser guide drawer & first-visit banner');
check('first-visit banner stays hidden after previous dismissal and reloads',
  !(await page.locator('#first-visit-banner').isVisible()));
check('help drawer starts closed', !(await page.locator('#help-drawer').isVisible()));
await page.click('#toggle-help');
check('clicking ? opens user guide drawer', await page.locator('#help-drawer').isVisible());
check('user guide renders all 6 collapsible sections',
  (await page.locator('#help-drawer details.help-section').count()) === 6);
check('quick start square snippet is shown',
  /turtleSim\("Square"/.test(await page.locator('#help-square-code').textContent() || ''));
await page.waitForFunction(() => {
  const img = document.querySelector('#help-drawer .help-figure img');
  return img && img.complete && img.naturalWidth > 0;
});
check('quick start screenshot loads cleanly', true);

await page.locator('#help-drawer .help-figure img').first().click();
check('clicking a guide screenshot opens lightbox', await page.locator('#help-lightbox[open]').count() === 1);
await page.click('#help-lightbox-close');
check('closing lightbox hides it while keeping drawer open',
  (await page.locator('#help-lightbox[open]').count()) === 0 &&
  await page.locator('#help-drawer').isVisible());

const helpBefore = await page.locator('#help-drawer').boundingBox();
await dragHandle('#help-splitter', -120, 0);
const helpAfter = await page.locator('#help-drawer').boundingBox();
check('help drawer splitter resizes width',
  helpAfter.width > helpBefore.width + 90,
  `${helpBefore.width} -> ${helpAfter.width}`);
await page.dblclick('#help-splitter');
const helpReset = await page.locator('#help-drawer').boundingBox();
check('double-clicking help splitter resets width',
  Math.abs(helpReset.width - helpBefore.width) < 3,
  `${helpReset.width}`);

await page.keyboard.press('Escape');
check('pressing Escape collapses user guide drawer', !(await page.locator('#help-drawer').isVisible()));

// Legacy simplecpp.projects migration on first load.
console.log('\nLegacy projects migration');
await page.evaluate(() => {
  localStorage.removeItem('simplecpp.workspace');
  localStorage.setItem('simplecpp.projects', JSON.stringify({
    format: 'simplecpp-projects',
    version: 1,
    projects: [
      {
        name: 'Legacy One',
        activeFile: 'main.cpp',
        files: [{ name: 'main.cpp', content: '#include <simplecpp>\nint main(){ cout << "migrated ok" << endl; return 0; }\n' }],
      },
    ],
  }));
});
await page.reload({ waitUntil: 'load' });
await page.waitForTimeout(1500);
await page.waitForSelector('#editor .cm-content', { timeout: 30000 });
check('legacy saved project migrates into left sidebar',
  (await page.locator('.tree-row[data-path="Legacy One.cpp"]').count()) === 1);
await page.locator('.tree-row[data-path="Legacy One.cpp"]').click();
await waitFor(/Opened Legacy One\.cpp/);
await page.click('#run');
await waitFinished();
check('migrated file compiles and runs',
  /migrated ok/.test(await stdout()) && !(await errors()).trim(),
  JSON.stringify((await stdout()).slice(-80)));

check('no uncaught browser errors', consoleErrors.length === 0, JSON.stringify(consoleErrors.slice(0, 3)));

console.log('\n' + (failures.length ? 'BROWSER TEST FAIL: ' + failures.join(', ') : 'BROWSER TEST PASS'));
await browser.close();
process.exit(failures.length ? 1 : 0);

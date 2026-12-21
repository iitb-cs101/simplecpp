// Automatically captures cropped Retina screenshots of the running app into
// public/help/ for the in-app User Guide. Run `npm run build` first if you want
// the preview server to reflect your latest edits.
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium, firefox } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'help');
const port = 4191;
const base = `http://127.0.0.1:${port}/`;

const SQUARE_CODE = `#include <simplecpp>

int main() {
    turtleSim("Square", 400, 400);
    repeat(4) {
        forward(120);
        right(90);
    }
    cout << "Square drawn!" << endl;
    getClick();
    return 0;
}
`;

const PROMPT_CODE = `#include <simplecpp>

int main() {
    for (int i = 1; i <= 3; i++) {
        cout << "Enter value for " << i << ": ";
        int x;
        cin >> x;
    }
    return 0;
}
`;

await mkdir(outDir, { recursive: true });

const viteBin = join(root, 'node_modules', '.bin', 'vite');
const server = spawn(viteBin, ['preview', '--port', String(port), '--host', '127.0.0.1'], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', d => { serverLog += d; });
server.stderr.on('data', d => { serverLog += d; });

async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(base);
      if (r.ok) return true;
    } catch {}
    if (server.exitCode !== null) break;
    await delay(100);
  }
  return false;
}

let browser;
try {
  if (!await waitForServer()) throw new Error('Preview server did not start:\n' + serverLog);

  try {
    browser = await firefox.launch({ headless: true });
  } catch {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  }
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 });

  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(1000);
  await page.waitForSelector('#editor .cm-content', { timeout: 30000 });

  // Seed clean preferences (skip first-visit banner) and a realistic workspace.
  await page.evaluate(({ square, promptCode }) => {
    localStorage.setItem('simplecpp.prefs', JSON.stringify({
      theme: 'dark', fontSize: 13, wordWrap: false, seenHint: true,
    }));
    localStorage.setItem('simplecpp.workspace', JSON.stringify({
      format: 'simplecpp-workspace',
      version: 1,
      nodes: [
        { id: 'f_assign', type: 'folder', name: 'Assignments', parentId: null },
        { id: 'f_lab1', type: 'folder', name: 'Lab 1', parentId: 'f_assign' },
        { id: 'f_lab2', type: 'folder', name: 'Lab 2', parentId: 'f_assign' },
        { id: 'n_sq', type: 'file', name: 'square.cpp', parentId: 'f_lab1', content: square },
        { id: 'n_pr', type: 'file', name: 'inputs.cpp', parentId: 'f_lab1', content: promptCode },
        { id: 'n_m', type: 'file', name: 'main.cpp', parentId: 'f_lab2', content: '#include <simplecpp>\n#include "shapes.h"\nint main() { return 0; }\n' },
        { id: 'n_h', type: 'file', name: 'shapes.h', parentId: 'f_lab2', content: '#pragma once\nvoid draw();\n' },
        { id: 'n_s', type: 'file', name: 'shapes.cpp', parentId: 'f_lab2', content: '#include "shapes.h"\nvoid draw() {}\n' },
        { id: 'n_hi', type: 'file', name: 'hello.cpp', parentId: null, content: '#include <simplecpp>\nint main() { cout << "Hi!" << endl; return 0; }\n' },
      ],
      expanded: ['f_assign', 'f_lab1'],
    }));
  }, { square: SQUARE_CODE, promptCode: PROMPT_CODE });

  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(1000);
  await page.waitForSelector('.tree-row[data-path="Assignments/Lab 1/square.cpp"]', { timeout: 30000 });

  // Open square.cpp
  await page.locator('.tree-row[data-path="Assignments/Lab 1/square.cpp"]').click();
  await page.waitForSelector('.tree-row[data-path="Assignments/Lab 1/square.cpp"].active-file');

  // 1. Saved files sidebar (including top-left toggle icon)
  const sidebarBox = await page.locator('#sidebar-pane').boundingBox();
  await page.screenshot({
    path: join(outDir, 'saved-files.png'),
    clip: { x: 0, y: 0, width: Math.ceil(sidebarBox.width + 6), height: 420 },
  });
  console.log('Captured saved-files.png');

  // 2. Import / Export footer with Export menu open
  await page.click('#sidebar-export-btn');
  await page.waitForSelector('#export-menu:not([hidden])');
  await page.screenshot({
    path: join(outDir, 'import-export.png'),
    clip: { x: 0, y: 580, width: Math.ceil(sidebarBox.width + 18), height: 150 },
  });
  await page.keyboard.press('Escape');
  console.log('Captured import-export.png');

  // 3. Editor toolbar (in top bar) + file tabs below it
  const toolsBox = await page.locator('.topbar .editor-tools').boundingBox();
  const editorHead = await page.locator('#editor-pane .pane-head').boundingBox();
  const clipX = Math.max(0, Math.min(toolsBox.x - 10, editorHead.x));
  const clipRight = toolsBox.x + toolsBox.width + 12;
  await page.screenshot({
    path: join(outDir, 'editor-toolbar.png'),
    clip: { x: clipX, y: 0, width: clipRight - clipX, height: 145 },
  });
  console.log('Captured editor-toolbar.png');

  // 4. Run vs Run all buttons in top bar
  const actionsBox = await page.locator('.topbar .actions').boundingBox();
  await page.screenshot({
    path: join(outDir, 'run-buttons.png'),
    clip: { x: Math.max(0, actionsBox.x - 10), y: 0, width: actionsBox.width + 20, height: 52 },
  });
  console.log('Captured run-buttons.png');

  // 5. Quick start: run square.cpp and capture editor + drawn square
  await page.click('#run');
  await page.waitForFunction(() => /Square drawn!/.test(document.getElementById('term-log').textContent),
    null, { timeout: 90000 });
  await page.waitForTimeout(300);
  const wsBox = await page.locator('#workspace-area').boundingBox();
  await page.screenshot({
    path: join(outDir, 'quickstart-square.png'),
    clip: { x: wsBox.x, y: wsBox.y, width: wsBox.width, height: Math.min(wsBox.height, 600) },
  });
  await page.click('#stop');
  console.log('Captured quickstart-square.png');

  // 6. Terminal & input bar
  await page.locator('.tree-row[data-path="Assignments/Lab 1/inputs.cpp"]').click();
  await page.waitForSelector('.tree-row[data-path="Assignments/Lab 1/inputs.cpp"].active-file');
  await page.click('#run');
  await page.waitForFunction(() => /Enter value for 1:/.test(document.getElementById('term-log').textContent),
    null, { timeout: 90000 });
  await page.fill('#term-input', '34');
  await page.press('#term-input', 'Enter');
  await page.waitForFunction(() => /Enter value for 2:/.test(document.getElementById('term-log').textContent),
    null, { timeout: 30000 });
  await page.fill('#term-input', '56');
  await page.press('#term-input', 'Enter');
  await page.waitForFunction(() => /Enter value for 3:/.test(document.getElementById('term-log').textContent),
    null, { timeout: 30000 });
  await page.fill('#term-input', '78');
  await page.locator('#term-input').focus();
  // Unfold Graphics briefly so the terminal crop stays compact without excess empty space.
  if (await page.locator('#output-pane.graphics-collapsed').count()) {
    await page.click('#toggle-graphics');
  }
  await page.waitForTimeout(150);
  const consoleBox = await page.locator('#console-area').boundingBox();
  await page.screenshot({
    path: join(outDir, 'terminal-input.png'),
    clip: { x: consoleBox.x, y: consoleBox.y - 6, width: consoleBox.width, height: consoleBox.height + 6 },
  });
  await page.click('#stop');
  console.log('Captured terminal-input.png');

  console.log('All help screenshots captured in public/help/');
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

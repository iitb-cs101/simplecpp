// In-app User Guide rendered inside the collapsible right-side drawer.
// Screenshots live in public/help/ and can be regenerated with `npm run docs:screenshots`.

export const SQUARE_SNIPPET = `#include <simplecpp>

main_program {
    turtleSim();
    repeat(4) {
        forward(100);
        right(90);
    }
    cout << "Square drawn!" << endl;
    getClick();
}
`;

export function renderHelpGuide(container, { onCopy, onZoom }) {
  container.innerHTML = `
    <details class="help-section" open>
      <summary>1. Quick start — draw a square</summary>
      <div class="help-body">
        <p>Start with a blank file (or pick any starter from <strong>Examples</strong> in the top bar) and type this <code>simplecpp</code> program:</p>
        <div class="help-code-wrap">
          <pre class="help-code" id="help-square-code"></pre>
          <button type="button" class="help-copy-btn" id="help-copy-square">Copy</button>
        </div>
        <ol>
          <li>Click <strong>▶ Run</strong> (or press <kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>Enter</kbd>).</li>
          <li>Watch the square appear in the <strong>Graphics</strong> panel on the top right and <code>Square drawn!</code> in the <strong>Terminal</strong> below it.</li>
          <li>Click once on the canvas when finished (or click <strong>■ Stop</strong> to end early).</li>
        </ol>
        <figure class="help-figure">
          <img src="./help/quickstart-square.png" alt="Square program running with graphics output" loading="lazy" />
          <figcaption>Click any screenshot to enlarge. The square draws on the right canvas while text prints below.</figcaption>
        </figure>
      </div>
    </details>

    <details class="help-section">
      <summary>2. Saved files &amp; folders</summary>
      <div class="help-body">
        <p>The <strong>Saved Files</strong> panel on the left holds your <code>.cpp</code>/<code>.h</code> files inside folders and nested sub-folders. The panel is <strong>collapsible</strong> (click the sidebar toggle icon at the top-left of the page) and <strong>resizable</strong> (drag its right border).</p>
        <ul>
          <li><strong>Create:</strong> Use the <em>New file</em> and <em>New folder</em> icons in the sidebar header (or on any folder row for nested sub-folders).</li>
          <li><strong>Single-click</strong> a file to close the currently open file(s) and load it.</li>
          <li><strong>Double-click</strong> a file to open it in a <strong>new tab</strong> alongside open files (if it is already open, nothing changes).</li>
          <li><strong>More actions:</strong> Hover a file or folder and click <code>⋯</code> (or right-click) to rename, duplicate, move, download, delete, or open all files in a folder.</li>
          <li><strong>Organize large lists:</strong> Drag and drop items between folders, type in <em>Filter saved files…</em>, or click <em>Collapse all folders</em> in the sidebar header.</li>
        </ul>
        <figure class="help-figure">
          <img src="./help/saved-files.png" alt="Saved Files sidebar with nested folders" loading="lazy" />
          <figcaption>Saved Files panel with nested folders, search filter, and collapse-all button.</figcaption>
        </figure>
      </div>
    </details>

    <details class="help-section">
      <summary>3. Saving, import &amp; export (backup)</summary>
      <div class="help-body">
        <div class="help-note">
          Saved files live in your browser's memory (local storage). Clearing browser data deletes all saved files—export backups regularly!
        </div>
        <ul>
          <li><strong>Unsaved indicator:</strong> Modified files (both saved files and built-in examples) show an amber dot on the tab and sidebar row, and highlight the <strong>Save</strong> button.</li>
          <li><strong>Save vs. Save As:</strong> Press <kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>S</kbd> (or click Save) to update in place. Use <strong>Save as…</strong> (<kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>Shift</kbd> + <kbd>S</kbd>) or <strong>Duplicate</strong> from <code>⋯</code> to create a copy without changing the original.</li>
          <li><strong>Closing or refreshing:</strong> Switching files, closing a dirty tab, or pressing <kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>R</kbd> / <kbd>F5</kbd> prompts you to <strong>Save</strong>, <strong>Discard</strong>, or <strong>Cancel</strong>.</li>
          <li><strong>Export (bottom of sidebar):</strong> Download all files as <code>.zip</code>, pick specific files/folders to bundle, or download a single folder as <code>.zip</code> from its <code>⋯</code> menu.</li>
          <li><strong>Import (bottom of sidebar):</strong> Upload single/multiple files, an entire folder hierarchy, or a <code>.zip</code> backup—or drag and drop them directly from disk. System/binary files (like <code>.DS_Store</code>, <code>.o</code>, <code>.out</code>) are skipped automatically, and duplicate names ask whether to <strong>Create copy</strong> or <strong>Overwrite</strong>.</li>
        </ul>
        <figure class="help-figure">
          <img src="./help/import-export.png" alt="Import and Export controls at bottom of sidebar" loading="lazy" />
          <figcaption>Use Import and Export at the bottom of the sidebar to back up or restore your work.</figcaption>
        </figure>
      </div>
    </details>

    <details class="help-section">
      <summary>4. Editor &amp; layout</summary>
      <div class="help-body">
        <ul>
          <li><strong>Toolbar icons (top bar):</strong> Find &amp; replace, Word wrap, Font size (<code>A−</code> / <code>A+</code>), <strong>Format</strong> (4-space indentation, matching <kbd>Tab</kbd>), Save, Save as, and Download active file.</li>
          <li><strong>File tabs:</strong> Each tab shows a file-type icon and its folder path. Click <code>×</code> (or middle-click) to close a tab, or right-click a tab for <em>Close others</em>, <em>Close all</em>, and <em>Reveal in Saved Files</em>.</li>
          <li><strong>Cursor, build settings &amp; theme:</strong> The editor footer shows <code>Ln, Col</code> and <code>Spaces: 4</code>. Use the wrench icon in the top-right bar for <strong>Build mode</strong> (Fast/Quality) and <strong>Sanitize</strong>, and the sun/moon icon to switch dark/light themes.</li>
          <li><strong>Resize panels:</strong> Drag the border between any two panes (sidebar, editor, graphics, terminal, or terminal input). Double-click a border to reset its size.</li>
        </ul>
        <table class="help-shortcuts" aria-label="Keyboard shortcuts">
          <tr><td><kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>Enter</kbd></td><td>Run current file</td></tr>
          <tr><td><kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>S</kbd></td><td>Save file</td></tr>
          <tr><td><kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>Shift</kbd> + <kbd>S</kbd></td><td>Save file as…</td></tr>
          <tr><td><kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>F</kbd></td><td>Find &amp; replace</td></tr>
          <tr><td><kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>Shift</kbd> + <kbd>F</kbd></td><td>Format code (4 spaces)</td></tr>
          <tr><td><kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>+</kbd> / <kbd>−</kbd> / <kbd>0</kbd></td><td>Font size up / down / reset</td></tr>
          <tr><td><kbd>Tab</kbd> / <kbd>Shift</kbd> + <kbd>Tab</kbd></td><td>Indent / outdent (4 spaces)</td></tr>
        </table>
        <figure class="help-figure">
          <img src="./help/editor-toolbar.png" alt="Editor toolbar buttons" loading="lazy" />
          <figcaption>Top-bar controls for search, wrapping, font size, formatting, and saving above the file tabs.</figcaption>
        </figure>
      </div>
    </details>

    <details class="help-section">
      <summary>5. Run vs. Run all</summary>
      <div class="help-body">
        <ul>
          <li><strong>▶ Run</strong> compiles and runs <em>only the current opened <code>.cpp</code> file</em> (plus any included <code>.h</code> headers). Use this for single-file assignments—even when you have another file open just for reference.</li>
          <li><strong>▶▶ Run all</strong> compiles and links <em>all opened files</em> together. Use this for multi-file programs (like <code>main.cpp</code> + <code>shapes.cpp</code> + <code>shapes.h</code>).</li>
          <li><strong>Helpful errors:</strong> If two open tabs both define <code>main()</code> when clicking <strong>Run all</strong>, or if a function is defined in another <code>.cpp</code> file when clicking <strong>Run</strong>, the <strong>Errors</strong> tab explains what to close or run in plain language.</li>
        </ul>
        <figure class="help-figure">
          <img src="./help/run-buttons.png" alt="Run and Run all buttons in the top bar" loading="lazy" />
          <figcaption>Use Run for the active file and Run all when compiling multiple .cpp files together.</figcaption>
        </figure>
      </div>
    </details>

    <details class="help-section">
      <summary>6. Terminal, input &amp; graphics</summary>
      <div class="help-body">
        <ul>
          <li><strong>Entering input:</strong> Type or paste into the <strong>INPUT</strong> bar at the bottom of the terminal and press <kbd>Enter</kbd> (or click <code>↵</code>). Press <kbd>Shift</kbd> + <kbd>Enter</kbd> to insert a newline, or paste a full multi-line test case before clicking <strong>Run</strong>.</li>
          <li><strong>Resize the input bar:</strong> Drag the horizontal border right above the <strong>INPUT</strong> bar upward to make more room for large test cases; double-click the border to reset it.</li>
          <li><strong>Quick focus:</strong> Clicking anywhere inside the terminal output focuses the <strong>INPUT</strong> bar automatically.</li>
          <li><strong>Copy &amp; clear output:</strong> Use the copy and clear buttons in the Terminal header to copy output or clear the console.</li>
          <li><strong>Collapsible Graphics &amp; PNG export:</strong> Click <strong>▾ Graphics</strong> to fold/unfold the canvas manually—console-only programs fold it automatically to maximize the terminal, and graphics programs unfold it automatically. Click the camera icon in the Graphics header to save the drawing as a <code>.png</code>.</li>
          <li><strong>Graphics interaction:</strong> Click the canvas for <code>getClick()</code>. While a program is running, hover over the canvas to send plain keypresses directly to the program instead of the input box.</li>
        </ul>
        <figure class="help-figure">
          <img src="./help/terminal-input.png" alt="Terminal output with bottom INPUT bar" loading="lazy" />
          <figcaption>Terminal output with echoed input and the resizable bottom INPUT bar.</figcaption>
        </figure>
      </div>
    </details>
  `;

  const codeEl = container.querySelector('#help-square-code');
  if (codeEl) codeEl.textContent = SQUARE_SNIPPET.trimEnd();

  const copyBtn = container.querySelector('#help-copy-square');
  if (copyBtn) {
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(SQUARE_SNIPPET);
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1400);
        if (onCopy) onCopy();
      } catch {
        copyBtn.textContent = 'Select & copy';
      }
    };
  }

  for (const img of container.querySelectorAll('.help-figure img')) {
    img.onclick = () => {
      const caption = img.closest('figure')?.querySelector('figcaption')?.textContent || '';
      if (onZoom) onZoom(img.src, img.alt, caption);
    };
  }
}

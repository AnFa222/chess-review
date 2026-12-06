// One-off: adapts the copied desktop page to the web. Kept for reference.
const fs = require('fs');
const NL = String.fromCharCode(10);
function edit(f, pairs) {
  let s = fs.readFileSync(f, 'utf8').split(String.fromCharCode(13, 10)).join(NL);
  for (const [a, b] of pairs) {
    const x = a.split('~').join(NL), y = b.split('~').join(NL);
    if (s.split(x).length !== 2) throw new Error(f + ': ' + a.slice(0, 60));
    s = s.replace(x, () => y);
  }
  fs.writeFileSync(f, s);
}
edit('ui/index.html', [
  ['<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; style-src \'self\' \'unsafe-inline\'">',
   '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\' \'wasm-unsafe-eval\'; style-src \'self\' \'unsafe-inline\'; worker-src \'self\'; connect-src \'self\' https://lichess.org https://api.chess.com; img-src \'self\' data:">~  <meta name="viewport" content="width=device-width, initial-scale=1">'],
  ['<button id="btnEngine" title="Use your own native Stockfish for more speed and strength">Engine…</button>', '<button id="btnEngine" title="Choose the analysis engine">Engine…</button>'],
  ['  <script src="board.js"></script>', `  <dialog id="engineDialog">~    <h2>Analysis engine</h2>~    <p class="hint">Everything runs on your own device. Nothing about your games is sent anywhere.</p>~    <label class="choice"><input type="radio" name="engine" value="fast"> <b>Fast</b>: small download (about 2 MB). Scores are less exact than the desktop app's.</label>~    <label class="choice"><input type="radio" name="engine" value="strong"> <b>Strong</b>: downloads about 99 MB the first time, then should be kept by your browser. Matches the desktop app.</label>~    <progress id="engineProgress" hidden></progress>~    <div id="engineError" class="error"></div>~    <div class="row end"><button id="engineCancel">Cancel</button><button id="engineSave" class="primary">Use this engine</button></div>~  </dialog>~~  <footer>~    <span>Chess Review runs Stockfish in your browser.</span>~    <a id="sourceLink" href="NOTICE.txt">Licences</a>~    <a id="sourceCode" href="NOTICE.txt" hidden>Source code</a>~  </footer>~~  <script src="review.js"></script>~  <script src="board.js"></script>`],
]);
edit('ui/app.js', [
  ["$('btnEngine').onclick = async () => {~  try {~    const chosen = await window.api.chooseEngine();~    if (chosen) setStatus(`Now using ${chosen.name}.`);~    else { await window.api.resetEngine(); setStatus('Using the bundled Stockfish.'); }~  } catch (e) {~    setStatus(`That file did not work as a UCI engine: ${e.message}`, true);~  }~};",
   "function showEngine() {~  $('btnEngine').textContent = `Engine: ${window.api.engine().kind === 'strong' ? 'Strong' : 'Fast'}`;~}~$('btnEngine').onclick = () => {~  $('engineError').textContent = '';~  $('engineProgress').hidden = true;~  document.querySelector(`input[name=engine][value=${window.api.engine().kind}]`).checked = true;~  $('engineDialog').showModal();~};~$('engineCancel').onclick = () => $('engineDialog').close();~$('engineSave').onclick = async () => {~  const kind = document.querySelector('input[name=engine]:checked').value;~  if (kind === window.api.engine().kind) return $('engineDialog').close();~  $('engineSave').disabled = true;~  $('engineProgress').hidden = false;~  $('engineProgress').removeAttribute('value');~  try {~    const chosen = await window.api.setEngine(kind, (done, total) => {~      if (total) { $('engineProgress').max = total; $('engineProgress').value = done; }~    });~    $('engineDialog').close();~    setStatus(`Now using ${chosen.label}.`);~    showEngine();~  } catch (e) {~    $('engineError').textContent = e.message;~  } finally {~    $('engineSave').disabled = false;~    $('engineProgress').hidden = true;~  }~};~showEngine();~~// Where the source code lives, when the site is on GitHub Pages.~{~  const match = location.hostname.match(/^([^.]+)[.]github[.]io$/);~  const repo = location.pathname.split('/')[1];~  if (match && repo) {~    $('sourceCode').href = `https://github.com/${match[1]}/${repo}`;~    $('sourceCode').hidden = false;~  }~}"],
]);
let css = fs.readFileSync('ui/styles.css', 'utf8');
css += NL + 'footer { display: flex; gap: 16px; justify-content: center; padding: 8px; font-size: 12px; color: #989795; }' + NL + 'footer a { color: #b3b3b0; }' + NL + '.choice { display: block; margin: 10px 0; line-height: 1.4; }' + NL + '#engineDialog { max-width: 460px; }' + NL;
fs.writeFileSync('ui/styles.css', css);

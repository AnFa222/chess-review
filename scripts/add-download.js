// One-off: adds the "Desktop app" button to the copied page. Kept for reference.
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
  ["connect-src 'self' https://lichess.org https://api.chess.com;", "connect-src 'self' https://lichess.org https://api.chess.com https://api.github.com;"],
  ['      <button id="btnExport" disabled>Export PGN</button>', '      <button id="btnExport" disabled>Export PGN</button>~      <a id="btnDesktop" class="button" href="#" target="_blank" rel="noopener" hidden>⬇ Desktop app</a>'],
]);
edit('ui/app.js', [
  ['// Where the source code lives, when the site is on GitHub Pages.~{~  const match = location.hostname.match(/^([^.]+)[.]github[.]io$/);~  const repo = location.pathname.split(\'/\')[1];~  if (match && repo) {~    $(\'sourceCode\').href = `https://github.com/${match[1]}/${repo}`;~    $(\'sourceCode\').hidden = false;~  }~}',
   `// Where the source code and the desktop app live, when the site is on GitHub Pages.~// ?repo=owner/name points the links elsewhere, for trying it out.~const repoName = (() => {~  const given = new URLSearchParams(location.search).get('repo');~  if (/^[\w.-]+\/[\w.-]+$/.test(given || '')) return given;~  const match = location.hostname.match(/^([^.]+)[.]github[.]io$/);~  const repo = location.pathname.split('/')[1];~  return match && repo ? \`\${match[1]}/\${repo}\` : null;~})();~if (repoName) {~  $('sourceCode').href = \`https://github.com/\${repoName}\`;~  $('sourceCode').hidden = false;~  $('btnDesktop').href = \`https://github.com/\${repoName}/releases/latest\`;~  $('btnDesktop').hidden = false;~  // Go straight to the Windows installer when a release has one.~  fetch(\`https://api.github.com/repos/\${repoName}/releases/latest\`, { headers: { Accept: 'application/vnd.github+json' } })~    .then((r) => (r.ok ? r.json() : null))~    .then((release) => {~      const asset = release && (release.assets || []).find((a) => /setup.*[.]exe$/i.test(a.name)) || (release && (release.assets || []).find((a) => /[.]exe$/i.test(a.name)));~      if (!asset) return;~      $('btnDesktop').href = asset.browser_download_url;~      $('btnDesktop').title = \`Windows app, \${release.tag_name}, \${Math.round(asset.size / 1e6)} MB. Windows may warn that it is from an unknown publisher.\`;~      $('btnDesktop').removeAttribute('target');~    })~    .catch(() => {}); // the link to the releases page stays~}`],
]);
fs.appendFileSync('ui/styles.css', NL + 'a.button { display: inline-block; padding: 6px 12px; border-radius: 6px; background: var(--panel-2, #3d3a37); color: inherit; text-decoration: none; font: inherit; line-height: 1.2; }' + NL + 'a.button:hover { filter: brightness(1.15); }' + NL + 'a.button[hidden] { display: none; }' + NL);

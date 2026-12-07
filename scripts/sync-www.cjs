/* Copies the shared web app (root) into www/ (Capacitor webDir). Run `npm run sync:android` to also refresh android/app/src/main/assets/public. */
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..'), www = path.join(root, 'www');
const files = ['index.html', 'super-admin.html'], dirs = ['css', 'js', 'download'];
fs.mkdirSync(www, { recursive: true });
function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);   // never deletes extra files already in www/
  }
}
for (const f of files) fs.copyFileSync(path.join(root, f), path.join(www, f));
for (const d of dirs) copyDir(path.join(root, d), path.join(www, d));
console.log('www/ synchronised with the root web app.');

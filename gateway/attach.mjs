// Putting one of the owner's documents into a website's upload box (vault attach), without an agent ever getting it.
// The agent names a document and points at the upload box, or at the button that opens the file picker. The gateway
// opens the sealed files itself, hands them to its own browser, and tells the agent only that it was done.
// Only on a site the owner allowed for that document (vault docs allow), in the page itself (never a frame), in a tab
// of the vault's own. The plain files sit in a folder only the vault account can open, for ten minutes at most: the
// browser reads a file when the form is sent, not when it is chosen.
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { originOf } from './fill.mjs';

const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/webp': 'webp', 'image/tiff': 'tiff', 'image/gif': 'gif' };
export const KEEP_MS = Number(process.env.VAULT_ATTACH_KEEP_MS) || 10 * 60e3;
const PICKER_MS = Number(process.env.VAULT_ATTACH_PICKER_MS) || 4000;   // how long a pressed button gets to open the file picker
// The site sees a plain file name made from the document's name, never the one the owner's scan had.
const slug = name => String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'document';

// Where a node sits: the frame and the address of the document it belongs to. null if it is not on the page.
async function whereIs(tab, backendNodeId) {
  const mainFrame = await tab.mainFrameId();
  const { root } = await tab.send('DOM.getDocument', { depth: -1, pierce: true });
  let found = null;
  const walk = (n, frameId, docUrl) => {
    if (found) return;
    if (n.nodeName === '#document' && n.documentURL) docUrl = n.documentURL;
    if (n.backendNodeId === backendNodeId) {
      const a = {}; const l = n.attributes || []; for (let i = 0; i < l.length; i += 2) a[l[i].toLowerCase()] = l[i + 1];
      found = { frameId, docUrl, name: n.nodeName, attrs: a, main: frameId === mainFrame }; return;
    }
    for (const c of n.children || []) walk(c, frameId, docUrl);
    for (const c of n.shadowRoots || []) walk(c, frameId, docUrl);
    if (n.contentDocument) walk(n.contentDocument, n.frameId || frameId, n.contentDocument.documentURL);
  };
  walk(root, mainFrame, root.documentURL);
  return found;
}
const isFileBox = w => !!w && w.name === 'INPUT' && (w.attrs.type || '').toLowerCase() === 'file';

// The upload boxes of the page itself, for vault see: the agent is told which refs take a document.
export async function uploadBoxes(tab) {
  const mainFrame = await tab.mainFrameId();
  const { root } = await tab.send('DOM.getDocument', { depth: -1, pierce: true });
  const ids = [];
  const walk = (n, frameId) => {
    if (n.nodeName === 'INPUT' && frameId === mainFrame) { const l = n.attributes || []; for (let i = 0; i < l.length; i += 2) if (l[i].toLowerCase() === 'type' && l[i + 1].toLowerCase() === 'file') ids.push(n.backendNodeId); }
    for (const c of n.children || []) walk(c, frameId);
    for (const c of n.shadowRoots || []) walk(c, frameId);
    if (n.contentDocument) walk(n.contentDocument, n.frameId || frameId);
  };
  walk(root, mainFrame);
  return ids;
}

export class Attach {
  constructor({ dir }) {
    this.dir = join(dir, 'attach'); this.held = new Map();   // folder -> { tab, timer }
    rmSync(this.dir, { recursive: true, force: true });       // plain files left by a gateway that was cut off
    mkdirSync(this.dir, { recursive: true, mode: 0o700 }); chmodSync(this.dir, 0o700);
  }

  drop(folder) { const h = this.held.get(folder); if (h) clearTimeout(h.timer); this.held.delete(folder); rmSync(folder, { recursive: true, force: true }); }
  dropTab(id) { for (const [f, h] of [...this.held]) if (h.tab === id) this.drop(f); }
  dropAll() { for (const f of [...this.held.keys()]) this.drop(f); try { for (const f of readdirSync(this.dir)) rmSync(join(this.dir, f), { recursive: true, force: true }); } catch {} }

  // files: [{ type, data }] already opened by the gateway, in the order the owner saved them.
  async put(tab, ref, { name, files, origin }) {
    const here = async () => originOf(await tab.url()) === origin;
    let target = null, many = false, clicked = false;
    const at = await whereIs(tab, ref);
    if (!at) return { result: 'not_upload', why: 'no such ref on this page: run vault see again and use a ref from it' };
    if (isFileBox(at)) {
      if (!at.main || originOf(at.docUrl) !== origin) return { result: 'not_upload', why: 'that upload box sits in a frame inside the page, which may belong to someone else. The vault only fills an upload box of the page itself' };
      target = ref; many = 'multiple' in at.attrs;
    } else {
      // Not a file box: press it, as a person would, and take the file picker it opens. Nothing is shown on any screen.
      await tab.send('Page.setInterceptFileChooserDialog', { enabled: true });
      try {
        const opened = tab.b.waitFor(m => m.sessionId === tab.sessionId && m.method === 'Page.fileChooserOpened', PICKER_MS).catch(() => null);
        await tab.click(ref); clicked = true;
        const ev = await opened;
        if (!ev) return { result: 'not_upload', why: 'pressing that did not open a file picker. Give the ref of the upload box itself (vault see marks them), or of the button that opens the picker' };
        const box = await whereIs(tab, ev.params.backendNodeId);
        if (!isFileBox(box) || !box.main || originOf(box.docUrl) !== origin) return { result: 'not_upload', why: 'the file picker was opened from a frame inside the page, which may belong to someone else. The vault only fills an upload box of the page itself' };
        target = ev.params.backendNodeId; many = ev.params.mode === 'selectMultiple';
      } finally { await tab.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {}); }
    }
    if (!many && files.length > 1) return { result: 'too_many', pages: files.length, clicked: clicked || undefined, why: `this box takes one file and "${name}" has ${files.length}: say which with page=1 to page=${files.length}` };
    if (!await here()) return { result: 'moved', why: 'the page went to another site meanwhile, so nothing was attached' };
    const folder = join(this.dir, randomBytes(12).toString('hex')); mkdirSync(folder, { mode: 0o700 });
    const paths = files.map((f, i) => { const p = join(folder, `${slug(name)}${files.length > 1 || f.page > 1 ? '-' + f.page : ''}.${EXT[f.type] || 'bin'}`); writeFileSync(p, f.data, { mode: 0o600 }); return p; });
    const timer = setTimeout(() => this.drop(folder), KEEP_MS); timer.unref?.();
    this.held.set(folder, { tab: tab.id, timer });
    try {
      // The box belongs to one page: if that page is gone by now, this fails and nothing is attached anywhere.
      await tab.send('DOM.setFileInputFiles', { files: paths, backendNodeId: target });
      if (!await here()) throw new Error('the page went to another site meanwhile');
    } catch (e) { this.drop(folder); return { result: 'failed', why: 'the browser did not take the file: ' + e.message }; }
    return { result: 'attached', document: name, files: files.length, kinds: files.map(f => EXT[f.type] || 'file'), origin, why: `the page now holds the file${files.length > 1 ? 's' : ''}: send the form within ${Math.round(KEEP_MS / 60e3)} minutes. You never get the file itself` };
  }
}

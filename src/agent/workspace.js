// A-204: the draft folder, owned by the agent service. The app never opens these files itself; it asks here.
import fs from "node:fs";
import path from "node:path";
import { FILE_LIMITS, listSite, pathProblem, safeFile } from "./files.js";

export class Workspace {
  constructor({ dir, previous }) {
    this.dir = dir;
    this.previous = previous; // copy from before the last run or removal, for "undo"
  }

  list() {
    return { ...listSite(this.dir), undo: fs.existsSync(this.previous) };
  }

  read(p) {
    const file = safeFile(this.dir, p);
    if (!file) throw new Error("no such file");
    if (fs.statSync(file).size > FILE_LIMITS.file) throw new Error("the file is too large");
    return fs.readFileSync(file).toString("base64");
  }

  put(p, base64) {
    const problem = pathProblem(p);
    if (problem) throw new Error(problem);
    const data = Buffer.from(String(base64 || ""), "base64");
    if (data.length > FILE_LIMITS.file) throw new Error("the file is larger than 8 MB");
    const now = listSite(this.dir);
    const old = now.files.find((f) => f.path === p);
    if (!old && now.files.length >= FILE_LIMITS.count) throw new Error("the draft has too many files");
    if (now.bytes - (old?.size || 0) + data.length > FILE_LIMITS.total) throw new Error("the draft is larger than 50 MB");
    const base = fs.realpathSync(this.dir);
    const target = path.join(base, p);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.realpathSync(path.dirname(target)) !== path.dirname(target)) throw new Error("invalid folder");
    fs.rmSync(target, { force: true }); // a link is replaced, not followed
    fs.writeFileSync(target, data, { flag: "wx", mode: 0o640 });
    this.forget();
  }

  /** Remove files. One "undo" brings all of them back. */
  remove(paths) {
    const files = [].concat(paths).map((p) => safeFile(this.dir, p));
    if (!files.length || files.includes(null)) throw new Error("no such file");
    this.remember();
    for (const f of new Set(files)) fs.rmSync(f);
  }

  clear() {
    for (const n of fs.readdirSync(this.dir)) fs.rmSync(path.join(this.dir, n), { recursive: true, force: true });
    this.forget();
  }

  /** Before a run or a removal: keep a copy. */
  remember() {
    this.forget();
    fs.cpSync(this.dir, this.previous, { recursive: true, verbatimSymlinks: true });
  }

  /** The draft was changed by hand: going back would lose that, so "undo" ends here. */
  forget() {
    fs.rmSync(this.previous, { recursive: true, force: true });
  }

  undo() {
    if (!fs.existsSync(this.previous)) throw new Error("nothing to undo");
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.renameSync(this.previous, this.dir);
  }
}

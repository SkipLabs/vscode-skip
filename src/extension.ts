import { execFile } from "child_process";
import * as vscode from "vscode";

const SKFMT_TIMEOUT_MS = 30_000;

// ---------------------------------------------------------------------------
// Formatting (skfmt)
// ---------------------------------------------------------------------------

function formatSkipFile(
  skfmtPath: string,
  fileName: string,
  fileContents: string,
  token: vscode.CancellationToken,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      skfmtPath,
      ["--assume-filename", fileName],
      {
        encoding: "utf8",
        maxBuffer: 10 * 1024 * 1024,
        timeout: SKFMT_TIMEOUT_MS,
        killSignal: "SIGKILL",
      },
      (error, stdout, stderr) => {
        cancelDisposable.dispose();
        if (error) {
          const message = stderr.trim() || error.message;
          reject(new Error(message));
          return;
        }
        resolve(stdout);
      },
    );

    const cancelDisposable = token.onCancellationRequested(() => {
      child.kill();
    });

    if (child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE when the process exits before consuming all stdin;
        // the execFile callback reports the exit error.
      });
      child.stdin.end(fileContents, "utf8");
    }
  });
}

const documentFormattingEditProvider: vscode.DocumentFormattingEditProvider = {
  async provideDocumentFormattingEdits(
    document: vscode.TextDocument,
    _options: vscode.FormattingOptions,
    token: vscode.CancellationToken,
  ): Promise<vscode.TextEdit[]> {
    if (token.isCancellationRequested) {
      return [];
    }
    const configured = vscode.workspace
      .getConfiguration("skip")
      .get<string>("skfmtPath", "skfmt")
      .trim();
    const skfmtPath = configured.length > 0 ? configured : "skfmt";
    const fullText = document.getText();
    const invalidRange = new vscode.Range(0, 0, document.lineCount, 0);
    const fullRange = document.validateRange(invalidRange);
    try {
      const newText = await formatSkipFile(
        skfmtPath,
        document.fileName,
        fullText,
        token,
      );
      if (token.isCancellationRequested) {
        return [];
      }
      return [vscode.TextEdit.replace(fullRange, newText)];
    } catch (error) {
      if (token.isCancellationRequested) {
        return [];
      }
      const info = error instanceof Error ? error.message : String(error);
      vscode.window.showErrorMessage(`Skip: cannot format.\n${info}`);
      return [];
    }
  },
};

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

function isInsideBraceBlock(
  text: string,
  startOffset: number,
  endOffset: number,
): boolean {
  let sawOpenBrace = false;
  let depth = 0;
  let i = startOffset;
  while (i < endOffset) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "/" && next === "/") {
      const nl = text.indexOf("\n", i + 2);
      i = nl === -1 ? endOffset : nl + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? endOffset : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < endOffset) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "{") {
      sawOpenBrace = true;
      depth++;
    } else if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0) {
          return false;
        }
      }
    }
    i++;
  }
  return sawOpenBrace && depth > 0;
}

function lineStartsOf(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      starts.push(i + 1);
    }
  }
  return starts;
}

function positionAtOffset(starts: number[], offset: number): vscode.Position {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? 0) <= offset) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return new vscode.Position(lo, offset - (starts[lo] ?? 0));
}

function rangeOf(starts: number[], start: number, end: number): vscode.Range {
  return new vscode.Range(
    positionAtOffset(starts, start),
    positionAtOffset(starts, end),
  );
}

/**
 * Replaces the contents of comments and string/template literals with spaces
 * (newlines are kept), so offsets and line numbers are preserved but regexes
 * never match inside comments or strings.
 */
function maskCommentsAndStrings(text: string): string {
  const out = text.split("");
  const n = text.length;
  const blank = (j: number): void => {
    if (j >= 0 && j < n && out[j] !== "\n") out[j] = " ";
  };
  let i = 0;
  let state: "code" | "line" | "block" | "dq" | "sq" | "tpl" = "code";
  let braceDepth = 0;
  const tplEntryDepths: number[] = [];
  while (i < n) {
    const c = text[i];
    const c2 = i + 1 < n ? text[i + 1] : "";
    if (state === "code") {
      if (c === "/" && c2 === "/") {
        blank(i);
        blank(i + 1);
        i += 2;
        state = "line";
        continue;
      }
      if (c === "/" && c2 === "*") {
        blank(i);
        blank(i + 1);
        i += 2;
        state = "block";
        continue;
      }
      if (c === '"') {
        blank(i);
        i++;
        state = "dq";
        continue;
      }
      if (c === "'") {
        blank(i);
        i++;
        state = "sq";
        continue;
      }
      if (c === "`") {
        blank(i);
        i++;
        state = "tpl";
        continue;
      }
      if (c === "{") {
        braceDepth++;
        i++;
        continue;
      }
      if (c === "}") {
        const top = tplEntryDepths[tplEntryDepths.length - 1];
        if (top !== undefined && braceDepth === top + 1) {
          tplEntryDepths.pop();
          braceDepth--;
          blank(i);
          state = "tpl";
          i++;
          continue;
        }
        braceDepth = Math.max(0, braceDepth - 1);
        i++;
        continue;
      }
      i++;
      continue;
    }
    if (state === "line") {
      if (c === "\n") {
        state = "code";
      } else {
        blank(i);
      }
      i++;
      continue;
    }
    if (state === "block") {
      if (c === "*" && c2 === "/") {
        blank(i);
        blank(i + 1);
        i += 2;
        state = "code";
      } else {
        blank(i);
        i++;
      }
      continue;
    }
    // dq / sq / tpl
    const quote = state === "dq" ? '"' : state === "sq" ? "'" : "`";
    if (c === "\\") {
      blank(i);
      blank(i + 1);
      i += 2;
      continue;
    }
    if (c === quote) {
      blank(i);
      i++;
      state = "code";
      continue;
    }
    if (state === "tpl" && c === "$" && c2 === "{") {
      blank(i);
      blank(i + 1);
      tplEntryDepths.push(braceDepth);
      braceDepth++;
      state = "code";
      i += 2;
      continue;
    }
    blank(i);
    i++;
  }
  return out.join("");
}

// ---------------------------------------------------------------------------
// Symbol index (cached per file; comments/strings masked out)
// ---------------------------------------------------------------------------

interface IndexedDecl {
  name: string;
  kind: string;
  offset: number;
}

interface FileIndex {
  text: string;
  starts: number[];
  declarations: Map<string, IndexedDecl[]>;
  orderedDecls: IndexedDecl[];
  occurrences: Map<string, number[]>;
}

// Declarations: `class|const|fun|module|trait|type Name`, pattern arms
// `| Name(`, plus `module alias Name = ...` and `fun memoized Name`.
const DECL_RE =
  /\b(?<kind>class|const|fun|module|trait|type)\s+\.?(?<name>[A-Za-z_]\w*)\b|\|\s*\.?(?<arm>[A-Za-z_]\w*)\s*\((?!.+->)/dg;
const ALIAS_RE = /\bmodule\s+alias\s+(?<name>[A-Za-z_]\w*)\b/dg;
const MEMOIZED_FUN_RE = /\bfun\s+memoized\s+(?<name>[A-Za-z_]\w*)\b/dg;
const WORD_RE = /\b[A-Za-z_]\w*\b/g;

function indexText(text: string): FileIndex {
  const masked = maskCommentsAndStrings(text);
  const starts = lineStartsOf(text);
  const declarations = new Map<string, IndexedDecl[]>();
  const orderedDecls: IndexedDecl[] = [];
  const pushDecl = (decl: IndexedDecl): void => {
    orderedDecls.push(decl);
    const arr = declarations.get(decl.name);
    if (arr) arr.push(decl);
    else declarations.set(decl.name, [decl]);
  };
  for (const m of masked.matchAll(DECL_RE)) {
    const groups = m.groups;
    const indices = m.indices?.groups;
    if (!groups || !indices) continue;
    const kind = groups["kind"] ?? "|";
    const name = groups["name"] ?? groups["arm"];
    const nameIdx = indices["name"] ?? indices["arm"];
    if (!name || !nameIdx) continue;
    // `module end;` and `module alias ...` are not declarations of "end"/"alias";
    // `fun memoized foo` declares "foo", not "memoized".
    if (kind === "module" && (name === "end" || name === "alias")) continue;
    if (kind === "fun" && name === "memoized") continue;
    pushDecl({ name, kind, offset: nameIdx[0] });
  }
  for (const re of [ALIAS_RE, MEMOIZED_FUN_RE]) {
    for (const m of masked.matchAll(re)) {
      const name = m.groups?.["name"];
      const nameIdx = m.indices?.groups?.["name"];
      if (!name || !nameIdx) continue;
      pushDecl({
        name,
        kind: re === ALIAS_RE ? "module" : "fun",
        offset: nameIdx[0],
      });
    }
  }
  orderedDecls.sort((a, b) => a.offset - b.offset);
  const occurrences = new Map<string, number[]>();
  for (const m of masked.matchAll(WORD_RE)) {
    const w = m[0];
    const arr = occurrences.get(w);
    if (arr) arr.push(m.index);
    else occurrences.set(w, [m.index]);
  }
  return { text, starts, declarations, orderedDecls, occurrences };
}

function isSkDocument(doc: vscode.TextDocument): boolean {
  return doc.languageId === "skip" || doc.uri.path.endsWith(".sk");
}

class SkIndex {
  private entries = new Map<string, FileIndex>();
  private inFlight = new Map<string, Promise<FileIndex | undefined>>();
  private fileListCache = new Map<string, { uris: vscode.Uri[]; at: number }>();
  private readonly fileListTtlMs = 10_000;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly maxFiles: () => number,
    private readonly budgetMs: () => number,
  ) {
    const watcher = vscode.workspace.createFileSystemWatcher("**/*.sk");
    this.disposables.push(
      watcher,
      watcher.onDidChange((uri) => this.invalidate(uri)),
      watcher.onDidCreate(() => this.invalidateFileList()),
      watcher.onDidDelete((uri) => {
        this.invalidate(uri);
        this.invalidateFileList();
      }),
      vscode.workspace.onDidRenameFiles((e) => {
        for (const f of e.files) {
          this.invalidate(f.oldUri);
          this.invalidate(f.newUri);
        }
        this.invalidateFileList();
      }),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (isSkDocument(e.document)) this.invalidate(e.document.uri);
      }),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        if (isSkDocument(doc)) this.invalidate(doc.uri);
      }),
    );
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }

  private invalidate(uri: vscode.Uri): void {
    this.entries.delete(uri.toString());
  }

  private invalidateFileList(): void {
    this.fileListCache.clear();
  }

  async listFiles(
    exclude: string,
    token: vscode.CancellationToken,
  ): Promise<vscode.Uri[]> {
    const now = Date.now();
    const cached = this.fileListCache.get(exclude);
    if (cached && now - cached.at < this.fileListTtlMs) {
      return cached.uris;
    }
    const uris = await vscode.workspace.findFiles(
      "**/*.sk",
      exclude,
      this.maxFiles(),
      token,
    );
    this.fileListCache.set(exclude, { uris, at: now });
    return uris;
  }

  async getEntry(
    uri: vscode.Uri,
    token: vscode.CancellationToken,
  ): Promise<FileIndex | undefined> {
    const key = uri.toString();
    // Open documents are always indexed fresh from their live text.
    const open = vscode.workspace.textDocuments.find(
      (d) => d.uri.toString() === key,
    );
    if (open) {
      return indexText(open.getText());
    }
    const cached = this.entries.get(key);
    if (cached) {
      return cached;
    }
    const pending = this.inFlight.get(key);
    if (pending) {
      return pending;
    }
    const p = (async (): Promise<FileIndex | undefined> => {
      if (token.isCancellationRequested) return undefined;
      try {
        const bytes = await vscode.workspace.fs.readFile(uri);
        return indexText(Buffer.from(bytes).toString("utf8"));
      } catch {
        return undefined;
      }
    })();
    this.inFlight.set(key, p);
    const entry = await p;
    this.inFlight.delete(key);
    if (entry) {
      this.entries.set(key, entry);
    }
    return entry;
  }

  async getEntries(
    uris: vscode.Uri[],
    token: vscode.CancellationToken,
  ): Promise<Map<string, FileIndex>> {
    const out = new Map<string, FileIndex>();
    const concurrency = 8;
    // Wallclock budget: once a cold index pass exceeds the budget, stop
    // starting new file reads (in-flight ones still finish).
    const budget = this.budgetMs();
    const start = Date.now();
    let next = 0;
    const workers = Array.from(
      { length: Math.min(concurrency, uris.length) },
      async () => {
        while (next < uris.length) {
          if (token.isCancellationRequested) return;
          if (budget > 0 && Date.now() - start > budget) return;
          const uri = uris[next++];
          if (!uri) continue;
          const entry = await this.getEntry(uri, token);
          if (entry) out.set(uri.toString(), entry);
        }
      },
    );
    await Promise.all(workers);
    return out;
  }
}

let sharedIndex: SkIndex | undefined;

function getIndex(): SkIndex {
  if (!sharedIndex) {
    sharedIndex = new SkIndex(
      () =>
        vscode.workspace
          .getConfiguration("skip")
          .get<number>("maxFilesToSearch", 2000),
      () =>
        vscode.workspace
          .getConfiguration("skip")
          .get<number>("searchTimeBudgetMs", 2000),
    );
  }
  return sharedIndex;
}

function skExcludeFor(document: vscode.TextDocument): string {
  const inTests = /(^|[/\\])tests[/\\]/.test(document.fileName);
  return inTests ? "**/target/**" : "**/{target,tests}/**";
}

/**
 * Lists and indexes the workspace .sk files, always including the current
 * document (findFiles misses untitled or out-of-workspace files).
 */
async function indexedEntriesFor(
  document: vscode.TextDocument,
  token: vscode.CancellationToken,
): Promise<Map<string, FileIndex>> {
  const index = getIndex();
  const uris = await index.listFiles(skExcludeFor(document), token);
  if (!uris.some((u) => u.toString() === document.uri.toString())) {
    uris.push(document.uri);
  }
  return index.getEntries(uris, token);
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

function createSymbolRegex(): RegExp {
  return new RegExp(
    "(?<!\\/\\/\\s*)(?:\\b(?<kind1>class|const|fun|module|trait|type)\\s+\\.?(?<name1>\\w+)|(?<kind2>\\|)\\s*\\.?(?<name2>\\w+)\\s*\\((?!.+->))",
    "dg",
  );
}

const documentSymbolProvider: vscode.DocumentSymbolProvider = {
  provideDocumentSymbols(
    document: vscode.TextDocument,
  ): vscode.DocumentSymbol[] {
    const symbolRE = createSymbolRegex();

    const text = document.getText();
    const roots: vscode.DocumentSymbol[] = [];
    let currentModule: vscode.DocumentSymbol | undefined;
    let currentClass: vscode.DocumentSymbol | undefined;
    let currentClassStart: number | undefined;

    for (const match of text.matchAll(symbolRE)) {
      const groups = match.groups;
      const indices = match.indices?.groups;
      if (
        groups === undefined ||
        indices === undefined ||
        match.index === undefined
      ) {
        continue;
      }

      const rawKind = groups["kind1"] ?? groups["kind2"];
      const name = groups["name1"] ?? groups["name2"];
      const nameIndices = indices["name1"] ?? indices["name2"];
      if (rawKind === "module" && name === "end") {
        if (currentModule !== undefined && nameIndices !== undefined) {
          const endLine = document.lineAt(
            document.positionAt(nameIndices[0]).line,
          ).range;
          currentModule.range = currentModule.range.union(endLine);
        }
        currentModule = undefined;
        currentClass = undefined;
        currentClassStart = undefined;
        continue;
      }

      if (name === undefined || nameIndices === undefined) {
        continue;
      }

      if (
        rawKind !== "module" &&
        rawKind !== "class" &&
        rawKind !== "trait" &&
        currentClass !== undefined &&
        currentClassStart !== undefined &&
        !isInsideBraceBlock(text, currentClassStart, match.index)
      ) {
        currentClass = undefined;
        currentClassStart = undefined;
      }

      const kind =
        rawKind === "class" || rawKind === "|"
          ? vscode.SymbolKind.Class
          : rawKind === "const"
            ? vscode.SymbolKind.Constant
            : rawKind === "fun"
              ? currentClass !== undefined
                ? vscode.SymbolKind.Method
                : vscode.SymbolKind.Function
              : rawKind === "module"
                ? vscode.SymbolKind.Module
                : rawKind === "trait"
                  ? vscode.SymbolKind.Interface
                  : rawKind === "type"
                    ? vscode.SymbolKind.Struct
                    : undefined;
      if (kind === undefined) {
        continue;
      }

      const selectionRange = new vscode.Range(
        document.positionAt(nameIndices[0]),
        document.positionAt(nameIndices[1]),
      );
      const lineRange = document.lineAt(selectionRange.start.line).range;
      const range = lineRange.union(selectionRange);
      const symbol = new vscode.DocumentSymbol(
        name,
        "",
        kind,
        range,
        selectionRange,
      );

      if (rawKind === "module") {
        roots.push(symbol);
        currentModule = symbol;
        currentClass = undefined;
        currentClassStart = undefined;
      } else if (rawKind === "class" || rawKind === "trait") {
        if (currentModule !== undefined) {
          currentModule.children.push(symbol);
          currentModule.range = currentModule.range.union(symbol.range);
        } else {
          roots.push(symbol);
        }
        currentClass = symbol;
        currentClassStart = nameIndices[1];
      } else if (currentClass !== undefined) {
        currentClass.children.push(symbol);
        currentClass.range = currentClass.range.union(symbol.range);
        if (currentModule !== undefined) {
          currentModule.range = currentModule.range.union(symbol.range);
        }
      } else if (currentModule !== undefined) {
        currentModule.children.push(symbol);
        currentModule.range = currentModule.range.union(symbol.range);
      } else {
        roots.push(symbol);
      }
    }
    return roots;
  },
};

const MAX_DEFINITION_RESULTS = 100;
const MAX_REFERENCE_RESULTS = 500;
const MAX_WORKSPACE_SYMBOLS = 200;

const documentDefinitionProvider: vscode.DefinitionProvider = {
  async provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
  ): Promise<vscode.Location[]> {
    const range = document.getWordRangeAtPosition(position);
    if (range === undefined) {
      return [];
    }
    const word = document.getText(range);
    if (word === "") {
      return [];
    }
    const entries = await indexedEntriesFor(document, token);
    // Current file first, then the rest: most definitions are local.
    const ordered = [...entries.entries()].sort(
      (a, b) =>
        (a[0] === document.uri.toString() ? 0 : 1) -
        (b[0] === document.uri.toString() ? 0 : 1),
    );
    const results: vscode.Location[] = [];
    for (const [key, entry] of ordered) {
      const decls = entry.declarations.get(word);
      if (!decls) continue;
      const uri = vscode.Uri.parse(key);
      for (const d of decls) {
        if (token.isCancellationRequested) return results;
        results.push(
          new vscode.Location(uri, positionAtOffset(entry.starts, d.offset)),
        );
        if (results.length >= MAX_DEFINITION_RESULTS) return results;
      }
    }
    return results;
  },
};

const referenceProvider: vscode.ReferenceProvider = {
  async provideReferences(
    document: vscode.TextDocument,
    position: vscode.Position,
    context: vscode.ReferenceContext,
    token: vscode.CancellationToken,
  ): Promise<vscode.Location[]> {
    const range = document.getWordRangeAtPosition(position);
    if (range === undefined) {
      return [];
    }
    const word = document.getText(range);
    if (word === "") {
      return [];
    }
    const entries = await indexedEntriesFor(document, token);
    const results: vscode.Location[] = [];
    for (const [key, entry] of entries) {
      const occ = entry.occurrences.get(word);
      if (!occ) continue;
      const declOffsets = new Set(
        (entry.declarations.get(word) ?? []).map((d) => d.offset),
      );
      const uri = vscode.Uri.parse(key);
      for (const off of occ) {
        if (token.isCancellationRequested) return results;
        if (!context.includeDeclaration && declOffsets.has(off)) continue;
        results.push(
          new vscode.Location(
            uri,
            rangeOf(entry.starts, off, off + word.length),
          ),
        );
        if (results.length >= MAX_REFERENCE_RESULTS) return results;
      }
    }
    return results;
  },
};

let highlightCache:
  { key: string; version: number; entry: FileIndex } | undefined;

export const documentHighlightProvider: vscode.DocumentHighlightProvider = {
  provideDocumentHighlights(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.DocumentHighlight[] {
    const range = document.getWordRangeAtPosition(position);
    if (range === undefined) {
      return [];
    }
    const word = document.getText(range);
    if (word === "") {
      return [];
    }
    // Cache the per-document index across cursor moves; rebuilt on change.
    const key = document.uri.toString();
    if (
      !highlightCache ||
      highlightCache.key !== key ||
      highlightCache.version !== document.version
    ) {
      highlightCache = {
        key,
        version: document.version,
        entry: indexText(document.getText()),
      };
    }
    const entry = highlightCache.entry;
    const occ = entry.occurrences.get(word) ?? [];
    return occ.map(
      (off) =>
        new vscode.DocumentHighlight(
          rangeOf(entry.starts, off, off + word.length),
          vscode.DocumentHighlightKind.Read,
        ),
    );
  },
};

function workspaceSymbolKind(rawKind: string): vscode.SymbolKind {
  switch (rawKind) {
    case "module":
      return vscode.SymbolKind.Module;
    case "class":
    case "|":
      return vscode.SymbolKind.Class;
    case "trait":
      return vscode.SymbolKind.Interface;
    case "type":
      return vscode.SymbolKind.Struct;
    case "const":
      return vscode.SymbolKind.Constant;
    default:
      return vscode.SymbolKind.Function;
  }
}

const workspaceSymbolProvider: vscode.WorkspaceSymbolProvider = {
  async provideWorkspaceSymbols(
    query: string,
    token: vscode.CancellationToken,
  ): Promise<vscode.SymbolInformation[]> {
    const index = getIndex();
    const uris = await index.listFiles("**/{target,tests}/**", token);
    const entries = await index.getEntries(uris, token);
    const needle = query.toLowerCase();
    const results: vscode.SymbolInformation[] = [];
    for (const [key, entry] of entries) {
      if (
        token.isCancellationRequested ||
        results.length >= MAX_WORKSPACE_SYMBOLS
      ) {
        break;
      }
      const uri = vscode.Uri.parse(key);
      let container = "";
      for (const d of entry.orderedDecls) {
        if (d.kind === "module" || d.kind === "class" || d.kind === "trait") {
          container = d.name;
        }
        if (needle !== "" && !d.name.toLowerCase().includes(needle)) {
          continue;
        }
        results.push(
          new vscode.SymbolInformation(
            d.name,
            workspaceSymbolKind(d.kind),
            rangeOf(entry.starts, d.offset, d.offset + d.name.length),
            uri,
            container,
          ),
        );
        if (results.length >= MAX_WORKSPACE_SYMBOLS) break;
      }
    }
    return results;
  },
};

function declKindLabel(kind: string): string {
  switch (kind) {
    case "module":
      return "module";
    case "class":
    case "|":
      return "class";
    case "trait":
      return "trait";
    case "type":
      return "type";
    case "const":
      return "const";
    default:
      return "function";
  }
}

export const documentHoverProvider: vscode.HoverProvider = {
  async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
  ): Promise<vscode.Hover | undefined> {
    const range = document.getWordRangeAtPosition(position);
    if (range === undefined) {
      return undefined;
    }
    const word = document.getText(range);
    if (word === "") {
      return undefined;
    }
    const entries = await indexedEntriesFor(document, token);
    const found: { entry: FileIndex; d: IndexedDecl }[] = [];
    for (const entry of entries.values()) {
      for (const d of entry.declarations.get(word) ?? []) {
        found.push({ entry, d });
        if (found.length >= 3) break;
      }
      if (found.length >= 3) break;
    }
    if (found.length === 0 || !found[0]) {
      return undefined;
    }
    const first = found[0];
    const lineNo = positionAtOffset(first.entry.starts, first.d.offset).line;
    const lineText = (first.entry.text.split("\n")[lineNo] ?? "")
      .trim()
      .replaceAll("`", "'");
    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**${declKindLabel(first.d.kind)}** \`${word}\``);
    if (found.length > 1) {
      md.appendMarkdown(` — ${found.length} definitions`);
    }
    if (lineText !== "") {
      md.appendMarkdown("\n\n```skip\n" + lineText + "\n```");
    }
    return new vscode.Hover(md, range);
  },
};

const VALID_IDENTIFIER = /^[A-Za-z_]\w*$/;

// Reserved words (skiplang/skip src/frontend/keywords.sk) can never be
// identifiers, so renaming them would corrupt code project-wide.
const RESERVED_WORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "catch",
  "children",
  "class",
  "const",
  "continue",
  "do",
  "else",
  "extends",
  "false",
  "for",
  "fun",
  "if",
  "in",
  "loop",
  "macro",
  "module",
  "mutable",
  "native",
  "private",
  "protected",
  "readonly",
  "return",
  "static",
  "this",
  "throw",
  "trait",
  "true",
  "try",
  "uses",
  "void",
  "while",
  "yield",
  "overridable",
  "memoized",
  "frozen",
  "deferred",
  "untracked",
  "final",
]);

export const documentRenameProvider: vscode.RenameProvider = {
  prepareRename(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.Range | undefined {
    const range = document.getWordRangeAtPosition(position);
    if (range === undefined) return undefined;
    if (RESERVED_WORDS.has(document.getText(range))) return undefined;
    return range;
  },
  async provideRenameEdits(
    document: vscode.TextDocument,
    position: vscode.Position,
    newName: string,
    token: vscode.CancellationToken,
  ): Promise<vscode.WorkspaceEdit> {
    const range = document.getWordRangeAtPosition(position);
    if (range === undefined) {
      throw new Error("No symbol at the current position.");
    }
    if (!VALID_IDENTIFIER.test(newName)) {
      throw new Error(`'${newName}' is not a valid Skip identifier.`);
    }
    const word = document.getText(range);
    if (RESERVED_WORDS.has(word)) {
      throw new Error(`Cannot rename the keyword '${word}'.`);
    }
    const edit = new vscode.WorkspaceEdit();
    const entries = await indexedEntriesFor(document, token);
    for (const [key, entry] of entries) {
      const occ = entry.occurrences.get(word);
      if (!occ) continue;
      const uri = vscode.Uri.parse(key);
      for (const off of occ) {
        if (token.isCancellationRequested) break;
        edit.replace(
          uri,
          rangeOf(entry.starts, off, off + word.length),
          newName,
        );
      }
    }
    return edit;
  },
};

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------

export function activate(context: vscode.ExtensionContext) {
  const skipBuffers = { language: "skip" };
  const index = getIndex();
  context.subscriptions.push({ dispose: () => index.dispose() });

  context.subscriptions.push(
    vscode.languages.registerDocumentFormattingEditProvider(
      skipBuffers,
      documentFormattingEditProvider,
    ),
    vscode.languages.registerDocumentSymbolProvider(
      skipBuffers,
      documentSymbolProvider,
    ),
    vscode.languages.registerDefinitionProvider(
      skipBuffers,
      documentDefinitionProvider,
    ),
    vscode.languages.registerReferenceProvider(skipBuffers, referenceProvider),
    vscode.languages.registerDocumentHighlightProvider(
      skipBuffers,
      documentHighlightProvider,
    ),
    vscode.languages.registerWorkspaceSymbolProvider(workspaceSymbolProvider),
    vscode.languages.registerRenameProvider(
      skipBuffers,
      documentRenameProvider,
    ),
    vscode.languages.registerHoverProvider(skipBuffers, documentHoverProvider),
  );
}

export function deactivate() {
  sharedIndex?.dispose();
  sharedIndex = undefined;
}

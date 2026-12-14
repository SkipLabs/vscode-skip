import { execFile } from "child_process";
import * as vscode from "vscode";

const SKFMT_TIMEOUT_MS = 30_000;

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

function createSymbolRegex(): RegExp {
  return new RegExp(
    "(?<!\\/\\/\\s*)(?:\\b(?<kind1>class|const|fun|module|trait|type)\\s+\\.?(?<name1>\\w+)|(?<kind2>\\|)\\s*\\.?(?<name2>\\w+)\\s*\\((?!.+->))",
    "dg",
  );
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

function escapeRegExp(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

async function readSkFile(uri: vscode.Uri): Promise<string> {
  const bytes = await vscode.workspace.fs.readFile(uri);
  return Buffer.from(bytes).toString("utf8");
}

const addDefinitionsInText = (
  add: (loc: vscode.Location) => boolean,
  uri: vscode.Uri,
  text: string,
  word: string,
  token: vscode.CancellationToken,
): boolean => {
  const symbolRE = new RegExp(
    `(?<!\\/\\/\\s*)(?:\\b(?:class|const|fun|module|trait|type)\\s+\\.?${escapeRegExp(word)}\\b|\\|\\s*\\.?${escapeRegExp(word)}\\s*\\((?!.+->))`,
    "dg",
  );
  const starts = lineStartsOf(text);
  let match;
  while ((match = symbolRE.exec(text)) !== null) {
    if (token.isCancellationRequested) return false;
    const pos = positionAtOffset(starts, match.index);
    if (!add(new vscode.Location(uri, pos))) return false;
    if (match[0].length === 0) symbolRE.lastIndex++;
  }
  return true;
};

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
    const MAX_RESULTS = 100;
    const MAX_FILES_TO_SEARCH = 200;
    const inTests = /(^|[/\\])tests[/\\]/.test(document.fileName);
    const exclude = inTests ? "**/target/**" : "**/{target,tests}/**";
    const files = await vscode.workspace.findFiles(
      "**/*.sk",
      exclude,
      MAX_FILES_TO_SEARCH,
      token,
    );
    const word = document.getText(range);

    if (token.isCancellationRequested) return [];

    const results: vscode.Location[] = [];
    const add = (loc: vscode.Location): boolean => {
      results.push(loc);
      return results.length < MAX_RESULTS;
    };
    if (
      addDefinitionsInText(add, document.uri, document.getText(), word, token)
    ) {
      for (const file of files) {
        if (token.isCancellationRequested) break;
        if (file.toString() === document.uri.toString()) {
          continue;
        }
        try {
          const text = await readSkFile(file);
          if (!addDefinitionsInText(add, file, text, word, token)) break;
        } catch {
          // File disappeared or is unreadable; skip it.
          continue;
        }
      }
    }
    return results;
  },
};

const documentHighlightProvider: vscode.DocumentHighlightProvider = {
  provideDocumentHighlights(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
  ): vscode.DocumentHighlight[] {
    const range = document.getWordRangeAtPosition(position);
    if (range === undefined) {
      return [];
    }
    const word = document.getText(range);
    if (word === "") {
      return [];
    }
    const re = new RegExp(`\\b${escapeRegExp(word)}\\b`, "g");
    const text = document.getText();
    const starts = lineStartsOf(text);
    const highlights: vscode.DocumentHighlight[] = [];
    let match;
    while ((match = re.exec(text)) !== null) {
      if (token.isCancellationRequested) break;
      highlights.push(
        new vscode.DocumentHighlight(
          rangeOf(starts, match.index, match.index + match[0].length),
          vscode.DocumentHighlightKind.Read,
        ),
      );
      if (match[0].length === 0) re.lastIndex++;
    }
    return highlights;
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
    const MAX_FILES_TO_SEARCH = 200;
    const MAX_RESULTS = 200;
    const files = await vscode.workspace.findFiles(
      "**/*.sk",
      "**/{target,tests}/**",
      MAX_FILES_TO_SEARCH,
      token,
    );
    const needle = query.toLowerCase();
    const results: vscode.SymbolInformation[] = [];
    for (const file of files) {
      if (token.isCancellationRequested || results.length >= MAX_RESULTS) {
        break;
      }
      let text: string;
      try {
        text = await readSkFile(file);
      } catch {
        continue;
      }
      const starts = lineStartsOf(text);
      let container = "";
      for (const match of text.matchAll(createSymbolRegex())) {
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
        if (name === undefined || nameIndices === undefined) {
          continue;
        }
        if (rawKind === "module" && name === "end") {
          container = "";
          continue;
        }
        if (needle !== "" && !name.toLowerCase().includes(needle)) {
          continue;
        }
        if (
          rawKind === "module" ||
          rawKind === "class" ||
          rawKind === "trait"
        ) {
          container = name;
        }
        results.push(
          new vscode.SymbolInformation(
            name,
            workspaceSymbolKind(rawKind ?? ""),
            rangeOf(starts, nameIndices[0], nameIndices[1]),
            file,
            container,
          ),
        );
      }
    }
    return results;
  },
};

const VALID_IDENTIFIER = /^[A-Za-z_]\w*$/;

export const documentRenameProvider: vscode.RenameProvider = {
  prepareRename(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.Range | undefined {
    return document.getWordRangeAtPosition(position);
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
    const re = new RegExp(`\\b${escapeRegExp(word)}\\b`, "g");
    const edit = new vscode.WorkspaceEdit();
    const applyToText = (uri: vscode.Uri, text: string): void => {
      const starts = lineStartsOf(text);
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(text)) !== null) {
        if (token.isCancellationRequested) break;
        edit.replace(
          uri,
          rangeOf(starts, match.index, match.index + match[0].length),
          newName,
        );
        if (match[0].length === 0) re.lastIndex++;
      }
    };
    applyToText(document.uri, document.getText());
    const inTests = /(^|[/\\])tests[/\\]/.test(document.fileName);
    const exclude = inTests ? "**/target/**" : "**/{target,tests}/**";
    const files = await vscode.workspace.findFiles(
      "**/*.sk",
      exclude,
      200,
      token,
    );
    for (const file of files) {
      if (token.isCancellationRequested) break;
      if (file.toString() === document.uri.toString()) continue;
      try {
        applyToText(file, await readSkFile(file));
      } catch {
        continue;
      }
    }
    return edit;
  },
};

export function activate(context: vscode.ExtensionContext) {
  const skipBuffers = { language: "skip" };

  const formatterDisposable =
    vscode.languages.registerDocumentFormattingEditProvider(
      skipBuffers,
      documentFormattingEditProvider,
    );
  context.subscriptions.push(formatterDisposable);

  const symbolProviderDisposable =
    vscode.languages.registerDocumentSymbolProvider(
      skipBuffers,
      documentSymbolProvider,
    );
  context.subscriptions.push(symbolProviderDisposable);

  const definitionProviderDisposable =
    vscode.languages.registerDefinitionProvider(
      skipBuffers,
      documentDefinitionProvider,
    );
  context.subscriptions.push(definitionProviderDisposable);

  const highlightProviderDisposable =
    vscode.languages.registerDocumentHighlightProvider(
      skipBuffers,
      documentHighlightProvider,
    );
  context.subscriptions.push(highlightProviderDisposable);

  const workspaceSymbolProviderDisposable =
    vscode.languages.registerWorkspaceSymbolProvider(workspaceSymbolProvider);
  context.subscriptions.push(workspaceSymbolProviderDisposable);

  const renameProviderDisposable = vscode.languages.registerRenameProvider(
    skipBuffers,
    documentRenameProvider,
  );
  context.subscriptions.push(renameProviderDisposable);
}

export function deactivate() {}

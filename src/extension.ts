import { execFile } from "child_process";
import * as vscode from "vscode";

function formatSkipFile(
  skfmtPath: string,
  fileName: string,
  fileContents: string,
  token: vscode.CancellationToken,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let cancelDisposable: vscode.Disposable | undefined;
    const child = execFile(
      skfmtPath,
      ["--assume-filename", fileName],
      { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        cancelDisposable?.dispose();
        if (error) {
          const message = stderr.trim() || error.message;
          reject(new Error(message));
          return;
        }
        resolve(stdout);
      },
    );

    cancelDisposable = token.onCancellationRequested(() => {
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

const documentSymbolProvider: vscode.DocumentSymbolProvider = {
  provideDocumentSymbols(
    document: vscode.TextDocument,
  ): vscode.DocumentSymbol[] {
    const symbolRE =
      /(?<!\/\/\s*)(?:\b(?<kind1>class|const|fun|module|trait|type)\s+\.?(?<name1>\w+)|(?<kind2>\|)\s*\.?(?<name2>\w+)\s*\((?!.+->))/dg;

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

const addDefinitionsInDocument = (
  add: (loc: vscode.Location) => boolean,
  document: vscode.TextDocument,
  word: string,
  token: vscode.CancellationToken,
): boolean => {
  const escapedWord = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const symbolRE = new RegExp(
    `(?<!\\/\\/\\s*)(?:\\b(?:class|const|fun|module|trait|type)\\s+\\.?${escapedWord}\\b|\\|\\s*\\.?${escapedWord}\\s*\\((?!.+->))`,
    "dg",
  );
  const text = document.getText();
  let match;
  while ((match = symbolRE.exec(text)) !== null) {
    if (token.isCancellationRequested) return false;
    const pos = document.positionAt(match.index);
    if (!add(new vscode.Location(document.uri, pos))) return false;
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
    if (addDefinitionsInDocument(add, document, word, token)) {
      for (const file of files) {
        if (token.isCancellationRequested) break;
        if (file.toString() === document.uri.toString()) {
          continue;
        }
        const fileDocument = await vscode.workspace.openTextDocument(file);
        if (!addDefinitionsInDocument(add, fileDocument, word, token)) break;
      }
    }
    return results;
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
}

export function deactivate() {}

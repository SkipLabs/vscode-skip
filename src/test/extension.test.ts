import * as assert from "assert";
import * as vscode from "vscode";
import {
  documentHighlightProvider,
  documentHoverProvider,
  documentRenameProvider,
} from "../extension";

suite("Skip extension", () => {
  test("activates for skip documents", async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: "skip",
      content: "module Foo;\nmodule end;\n",
    });
    const ext = vscode.extensions.getExtension("skiplabs.skip");
    assert.ok(ext, "extension skiplabs.skip not found");
    await ext.activate();
    assert.ok(ext.isActive);
    assert.strictEqual(doc.languageId, "skip");
  });

  test("provides hierarchical trait, const, and type symbols", async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: "skip",
      content: [
        "module Foo;",
        "trait Greeter {",
        "  fun greet(): String;",
        "}",
        "class Bar {",
        "  fun baz() {}",
        "}",
        "const answer: Int = 42;",
        "type Alias = Bar;",
        "module end;",
        "",
      ].join("\n"),
    });
    const symbols = await vscode.commands.executeCommand<
      vscode.DocumentSymbol[]
    >("vscode.executeDocumentSymbolProvider", doc.uri);
    assert.ok(Array.isArray(symbols));
    assert.strictEqual(symbols.length, 1);

    const foo = symbols[0];
    assert.ok(foo);
    assert.strictEqual(foo.name, "Foo");
    assert.strictEqual(foo.kind, vscode.SymbolKind.Module);

    const byName = new Map(foo.children.map((child) => [child.name, child]));

    const greeter = byName.get("Greeter");
    assert.ok(greeter, "missing trait symbol Greeter");
    assert.strictEqual(greeter.kind, vscode.SymbolKind.Interface);
    assert.strictEqual(greeter.children.length, 1);
    assert.strictEqual(greeter.children[0]?.name, "greet");
    assert.strictEqual(greeter.children[0]?.kind, vscode.SymbolKind.Method);

    const bar = byName.get("Bar");
    assert.ok(bar, "missing class symbol Bar");
    assert.strictEqual(bar.kind, vscode.SymbolKind.Class);
    assert.strictEqual(bar.children.length, 1);
    assert.strictEqual(bar.children[0]?.name, "baz");
    assert.strictEqual(bar.children[0]?.kind, vscode.SymbolKind.Method);

    const answer = byName.get("answer");
    assert.ok(answer, "missing const symbol answer");
    assert.strictEqual(answer.kind, vscode.SymbolKind.Constant);

    const alias = byName.get("Alias");
    assert.ok(alias, "missing type symbol Alias");
    assert.strictEqual(alias.kind, vscode.SymbolKind.Struct);
  });

  test("resets symbol scope after module end", async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: "skip",
      content: [
        "module Foo;",
        "class Inside {",
        "  fun member() {}",
        "}",
        "module end;",
        "fun outside() {}",
        "const topConst: Int = 1;",
        "",
      ].join("\n"),
    });
    const symbols = await vscode.commands.executeCommand<
      vscode.DocumentSymbol[]
    >("vscode.executeDocumentSymbolProvider", doc.uri);
    assert.ok(Array.isArray(symbols));

    const topNames = symbols.map((s) => s.name);
    assert.deepStrictEqual(topNames, ["Foo", "outside", "topConst"]);

    const foo = symbols[0];
    assert.ok(foo);
    const fooChildNames = foo.children.map((child) => child.name);
    assert.deepStrictEqual(fooChildNames, ["Inside"]);
    assert.strictEqual(foo.children[0]?.children[0]?.name, "member");
    assert.strictEqual(
      foo.children[0]?.children[0]?.kind,
      vscode.SymbolKind.Method,
    );

    const outside = symbols[1];
    assert.ok(outside);
    assert.strictEqual(outside.kind, vscode.SymbolKind.Function);

    const topConst = symbols[2];
    assert.ok(topConst);
    assert.strictEqual(topConst.kind, vscode.SymbolKind.Constant);
  });

  test("provides definitions in active file without duplicates", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "expected test workspace folder to be open");
    const sampleUri = vscode.Uri.joinPath(folder.uri, "sample.sk");
    const doc = await vscode.workspace.openTextDocument(sampleUri);

    const locations = await vscode.commands.executeCommand<vscode.Location[]>(
      "vscode.executeDefinitionProvider",
      doc.uri,
      new vscode.Position(5, 3),
    );
    assert.ok(Array.isArray(locations));
    assert.strictEqual(
      locations.length,
      1,
      `expected 1 definition without duplicates, got ${locations.length}`,
    );
    assert.strictEqual(locations[0]?.uri.toString(), doc.uri.toString());
    assert.strictEqual(locations[0]?.range.start.line, 2);
  });

  test("highlights all occurrences of the symbol under the cursor", async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: "skip",
      content: [
        "module M;",
        "fun helper(): void {}",
        "fun main(): void {",
        "  helper();",
        "  helper();",
        "}",
        "module end;",
        "",
      ].join("\n"),
    });
    const token = new vscode.CancellationTokenSource().token;
    const highlights =
      await documentHighlightProvider.provideDocumentHighlights(
        doc,
        new vscode.Position(1, 5),
        token,
      );
    assert.ok(Array.isArray(highlights));
    assert.strictEqual(
      highlights.length,
      3,
      `expected 3 highlights, got ${highlights.length}`,
    );
  });

  test("finds workspace symbols across the project", async () => {
    const symbols = await vscode.commands.executeCommand<
      vscode.SymbolInformation[]
    >("vscode.executeWorkspaceSymbolProvider", "helper");
    assert.ok(Array.isArray(symbols));
    const hit = symbols.find((s) => s.name === "helper");
    assert.ok(hit, "expected a workspace symbol named helper");
    assert.strictEqual(hit.kind, vscode.SymbolKind.Function);
    assert.ok(hit.location.uri.toString().endsWith("sample.sk"));
    assert.strictEqual(hit.containerName, "Sample");
  });

  test("renames a symbol across the project", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "expected test workspace folder to be open");
    const sampleUri = vscode.Uri.joinPath(folder.uri, "sample.sk");
    const doc = await vscode.workspace.openTextDocument(sampleUri);
    const token = new vscode.CancellationTokenSource().token;
    const pos = new vscode.Position(5, 3); // on the `helper` call
    const prep = await documentRenameProvider.prepareRename?.(doc, pos, token);
    assert.ok(prep instanceof vscode.Range);
    const edit = await documentRenameProvider.provideRenameEdits(
      doc,
      pos,
      "renamedHelper",
      token,
    );
    assert.ok(edit);
    const sampleEdits =
      edit
        .entries()
        .find(([uri]) => uri.toString() === sampleUri.toString())?.[1] ?? [];
    assert.strictEqual(
      sampleEdits.length,
      2,
      `expected 2 edits in sample.sk, got ${sampleEdits.length}`,
    );
    assert.ok(sampleEdits.every((e) => e.newText === "renamedHelper"));
  });

  test("definition ignores declarations inside comments and strings", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "expected test workspace folder to be open");
    const trapsUri = vscode.Uri.joinPath(folder.uri, "traps.sk");
    const doc = await vscode.workspace.openTextDocument(trapsUri);
    const at = async (pos: vscode.Position) =>
      (await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeDefinitionProvider",
        doc.uri,
        pos,
      )) ?? [];
    assert.deepStrictEqual(await at(new vscode.Position(2, 8)), []); // ghost: line comment
    assert.deepStrictEqual(await at(new vscode.Position(3, 11)), []); // Phantom: block comment
    assert.deepStrictEqual(await at(new vscode.Position(5, 24)), []); // fake: string literal
    const real = await at(new vscode.Position(4, 5));
    assert.strictEqual(real.length, 1);
    assert.strictEqual(real[0]?.range.start.line, 4);
  });

  test("finds references across the project", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "expected test workspace folder to be open");
    const sampleUri = vscode.Uri.joinPath(folder.uri, "sample.sk");
    const doc = await vscode.workspace.openTextDocument(sampleUri);
    const refs = await vscode.commands.executeCommand<vscode.Location[]>(
      "vscode.executeReferenceProvider",
      doc.uri,
      new vscode.Position(5, 3),
      { includeDeclaration: true },
    );
    assert.ok(Array.isArray(refs));
    assert.strictEqual(
      refs.length,
      2,
      `expected 2 references (declaration + call), got ${refs.length}`,
    );
  });

  test("workspace symbols ignore comments and strings", async () => {
    const ghost = await vscode.commands.executeCommand<
      vscode.SymbolInformation[]
    >("vscode.executeWorkspaceSymbolProvider", "ghost");
    assert.deepStrictEqual(ghost, []);
    const real = await vscode.commands.executeCommand<
      vscode.SymbolInformation[]
    >("vscode.executeWorkspaceSymbolProvider", "real");
    assert.ok(Array.isArray(real));
    assert.ok(real.some((s) => s.name === "real"));
  });

  test("hover shows the declaration of the symbol", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "expected test workspace folder to be open");
    const sampleUri = vscode.Uri.joinPath(folder.uri, "sample.sk");
    const doc = await vscode.workspace.openTextDocument(sampleUri);
    const token = new vscode.CancellationTokenSource().token;
    const hover = await documentHoverProvider.provideHover(
      doc,
      new vscode.Position(5, 3),
      token,
    );
    assert.ok(hover, "expected a hover for helper");
    const text = hover.contents
      .map((c) => (typeof c === "string" ? c : c.value))
      .join("\n");
    assert.ok(text.includes("helper"), `hover should name helper: ${text}`);
    assert.ok(
      text.includes("fun helper"),
      `hover should show the declaration line: ${text}`,
    );
  });

  test("refuses to rename keywords", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "expected test workspace folder to be open");
    const sampleUri = vscode.Uri.joinPath(folder.uri, "sample.sk");
    const doc = await vscode.workspace.openTextDocument(sampleUri);
    const token = new vscode.CancellationTokenSource().token;
    // Position (2, 1) sits on the `fun` keyword in "fun helper(): void {}"
    assert.strictEqual(
      await documentRenameProvider.prepareRename?.(
        doc,
        new vscode.Position(2, 1),
        token,
      ),
      undefined,
    );
    await assert.rejects(async () => {
      await documentRenameProvider.provideRenameEdits(
        doc,
        new vscode.Position(2, 1),
        "renamed",
        token,
      );
    }, /Cannot rename the keyword 'fun'/);
  });

  test("rejects invalid rename identifiers", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "expected test workspace folder to be open");
    const sampleUri = vscode.Uri.joinPath(folder.uri, "sample.sk");
    const doc = await vscode.workspace.openTextDocument(sampleUri);
    const token = new vscode.CancellationTokenSource().token;
    await assert.rejects(async () => {
      await documentRenameProvider.provideRenameEdits(
        doc,
        new vscode.Position(5, 3),
        "not valid!",
        token,
      );
    }, /not a valid Skip identifier/);
  });
});

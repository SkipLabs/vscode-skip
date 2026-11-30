import * as assert from "assert";
import * as vscode from "vscode";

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

  test("provides document symbols", async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: "skip",
      content: "module Foo;\nclass Bar {\n  fun baz() {}\n}\nmodule end;\n",
    });
    const symbols = await vscode.commands.executeCommand<
      vscode.SymbolInformation[]
    >("vscode.executeDocumentSymbolProvider", doc.uri);
    const names = (symbols ?? []).map((s) => s.name);
    assert.ok(names.includes("Foo"), `missing module symbol: ${names}`);
    assert.ok(names.includes("Bar"), `missing class symbol: ${names}`);
    assert.ok(names.includes("baz"), `missing function symbol: ${names}`);
  });

  test("provides definitions within the same document", async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: "skip",
      content:
        "module Foo;\nfun bar() {}\nfun main() { bar(); }\nmodule end;\n",
    });
    const locations = await vscode.commands.executeCommand<vscode.Location[]>(
      "vscode.executeDefinitionProvider",
      doc.uri,
      new vscode.Position(2, 14),
    );
    assert.ok(Array.isArray(locations));
    assert.ok(locations.length >= 1, "expected at least one definition");
  });
});

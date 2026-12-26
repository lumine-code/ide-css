const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  LiveLspClient,
  fileUri,
  position,
  positionParams,
} = require("../../spec/helpers/live-lsp-client");

const registerAdapter = () => {
  let adapter;
  const main = lumine.packages.getActivePackage("ide-css").mainModule;
  const disposable = main.consumeIde({
    registerAdapter(registered) {
      adapter = registered;
      return { dispose() {} };
    },
    getSessions: () => [],
    restart: async () => {},
  });
  return { adapter, disposable };
};

describe("ide-css bundled server", () => {
  let adapter, client, disposable, rootPath;

  beforeEach(
    async () => {
      await lumine.packages.activatePackage("ide-css");
      ({ adapter, disposable } = registerAdapter());
      rootPath = fs.mkdtempSync(path.join(os.tmpdir(), "ide-css-live-"));
      client = new LiveLspClient(adapter, rootPath);
    },
    { timeout: 20000 },
  );

  afterEach(
    async () => {
      await client.stop();
      disposable.dispose();
      fs.rmSync(rootPath, { recursive: true, force: true });
      await lumine.packages.deactivatePackage("ide-css");
    },
    { timeout: 20000 },
  );

  it(
    "exercises every advertised capability and the document lifecycle",
    { timeout: 20000 },
    async () => {
      fs.writeFileSync(path.join(rootPath, "base.css"), ".base { display: block; }\n");
      const filePath = path.join(rootPath, "fixture.css");
      const source = [
        '@import "./base.css";',
        "",
        ":root {",
        "  --brand: #ff0000;",
        "}",
        "",
        ".card {",
        "  color: var(--brand);",
        "  display: grid;",
        "  colr: #00ff00;",
        "}",
        "",
        ".card:hover {",
        "  color: var(--brand);",
        "}",
        "",
      ].join("\n");
      fs.writeFileSync(filePath, source);
      const uri = fileUri(filePath);
      const { capabilities } = await client.start();
      client.open(uri, "css", source);

      assert.notEqual(capabilities.diagnosticProvider, undefined);
      assert.notEqual(capabilities.completionProvider, undefined);
      assert.equal(capabilities.hoverProvider, true);
      assert.equal(capabilities.documentSymbolProvider, true);
      assert.equal(capabilities.referencesProvider, true);
      assert.equal(capabilities.definitionProvider, true);
      assert.equal(capabilities.documentHighlightProvider, true);
      assert.notEqual(capabilities.documentLinkProvider, undefined);
      assert.equal(capabilities.codeActionProvider, true);
      assert.equal(capabilities.renameProvider, true);
      assert.notEqual(capabilities.colorProvider, undefined);
      assert.equal(capabilities.foldingRangeProvider, true);
      assert.equal(capabilities.selectionRangeProvider, true);
      assert.equal(capabilities.documentFormattingProvider, true);
      assert.equal(capabilities.documentRangeFormattingProvider, true);

      const completion = await client.request(
        "textDocument/completion",
        positionParams(uri, 8, 13),
      );
      assert.ok(completion.items.map(({ label }) => label).includes("grid"));

      const hover = await client.request("textDocument/hover", positionParams(uri, 8, 4));
      assert.ok(hover.contents.value.includes("determines the type of box"));

      const symbols = await client.request("textDocument/documentSymbol", {
        textDocument: { uri },
      });
      assert.ok(symbols.map(({ name }) => name).includes(".card"));

      const references = await client.request("textDocument/references", {
        ...positionParams(uri, 7, 15),
        context: { includeDeclaration: true },
      });
      assert.equal(references.length, 3);

      const definition = await client.request(
        "textDocument/definition",
        positionParams(uri, 7, 15),
      );
      assert.deepEqual(definition.range.start, position(3, 2));

      const highlights = await client.request(
        "textDocument/documentHighlight",
        positionParams(uri, 7, 15),
      );
      assert.equal(highlights.length, 3);

      const links = await client.request("textDocument/documentLink", {
        textDocument: { uri },
      });
      assert.ok(links[0].target.toLowerCase().includes("base.css"));

      const diagnostics = await client.request("textDocument/diagnostic", {
        textDocument: { uri },
      });
      assert.equal(diagnostics.kind, "full");
      const unknownProperty = diagnostics.items.find(({ code }) => code === "unknownProperties");
      assert.ok(unknownProperty.message.includes("'colr'"));

      const actions = await client.request("textDocument/codeAction", {
        textDocument: { uri },
        range: unknownProperty.range,
        context: { diagnostics: [unknownProperty] },
      });
      assert.ok(actions.map(({ title }) => title).includes("Rename to 'color'"));

      const rename = await client.request("textDocument/rename", {
        ...positionParams(uri, 7, 15),
        newName: "--accent",
      });
      assert.equal(rename.changes[uri].length, 3);
      assert.equal(
        rename.changes[uri].every(({ newText }) => newText === "--accent"),
        true,
      );

      const colors = await client.request("textDocument/documentColor", {
        textDocument: { uri },
      });
      assert.equal(colors.length, 2);
      const presentations = await client.request("textDocument/colorPresentation", {
        textDocument: { uri },
        color: colors[0].color,
        range: colors[0].range,
      });
      assert.ok(presentations.map(({ label }) => label).includes("#ff0000"));

      const folding = await client.request("textDocument/foldingRange", {
        textDocument: { uri },
      });
      assert.ok(folding.length >= 3);

      const selection = await client.request("textDocument/selectionRange", {
        textDocument: { uri },
        positions: [position(7, 15)],
      });
      assert.notEqual(selection[0].parent.parent, undefined);

      const edits = await client.request("textDocument/formatting", {
        textDocument: { uri },
        options: { tabSize: 4, insertSpaces: true },
      });
      assert.ok(edits[0].newText.includes("    --brand"));

      const rangeEdits = await client.request("textDocument/rangeFormatting", {
        textDocument: { uri },
        range: { start: position(2, 0), end: position(14, 1) },
        options: { tabSize: 4, insertSpaces: true },
      });
      assert.ok(rangeEdits.length > 0);

      const fixed = source.replace("colr:", "color:");
      client.change(uri, fixed);
      const cleared = await client.request("textDocument/diagnostic", {
        textDocument: { uri },
      });
      assert.deepEqual(cleared.items, []);

      client.closeDocument(uri);
      const closed = await client.request("textDocument/diagnostic", {
        textDocument: { uri },
      });
      assert.deepEqual(closed.items, []);
    },
  );

  it("uses the native SCSS and Less language services", { timeout: 20000 }, async () => {
    const scssPath = path.join(rootPath, "fixture.scss");
    const scssSource = [
      "$brand: #f00;",
      ".card {",
      "  color: $brand;",
      "  &:hover { color: lighten($brand, 10%); }",
      "}",
    ].join("\n");
    const lessPath = path.join(rootPath, "fixture.less");
    const lessSource = ["@brand: #f00;", ".card {", "  color: @brand;", "}"].join("\n");
    fs.writeFileSync(scssPath, scssSource);
    fs.writeFileSync(lessPath, lessSource);
    const scssUri = fileUri(scssPath);
    const lessUri = fileUri(lessPath);
    await client.start();
    client.open(scssUri, "scss", scssSource);
    client.open(lessUri, "less", lessSource);

    const scssDefinition = await client.request(
      "textDocument/definition",
      positionParams(scssUri, 2, 11),
    );
    assert.equal(scssDefinition.range.start.line, 0);
    const lessDefinition = await client.request(
      "textDocument/definition",
      positionParams(lessUri, 2, 11),
    );
    assert.equal(lessDefinition.range.start.line, 0);

    const scssSymbols = await client.request("textDocument/documentSymbol", {
      textDocument: { uri: scssUri },
    });
    const lessSymbols = await client.request("textDocument/documentSymbol", {
      textDocument: { uri: lessUri },
    });
    assert.ok(scssSymbols.map(({ name }) => name).includes(".card"));
    assert.ok(lessSymbols.map(({ name }) => name).includes(".card"));

    const scssDiagnostics = await client.request("textDocument/diagnostic", {
      textDocument: { uri: scssUri },
    });
    const lessDiagnostics = await client.request("textDocument/diagnostic", {
      textDocument: { uri: lessUri },
    });
    assert.deepEqual(scssDiagnostics.items, []);
    assert.deepEqual(lessDiagnostics.items, []);
  });

  it("loads project-relative CSS custom data", { timeout: 20000 }, async () => {
    fs.writeFileSync(
      path.join(rootPath, "css-data.json"),
      JSON.stringify({
        version: 1,
        properties: [{ name: "custom-brand-color", description: "Project brand color." }],
      }),
    );
    lumine.config.set("ide-css.customData", ["css-data.json"]);
    const filePath = path.join(rootPath, "custom.css");
    const source = ".card {\n  custom-br\n}\n";
    fs.writeFileSync(filePath, source);
    const uri = fileUri(filePath);
    await client.start();
    client.open(uri, "css", source);

    const completion = await client.request("textDocument/completion", positionParams(uri, 1, 11));
    assert.ok(completion.items.map(({ label }) => label).includes("custom-brand-color"));
    const resolvedSource = source.replace("custom-br", "custom-brand-color: red;");
    client.change(uri, resolvedSource);
    const diagnostics = await client.request("textDocument/diagnostic", {
      textDocument: { uri },
    });
    assert.deepEqual(diagnostics.items, []);
  });
  it("completes an unsaved CSS document with an untitled URI", { timeout: 20000 }, async () => {
    const uri = "untitled:lumine-css.css";
    await client.start();
    client.open(uri, "css", ".card {\n  disp\n}\n");
    const properties = await client.request("textDocument/completion", positionParams(uri, 1, 6));
    assert.ok((properties?.items?.map(({ label }) => label) || []).includes("display"));
    client.change(uri, ".card {\n  display: gr;\n}\n");
    const values = await client.request("textDocument/completion", positionParams(uri, 1, 13));
    assert.ok((values?.items?.map(({ label }) => label) || []).includes("grid"));
    assert.deepEqual(fs.readdirSync(rootPath), []);
  });
});

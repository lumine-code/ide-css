const { describe, afterEach, it, beforeEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
const { resolveAdapterServer, serverContext } = require("../../spec/helpers/server-context");
const path = require("path");
const { pathToFileURL } = require("url");
const { stdioServer, managedServer } = require("../../lib/server");
const resolveServerWithContext = (context, configuredPath) => {
  lumine.config.set(stdioServer.configuredPathKey, configuredPath);
  return resolveAdapterServer({ stdioServer }, context);
};
const resolveServer = (configuredPath, managedServer = null) =>
  resolveServerWithContext(
    serverContext({ rootPath: specDirectory, managedServer }),
    configuredPath,
  );

const registerAdapter = (serviceOptions = {}) => {
  let adapter;
  const main = lumine.packages.getActivePackage("ide-css").mainModule;
  const disposable = main.consumeIde({
    ...serviceOptions,
    registerAdapter(registered) {
      adapter = registered;
      return { dispose() {} };
    },
    getSessions: () => [],
    restart: async () => {},
  });
  return { adapter, disposable };
};

describe("ide-css server resolution", () => {
  afterEach(() => lumine.config.unset(stdioServer.configuredPathKey));

  it("prefers the configured path", async () => {
    const launch = await resolveServer(process.execPath);
    assert.equal(launch.command, process.execPath);
    assert.deepEqual(launch.args, ["--stdio"]);
  });

  it("falls back to the bundled server module", async () => {
    const launch = await resolveServer("");
    assert.equal(launch.command, process.execPath);
    const bundled = require.resolve("vscode-langservers-extracted/bin/vscode-css-language-server");
    assert.deepEqual(launch.args, [bundled, "--stdio"]);
    assert.equal(launch.env.ELECTRON_RUN_AS_NODE, "1");
  });

  it("prefers a managed install over the bundled server", async () => {
    const managed = {
      modulePath: require.resolve("../../spec/helpers/server-context"),
      version: "9.9.9",
    };
    const launch = await resolveServer("", managed);
    assert.deepEqual(launch.args, [managed.modulePath, "--stdio"]);
    // Reported in the session details, so which copy is running is visible.
    assert.equal(launch.version, "9.9.9");
    assert.equal((await resolveServer(process.execPath, managed)).command, process.execPath);
  });

  it("declares the bundled floor so uninstall falls back", () => {
    // The dependency is always present, so removing the managed copy returns to
    // a working server rather than to none.
    assert.equal(managedServer.source, "npm");
    assert.equal(managedServer.bundled, true);
    assert.ok(managedServer.module.includes("node_modules/"));
  });
});

describe("ide-css adapter", () => {
  let adapter;
  let disposable;

  beforeEach(async () => {
    await lumine.packages.activatePackage("ide-css");
    ({ adapter, disposable } = registerAdapter());
  });

  afterEach(async () => {
    disposable.dispose();
    await lumine.packages.deactivatePackage("ide-css");
  });

  it("registers CSS, SCSS and Less with their protocol language IDs", async () => {
    assert.equal(adapter.id, "ide-css");
    assert.deepEqual(adapter.grammarScopes, ["source.css", "source.css.scss", "source.css.less"]);
    assert.equal(adapter.languageIdForScope("source.css"), "css");
    assert.equal(adapter.languageIdForScope("source.css.scss"), "scss");
    assert.equal(adapter.languageIdForScope("source.css.less"), "less");
    assert.deepEqual(adapter.settingsKeyPaths, ["ide-css"]);
    assert.equal(adapter.stdioServer.configuredPathKey, "ide-css.serverPath");
    assert.equal(adapter.managedServer, undefined);
    assert.deepEqual(adapter.restartKeyPaths, ["ide-css.customData"]);
    const launch = await resolveAdapterServer(adapter, serverContext({ rootPath: specDirectory }));
    assert.equal(launch.cwd, specDirectory);
    assert.equal(launch.transport, "stdio");
    assert.deepEqual(launch.args, [adapter.stdioServer.bundledModule(), "--stdio"]);
  });

  it("offers the managed server when IDE applies npm overrides", () => {
    const managed = registerAdapter({ supportsManagedNpmOverrides: true });
    try {
      assert.deepEqual(managed.adapter.managedServer, managedServer);
    } finally {
      managed.disposable.dispose();
    }
  });

  it("declares supported URI schemes, custom data, and the static formatter capability", () => {
    lumine.config.set("ide-css.customData", ["config/css-data.json", "https://x.test/css.json"]);
    assert.deepEqual(adapter.getInitializationOptions({ rootPath: specDirectory }), {
      provideFormatter: true,
      handledSchemas: ["file", "http", "https"],
    });
    assert.deepEqual(adapter.getInitializedNotifications({ rootPath: specDirectory }), [
      {
        method: "css/customDataChanged",
        params: [
          pathToFileURL(path.join(specDirectory, "config", "css-data.json")).href,
          "https://x.test/css.json",
        ],
      },
    ]);
    lumine.config.set("ide-css.features.format", false);
    assert.equal(adapter.getInitializationOptions().provideFormatter, true);
  });

  it("returns compatibility-shaped scoped settings for all three languages", () => {
    lumine.config.set("ide-css.completion.completePropertyWithSemicolon", false);
    lumine.config.set("ide-css.hover.references", false);
    lumine.config.set("ide-css.lint.unknownProperties", "error");
    lumine.config.set("ide-css.lint.validProperties", ["custom-prop"]);
    lumine.config.set("ide-css.languages.scss", false);

    const css = adapter.getSettings().css;
    assert.equal(css.validate, true);
    assert.equal(css.completion.completePropertyWithSemicolon, false);
    assert.equal(css.hover.references, false);
    assert.equal(css.lint.unknownProperties, "error");
    assert.equal(css.lint.hexColorLength, "error");
    assert.equal(css.lint.propertyIgnoredDueToDisplay, "warning");
    assert.deepEqual(css.lint.validProperties, ["custom-prop"]);
    assert.equal(adapter.getSettings().scss.validate, false);
    assert.equal(adapter.getSettings().less.validate, true);
    assert.equal(adapter.getWorkspaceConfiguration, undefined);
  });

  it("turns all three validators off with the diagnostics feature", () => {
    lumine.config.set("ide-css.features.diagnostics", false);
    assert.equal(adapter.getSettings().css.validate, false);
    assert.equal(adapter.getSettings().scss.validate, false);
    assert.equal(adapter.getSettings().less.validate, false);
  });

  it("preserves grammar-scoped diagnostic overrides", () => {
    lumine.config.set("ide-css.features.diagnostics", false);
    lumine.config.set("ide-css.features.diagnostics", true, {
      scopeSelector: ".source.css.scss",
    });
    assert.equal(adapter.getSettings().css.validate, false);
    assert.equal(adapter.getSettings().scss.validate, true);
    assert.equal(adapter.getSettings().less.validate, false);
  });

  it("offers switches for exactly the capabilities consumed by the editor", () => {
    const { configSchema } = require("../../package.json");
    assert.deepEqual(Object.keys(configSchema.features.properties), [
      "diagnostics",
      "autocomplete",
      "hover",
      "definition",
      "references",
      "symbols",
      "format",
      "rename",
      "codeActions",
    ]);
  });

  it("describes every titled configuration setting", () => {
    const pkg = require("../../package.json");
    const missing = [];
    const visit = (value, keyPath = "") => {
      if (value?.title && !value.description) missing.push(keyPath);
      for (const [key, child] of Object.entries(value?.properties || {}))
        visit(child, keyPath ? `${keyPath}.${key}` : key);
    };
    visit({ properties: pkg.configSchema });
    assert.deepEqual(missing, []);
    assert.equal(
      pkg.keywords.some((keyword) => pkg.name.includes(keyword)),
      false,
    );
  });
});

describe("ide-css feature contracts", () => {
  const features = [
    "diagnostics",
    "autocomplete",
    "hover",
    "definition",
    "references",
    "symbols",
    "format",
    "rename",
    "codeActions",
  ];
  const definitions = require("../../package.json").configSchema.features.properties;

  beforeEach(async () => {
    await lumine.packages.activatePackage("ide-css");
  });

  afterEach(async () => {
    for (const feature of features) lumine.config.unset(`ide-css.features.${feature}`);
    await lumine.packages.deactivatePackage("ide-css");
  });

  for (const feature of features) {
    it(`exposes ${feature} as an independent enabled-by-default switch`, () => {
      assert.equal(definitions[feature].type, "boolean");
      assert.equal(definitions[feature].default, true);
      const keyPath = `ide-css.features.${feature}`;
      assert.equal(lumine.config.get(keyPath), true);
      lumine.config.set(keyPath, false);
      assert.equal(lumine.config.get(keyPath), false);
    });
  }
});

describe("ide-css shared server resolution", () => {
  afterEach(() => lumine.config.unset(stdioServer.configuredPathKey));

  it("uses the configured server without reading an invalid managed installation", async () => {
    const getManagedServer = mock.fn(() => {
      throw new Error("The managed installation is corrupt.");
    });
    const context = serverContext({ rootPath: specDirectory, getManagedServer });
    const launch = await resolveServerWithContext(context, process.execPath);
    assert.equal(launch.command, process.execPath);
    assert.equal(launch.version, undefined);
    assert.equal(getManagedServer.mock.callCount(), 0);
  });

  it("reports an invalid managed installation before considering the bundled server", async () => {
    const getManagedServer = mock.fn(() => {
      throw new Error("The managed installation is corrupt.");
    });
    const context = serverContext({ rootPath: specDirectory, getManagedServer });
    await assert.rejects(resolveServerWithContext(context, ""), {
      message: "The managed installation is corrupt.",
    });
    assert.deepEqual(
      getManagedServer.mock.calls.map((call) => call.arguments),
      [[]],
    );
  });

  it("preserves an unavailable selection as null", async () => {
    const resolver = { select: mock.fn(async () => null) };
    assert.equal(await resolveServerWithContext({ rootPath: specDirectory, resolver }, ""), null);
  });
});

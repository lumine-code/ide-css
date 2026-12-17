const { resolveAdapterServer, serverContext } = require("./helpers/server-context");
const path = require("path");
const { pathToFileURL } = require("url");
const { stdioServer, managedServer } = require("../lib/server");
const resolveServerWithContext = (context, configuredPath) => {
  lumine.config.set(stdioServer.configuredPathKey, configuredPath);
  return resolveAdapterServer({ stdioServer }, context);
};
const resolveServer = (configuredPath, managedServer = null) =>
  resolveServerWithContext(serverContext({ rootPath: __dirname, managedServer }), configuredPath);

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
    expect(launch.command).toBe(process.execPath);
    expect(launch.args).toEqual(["--stdio"]);
  });

  it("falls back to the bundled server module", async () => {
    const launch = await resolveServer("");
    expect(launch.command).toBe(process.execPath);
    const bundled = require.resolve("vscode-langservers-extracted/bin/vscode-css-language-server");
    expect(launch.args).toEqual([bundled, "--stdio"]);
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it("prefers a managed install over the bundled server", async () => {
    const managed = {
      modulePath: require.resolve("./helpers/server-context"),
      version: "9.9.9",
    };
    const launch = await resolveServer("", managed);
    expect(launch.args).toEqual([managed.modulePath, "--stdio"]);
    // Reported in the session details, so which copy is running is visible.
    expect(launch.version).toBe("9.9.9");
    expect((await resolveServer(process.execPath, managed)).command).toBe(process.execPath);
  });

  it("declares the bundled floor so uninstall falls back", () => {
    // The dependency is always present, so removing the managed copy returns to
    // a working server rather than to none.
    expect(managedServer.source).toBe("npm");
    expect(managedServer.bundled).toBe(true);
    expect(managedServer.module).toContain("node_modules/");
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
    expect(adapter.id).toBe("ide-css");
    expect(adapter.grammarScopes).toEqual(["source.css", "source.css.scss", "source.css.less"]);
    expect(adapter.languageIdForScope("source.css")).toBe("css");
    expect(adapter.languageIdForScope("source.css.scss")).toBe("scss");
    expect(adapter.languageIdForScope("source.css.less")).toBe("less");
    expect(adapter.settingsKeyPaths).toEqual(["ide-css"]);
    expect(adapter.stdioServer.configuredPathKey).toBe("ide-css.serverPath");
    expect(adapter.managedServer).toBeUndefined();
    expect(adapter.restartKeyPaths).toEqual(["ide-css.customData"]);
    const launch = await resolveAdapterServer(adapter, serverContext({ rootPath: __dirname }));
    expect(launch.cwd).toBe(__dirname);
    expect(launch.transport).toBe("stdio");
    expect(launch.args).toEqual([adapter.stdioServer.bundledModule(), "--stdio"]);
  });

  it("offers the managed server when IDE applies npm overrides", () => {
    const managed = registerAdapter({ supportsManagedNpmOverrides: true });
    try {
      expect(managed.adapter.managedServer).toEqual(managedServer);
    } finally {
      managed.disposable.dispose();
    }
  });

  it("declares supported URI schemes, custom data, and the static formatter capability", () => {
    lumine.config.set("ide-css.customData", ["config/css-data.json", "https://x.test/css.json"]);
    expect(adapter.getInitializationOptions({ rootPath: __dirname })).toEqual({
      provideFormatter: true,
      handledSchemas: ["file", "http", "https"],
    });
    expect(adapter.getInitializedNotifications({ rootPath: __dirname })).toEqual([
      {
        method: "css/customDataChanged",
        params: [
          pathToFileURL(path.join(__dirname, "config", "css-data.json")).href,
          "https://x.test/css.json",
        ],
      },
    ]);
    lumine.config.set("ide-css.features.format", false);
    expect(adapter.getInitializationOptions().provideFormatter).toBe(true);
  });

  it("returns compatibility-shaped scoped settings for all three languages", () => {
    lumine.config.set("ide-css.completion.completePropertyWithSemicolon", false);
    lumine.config.set("ide-css.hover.references", false);
    lumine.config.set("ide-css.lint.unknownProperties", "error");
    lumine.config.set("ide-css.lint.validProperties", ["custom-prop"]);
    lumine.config.set("ide-css.languages.scss", false);

    const css = adapter.getSettings().css;
    expect(css.validate).toBe(true);
    expect(css.completion.completePropertyWithSemicolon).toBe(false);
    expect(css.hover.references).toBe(false);
    expect(css.lint.unknownProperties).toBe("error");
    expect(css.lint.hexColorLength).toBe("error");
    expect(css.lint.propertyIgnoredDueToDisplay).toBe("warning");
    expect(css.lint.validProperties).toEqual(["custom-prop"]);
    expect(adapter.getSettings().scss.validate).toBe(false);
    expect(adapter.getSettings().less.validate).toBe(true);
    expect(adapter.getWorkspaceConfiguration).toBeUndefined();
  });

  it("turns all three validators off with the diagnostics feature", () => {
    lumine.config.set("ide-css.features.diagnostics", false);
    expect(adapter.getSettings().css.validate).toBe(false);
    expect(adapter.getSettings().scss.validate).toBe(false);
    expect(adapter.getSettings().less.validate).toBe(false);
  });

  it("preserves grammar-scoped diagnostic overrides", () => {
    lumine.config.set("ide-css.features.diagnostics", false);
    lumine.config.set("ide-css.features.diagnostics", true, {
      scopeSelector: ".source.css.scss",
    });
    expect(adapter.getSettings().css.validate).toBe(false);
    expect(adapter.getSettings().scss.validate).toBe(true);
    expect(adapter.getSettings().less.validate).toBe(false);
  });

  it("offers switches for exactly the capabilities consumed by the editor", () => {
    const { configSchema } = require("../package.json");
    expect(Object.keys(configSchema.features.properties)).toEqual([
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
    const pkg = require("../package.json");
    const missing = [];
    const visit = (value, keyPath = "") => {
      if (value?.title && !value.description) missing.push(keyPath);
      for (const [key, child] of Object.entries(value?.properties || {}))
        visit(child, keyPath ? `${keyPath}.${key}` : key);
    };
    visit({ properties: pkg.configSchema });
    expect(missing).toEqual([]);
    expect(pkg.keywords.some((keyword) => pkg.name.includes(keyword))).toBe(false);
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
  const definitions = require("../package.json").configSchema.features.properties;

  beforeEach(async () => {
    await lumine.packages.activatePackage("ide-css");
  });

  afterEach(async () => {
    for (const feature of features) lumine.config.unset(`ide-css.features.${feature}`);
    await lumine.packages.deactivatePackage("ide-css");
  });

  for (const feature of features) {
    it(`exposes ${feature} as an independent enabled-by-default switch`, () => {
      expect(definitions[feature].type).toBe("boolean");
      expect(definitions[feature].default).toBe(true);
      const keyPath = `ide-css.features.${feature}`;
      expect(lumine.config.get(keyPath)).toBe(true);
      lumine.config.set(keyPath, false);
      expect(lumine.config.get(keyPath)).toBe(false);
    });
  }
});

describe("ide-css shared server resolution", () => {
  afterEach(() => lumine.config.unset(stdioServer.configuredPathKey));

  it("uses the configured server without reading an invalid managed installation", async () => {
    const getManagedServer = jasmine
      .createSpy("getManagedServer")
      .and.throwError("The managed installation is corrupt.");
    const context = serverContext({ rootPath: __dirname, getManagedServer });
    const launch = await resolveServerWithContext(context, process.execPath);
    expect(launch.command).toBe(process.execPath);
    expect(launch.version).toBeUndefined();
    expect(getManagedServer).not.toHaveBeenCalled();
  });

  it("reports an invalid managed installation before considering the bundled server", async () => {
    const getManagedServer = jasmine
      .createSpy("getManagedServer")
      .and.throwError("The managed installation is corrupt.");
    const context = serverContext({ rootPath: __dirname, getManagedServer });
    await expectAsync(resolveServerWithContext(context, "")).toBeRejectedWithError(
      "The managed installation is corrupt.",
    );
    expect(getManagedServer).toHaveBeenCalledOnceWith();
  });

  it("preserves an unavailable selection as null", async () => {
    const resolver = { select: jasmine.createSpy("select").and.resolveTo(null) };
    expect(await resolveServerWithContext({ rootPath: __dirname, resolver }, "")).toBeNull();
  });
});

const { overrides } = require("../package.json");

const serverModule = "vscode-langservers-extracted/bin/vscode-css-language-server";

exports.managedServer = {
  source: "npm",
  displayName: "CSS Language Server",
  packages: ["vscode-langservers-extracted"],
  npmOverrides: overrides,
  module: `node_modules/${serverModule}`,
  bundled: true,
};

exports.stdioServer = {
  configuredPathKey: "ide-css.serverPath",
  bundledModule: () => require.resolve(serverModule),
  args: ["--stdio"],
  allowShellWrapper: true,
};

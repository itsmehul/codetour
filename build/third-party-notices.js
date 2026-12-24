const fs = require("fs");
const path = require("path");

// Licenses that allow redistribution, provided that their text is included
const ALLOWED_LICENSES = [
  "MIT",
  "ISC",
  "0BSD",
  "BSD-2-Clause",
  "BSD-3-Clause"
];

const LICENSE_FILE = /^(licen[sc]e|copying|notice)([-.].*)?$/i;
const PACKAGE_ROOT = /^.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+/;

function getLicenseText(root) {
  const files = fs.readdirSync(root).sort();
  const licenses = files.filter(file => LICENSE_FILE.test(file));
  if (licenses.length > 0) {
    return licenses
      .map(file => fs.readFileSync(path.join(root, file), "utf8").trim())
      .join("\n\n");
  }

  // Some packages only include their license as a section of the readme
  const readme = files.find(file => /^readme(\.|$)/i.test(file));
  if (!readme) return;

  const [, section] =
    fs
      .readFileSync(path.join(root, readme), "utf8")
      .split(/^(?:#+ *licen[sc]e.*|licen[sc]e *\r?\n-+) *$/im) || [];

  return section && /copyright/i.test(section) ? section.trim() : undefined;
}

function getNotice(root) {
  const { name, version, license } = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8")
  );

  if (!ALLOWED_LICENSES.includes(license)) {
    throw new Error(
      `"${name}" can't be bundled without reviewing its license: ${license}`
    );
  }

  const text = getLicenseText(root);
  if (!text) {
    throw new Error(`Couldn't find the license text for "${name}"`);
  }

  return { id: `${name}@${version}`, license, text };
}

/**
 * Writes the licenses of every npm package that's bundled into the extension
 * to a file, and fails the build if one of them isn't known to be permissive.
 */
module.exports = class ThirdPartyNoticesPlugin {
  constructor(filename) {
    this.filename = filename;
    this.notices = new Map();
  }

  apply(compiler) {
    const name = "ThirdPartyNoticesPlugin";

    compiler.hooks.compilation.tap(name, compilation => {
      compilation.hooks.finishModules.tap(name, modules => {
        for (const { resource } of modules) {
          const [root] = (resource && resource.match(PACKAGE_ROOT)) || [];
          if (!root || this.notices.has(root)) continue;

          try {
            this.notices.set(root, getNotice(root));
          } catch (error) {
            compilation.errors.push(error);
          }
        }
      });
    });

    compiler.hooks.afterEmit.tap(name, () => {
      const notices = new Map(
        [...this.notices.values()].map(notice => [notice.id, notice])
      );
      const sections = [...notices.values()]
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map(({ id, license, text }) => `${id} (${license})\n\n${text}\n`);

      const separator = `\n${"-".repeat(80)}\n\n`;
      fs.writeFileSync(
        path.join(compiler.options.output.path, this.filename),
        [
          "This extension includes the following third-party software.\n",
          ...sections
        ].join(separator)
      );
    });
  }
};

// The release this installer belongs to: written by scripts/pin.js when the installer is built for a release
// (version tag + SHA-256 of its install.sh). Without it the installer refuses to install.
"use strict";
let release = {};
try { release = require("./release.json"); } catch {}
module.exports = { release };

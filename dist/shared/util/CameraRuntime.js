'use strict';

const { accessSync, constants, statSync } = require('node:fs');
const { dirname, join } = require('node:path');

// Reuse an existing Homebridge FFmpeg binary without loading an external
// installer or downloading an executable. Homebridge UI can have a nested
// copy of its camera utilities, especially on global npm installations.
function resolveFfmpeg(resolve = require.resolve) {
    const roots = [__dirname];
    if (require.main?.filename) roots.push(dirname(require.main.filename));
    try {
        roots.push(dirname(resolve('homebridge-config-ui-x', { paths: roots })));
    } catch { /* The UI may run separately. */ }
    try {
        roots.push(dirname(resolve('@homebridge/camera-utils', { paths: roots })));
    } catch { /* A standalone installation can use the system binary. */ }
    for (const root of roots) {
        try {
            const entry = resolve('ffmpeg-for-homebridge', { paths: [root] });
            const binary = join(dirname(entry), process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
            accessSync(binary, constants.X_OK);
            if (statSync(binary).isFile()) return binary;
        } catch { /* No executable at this location. */ }
    }
    return 'ffmpeg';
}

module.exports = { resolveFfmpeg };

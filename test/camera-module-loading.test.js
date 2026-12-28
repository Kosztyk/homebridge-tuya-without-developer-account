"use strict";
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { TuyaStreamingDelegate } = require('../dist/shared/util/TuyaStreamDelegate');

function fixture() {
    const errors = [];
    class CameraController {
        static generateSynchronisationSource() { return 42; }
    }
    const camera = {
        platform: { api: { hap: { CameraController } } },
        log: { debug() {}, info() {}, warn() {}, error: message => errors.push(message) },
        device: { online: true, id: 'test-camera' },
        deviceManager: { api: { post: async () => { throw new Error('Camera allocation failed'); } } },
    };
    return { delegate: new TuyaStreamingDelegate(camera), errors };
}

function prepareRequest() {
    return {
        sessionID: 'test-session', targetAddress: '127.0.0.1', addressVersion: 'ipv4',
        video: { port: 5000, srtpCryptoSuite: 0, srtp_key: Buffer.alloc(16), srtp_salt: Buffer.alloc(14) },
        audio: { port: 5002, srtpCryptoSuite: 0, srtp_key: Buffer.alloc(16), srtp_salt: Buffer.alloc(14) },
    };
}

function startRequest() {
    return { type: 'start', sessionID: 'test-session', video: { width: 640, height: 360, fps: 15, max_bit_rate: 256 } };
}

function runWithTsx(source) {
    return spawnSync(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, '-e', source], {
        cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 30000,
    });
}

test('the published initializer loads under the tsx runner used by Homebridge verification', () => {
    const entry = require.resolve('../dist/index.js');
    const source = `const init = require(${JSON.stringify(entry)}); let registered; init({registerPlatform: (...args) => { registered = args; }}); if (typeof init !== 'function' || registered[0] !== 'TuyaNoDeveloperAccount') process.exit(1);`;
    const result = runWithTsx(source);
    assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test('camera port allocation works under tsx', () => {
    const entry = require.resolve('../dist/shared/util/TuyaStreamDelegate');
    const source = `
        const { TuyaStreamingDelegate } = require(${JSON.stringify(entry)});
        const delegate = Object.create(TuyaStreamingDelegate.prototype);
        delegate.camera = { log: { error() {} } };
        delegate.hap = { CameraController: { generateSynchronisationSource: () => 42 } };
        delegate.pendingSessions = {};
        const media = { port: 5000, srtpCryptoSuite: 0, srtp_key: Buffer.alloc(16), srtp_salt: Buffer.alloc(14) };
        const request = { sessionID: 'tsx-test', targetAddress: '127.0.0.1', addressVersion: 'ipv4', audio: media, video: media };
        delegate.prepareStream(request, (error, response) => {
            if (error || !response?.video?.port || !response?.audio?.port) {
                console.error(error || 'Missing stream ports'); process.exitCode = 1;
            }
        }).catch(error => { console.error(error); process.exitCode = 1; });
    `;
    const result = runWithTsx(source);
    assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test('camera preparation reserves separate audio and video UDP ports', async () => {
    const { delegate } = fixture();
    const request = prepareRequest();
    const calls = [];
    await delegate.prepareStream(request, (...args) => calls.push(args));
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], undefined);
    const response = calls[0][1];
    for (const media of ['audio', 'video']) {
        assert.ok(Number.isInteger(response[media].port) && response[media].port > 0);
        assert.deepEqual(response[media].srtp_key, request[media].srtp_key);
    }
    assert.notEqual(response.video.port, response.audio.port);
    assert.equal(delegate.pendingSessions[request.sessionID].videoIncomingPort, response.video.port);
});

test('an asynchronous preparation failure reaches the callback without rejecting', async () => {
    const { delegate, errors } = fixture();
    delegate.hap.CameraController.generateSynchronisationSource = () => { throw new Error('SSRC preparation failed'); };
    const calls = [];
    await assert.doesNotReject(delegate.prepareStream(prepareRequest(), (...args) => calls.push(args)));
    assert.equal(calls.length, 1);
    assert.match(calls[0][0].message, /SSRC preparation failed/);
    assert.equal(Object.keys(delegate.pendingSessions).length, 0);
    assert.match(errors[0], /Failed to prepare camera stream/);
});

test('an asynchronous stream start failure reaches the callback once', async () => {
    const { delegate, errors } = fixture();
    delegate.startStream = async () => { throw new Error('Camera allocation failed'); };
    const calls = [];
    await assert.doesNotReject(delegate.handleStreamRequest(startRequest(), (...args) => calls.push(args)));
    assert.equal(calls.length, 1);
    assert.match(calls[0][0].message, /Camera allocation failed/);
    assert.match(errors[0], /Failed to start camera stream/);
});

test('a missing prepared session returns one error and stops stream startup', async () => {
    const { delegate } = fixture();
    const calls = [];
    await assert.doesNotReject(delegate.handleStreamRequest(startRequest(), (...args) => calls.push(args)));
    assert.equal(calls.length, 1);
    assert.match(calls[0][0].message, /Error finding session information/);
    assert.equal(Object.keys(delegate.ongoingSessions).length, 0);
});

test('snapshot allocation errors reach the snapshot callback', async () => {
    const { delegate } = fixture();
    const calls = [];
    await assert.doesNotReject(delegate.handleSnapshotRequest({ width: 640, height: 360 }, (...args) => calls.push(args)));
    assert.equal(calls.length, 1);
    assert.match(calls[0][0].message, /Camera allocation failed/);
});

test('camera selects Homebridge UI FFmpeg when available and falls back to PATH', t => {
    const fs = require('node:fs');
    const { resolveFfmpeg } = require('../dist/shared/util/CameraRuntime');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tuya-camera-'));
    t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
    const file = path.join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    const resolve = (name, { paths }) => {
        if (name === 'homebridge-config-ui-x') return path.join(dir, 'ui', 'index.js');
        if (name === '@homebridge/camera-utils' && paths.includes(path.join(dir, 'ui'))) {
            return path.join(dir, 'camera', 'index.js');
        }
        if (name === 'ffmpeg-for-homebridge' && paths.includes(path.join(dir, 'camera'))) {
            return path.join(dir, 'index.js');
        }
        throw new Error('module missing');
    };
    assert.equal(resolveFfmpeg(resolve), 'ffmpeg');
    fs.writeFileSync(file, '', {mode:0o700});
    assert.equal(resolveFfmpeg(resolve), file);
    assert.equal(resolveFfmpeg(() => { throw new Error('no UI'); }), 'ffmpeg');
});

test('stream logs omit signed camera URLs, session keys and FFmpeg diagnostic text', async t => {
    const { EventEmitter } = require('node:events');
    const { PassThrough } = require('node:stream');
    const { FfmpegStreamingProcess } = require('../dist/shared/util/FfmpegStreamingProcess');
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    const output = [];
    const record = message => output.push(message);
    const secret = 'CAMERA_PRIVATE_MARKER';
    t.mock.method(require('node:child_process'), 'spawn', () => child);
    new FfmpegStreamingProcess('test', 'ffmpeg', ['-i', 'rtsp://example/test?' + secret, '-srtp_out_params', secret],
        { debug:record, warn:record, info:record, error:record }, {}, () => {});
    child.stderr.end('[error] ' + secret + '\n');
    assert.ok(output.some(line => line.includes('stream error')));
    assert.ok(!output.join('\n').includes(secret));
});

test('snapshot rejects failed camera input without exposing credentials', async t => {
    const { EventEmitter } = require('node:events');
    const { PassThrough } = require('node:stream');
    const child = Object.assign(new EventEmitter(), {stdout: new PassThrough(), stderr: new PassThrough()});
    const { delegate, errors } = fixture();
    const secret = 'PRIVATE_SNAPSHOT_MARKER';
    delegate.camera.log.debug = message => errors.push(message);
    delegate.retrieveDeviceRTSP = async () => 'rtsp://example/test?' + secret;
    t.mock.method(require('node:child_process'), 'spawn', () => {
        queueMicrotask(() => {
            child.stderr.end('unavailable ' + secret);
            child.emit('close', 1);
        });
        return child;
    });
    await assert.rejects(delegate.fetchSnapshot());
    assert.ok(errors.some(line => line.includes('Failed to fetch snapshot')));
    assert.ok(!errors.join('\n').includes(secret));
});

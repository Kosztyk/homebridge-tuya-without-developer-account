# Publishing homebridge-tuya-without-developer-account

Keep the package name and Homebridge platform alias `TuyaNoDeveloperAccount` unchanged. Update the version in the manifest and lockfile, put the new version at the top of CHANGELOG.md and check README.md and VERIFICATION.md.

## Validate the release

Run the following on Node.js 22, 24 and 26.

```sh
npm ci
npm test
npm audit --omit=dev --audit-level=high
npm pack --dry-run
```

Inspect the packed files for the entry point, runtime helpers, settings UI, schema and icon. A separate clean install of the tarball checks the dependencies resolved for consumers.

## Publish from GitHub

Run **Prepare Homebridge verification release** on the tested main commit. A push to main that edits its workflow file also starts it. The workflow tests the revision, creates the matching GitHub release from the changelog and calls **Publish to npm**. The publish job uses npm trusted publishing when configured or the repository's `NPM_TOKEN` secret. It skips versions already on the registry.

If npm authentication fails, fix the publishing authorization and rerun the publish job for the same commit. For manual publication, check out the matching release tag, repeat validation and sign in to npm locally before running `npm publish --access public`. Never commit credentials.

## Check the result

Compare the npm version, GitHub release and package contents. After the stable version is available, post `/check` on its own line in [request #1290](https://github.com/homebridge/plugins/issues/1290) if a new check is needed.

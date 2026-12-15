# Production releases

Increase the login version with every new production release. Bump `package.json` and `package-lock.json` together, move the shipped changes into the corresponding entry in `CHANGELOG.md`, update the version in the functional document and change `CACHE_NAME` in `public/sw.js`. Use a patch bump for maintenance unless the release calls for a different increment.

The login reads `/version.json`, which is served from the version in the running application's `package.json`. The service worker fetches it from the server while online and can fall back to the version cached on installation when offline.

For a push to `master`, CI compares the version against the previous branch head and checks the lockfile before running tests and deploying. Run the same check locally with `node scripts/check-deploy-version.cjs <previous-master-commit>`. Use a manual workflow run or a retry to redeploy an already versioned commit during recovery. Changing only a runtime secret to enable a previously deployed capability does not publish new application code.
